/**
 * Pure asset-library metadata helpers shared by the Host store, the browser
 * library workspace and Node tests. Nothing here touches the filesystem.
 */
import { MAX_IMPORT_BYTES } from './limits.js';

export const LIBRARY_INDEX_VERSION = 1;
export const LIBRARY_ROLES = Object.freeze(['voice', 'ambience', 'music', 'sfx', 'reference']);
export const LIBRARY_EXTENSIONS = Object.freeze(['wav', 'mp3', 'm4a', 'aac', 'ogg', 'flac', 'webm', 'opus']);
export const LIBRARY_EXT_MIME = Object.freeze({
  wav: 'audio/wav',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  flac: 'audio/flac',
  webm: 'audio/webm',
  opus: 'audio/opus',
});
export const MAX_TAGS = 24;
export const MAX_TAG_LENGTH = 32;
export const MAX_NOTES_LENGTH = 2000;
export const MAX_ASSET_NAME_LENGTH = 120;

function invalid(message, code = 'INVALID_PATCH') {
  const error = new Error(message);
  error.status = 400;
  error.code = code;
  return error;
}

export function isAllowedExtension(ext) {
  return LIBRARY_EXTENSIONS.includes(String(ext || '').toLowerCase());
}

export function inferExtension(fileName, mime = '') {
  const match = String(fileName || '').trim().match(/\.([a-zA-Z0-9]+)$/);
  let ext = match ? match[1].toLowerCase() : '';
  if (ext === 'oga') ext = 'ogg';
  if (!isAllowedExtension(ext)) {
    const sub = String(mime || '').toLowerCase().split(';')[0].split('/').pop().replace(/^x-/, '').trim();
    const mapped = sub === 'mpeg' || sub === 'mp3' ? 'mp3'
      : sub === 'mp4' || sub === 'm4a' ? 'm4a'
        : sub === 'x-m4a' ? 'm4a'
          : sub === 'ogg' || sub === 'vorbis' ? 'ogg'
            : sub;
    ext = isAllowedExtension(mapped) ? mapped : '';
  }
  return ext || null;
}

