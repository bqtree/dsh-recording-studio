/**
 * Immutable multi-track project model (schema v2). Pure functions: no DOM,
 * no filesystem. Clips may overlap on the same track; mixdown sums them.
 */
import { LIBRARY_ROLES } from './library-model.js';

export const PROJECT_SCHEMA = 2;
export const TRACK_ROLES = Object.freeze(['voice', 'ambience', 'music', 'sfx', 'reference']);

function uid(prefix) {
  const random = globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function'
    ? globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 12)
    : Math.random().toString(36).slice(2, 14);
  return `${prefix}_${random}`;
}

function finite(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}
function clamp(value, min, max) { return Math.min(max, Math.max(min, value)); }
function time(value) { return Math.max(0, finite(value, 0)); }
function sanitizeTrackName(value, fallback = '未命名轨道') {
  const name = String(value ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 80);
  return name || fallback;
}
function sanitizeClipName(value, fallback = '片段') {
  const name = String(value ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 120);
  return name || fallback;
}
function validRole(role) { return LIBRARY_ROLES.includes(role) ? role : null; }
function validChannel(channel) {
  if (channel === 'source' || channel == null || channel === '') return 'source';
  const number = Number(channel);
  return Number.isInteger(number) && number >= 0 && number < 32 ? number : 'source';
}

export function createProject({ name = '未命名工程', sampleRate = 48000 } = {}) {
  const now = new Date().toISOString();
  return {
    schema: PROJECT_SCHEMA,
    id: uid('prj'),
    name: String(name || '未命名工程').slice(0, 120),
    sampleRate: Math.max(1, Math.round(finite(sampleRate, 48000))),
    tracks: [],
    clips: [],
    activeTrackId: null,
    selection: null,
    markers: [],
    createdAt: now,
    updatedAt: now,
  };
}

export function createTrack({
  name = '新轨道', role = null, gainDb = 0, pan = 0, mute = false, solo = false, armed = false, exportEnabled = true,
} = {}) {
  return {
    id: uid('trk'),
    name: sanitizeTrackName(name),
    role: validRole(role),
    gainDb: clamp(finite(gainDb, 0), -60, 12),
    pan: clamp(finite(pan, 0), -1, 1),
    mute: !!mute,
    solo: !!solo,
    armed: !!armed,
    exportEnabled: exportEnabled !== false,
    effects: { presetId: 'asmr', enabled: false },
    lanes: { waveform: true, loudness: false },
  };
}

export function createClip({
  assetId, startSec = 0, inSec = 0, durationSec, channel = 'source', name = '', gainDb = 0, fadeInSec = 0, fadeOutSec = 0,
} = {}) {
  const safeDuration = time(durationSec);
  return {
    id: uid('clip'),
    assetId: String(assetId || ''),
    name: sanitizeClipName(name),
    startSec: time(startSec),
    inSec: time(inSec),
    durationSec: safeDuration > 0 ? safeDuration : 0.01,
    channel: validChannel(channel),
    gainDb: clamp(finite(gainDb, 0), -60, 12),
    fadeInSec: Math.max(0, finite(fadeInSec, 0)),
    fadeOutSec: Math.max(0, finite(fadeOutSec, 0)),
  };
}

function touch(project, next) {
  return { ...project, ...next, updatedAt: new Date().toISOString() };
}

export function findTrack(project, trackId) {
  return project && Array.isArray(project.tracks) ? project.tracks.find((track) => track.id === trackId) || null : null;
}

export function findClip(project, clipId) {
  return project && Array.isArray(project.clips) ? project.clips.find((clip) => clip.id === clipId) || null : null;
}

export function addTrack(project, track, { index } = {}) {
  if (!track || !track.id) throw new Error('A track with an id is required');
  if (project.tracks.some((item) => item.id === track.id)) throw new Error('Track id already exists');
  const tracks = [...project.tracks];
  const at = Number.isInteger(index) ? clamp(index, 0, tracks.length) : tracks.length;
  tracks.splice(at, 0, track);
  return touch(project, { tracks, activeTrackId: project.activeTrackId || track.id });
}

export function removeTrack(project, trackId) {
  const tracks = project.tracks.filter((track) => track.id !== trackId);
  if (tracks.length === project.tracks.length) return project;
  const clips = project.clips.filter((clip) => clip.trackId !== trackId);
  const activeTrackId = project.activeTrackId === trackId ? (tracks[0] ? tracks[0].id : null) : project.activeTrackId;
  return touch(project, { tracks, clips, activeTrackId });
}

export function updateTrack(project, trackId, patch = {}) {
  const allowed = new Set(['name', 'role', 'gainDb', 'pan', 'mute', 'solo', 'armed', 'exportEnabled', 'effects', 'lanes']);
  for (const key of Object.keys(patch)) {
    if (!allowed.has(key)) throw new Error(`Track field is not editable: ${key}`);
  }
  const armValue = 'armed' in patch ? !!patch.armed : null;
  const tracks = project.tracks.map((track) => {
    if (track.id !== trackId) {
      return armValue === true && track.armed ? { ...track, armed: false } : track;
    }
    const next = { ...track };
    if ('name' in patch) next.name = sanitizeTrackName(patch.name, track.name);
    if ('role' in patch) next.role = validRole(patch.role);
    if ('gainDb' in patch) next.gainDb = clamp(finite(patch.gainDb, track.gainDb), -60, 12);
    if ('pan' in patch) next.pan = clamp(finite(patch.pan, track.pan), -1, 1);
    if ('mute' in patch) next.mute = !!patch.mute;
    if ('solo' in patch) next.solo = !!patch.solo;
    if ('armed' in patch) next.armed = armValue === true;
    if ('exportEnabled' in patch) next.exportEnabled = !!patch.exportEnabled;
    if ('effects' in patch && patch.effects && typeof patch.effects === 'object') {
      next.effects = { ...next.effects, ...patch.effects };
    }
    if ('lanes' in patch && patch.lanes && typeof patch.lanes === 'object') {
      next.lanes = { ...next.lanes, ...patch.lanes };
    }
    return next;
  });
  return touch(project, { tracks });
}

