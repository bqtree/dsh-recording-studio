/**
 * Browser-side client for the local asset library. Uploads raw bytes to the
 * Host, then decodes/analyzes in the renderer (duration, sample rate, peak,
 * LUFS, waveform thumbnail summary) and PATCHes the result back.
 */
import { pcmDuration, pcmFromAudioBuffer, pcmPeakDb } from '../shared/pcm.js';
import { measureLufs } from '../shared/loudness.js';
import { summarizePeaks } from '../shared/peaks.js';
import { readWavInfo } from '../shared/wav.js';
import { inferExtension } from '../shared/library-model.js';

const API_BASE = '/recording-studio/api';
let decodeContext = null;

async function parseJson(res) {
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  if (!res.ok || !data || data.ok === false) {
    const message = (data && data.error) || `HTTP ${res.status}`;
    const error = new Error(message);
    error.status = res.status;
    error.code = data && data.code;
    error.usage = data && data.usage;
    throw error;
  }
  return data;
}

function decodeContextInstance() {
  if (decodeContext) return decodeContext;
  const Ctor = globalThis.AudioContext || globalThis.webkitAudioContext;
  if (!Ctor) {
    const error = new Error('Audio decoding is not available');
    error.code = 'AUDIO_DECODE_UNSUPPORTED';
    throw error;
  }
  decodeContext = new Ctor({ latencyHint: 'playback' });
  return decodeContext;
}

export async function decodeAudioBytes(bytes) {
  return pcmFromAudioBuffer(await decodeAudioBuffer(bytes));
}

/** Decode bytes to an AudioBuffer using the shared library AudioContext. */
export async function decodeAudioBuffer(bytes) {
  const ctx = decodeContextInstance();
  try { if (ctx.state === 'suspended') await ctx.resume(); } catch { /* decode may still work */ }
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const copy = view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength);
  return ctx.decodeAudioData(copy);
}

export function getSharedAudioContext() {
  return decodeContextInstance();
}

/** Decode a file and build the analysis PATCH accepted by /library/assets/:id. */
export async function analyzeAudioBytes(bytes, fileName = 'audio') {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let wavInfo = null;
  if (inferExtension(fileName) === 'wav' || (view.length >= 12 && String.fromCharCode(...view.subarray(0, 4)) === 'RIFF')) {
    try { wavInfo = readWavInfo(view); } catch { wavInfo = null; }
  }
  const pcm = await decodeAudioBytes(view);
  const lufs = measureLufs(pcm);
  const patch = {
    durationSec: Math.round((wavInfo?.durationSec || pcmDuration(pcm)) * 1e6) / 1e6,
    sampleRate: wavInfo?.sampleRate || pcm.sampleRate,
    channels: wavInfo?.channels || pcm.channels.length,
    bitDepth: wavInfo?.bitsPerSample ?? null,
    format: inferExtension(fileName) || 'audio',
    analysis: {
      peakDb: Math.round(pcmPeakDb(pcm) * 100) / 100,
      lufs: Number.isFinite(lufs) ? Math.round(lufs * 100) / 100 : null,
      thumbPeaks: summarizePeaks(pcm, 256),
    },
  };
  return { patch, pcm };
}

/** Fetch all active (or trashed) assets by walking cursor pages. */
export async function fetchAllAssets({ deleted = false, maxPages = 25 } = {}) {
  const items = [];
  let cursor = null;
  for (let page = 0; page < maxPages; page++) {
    const params = new URLSearchParams({ limit: '200', sort: deleted ? 'deleted' : 'recent' });
    if (cursor) params.set('cursor', cursor);
    const res = await fetch(`${API_BASE}/library${deleted ? '/trash' : ''}?${params.toString()}`, { cache: 'no-store' });
    const data = await parseJson(res);
    for (const item of data.items || []) items.push(item);
    cursor = data.nextCursor;
    if (!cursor) return { items, total: Number(data.total) || items.length };
  }
  return { items, total: items.length };
}

export async function fetchLibraryStats() {
  const res = await fetch(`${API_BASE}/library/stats`, { cache: 'no-store' });
  return (await parseJson(res)).stats;
}

export async function uploadLibraryFile(file, { onStage = () => {} } = {}) {
  if (!file) {
    const error = new Error('No file was selected');
    error.code = 'NO_FILE_SELECTED';
    throw error;
  }
  onStage('upload');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const params = new URLSearchParams({ name: file.name || 'audio', mime: file.type || '' });
  const res = await fetch(`${API_BASE}/library/import?${params.toString()}`, {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream' },
    body: bytes,
  });
  let data;
  try { data = await parseJson(res); } catch (error) {
    error.bytes = bytes;
    throw error;
  }
  let asset = data.asset;
  const needsAnalysis = !(asset.durationSec >= 0 && Array.isArray(asset.analysis?.thumbPeaks) && asset.analysis.thumbPeaks.length);
  if (needsAnalysis) {
    onStage('analyze');
    let analyzed;
    try {
      analyzed = await analyzeAudioBytes(bytes, file.name || asset.originalName || asset.name);
    } catch (error) {
      error.asset = asset;
      error.stage = 'analyze';
      throw error;
    }
    onStage('patch');
    asset = await patchAsset(asset.id, analyzed.patch);
  }
  onStage('done');
  return { asset, duplicate: !!data.duplicate };
}

export async function patchAsset(id, patch) {
  const res = await fetch(`${API_BASE}/library/assets/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(patch),
  });
  return (await parseJson(res)).asset;
}

export async function trashLibraryAsset(id) {
  const res = await fetch(`${API_BASE}/library/assets/${encodeURIComponent(id)}`, { method: 'DELETE' });
  return (await parseJson(res)).asset;
}

export async function restoreLibraryAsset(id) {
  const res = await fetch(`${API_BASE}/library/assets/${encodeURIComponent(id)}/restore`, { method: 'POST' });
  return (await parseJson(res)).asset;
}

export async function deleteLibraryAssetPermanently(id) {
  const res = await fetch(`${API_BASE}/library/assets/${encodeURIComponent(id)}?permanent=1`, { method: 'DELETE' });
  return parseJson(res);
}

export async function emptyLibraryTrash() {
  const res = await fetch(`${API_BASE}/library/trash`, { method: 'DELETE' });
  return parseJson(res);
}

export async function fetchAssetBytes(id) {
  const res = await fetch(`${API_BASE}/library/assets/${encodeURIComponent(id)}/audio`, { cache: 'no-store' });
  if (!res.ok) {
    let data = null;
    try { data = await res.json(); } catch { data = null; }
    const error = new Error((data && data.error) || `HTTP ${res.status}`);
    error.status = res.status;
    error.code = data && data.code;
    throw error;
  }
  return new Uint8Array(await res.arrayBuffer());
}
