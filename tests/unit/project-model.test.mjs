import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addClip,
  addTrack,
  createClip,
  createProject,
  createSingleTrackProject,
  createTrack,
  effectiveAudible,
  findClip,
  findTrack,
  moveTrack,
  PROJECT_SCHEMA,
  projectDurationSec,
  removeClip,
  removeTrack,
  setActiveTrack,
  splitClip,
  updateClip,
  updateTrack,
} from '../../src/shared/project-model.js';

test('createProject/createTrack/createClip build valid v2 defaults and clamp fields', () => {
  const project = createProject({ name: ' 静室 ', sampleRate: 44100 });
  assert.equal(project.schema, PROJECT_SCHEMA);
  assert.equal(project.name, ' 静室 ');
  assert.equal(project.sampleRate, 44100);
  assert.deepEqual(project.tracks, []);
  assert.deepEqual(project.clips, []);
  assert.equal(project.activeTrackId, null);
  assert.match(project.id, /^prj_/);
  const track = createTrack({ name: '  人声  ', role: 'voice', gainDb: 99, pan: -5 });
  assert.match(track.id, /^trk_/);
  assert.equal(track.name, '人声');
  assert.equal(track.role, 'voice');
  assert.equal(track.gainDb, 12);
  assert.equal(track.pan, -1);
  assert.equal(track.mute, false);
  assert.equal(track.separate, undefined);
  assert.equal(track.exportEnabled, true);
  assert.equal(createTrack({ name: '', role: 'drums' }).role, null);
  assert.equal(createTrack({ name: '' }).name, '未命名轨道');
  assert.equal(createTrack({ exportEnabled: false }).exportEnabled, false);
  const clip = createClip({ assetId: 'ast_a', startSec: -2, inSec: -1, durationSec: 0, channel: '7', name: '  片段 ' });
  assert.match(clip.id, /^clip_/);
  assert.equal(clip.startSec, 0);
  assert.equal(clip.inSec, 0);
  assert.equal(clip.durationSec, 0.01);
  assert.equal(clip.channel, 7);
  assert.equal(clip.name, '片段');
  assert.equal(createClip({ assetId: 'a', durationSec: 2, channel: 'bad' }).channel, 'source');
});

test('addTrack, removeTrack, moveTrack, setActiveTrack and removeTrack cleanup are immutable', () => {
  const base = createProject();
  const a = createTrack({ name: 'A' });
  const b = createTrack({ name: 'B' });
  const c = createTrack({ name: 'C' });
  let p = addTrack(base, a);
  p = addTrack(p, b);
  p = addTrack(p, c, { index: 0 });
  assert.deepEqual(p.tracks.map((t) => t.name), ['C', 'A', 'B']);
  assert.equal(p.activeTrackId, a.id);
  assert.equal(base.tracks.length, 0);
  assert.notEqual(p, base);
  assert.throws(() => addTrack(p, { ...a, name: 'dup' }), /already exists/);
  assert.throws(() => addTrack(p, null), /required/);
  const moved = moveTrack(p, b.id, 0);
  assert.deepEqual(moved.tracks.map((t) => t.name), ['B', 'C', 'A']);
  assert.deepEqual(p.tracks.map((t) => t.name), ['C', 'A', 'B']);
  assert.equal(moveTrack(p, 'trk_missing', 0), p);
  const active = setActiveTrack(p, a.id);
  assert.equal(active.activeTrackId, a.id);
  assert.equal(setActiveTrack(p, p.activeTrackId), p);
  const clip = createClip({ assetId: 'ast_a', durationSec: 3, startSec: 4 });
  let withClip = addClip(p, clip, { trackId: b.id });
  const withoutB = removeTrack(withClip, b.id);
  assert.equal(withoutB.tracks.some((t) => t.id === b.id), false);
  assert.equal(withoutB.clips.length, 0);
  assert.equal(withClip.clips.length, 1, 'source project remains untouched');
  const removedActive = removeTrack(withClip, withClip.activeTrackId);
  assert.equal(removedActive.activeTrackId, removedActive.tracks[0].id);
  assert.equal(removeTrack(p, 'trk_missing'), p);
});

test('updateTrack enforces field whitelist, clamps values and keeps sole arm flag immutable', () => {
  let p = addTrack(createProject(), createTrack({ name: 'A' }));
  const a = p.tracks[0];
  const b = createTrack({ name: 'B' }); p = addTrack(p, b);
  const armedA = updateTrack(p, a.id, { armed: true });
  assert.equal(findTrack(armedA, a.id).armed, true);
  const armedB = updateTrack(armedA, b.id, { armed: true });
  assert.equal(findTrack(armedB, a.id).armed, false);
  assert.equal(findTrack(armedB, b.id).armed, true);
  assert.equal(findTrack(armedA, a.id).armed, true, 'earlier snapshot unchanged');
  const updated = updateTrack(p, a.id, { name: '主录', role: 'voice', gainDb: -3.5, pan: 0.5, mute: true, solo: true, exportEnabled: false, effects: { presetId: 'warm', enabled: true }, lanes: { loudness: true } });
  const t = findTrack(updated, a.id);
  assert.equal(t.name, '主录');
  assert.equal(t.role, 'voice');
  assert.equal(t.gainDb, -3.5);
  assert.equal(t.pan, 0.5);
  assert.equal(t.mute, true);
  assert.equal(t.solo, true);
  assert.equal(t.exportEnabled, false);
  assert.equal(t.effects.presetId, 'warm');
  assert.equal(t.effects.enabled, true);
  assert.equal(t.lanes.loudness, true);
  assert.equal(t.lanes.waveform, true);
  assert.equal(findTrack(p, a.id).mute, false, 'input unchanged');
  assert.throws(() => updateTrack(p, a.id, { id: 'x' }), /not editable/);
  assert.equal(findTrack(updateTrack(p, a.id, {}), a.id).id, a.id);
});