export function sanitizeFileName(input, fallback = 'audio') {
  let raw = String(input ?? '').normalize('NFC').trim();
  try { raw = decodeURIComponent(raw); } catch { /* keep raw text */ }
  raw = raw.split(/[\\/]/).pop() || '';
  raw = raw.replace(/[\u0000-\u001f:*?"<>|]+/g, '_').replace(/^\.+/, '').replace(/[. ]+$/g, '').trim();
  if (!raw) raw = fallback;
  if (raw.length > 160) {
    const dot = raw.lastIndexOf('.');
    const ext = dot > 0 ? raw.slice(dot) : '';
    raw = raw.slice(0, Math.max(1, 160 - ext.length)) + ext;
  }
  return raw;
}

export function stripExtension(name) {
  return String(name || '').replace(/\.[a-zA-Z0-9]{1,8}$/, '');
}

export function sanitizeDisplayName(input, fallback = '未命名素材') {
  let value = String(input ?? '').normalize('NFC').split(/[\\/]/).pop() || '';
  value = stripExtension(value)
    .replace(/[\u0000-\u001f:*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^\.+/, '')
    .replace(/[. ]+$/g, '')
    .trim();
  if (!value) value = fallback;
  if (value.length > MAX_ASSET_NAME_LENGTH) value = value.slice(0, MAX_ASSET_NAME_LENGTH).trim();
  return value || fallback;
}

export function displayNameFromFile(fileName) {
  return sanitizeDisplayName(stripExtension(sanitizeFileName(fileName)));
}

export function uniqueDisplayName(desired, existingNames) {
  const base = sanitizeDisplayName(desired);
  const used = new Set((existingNames || []).map((name) => String(name).toLowerCase()));
  if (!used.has(base.toLowerCase())) return base;
  for (let index = 2; index < 100000; index++) {
    const suffix = ` (${index})`;
    const candidate = `${base.slice(0, MAX_ASSET_NAME_LENGTH - suffix.length).trim()}${suffix}`;
    if (!used.has(candidate.toLowerCase())) return candidate;
  }
  return `${base.slice(0, 100)}-${Date.now().toString(36)}`;
}

export function sanitizeTags(input) {
  const raw = Array.isArray(input) ? input : String(input ?? '').split(/[,，\n]/);
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    let tag = String(item ?? '').normalize('NFC').replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!tag) continue;
    if (tag.length > MAX_TAG_LENGTH) tag = tag.slice(0, MAX_TAG_LENGTH).trim();
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
    if (out.length >= MAX_TAGS) break;
  }
  return out;
}

export function sanitizeNotes(input) {
  return String(input ?? '').replace(/\r\n/g, '\n').slice(0, MAX_NOTES_LENGTH);
}

function asFiniteOrNull(value, { min = -Infinity, max = Infinity } = {}) {
  if (value === null || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= min && number <= max ? number : null;
}

function validateFiniteOrNull(value, field, { min = -Infinity, max = Infinity } = {}) {
  if (value === null || value === '') return null;
  const number = Number(value);
  if (!Number.isFinite(number) || number < min || number > max) throw invalid(`${field} 数值无效`);
  return number;
}

export function sanitizeAnalysis(input, base = {}) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const next = { ...(base && typeof base === 'object' ? base : {}) };
  if ('peakDb' in source) next.peakDb = validateFiniteOrNull(source.peakDb, 'peakDb', { min: -300, max: 100 });
  if ('lufs' in source) next.lufs = validateFiniteOrNull(source.lufs, 'lufs', { min: -100, max: 100 });
  if ('thumbPeaks' in source) {
    if (source.thumbPeaks === null) next.thumbPeaks = null;
    else if (!Array.isArray(source.thumbPeaks)) throw invalid('thumbPeaks 必须是数组');
    else next.thumbPeaks = source.thumbPeaks.slice(0, 512).map((value) => {
      const number = Number(value);
      return Number.isFinite(number) ? Math.round(Math.max(0, Math.min(1, number)) * 10000) / 10000 : 0;
    });
  }
  return next;
}

export function createAssetRecord({
  id, hash, originalName, ext, mime, sizeBytes, source = 'import', role = null,
  createdAt = new Date().toISOString(),
}) {
  const safeOriginal = sanitizeFileName(originalName, `audio.${ext}`);
  return {
    id,
    hash,
    originalName: safeOriginal,
    name: displayNameFromFile(safeOriginal),
    ext,
    mime: mime || LIBRARY_EXT_MIME[ext] || 'application/octet-stream',
    sizeBytes,
    source: ['import', 'record', 'library'].includes(source) ? source : 'import',
    durationSec: null,
    sampleRate: null,
    channels: null,
    bitDepth: null,
    format: ext,
    role: LIBRARY_ROLES.includes(role) ? role : null,
    tags: [],
    favorite: false,
    color: null,
    notes: '',
    analysis: {},
    createdAt,
    updatedAt: createdAt,
    deletedAt: null,
  };
}

const PATCH_FIELDS = new Set([
  'name', 'role', 'tags', 'favorite', 'notes', 'color',
  'durationSec', 'sampleRate', 'channels', 'bitDepth', 'format', 'analysis',
]);

/** Validate and apply a user/analysis PATCH. Unknown fields are rejected. */
export function applyAssetPatch(asset, patch, updatedAt = new Date().toISOString()) {
  if (!asset || typeof asset !== 'object') throw invalid('素材不存在', 'ASSET_NOT_FOUND');
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw invalid('补丁格式无效');
  for (const key of Object.keys(patch)) {
    if (!PATCH_FIELDS.has(key)) throw invalid(`不允许修改字段：${key}`);
  }
  const next = {
    ...asset,
    tags: [...(asset.tags || [])],
    analysis: { ...(asset.analysis || {}) },
    updatedAt,
  };
  if ('name' in patch) {
    if (typeof patch.name !== 'string' || !patch.name.trim()) throw invalid('素材名称不能为空');
    next.name = sanitizeDisplayName(patch.name);
  }
  if ('role' in patch) {
    if (patch.role === null || patch.role === '') next.role = null;
    else if (LIBRARY_ROLES.includes(patch.role)) next.role = patch.role;
    else throw invalid('未知的素材角色');
  }
  if ('tags' in patch) {
    if (!Array.isArray(patch.tags)) throw invalid('标签必须是数组');
    next.tags = sanitizeTags(patch.tags);
  }
  if ('favorite' in patch) {
    if (typeof patch.favorite !== 'boolean') throw invalid('favorite 必须是布尔值');
    next.favorite = patch.favorite;
  }
  if ('notes' in patch) {
    if (typeof patch.notes !== 'string') throw invalid('备注必须是文本');
    next.notes = sanitizeNotes(patch.notes);
  }
  if ('color' in patch) {
    if (patch.color === null || patch.color === '') next.color = null;
    else if (typeof patch.color === 'string' && patch.color.length <= 32) next.color = patch.color;
    else throw invalid('颜色标识无效');
  }
  if ('durationSec' in patch) next.durationSec = validateFiniteOrNull(patch.durationSec, 'durationSec', { min: 0, max: 24 * 3600 });
  if ('sampleRate' in patch) {
    const value = validateFiniteOrNull(patch.sampleRate, 'sampleRate', { min: 1, max: 384000 });
    next.sampleRate = value === null ? null : Math.round(value);
  }
  if ('channels' in patch) {
    const value = validateFiniteOrNull(patch.channels, 'channels', { min: 1, max: 32 });
    next.channels = value === null ? null : Math.round(value);
  }
  if ('bitDepth' in patch) {
    const value = validateFiniteOrNull(patch.bitDepth, 'bitDepth', { min: 1, max: 64 });
    next.bitDepth = value === null ? null : Math.round(value);
  }
  if ('format' in patch) {
    if (patch.format === null || patch.format === '') next.format = null;
    else if (typeof patch.format === 'string' && patch.format.length <= 24) next.format = patch.format.toLowerCase();
    else throw invalid('格式标识无效');
  }
  if ('analysis' in patch) {
    if (!patch.analysis || typeof patch.analysis !== 'object' || Array.isArray(patch.analysis)) throw invalid('analysis 必须是对象');
    const allowed = new Set(['peakDb', 'lufs', 'thumbPeaks']);
    for (const key of Object.keys(patch.analysis)) {
      if (!allowed.has(key)) throw invalid(`analysis 字段无效：${key}`);
    }
    next.analysis = sanitizeAnalysis(patch.analysis, next.analysis);
  }
  return next;
}

/**
 * Filter/sort/paginate asset records. `usageCounts` is an optional
 * assetId -> number map supplied by the Host or derived by the client.
 */
export function filterAndSortAssets(assets, query = {}) {
  const source = Array.isArray(assets) ? assets : [];
  const q = String(query.q ?? '').normalize('NFC').trim().toLowerCase();
  const role = query.role ? String(query.role) : '';
  const tag = String(query.tag ?? '').trim().toLowerCase();
  const favoriteOnly = query.favorite === true || query.favorite === 'true' || query.favorite === '1';
  const usedOnly = query.used === true || query.used === 'true' || query.used === '1';
  const deletedMode = query.deleted === 'only' || query.deleted === 'include'
    ? query.deleted
    : (query.includeDeleted === true || query.includeDeleted === 'true' ? 'include' : 'exclude');
  const usageCounts = query.usageCounts || {};
  const usageOf = (asset) => {
    const value = Number(usageCounts[asset.id]);
    return Number.isFinite(value) && value > 0 ? value : 0;
  };
  let items = source.filter((asset) => {
    if (!asset || typeof asset !== 'object') return false;
    if (deletedMode === 'exclude' && asset.deletedAt) return false;
    if (deletedMode === 'only' && !asset.deletedAt) return false;
    if (role && asset.role !== role) return false;
    if (tag && !(asset.tags || []).some((item) => String(item).toLowerCase() === tag)) return false;
    if (favoriteOnly && !asset.favorite) return false;
    if (usedOnly && usageOf(asset) <= 0) return false;
    if (q) {
      const haystack = [
        asset.name, asset.originalName, asset.role || '', asset.notes || '',
        ...(asset.tags || []),
      ].join('\n').toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  }).map((asset) => ({ ...asset, usageCount: usageOf(asset) }));
  const sort = String(query.sort || 'recent');
  const order = String(query.order || '').toLowerCase() === 'asc' ? 1 : -1;
  const byName = (a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'zh-CN') * (order === 1 ? 1 : -1);
  if (sort === 'name') {
    items.sort((a, b) => byName(a, b) || a.id.localeCompare(b.id));
  } else if (sort === 'duration') {
    items.sort((a, b) => ((Number(a.durationSec) || -1) - (Number(b.durationSec) || -1)) * order || a.id.localeCompare(b.id));
  } else if (sort === 'size') {
    items.sort((a, b) => ((Number(a.sizeBytes) || 0) - (Number(b.sizeBytes) || 0)) * order || a.id.localeCompare(b.id));
  } else if (sort === 'usage') {
    items.sort((a, b) => (a.usageCount - b.usageCount) * order || a.id.localeCompare(b.id));
  } else if (sort === 'deleted') {
    items.sort((a, b) => String(a.deletedAt || '').localeCompare(String(b.deletedAt || '')) * order);
  } else {
    items.sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')) * order || a.id.localeCompare(b.id));
  }
  const total = items.length;
  const rawCursor = Number(query.cursor);
  const offset = Number.isFinite(rawCursor) && rawCursor > 0 ? Math.floor(rawCursor) : 0;
  const rawLimit = Number(query.limit);
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(200, Math.floor(rawLimit)) : 60;
  const page = items.slice(offset, offset + limit);
  return { items: page, total, nextCursor: offset + limit < total ? String(offset + limit) : null };
}

export function libraryStats(assets) {
  const list = Array.isArray(assets) ? assets : [];
  const stats = {
    totalAssets: 0, activeAssets: 0, trashAssets: 0,
    totalBytes: 0, activeBytes: 0, trashBytes: 0,
    favorites: 0, analyzed: 0,
    byRole: { voice: 0, ambience: 0, music: 0, sfx: 0, reference: 0, none: 0 },
  };
  for (const asset of list) {
    if (!asset || typeof asset !== 'object') continue;
    stats.totalAssets += 1;
    const size = Math.max(0, Number(asset.sizeBytes) || 0);
    stats.totalBytes += size;
    const role = LIBRARY_ROLES.includes(asset.role) ? asset.role : 'none';
    if (asset.deletedAt) {
      stats.trashAssets += 1;
      stats.trashBytes += size;
    } else {
      stats.activeAssets += 1;
      stats.activeBytes += size;
      stats.byRole[role] += 1;
      if (asset.favorite) stats.favorites += 1;
      if (asset.durationSec != null && Array.isArray(asset.analysis?.thumbPeaks)) stats.analyzed += 1;
    }
  }
  return stats;
}

export function tagCounts(assets) {
  const counts = new Map();
  for (const asset of Array.isArray(assets) ? assets : []) {
    if (!asset || asset.deletedAt) continue;
    for (const tag of asset.tags || []) counts.set(tag, (counts.get(tag) || 0) + 1);
  }
  return [...counts.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, 'zh-CN'));
}

export function inferRoleFromName(name) {
  const text = String(name || '').toLowerCase();
  if (/ref|参考|原版|demo|original/.test(text)) return 'reference';
  if (/voice|vocal|人声|近耳|耳语|whisper|旁白|narration|口播/.test(text)) return 'voice';
  if (/ambien|环境|rain|雨|风|wind|room|roomtone|森林|forest|海浪|wave|壁炉|fire/.test(text)) return 'ambience';
  if (/music|音乐|bgm|配乐|钢琴|piano|吉他|guitar|弦乐/.test(text)) return 'music';
  if (/sfx|音效|effect|hit|click|敲|触发|trigger|脚步|footstep/.test(text)) return 'sfx';
  return null;
}

export { MAX_IMPORT_BYTES };
