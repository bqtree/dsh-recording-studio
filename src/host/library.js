/**
 * Local immutable asset library. Blobs are content-addressed by sha256 and
 * never modified; metadata lives in an atomically-rewritten index.json.
 * All mutations are serialized through one promise queue.
 */
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { MAX_IMPORT_BYTES } from '../shared/limits.js';
import {
  applyAssetPatch,
  createAssetRecord,
  displayNameFromFile,
  filterAndSortAssets,
  inferExtension,
  libraryStats,
  LIBRARY_EXT_MIME,
  LIBRARY_INDEX_VERSION,
  sanitizeFileName,
  tagCounts,
  uniqueDisplayName,
} from '../shared/library-model.js';

function httpError(message, status, code, extra = {}) {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  Object.assign(error, extra);
  return error;
}

export function createAssetLibrary({
  root, now = () => new Date(), usageProvider = null, maxBytes = MAX_IMPORT_BYTES,
} = {}) {
  if (!root) throw new Error('Library root is required');
  const libraryRoot = path.resolve(root);
  const blobsDir = path.join(libraryRoot, 'blobs');
  const indexPath = path.join(libraryRoot, 'index.json');

  let mutationChain = Promise.resolve();
  const locked = (work) => {
    const run = mutationChain.then(work, work);
    mutationChain = run.then(() => undefined, () => undefined);
    return run;
  };

  const stamp = () => {
    const value = now();
    return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
  };

  async function ensureLayout() {
    await mkdir(blobsDir, { recursive: true });
  }

  async function loadIndex() {
    try {
      const text = await readFile(indexPath, 'utf8');
      let data;
      try { data = JSON.parse(text); } catch { throw httpError('素材库索引损坏，请检查 index.json', 500, 'LIBRARY_INDEX_CORRUPT'); }
      if (!data || typeof data !== 'object' || !data.assets || typeof data.assets !== 'object' || Array.isArray(data.assets)) {
        throw httpError('素材库索引损坏，请检查 index.json', 500, 'LIBRARY_INDEX_CORRUPT');
      }
      return { version: Number(data.version) || LIBRARY_INDEX_VERSION, assets: data.assets };
    } catch (error) {
      if (error.code === 'ENOENT') return { version: LIBRARY_INDEX_VERSION, assets: {} };
      throw error;
    }
  }

  async function saveIndex(index) {
    await ensureLayout();
    const temp = path.join(libraryRoot, `.index-${process.pid}-${Date.now()}-${randomBytes(4).toString('hex')}.tmp`);
    try {
      await writeFile(temp, JSON.stringify(index, null, 2), 'utf8');
      await rename(temp, indexPath);
    } catch (error) {
      await unlink(temp).catch(() => {});
      throw error;
    }
  }

  async function usage() {
    if (typeof usageProvider !== 'function') return {};
    const value = await usageProvider();
    if (value instanceof Map) return Object.fromEntries(value);
    return value && typeof value === 'object' ? value : {};
  }

  function validId(id) {
    const text = String(id ?? '');
    if (!/^ast_[a-z0-9_]+$/i.test(text)) throw httpError('素材标识无效', 400, 'INVALID_ASSET_ID');
    return text;
  }

  function blobPathFor(asset) {
    if (!/^[a-f0-9]{64}$/.test(String(asset.hash || ''))) throw httpError('素材哈希无效', 500, 'INVALID_ASSET_HASH');
    if (!/^[a-z0-9]{1,8}$/.test(String(asset.ext || ''))) throw httpError('素材扩展名无效', 500, 'INVALID_ASSET_EXT');
    return path.join(blobsDir, `${asset.hash}.${asset.ext}`);
  }

  function findAsset(index, id) {
    const asset = index.assets[validId(id)];
    if (!asset) throw httpError('素材不存在', 404, 'ASSET_NOT_FOUND');
    return asset;
  }

  async function withUsage(asset, counts) {
    const count = Number(counts[asset.id]);
    return { ...asset, usageCount: Number.isFinite(count) && count > 0 ? count : 0 };
  }

  async function importBytes(nameInput, mimeInput, bytes, { source = 'import' } = {}) {
    if (!(bytes instanceof Uint8Array) || bytes.length === 0) {
      throw httpError('素材文件为空', 400, 'EMPTY_ASSET');
    }
    if (bytes.length > maxBytes) {
      throw httpError('素材超过导入大小上限', 413, 'ASSET_TOO_LARGE', { maxBytes });
    }
    return locked(async () => {
      await ensureLayout();
      const rawName = String(nameInput ?? '').trim();
      const mime = String(mimeInput ?? '').trim().slice(0, 120);
      let originalName = sanitizeFileName(rawName, 'audio');
      const ext = inferExtension(rawName, mime) || inferExtension(originalName, mime);
      if (!ext) throw httpError('不支持的音频格式', 415, 'UNSUPPORTED_AUDIO_TYPE');
      if (ext === 'wav') {
        const ascii = (offset, length) => Buffer.from(bytes.subarray(offset, offset + length)).toString('ascii');
        if (bytes.length < 44 || ascii(0, 4) !== 'RIFF' || ascii(8, 4) !== 'WAVE') {
          throw httpError('WAV 文件不完整或格式无效', 400, 'INVALID_WAV');
        }
      }
      if (!/\.[a-zA-Z0-9]+$/.test(originalName)) originalName += `.${ext}`;
      const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const hash = createHash('sha256').update(buffer).digest('hex');
      const index = await loadIndex();
      const records = Object.values(index.assets);
      const existing = records.find((asset) => asset.hash === hash);
      if (existing) {
        if (existing.deletedAt) {
          existing.deletedAt = null;
          existing.updatedAt = stamp();
          await saveIndex(index);
        }
        return { asset: { ...existing }, duplicate: true };
      }
      let id;
      do { id = `ast_${Date.now().toString(36)}_${randomBytes(4).toString('hex')}`; } while (index.assets[id]);
      const activeNames = records.filter((asset) => !asset.deletedAt).map((asset) => asset.name);
      const name = uniqueDisplayName(displayNameFromFile(originalName), activeNames);
      const dest = path.join(blobsDir, `${hash}.${ext}`);
      let blobExists = false;
      try { blobExists = (await stat(dest)).size === buffer.length; } catch (error) { if (error.code !== 'ENOENT') throw error; }
      if (!blobExists) {
        const temp = path.join(blobsDir, `.blob-${process.pid}-${Date.now()}-${randomBytes(4).toString('hex')}.tmp`);
        try {
          await writeFile(temp, buffer);
          await rename(temp, dest);
        } catch (error) {
          await unlink(temp).catch(() => {});
          throw error;
        }
      }
      const createdAt = stamp();
      const record = createAssetRecord({
        id, hash, originalName, ext,
        mime: LIBRARY_EXT_MIME[ext] || mime || 'application/octet-stream',
        sizeBytes: buffer.length, source, createdAt,
      });
      record.name = name;
      index.assets[id] = record;
      await saveIndex(index);
      return { asset: { ...record }, duplicate: false };
    });
  }

  async function list(query = {}) {
    const index = await loadIndex();
    const counts = await usage();
    return filterAndSortAssets(Object.values(index.assets), { ...query, usageCounts: counts });
  }

  async function getAsset(id) {
    const index = await loadIndex();
    const counts = await usage();
    return withUsage(findAsset(index, id), counts);
  }

  async function updateAsset(id, patch) {
    return locked(async () => {
      const index = await loadIndex();
      const asset = findAsset(index, id);
      const next = applyAssetPatch(asset, patch, stamp());
      index.assets[asset.id] = next;
      await saveIndex(index);
      const counts = await usage();
      return withUsage(next, counts);
    });
  }

  async function readAsset(id, { allowDeleted = false } = {}) {
    const index = await loadIndex();
    const asset = findAsset(index, id);
    if (asset.deletedAt && !allowDeleted) throw httpError('素材已移入回收站', 410, 'ASSET_DELETED');
    const filePath = blobPathFor(asset);
    try {
      const bytes = await readFile(filePath);
      return { asset, bytes };
    } catch (error) {
      if (error.code === 'ENOENT') throw httpError('素材音频文件缺失', 404, 'ASSET_BLOB_MISSING');
      throw error;
    }
  }

  async function trashAsset(id) {
    return locked(async () => {
      const index = await loadIndex();
      const asset = findAsset(index, id);
      if (asset.deletedAt) return { ...asset };
      const counts = await usage();
      const count = Number(counts[asset.id]) || 0;
      if (count > 0) {
        throw httpError('素材正在被工程使用，先移除引用再删除', 409, 'ASSET_IN_USE', { usage: count });
      }
      asset.deletedAt = stamp();
      asset.updatedAt = asset.deletedAt;
      await saveIndex(index);
      return { ...asset };
    });
  }

  async function restoreAsset(id) {
    return locked(async () => {
      const index = await loadIndex();
      const asset = findAsset(index, id);
      if (!asset.deletedAt) return { ...asset };
      asset.deletedAt = null;
      asset.updatedAt = stamp();
      const otherNames = Object.values(index.assets)
        .filter((item) => item.id !== asset.id && !item.deletedAt)
        .map((item) => item.name);
      asset.name = uniqueDisplayName(asset.name, otherNames);
      await saveIndex(index);
      return { ...asset };
    });
  }

  async function deleteAssetPermanently(id) {
    return locked(async () => {
      const index = await loadIndex();
      const asset = findAsset(index, id);
      if (!asset.deletedAt) throw httpError('请先移入回收站，再彻底删除', 409, 'ASSET_NOT_TRASHED');
      const counts = await usage();
      const count = Number(counts[asset.id]) || 0;
      if (count > 0) {
        throw httpError('素材正在被工程使用，先移除引用再删除', 409, 'ASSET_IN_USE', { usage: count });
      }
      const blobKey = `${asset.hash}.${asset.ext}`;
      delete index.assets[asset.id];
      await saveIndex(index);
      const stillUsed = Object.values(index.assets).some((item) => `${item.hash}.${item.ext}` === blobKey);
      if (!stillUsed) {
        await unlink(path.join(blobsDir, blobKey)).catch((error) => { if (error.code !== 'ENOENT') throw error; });
      }
      return { ok: true, removedId: asset.id };
    });
  }

  async function emptyTrash() {
    return locked(async () => {
      const index = await loadIndex();
      const counts = await usage();
      const deleted = Object.values(index.assets).filter((asset) => asset.deletedAt);
      const removedIds = [];
      const skipped = [];
      const blobKeys = new Set();
      for (const asset of deleted) {
        if ((Number(counts[asset.id]) || 0) > 0) { skipped.push(asset.id); continue; }
        blobKeys.add(`${asset.hash}.${asset.ext}`);
        delete index.assets[asset.id];
        removedIds.push(asset.id);
      }
      if (removedIds.length) await saveIndex(index);
      for (const key of blobKeys) {
        const stillUsed = Object.values(index.assets).some((item) => `${item.hash}.${item.ext}` === key);
        if (!stillUsed) {
          await unlink(path.join(blobsDir, key)).catch((error) => { if (error.code !== 'ENOENT') throw error; });
        }
      }
      return { ok: true, removed: removedIds.length, removedIds, skipped };
    });
  }

  async function tags() {
    const index = await loadIndex();
    return tagCounts(Object.values(index.assets));
  }

  async function stats() {
    const index = await loadIndex();
    return { ...libraryStats(Object.values(index.assets)), libraryDir: libraryRoot };
  }

  return {
    root: libraryRoot,
    blobsDir,
    importBytes,
    list,
    getAsset,
    updateAsset,
    readAsset,
    trashAsset,
    restoreAsset,
    deleteAssetPermanently,
    emptyTrash,
    tags,
    stats,
  };
}