test('clip CRUD, editing, split and project duration', () => {
  let p = addTrack(createProject(), createTrack({ name: 'A' }));
  const t = p.tracks[0];
  const clip = createClip({ assetId: 'ast_a', startSec: 2, inSec: 1, durationSec: 10, name: '主录', channel: 'source' });
  assert.throws(() => addClip(p, clip, { trackId: 'nope' }), /does not exist/);
  p = addClip(p, clip, { trackId: t.id });
  assert.equal(p.clips[0].trackId, t.id);
  assert.equal(findClip(p, clip.id).startSec, 2);
  assert.throws(() => addClip(p, clip, { trackId: t.id }), /already exists/);
  const moved = updateClip(p, clip.id, { startSec: 4, trackId: t.id, durationSec: 5, inSec: 0.5, gainDb: -2, fadeInSec: 0.1 });
  assert.equal(findClip(moved, clip.id).startSec, 4);
  assert.equal(findClip(moved, clip.id).durationSec, 5);
  assert.equal(findClip(p, clip.id).startSec, 2);
  assert.throws(() => updateClip(p, clip.id, { assetId: 'other' }), /not editable/);
  assert.throws(() => updateClip(p, clip.id, { trackId: 'nope' }), /does not exist/);
  // Split at a time inside the clip.
  const split = splitClip(moved, clip.id, 6.5, { rightId: 'clip_right' });
  const left = findClip(split, clip.id);
  const right = findClip(split, 'clip_right');
  assert.equal(left.startSec, 4);
  assert.equal(left.durationSec, 2.5);
  assert.equal(left.inSec, 0.5);
  assert.equal(right.startSec, 6.5);
  assert.equal(right.durationSec, 2.5);
  assert.equal(right.inSec, 3);
  assert.equal(left.durationSec + right.durationSec, 5);
  assert.equal(split.clips.length, 2);
  assert.equal(splitClip(moved, clip.id, 4), moved);
  assert.equal(splitClip(moved, clip.id, 9), moved);
  assert.equal(splitClip(moved, 'clip_missing', 5), moved);
  assert.throws(() => splitClip(moved, clip.id, 6.5, { rightId: clip.id }), /already exists/);
  assert.equal(projectDurationSec(split), 9);
  assert.equal(projectDurationSec(createProject()), 0);
  assert.equal(projectDurationSec(null), 0);
  const removed = removeClip(split, clip.id);
  assert.equal(removed.clips.length, 1);
  assert.equal(removeClip(removed, 'missing'), removed);
});

test('effectiveAudible applies mute/solo precedence and export reference exclusion', () => {
  const project = createProject();
  const tracks = [
    createTrack({ name: 'voice', role: 'voice' }),
    createTrack({ name: 'ambience', role: 'ambience' }),
    createTrack({ name: 'reference', role: 'reference', exportEnabled: false }),
    createTrack({ name: 'muted', mute: true }),
  ];
  let p = project;
  for (const t of tracks) p = addTrack(p, t);
  assert.deepEqual(effectiveAudible(p).map((t) => t.name), ['voice', 'ambience', 'reference']);
  assert.deepEqual(effectiveAudible(p, { forExport: true }).map((t) => t.name), ['voice', 'ambience']);
  const withSolo = updateTrack(p, tracks[1].id, { solo: true });
  assert.deepEqual(effectiveAudible(withSolo).map((t) => t.name), ['ambience']);
  // Mute wins over solo on the same track.
  const mutedSolo = updateTrack(withSolo, tracks[1].id, { mute: true });
  assert.deepEqual(effectiveAudible(mutedSolo), []);
  assert.deepEqual(effectiveAudible(null), []);
});

test('createSingleTrackProject builds a one-track project with one clip', () => {
  const p = createSingleTrackProject({ name: '旧工程', assetId: 'ast_old', durationSec: 12.5, sampleRate: 44100 });
  assert.equal(p.name, '旧工程');
  assert.equal(p.sampleRate, 44100);
  assert.equal(p.tracks.length, 1);
  assert.equal(p.tracks[0].role, 'voice');
  assert.equal(p.clips.length, 1);
  assert.equal(p.clips[0].assetId, 'ast_old');
  assert.equal(p.clips[0].durationSec, 12.5);
  assert.equal(p.clips[0].trackId, p.tracks[0].id);
  const empty = createSingleTrackProject({ name: '空' });
  assert.equal(empty.clips.length, 0);
});