export function moveTrack(project, trackId, toIndex) {
  const from = project.tracks.findIndex((track) => track.id === trackId);
  if (from < 0) return project;
  const tracks = [...project.tracks];
  const [track] = tracks.splice(from, 1);
  const at = clamp(Math.trunc(finite(toIndex, from)), 0, tracks.length);
  tracks.splice(at, 0, track);
  return touch(project, { tracks });
}

export function setActiveTrack(project, trackId) {
  return project.activeTrackId === trackId ? project : touch(project, { activeTrackId: trackId });
}

export function addClip(project, clip, { trackId } = {}) {
  if (!clip || !clip.id) throw new Error('A clip with an id is required');
  const targetTrackId = trackId || clip.trackId;
  if (!findTrack(project, targetTrackId)) throw new Error('Clip target track does not exist');
  if (project.clips.some((item) => item.id === clip.id)) throw new Error('Clip id already exists');
  const nextClip = { ...clip, trackId: targetTrackId, startSec: time(clip.startSec), durationSec: Math.max(0.01, time(clip.durationSec)), inSec: time(clip.inSec) };
  return touch(project, { clips: [...project.clips, nextClip] });
}

export function updateClip(project, clipId, patch = {}) {
  const allowed = new Set(['trackId', 'startSec', 'inSec', 'durationSec', 'channel', 'gainDb', 'fadeInSec', 'fadeOutSec', 'name']);
  for (const key of Object.keys(patch)) {
    if (!allowed.has(key)) throw new Error(`Clip field is not editable: ${key}`);
  }
  if ('trackId' in patch && !findTrack(project, patch.trackId)) throw new Error('Clip target track does not exist');
  const clips = project.clips.map((clip) => {
    if (clip.id !== clipId) return clip;
    const next = { ...clip };
    if ('trackId' in patch) next.trackId = patch.trackId;
    if ('startSec' in patch) next.startSec = time(patch.startSec);
    if ('inSec' in patch) next.inSec = time(patch.inSec);
    if ('durationSec' in patch) next.durationSec = Math.max(0.01, time(patch.durationSec));
    if ('channel' in patch) next.channel = validChannel(patch.channel);
    if ('gainDb' in patch) next.gainDb = clamp(finite(patch.gainDb, clip.gainDb), -60, 12);
    if ('fadeInSec' in patch) next.fadeInSec = Math.max(0, finite(patch.fadeInSec, clip.fadeInSec));
    if ('fadeOutSec' in patch) next.fadeOutSec = Math.max(0, finite(patch.fadeOutSec, clip.fadeOutSec));
    if ('name' in patch) next.name = sanitizeClipName(patch.name, clip.name);
    return next;
  });
  return touch(project, { clips });
}

export function removeClip(project, clipId) {
  const clips = project.clips.filter((clip) => clip.id !== clipId);
  return clips.length === project.clips.length ? project : touch(project, { clips });
}

/** Split a clip at an absolute timeline time; returns the project unchanged outside the clip. */
export function splitClip(project, clipId, atSec, { rightId } = {}) {
  const clip = findClip(project, clipId);
  if (!clip) return project;
  const t = finite(atSec, -1);
  const start = clip.startSec;
  const end = clip.startSec + clip.durationSec;
  if (!(t > start + 0.001) || !(t < end - 0.001)) return project;
  const leftDuration = t - start;
  const rightDuration = end - t;
  const left = { ...clip, durationSec: leftDuration };
  const right = {
    ...clip,
    id: rightId || uid('clip'),
    startSec: t,
    inSec: clip.inSec + leftDuration,
    durationSec: rightDuration,
    name: `${clip.name} (2)`,
  };
  if (project.clips.some((item) => item.id === right.id)) throw new Error('Clip id already exists');
  return touch(project, { clips: project.clips.flatMap((item) => (item.id === clipId ? [left, right] : [item])) });
}

export function projectDurationSec(project) {
  if (!project || !Array.isArray(project.clips)) return 0;
  let max = 0;
  for (const clip of project.clips) {
    const end = (Number(clip.startSec) || 0) + (Number(clip.durationSec) || 0);
    if (end > max) max = end;
  }
  return max;
}

/** Which tracks are audible: mute wins over solo; any solo restricts to solo tracks. */
export function effectiveAudible(project, { forExport = false } = {}) {
  const tracks = Array.isArray(project?.tracks) ? project.tracks : [];
  const anySolo = tracks.some((track) => track.solo);
  return tracks.filter((track) => {
    if (track.mute) return false;
    if (anySolo && !track.solo) return false;
    if (forExport && track.exportEnabled === false) return false;
    return true;
  });
}

/** Build a minimal project from a single PCM/edit session when migrating from v1. */
export function createSingleTrackProject({ name = '未命名工程', assetId, durationSec, sampleRate = 48000 } = {}) {
  let project = createProject({ name, sampleRate });
  const track = createTrack({ name: '主录', role: 'voice' });
  project = addTrack(project, track);
  if (assetId) {
    project = addClip(project, createClip({ assetId, startSec: 0, inSec: 0, durationSec, name }), { trackId: track.id });
  }
  return project;
}
