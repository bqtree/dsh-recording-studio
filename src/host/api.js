/**
 * Host-side recording store. The browser renders and records audio; the Host
 * only persists finished WAV files to a configured directory.
 */
import { appendFile, mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { MAX_IMPORT_BYTES, MAX_SAVE_BYTES } from '../shared/limits.js';
import { createAssetLibrary } from './library.js';

export { MAX_SAVE_BYTES };
const LIST_LIMIT = 100;

export function createStudioApi({
  outputDir, version = '0.1.0', now = () => new Date(), libraryDir, usageProvider = null,
}) {
  const resolvedDir = path.resolve(outputDir);
  const resolvedLibraryDir = path.resolve(libraryDir || path.join(resolvedDir, 'library'));
  const library = createAssetLibrary({ root: resolvedLibraryDir, now, usageProvider });
  const draftDir = path.join(resolvedDir, '.drafts');
  const draftAudioPath = path.join(draftDir, 'current.wav');
  const draftMetaPath = path.join(draftDir, 'current.json');
  const recordingDraftDir = path.join(resolvedDir, '.recording-draft');
  const recordingDraftDataPath = path.join(recordingDraftDir, 'current.bin');
  const recordingDraftMetaPath = path.join(recordingDraftDir, 'meta.json');
  let recordingDraftChain = Promise.resolve();
  const withRecordingDraftLock = (work) => {
    const run = recordingDraftChain.then(work, work);
    recordingDraftChain = run.then(() => undefined, () => undefined);
    return run;
  };
  const recordingStamp = () => {
    const value = now();
    return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
  };

  async function ensureDir() {
    await mkdir(resolvedDir, { recursive: true });
  }

  function safeName(input) {
    let base = String(input ?? '').normalize('NFC').trim();
    try {
      base = decodeURIComponent(base);
    } catch {
      /* keep the raw text when it is not percent-encoded */
    }
    base = base.replace(/\.wav$/i, '');
    base = base.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+/, '').replace(/[. ]+$/g, '').trim();
    if (!base) {
      const stamp = now().toISOString().replace(/[-:T]/g, '').slice(0, 14);
      base = `录音-${stamp}`;
    }
    if (base.length > 80) base = base.slice(0, 80).trim();
    return `${base}.wav`;
  }

  async function uniqueName(name) {
    const ext = '.wav';
    const stem = name.slice(0, -ext.length);
    let candidate = name;
    let index = 2;
    while (true) {
      try {
        await stat(path.join(resolvedDir, candidate));
        candidate = `${stem} (${index})${ext}`;
        index += 1;
      } catch (error) {
        if (error.code === 'ENOENT') return candidate;
        throw error;
      }
    }
  }

  async function listFiles() {
    await ensureDir();
    const entries = await readdir(resolvedDir, { withFileTypes: true });
    const files = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.wav')) continue;
      try {
        const info = await stat(path.join(resolvedDir, entry.name));
        files.push({ name: entry.name, size: info.size, mtimeMs: info.mtimeMs });
      } catch {
        /* a file removed between readdir and stat is simply skipped */
      }
    }
    files.sort((a, b) => b.mtimeMs - a.mtimeMs);
    return files.slice(0, LIST_LIMIT);
  }

  async function saveBytes(nameInput, bytes) {
    if (!(bytes instanceof Uint8Array) || bytes.length < 44) {
      const error = new Error('录音数据为空或不完整');
      error.status = 400;
      throw error;
    }
    if (bytes.length > MAX_SAVE_BYTES) {
      const error = new Error('文件超过保存上限');
      error.status = 413;
      throw error;
    }
    const ascii = (start, length) => Buffer.from(bytes.subarray(start, start + length)).toString('ascii');
    if (ascii(0, 4) !== 'RIFF' || ascii(8, 4) !== 'WAVE') {
      const error = new Error('只能保存 WAV 音频');
      error.status = 400;
      throw error;
    }
    await ensureDir();
    const name = await uniqueName(safeName(nameInput));
    const target = path.join(resolvedDir, name);
    const temp = path.join(resolvedDir, `.${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.tmp`);
    try {
      await writeFile(temp, bytes);
      await rename(temp, target);
    } catch (error) {
      await unlink(temp).catch(() => {});
      throw error;
    }
    return { name, path: target, bytes: bytes.length };
  }

  async function readNamed(nameInput) {
    const name = safeName(nameInput);
    if (name !== String(nameInput ?? '') && `${name}` !== String(nameInput ?? '')) {
      // The normalized name is authoritative; refuse only obvious traversal.
      if (/[\\/]/.test(String(nameInput ?? ''))) {
        const error = new Error('非法文件名');
        error.status = 400;
        throw error;
      }
    }
    try {
      return { name, bytes: await readFile(path.join(resolvedDir, name)) };
    } catch (error) {
      if (error.code === 'ENOENT') {
        const missing = new Error('录音不存在');
        missing.status = 404;
        throw missing;
      }
      throw error;
    }
  }

  async function saveDraft(nameInput, bytes, durationSec = 0) {
    if (!(bytes instanceof Uint8Array) || bytes.length < 44) {
      const error = new Error('草稿数据为空或不完整');
      error.status = 400;
      throw error;
    }
    if (bytes.length > MAX_SAVE_BYTES) {
      const error = new Error('草稿超过保存上限');
      error.status = 413;
      throw error;
    }
    const ascii = (start, length) => Buffer.from(bytes.subarray(start, start + length)).toString('ascii');
    if (ascii(0, 4) !== 'RIFF' || ascii(8, 4) !== 'WAVE') {
      const error = new Error('草稿必须是 WAV 音频');
      error.status = 400;
      throw error;
    }
    await mkdir(draftDir, { recursive: true });
    const fileName = safeName(nameInput);
    const meta = {
      name: fileName.replace(/\.wav$/i, ''),
      fileName,
      bytes: bytes.length,
      durationSec: Math.max(0, Number(durationSec) || 0),
      savedAt: now().toISOString(),
    };
    const stamp = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const tempAudio = path.join(draftDir, `.audio-${stamp}.tmp`);
    const tempMeta = path.join(draftDir, `.meta-${stamp}.tmp`);
    try {
      await writeFile(tempAudio, bytes);
      await rename(tempAudio, draftAudioPath);
      await writeFile(tempMeta, JSON.stringify(meta), 'utf8');
      await rename(tempMeta, draftMetaPath);
    } catch (error) {
      await unlink(tempAudio).catch(() => {});
      await unlink(tempMeta).catch(() => {});
      throw error;
    }
    return meta;
  }

  async function readDraftMeta() {
    try {
      const text = await readFile(draftMetaPath, 'utf8');
      const meta = JSON.parse(text);
      await stat(draftAudioPath);
      return meta;
    } catch (error) {
      if (error.code === 'ENOENT' || error.name === 'SyntaxError') return null;
      throw error;
    }
  }

  async function readDraftBytes() {
    try {
      return await readFile(draftAudioPath);
    } catch (error) {
      if (error.code === 'ENOENT') {
        const missing = new Error('没有可恢复的草稿');
        missing.status = 404;
        throw missing;
      }
      throw error;
    }
  }

  async function clearDraft() {
    await unlink(draftMetaPath).catch((error) => { if (error.code !== 'ENOENT') throw error; });
    await unlink(draftAudioPath).catch((error) => { if (error.code !== 'ENOENT') throw error; });
  }

  /* ------------------------- recording draft (checkpoints) ------------------------- */
  async function writeRecordingDraftMeta(meta) {
    await mkdir(recordingDraftDir, { recursive: true });
    const temp = path.join(recordingDraftDir, `.meta-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.tmp`);
    try {
      await writeFile(temp, JSON.stringify(meta), 'utf8');
      await rename(temp, recordingDraftMetaPath);
    } catch (error) {
      await unlink(temp).catch(() => {});
      throw error;
    }
  }

  async function readRecordingDraftMeta() {
    try {
      const meta = JSON.parse(await readFile(recordingDraftMetaPath, 'utf8'));
      await stat(recordingDraftDataPath);
      if (!meta || typeof meta !== 'object') return null;
      return meta;
    } catch (error) {
      if (error.code === 'ENOENT' || error.name === 'SyntaxError') return null;
      throw error;
    }
  }

  async function startRecordingDraft({ name, format, mime, sampleRate, channels }) {
    return withRecordingDraftLock(async () => {
      await mkdir(recordingDraftDir, { recursive: true });
      await writeFile(recordingDraftDataPath, Buffer.alloc(0));
      const stamp = recordingStamp();
      const base = safeName(name || `录音-${stamp.replace(/[-:T]/g, '').slice(0, 14)}`).replace(/\.wav$/i, '');
      const pcm = format === 'pcm-f32';
      const meta = {
        name: base,
        fileName: `${base}.wav`,
        format: pcm ? 'pcm-f32' : 'encoded',
        mime: String(mime || (pcm ? 'audio/wav' : 'audio/webm')).slice(0, 120),
        sampleRate: Math.max(0, Math.round(Number(sampleRate) || 0)),
        channels: Math.max(0, Math.round(Number(channels) || 0)),
        frames: 0,
        bytes: 0,
        durationSec: 0,
        startedAt: stamp,
        savedAt: stamp,
      };
      await writeRecordingDraftMeta(meta);
      return meta;
    });
  }

  async function appendRecordingDraft(bytes, { channels, sampleRate, durationSec, mime } = {}) {
    return withRecordingDraftLock(async () => {
      if (!(bytes instanceof Uint8Array) || bytes.length === 0) {
        const error = new Error('录音检查点数据为空');
        error.status = 400;
        error.code = 'EMPTY_RECORDING_CHUNK';
        throw error;
      }
      if (bytes.length > 64 * 1024 * 1024) {
        const error = new Error('单次录音检查点超过 64 MB');
        error.status = 413;
        error.code = 'RECORDING_CHUNK_TOO_LARGE';
        throw error;
      }
      const meta = await readRecordingDraftMeta();
      if (!meta) {
        const error = new Error('没有进行中的录音草稿');
        error.status = 409;
        error.code = 'NO_ACTIVE_RECORDING_DRAFT';
        throw error;
      }
      if (meta.format === 'pcm-f32') {
        const nextChannels = Math.max(0, Math.round(Number(channels) || meta.channels || 0));
        const nextRate = Math.max(0, Math.round(Number(sampleRate) || meta.sampleRate || 0));
        if (!(nextChannels > 0) || !(nextRate > 0)) {
          const error = new Error('PCM 录音检查点缺少声道或采样率');
          error.status = 400;
          error.code = 'INVALID_RECORDING_DRAFT';
          throw error;
        }
        if (meta.channels && meta.channels !== nextChannels) {
          const error = new Error('录音检查点声道数不一致');
          error.status = 400;
          error.code = 'RECORDING_CHANNELS_MISMATCH';
          throw error;
        }
        if (meta.sampleRate && meta.sampleRate !== nextRate) {
          const error = new Error('录音检查点采样率不一致');
          error.status = 400;
          error.code = 'RECORDING_RATE_MISMATCH';
          throw error;
        }
        if (bytes.length % (4 * nextChannels) !== 0) {
          const error = new Error('PCM 录音检查点长度无效');
          error.status = 400;
          error.code = 'INVALID_RECORDING_DRAFT';
          throw error;
        }
        await appendFile(recordingDraftDataPath, bytes);
        meta.channels = nextChannels;
        meta.sampleRate = nextRate;
        meta.frames = Number(meta.frames || 0) + Math.floor(bytes.length / (4 * nextChannels));
        meta.durationSec = meta.frames / nextRate;
      } else {
        await appendFile(recordingDraftDataPath, bytes);
        if (mime) meta.mime = String(mime).slice(0, 120);
        const duration = Number(durationSec);
        if (Number.isFinite(duration) && duration >= 0) meta.durationSec = duration;
      }
      meta.bytes = (await stat(recordingDraftDataPath)).size;
      meta.savedAt = recordingStamp();
      await writeRecordingDraftMeta(meta);
      return meta;
    });
  }

  async function readRecordingDraftBytes() {
    return withRecordingDraftLock(async () => {
      const meta = await readRecordingDraftMeta();
      if (!meta) {
        const error = new Error('没有可恢复的录音草稿');
        error.status = 404;
        error.code = 'NO_RECOVERABLE_RECORDING_DRAFT';
        throw error;
      }
      try {
        return { meta, bytes: await readFile(recordingDraftDataPath) };
      } catch (error) {
        if (error.code === 'ENOENT') {
          const missing = new Error('没有可恢复的录音草稿');
          missing.status = 404;
          missing.code = 'NO_RECOVERABLE_RECORDING_DRAFT';
          throw missing;
        }
        throw error;
      }
    });
  }

  async function clearRecordingDraft() {
    return withRecordingDraftLock(async () => {
      await unlink(recordingDraftMetaPath).catch((error) => { if (error.code !== 'ENOENT') throw error; });
      await unlink(recordingDraftDataPath).catch((error) => { if (error.code !== 'ENOENT') throw error; });
    });
  }

  async function readBody(req, maxBytes = MAX_SAVE_BYTES) {
    const chunks = [];
    let total = 0;
    let tooLarge = false;
    for await (const chunk of req) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buffer.length;
      if (total > maxBytes) {
        tooLarge = true;
        chunks.length = 0;
      } else if (!tooLarge) {
        chunks.push(buffer);
      }
    }
    if (tooLarge) {
      const error = new Error('文件超过保存上限');
      error.status = 413;
      throw error;
    }
    return Buffer.concat(chunks);
  }

  async function readJson(req, maxBytes = 256 * 1024) {
    const bytes = await readBody(req, maxBytes);
    try {
      return JSON.parse(bytes.toString('utf8') || '{}');
    } catch {
      const error = new Error('JSON 请求体格式无效');
      error.status = 400;
      throw error;
    }
  }

  function json(res, status, payload) {
    res.statusCode = status;
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.setHeader('cache-control', 'no-store');
    res.end(JSON.stringify(payload));
  }

  async function handle(req, res) {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const route = url.pathname.replace(/^\/recording-studio/, '').replace(/\/+$/, '') || '/';
      const method = String(req.method || 'GET').toUpperCase();

      if (method === 'GET' && route === '/api/health') {
        return json(res, 200, {
          ok: true,
          name: 'recording-studio',
          version,
          outputDir: resolvedDir,
          libraryDir: resolvedLibraryDir,
          apiRevision: 2,
          capabilities: ['library-v1', 'recording-draft-v1'],
          maxSaveBytes: MAX_SAVE_BYTES,
        });
      }

      if (method === 'GET' && route === '/api/recordings') {
        return json(res, 200, { ok: true, files: await listFiles(), outputDir: resolvedDir });
      }

      /* ----------------------- recording checkpoints (crash-safe) ----------------------- */
      if (method === 'POST' && route === '/api/recording-draft/start') {
        const meta = await startRecordingDraft({
          name: url.searchParams.get('name'),
          format: url.searchParams.get('format'),
          mime: url.searchParams.get('mime'),
          sampleRate: url.searchParams.get('sampleRate'),
          channels: url.searchParams.get('channels'),
        });
        return json(res, 200, { ok: true, draft: meta });
      }

      if (method === 'POST' && route === '/api/recording-draft/chunk') {
        const bytes = await readBody(req, 64 * 1024 * 1024);
        const meta = await appendRecordingDraft(bytes, {
          channels: url.searchParams.get('channels'),
          sampleRate: url.searchParams.get('sampleRate'),
          durationSec: url.searchParams.get('durationSec'),
          mime: url.searchParams.get('mime'),
        });
        return json(res, 200, { ok: true, draft: meta });
      }

      if (method === 'GET' && route === '/api/recording-draft') {
        return json(res, 200, { ok: true, draft: await readRecordingDraftMeta() });
      }

      if (method === 'GET' && route === '/api/recording-draft/file') {
        const { meta, bytes } = await readRecordingDraftBytes();
        res.statusCode = 200;
        res.setHeader('content-type', meta.mime || 'application/octet-stream');
        res.setHeader('content-length', String(bytes.length));
        res.setHeader('cache-control', 'no-store');
        res.end(bytes);
        return;
      }

      if (method === 'DELETE' && route === '/api/recording-draft') {
        await clearRecordingDraft();
        return json(res, 200, { ok: true });
      }

      /* ------------------------------ asset library ------------------------------ */
      if (method === 'GET' && route === '/api/library') {
        const query = Object.fromEntries(url.searchParams.entries());
        const result = await library.list(query);
        return json(res, 200, { ok: true, ...result });
      }

      if (method === 'GET' && route === '/api/library/trash') {
        const query = Object.fromEntries(url.searchParams.entries());
        const result = await library.list({ ...query, deleted: 'only', sort: query.sort || 'deleted' });
        return json(res, 200, { ok: true, ...result });
      }

      if (method === 'DELETE' && route === '/api/library/trash') {
        const result = await library.emptyTrash();
        return json(res, 200, { ok: true, ...result });
      }

      if (method === 'GET' && route === '/api/library/tags') {
        return json(res, 200, { ok: true, tags: await library.tags() });
      }

      if (method === 'GET' && route === '/api/library/stats') {
        return json(res, 200, { ok: true, stats: await library.stats() });
      }

      if (method === 'POST' && route === '/api/library/import') {
        const bytes = await readBody(req, MAX_IMPORT_BYTES);
        const result = await library.importBytes(
          url.searchParams.get('name'),
          url.searchParams.get('mime'),
          bytes,
        );
        return json(res, 200, { ok: true, ...result, libraryDir: resolvedLibraryDir });
      }

      const assetRoute = route.match(/^\/api\/library\/assets\/([^/]+)(?:\/(audio|restore))?$/);
      if (assetRoute) {
        let assetId;
        try { assetId = decodeURIComponent(assetRoute[1]); } catch { assetId = assetRoute[1]; }
        const action = assetRoute[2] || '';
        if (method === 'GET' && action === 'audio') {
          const { asset, bytes } = await library.readAsset(assetId);
          const total = bytes.length;
          const etag = `"${asset.hash}"`;
          res.setHeader('content-type', asset.mime || 'application/octet-stream');
          res.setHeader('accept-ranges', 'bytes');
          res.setHeader('etag', etag);
          res.setHeader('cache-control', 'private, max-age=0, must-revalidate');
          const rangeHeader = req.headers && typeof req.headers.range === 'string' ? req.headers.range : '';
          const range = rangeHeader.match(/^bytes=(\d*)-(\d*)$/);
          if (range && (range[1] !== '' || range[2] !== '')) {
            let start;
            let end;
            if (range[1] === '') {
              const suffix = Number(range[2]);
              if (!Number.isFinite(suffix) || suffix <= 0) {
                res.statusCode = 416;
                res.setHeader('content-range', `bytes */${total}`);
                res.end();
                return;
              }
              start = Math.max(0, total - suffix);
              end = total - 1;
            } else {
              start = Number(range[1]);
              end = range[2] === '' ? total - 1 : Math.min(total - 1, Number(range[2]));
            }
            if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= total || end < start) {
              res.statusCode = 416;
              res.setHeader('content-range', `bytes */${total}`);
              res.end();
              return;
            }
            const slice = bytes.subarray(start, end + 1);
            res.statusCode = 206;
            res.setHeader('content-range', `bytes ${start}-${end}/${total}`);
            res.setHeader('content-length', String(slice.length));
            res.end(slice);
            return;
          }
          res.statusCode = 200;
          res.setHeader('content-length', String(total));
          res.end(bytes);
          return;
        }
        if (method === 'GET' && action === '') {
          return json(res, 200, { ok: true, asset: await library.getAsset(assetId) });
        }
        if (method === 'PATCH' && action === '') {
          const patch = await readJson(req);
          return json(res, 200, { ok: true, asset: await library.updateAsset(assetId, patch) });
        }
        if (method === 'POST' && action === 'restore') {
          return json(res, 200, { ok: true, asset: await library.restoreAsset(assetId) });
        }
        if (method === 'DELETE' && action === '') {
          if (url.searchParams.get('permanent') === '1') {
            return json(res, 200, { ok: true, ...(await library.deleteAssetPermanently(assetId)) });
          }
          return json(res, 200, { ok: true, asset: await library.trashAsset(assetId) });
        }
        return json(res, 405, { ok: false, error: '素材接口方法不支持', code: 'METHOD_NOT_ALLOWED' });
      }

      if (method === 'GET' && route === '/api/file') {
        const { name, bytes } = await readNamed(url.searchParams.get('name'));
        res.statusCode = 200;
        res.setHeader('content-type', 'audio/wav');
        res.setHeader('content-length', String(bytes.length));
        res.setHeader('cache-control', 'no-store');
        res.end(bytes);
        return;
      }

      if (method === 'POST' && route === '/api/save') {
        const bytes = await readBody(req);
        const saved = await saveBytes(url.searchParams.get('name'), bytes);
        return json(res, 200, {
          ok: true,
          name: saved.name,
          path: saved.path,
          bytes: saved.bytes,
          outputDir: resolvedDir,
          url: `/recording-studio/api/file?name=${encodeURIComponent(saved.name)}`,
        });
      }

      if (method === 'POST' && route === '/api/draft') {
        const bytes = await readBody(req);
        const meta = await saveDraft(url.searchParams.get('name'), bytes, url.searchParams.get('duration'));
        return json(res, 200, { ok: true, draft: meta });
      }

      if (method === 'GET' && route === '/api/draft') {
        return json(res, 200, { ok: true, draft: await readDraftMeta() });
      }

      if (method === 'GET' && route === '/api/draft/file') {
        const bytes = await readDraftBytes();
        res.statusCode = 200;
        res.setHeader('content-type', 'audio/wav');
        res.setHeader('content-length', String(bytes.length));
        res.setHeader('cache-control', 'no-store');
        res.end(bytes);
        return;
      }

      if (method === 'DELETE' && route === '/api/draft') {
        await clearDraft();
        return json(res, 200, { ok: true });
      }

      return json(res, 404, { ok: false, error: '接口不存在' });
    } catch (error) {
      if (res.headersSent) {
        res.end();
        return;
      }
      const payload = { ok: false, error: String(error.message || error) };
      if (error.code) payload.code = error.code;
      if (error.usage != null) payload.usage = error.usage;
      if (error.maxBytes != null) payload.maxBytes = error.maxBytes;
      return json(res, error.status || 500, payload);
    }
  }

  return {
    handle, listFiles, saveBytes, readNamed, safeName, outputDir: resolvedDir,
    library, libraryDir: resolvedLibraryDir,
    saveDraft, readDraftMeta, readDraftBytes, clearDraft,
  };
}
