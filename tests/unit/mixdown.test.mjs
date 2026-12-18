import test from 'node:test';
import assert from 'node:assert/strict';
import { createPcm, dbToGain } from '../../src/shared/pcm.js';
import { mixProjectToPcm } from '../../src/shared/mixdown.js';
import { addClip, addTrack, createClip, createProject, createTrack, updateTrack } from '../../src/shared/project-model.js';

function pcmFrom(values, sampleRate = 10, channels = [values]) {
  return createPcm(sampleRate, channels.map((c) => Float32Array.from(c)));
}

function projectWith(tracks, clips) {
  let p = createProject({ name: 'test', sampleRate: 10 });
  for (const track of tracks) p = addTrack(p, track);
  for (const clip of clips) p = addClip(p, clip.clip, { trackId: clip.trackId });
  return p;
}

test('mixProjectToPcm places clips at offsets, sums tracks and applies gain', () => {
  const a = createTrack({ name: 'A', gainDb: 0 });
  const b = createTrack({ name: 'B', gainDb: -6.0206 });
  let p = createProject({ name: 'mix', sampleRate: 10 });
  p = addTrack(p, a); p = addTrack(p, b);
  p = addClip(p, createClip({ assetId: 'ast_a', startSec: 0, durationSec: 0.3, channel: 'source' }), { trackId: a.id });
  p = addClip(p, createClip({ assetId: 'ast_b', startSec: 0.1, durationSec: 0.3, channel: 'source' }), { trackId: b.id });
  const assets = {
    ast_a: pcmFrom([1, 1, 1, 0, 0, 0]),
    ast_b: pcmFrom([2, 2, 2, 0, 0, 0]),
  };
  const mix = mixProjectToPcm(p, assets, { fromSec: 0, toSec: 0.5 });
  assert.equal(mix.sampleRate, 10);
  assert.equal(mix.channels.length, 2);
  assert.equal(mix.length, 4);
  // Stereo source path is not used: both assets are mono -> constant-power center (0.7071 per channel).
  const c = Math.SQRT1_2;
  const expected = [1 * c, (1 + 2 * dbToGain(-6.0206)) * c, (1 + 2 * dbToGain(-6.0206)) * c, (2 * dbToGain(-6.0206)) * c];
  for (let i = 0; i < 4; i++) {
    assert.ok(Math.abs(mix.channels[0][i] - expected[i]) < 1e-4, `L${i}: ${mix.channels[0][i]} vs ${expected[i]}`);
    assert.ok(Math.abs(mix.channels[1][i] - mix.channels[0][i]) < 1e-6);
  }
});

test('mixdown respects mute, solo and exportEnabled for preview vs export', () => {
  const voice = createTrack({ name: 'voice' });
  const ambience = createTrack({ name: 'ambience' });
  const ref = createTrack({ name: 'ref', exportEnabled: false });
  let p = createProject({ sampleRate: 10 });
  p = addTrack(p, voice); p = addTrack(p, ambience); p = addTrack(p, ref);
  const clip = (assetId, trackId) => ({ clip: createClip({ assetId, startSec: 0, durationSec: 0.2 }), trackId });
  p = addClip(p, clip('ast_v', voice.id).clip, { trackId: voice.id });
  p = addClip(p, clip('ast_a', ambience.id).clip, { trackId: ambience.id });
  p = addClip(p, clip('ast_r', ref.id).clip, { trackId: ref.id });
  const assets = { ast_v: pcmFrom([1, 1]), ast_a: pcmFrom([2, 2]), ast_r: pcmFrom([4, 4]) };
  const c = Math.SQRT1_2;
  const preview = mixProjectToPcm(p, assets, { forExport: false });
  assert.ok(Math.abs(preview.channels[0][0] - (1 + 2 + 4) * c) < 1e-5);
  const exported = mixProjectToPcm(p, assets, { forExport: true });
  assert.ok(Math.abs(exported.channels[0][0] - (1 + 2) * c) < 1e-5);
  const muted = updateTrack(p, voice.id, { mute: true });
  assert.ok(Math.abs(mixProjectToPcm(muted, assets, { forExport: true }).channels[0][0] - 2 * c) < 1e-5);
  const solo = updateTrack(p, ambience.id, { solo: true });
  assert.ok(Math.abs(mixProjectToPcm(solo, assets, { forExport: true }).channels[0][0] - 2 * c) < 1e-5);
  const mutedSolo = updateTrack(solo, ambience.id, { mute: true });
  assert.deepEqual(Array.from(mixProjectToPcm(mutedSolo, assets).channels[0]), [0, 0]);
});

test('channel splitting, stereo preserving, pan and fades are applied', () => {
  const stereo = createTrack({ name: 'stereo' });
  const leftOnly = createTrack({ name: 'left' });
  const rightOnly = createTrack({ name: 'right' });
  let p = createProject({ sampleRate: 10 });
  p = addTrack(p, stereo); p = addTrack(p, leftOnly); p = addTrack(p, rightOnly);
  p = addClip(p, createClip({ assetId: 'ast_s', startSec: 0, durationSec: 0.4, channel: 'source' }), { trackId: stereo.id });
  const assets = { ast_s: pcmFrom([0], 10, [[1, 2, 3, 4], [-1, -2, -3, -4]]) };
  const mix = mixProjectToPcm(p, assets, { forExport: true });
  assert.deepEqual(Array.from(mix.channels[0]), [1, 2, 3, 4]);
  assert.deepEqual(Array.from(mix.channels[1]), [-1, -2, -3, -4]);
  // Numeric channel clips play only that channel; two tracks hard-pan left/right.
  p = addClip(p, createClip({ assetId: 'ast_s', startSec: 0, durationSec: 0.4, channel: 0 }), { trackId: leftOnly.id });
  p = addClip(p, createClip({ assetId: 'ast_s', startSec: 0, durationSec: 0.4, channel: 1 }), { trackId: rightOnly.id });
  const leftPan = updateTrack(p, leftOnly.id, { pan: -1 });
  const rightPan = updateTrack(leftPan, rightOnly.id, { pan: 1 });
  const row = mixProjectToPcm(rightPan, assets, { forExport: true });
  // stereo center contributes L=[1..4], R=[-1..-4]; leftOnly panned -1 adds [1..4] to L; rightOnly panned +1 adds [-1..-4] to R.
  assert.deepEqual(Array.from(row.channels[0]), [2, 4, 6, 8]);
  assert.deepEqual(Array.from(row.channels[1]), [-2, -4, -6, -8]);
  // Fade in/out on a mono clip (0.5s = 5 frames, source constant 1).
  const fadeTrack = createTrack({ name: 'fade' });
  let fp = createProject({ sampleRate: 10 });
  fp = addTrack(fp, fadeTrack);
  fp = addClip(fp, createClip({ assetId: 'ast_one', startSec: 0, durationSec: 0.5, fadeInSec: 0.3, fadeOutSec: 0.2 }), { trackId: fadeTrack.id });
  const faded = mixProjectToPcm(fp, { ast_one: pcmFrom([1, 1, 1, 1, 1]) }, { forExport: true });
  const c = Math.SQRT1_2;
  assert.ok(Math.abs(faded.channels[0][0] - 0) < 1e-6);
  assert.ok(Math.abs(faded.channels[0][2] - (2 / 3) * c) < 1e-5);
  assert.ok(Math.abs(faded.channels[0][4] - 0.5 * c) < 1e-5);
});

test('range extraction, offsets, empty project and error cases are well-defined', () => {
  const t = createTrack({ name: 'A' });
  let p = createProject({ sampleRate: 10 });
  p = addTrack(p, t);
  p = addClip(p, createClip({ assetId: 'ast_a', startSec: 0.2, inSec: 0.1, durationSec: 0.4 }), { trackId: t.id });
  const assets = { ast_a: pcmFrom([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) };
  // Clip timeline 0.2..0.6 uses asset frames 1..5 => [2,3,4,5,6].
  const pcm = pcmFrom([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  const fromMiddle = mixProjectToPcm(p, { ast_a: pcm }, { fromSec: 0.3, toSec: 0.5 });
  // Timeline 0.3..0.5 corresponds to asset frames 2..4 (values 3,4).
  const c = Math.SQRT1_2;
  assert.deepEqual(Array.from(fromMiddle.channels[0]).map((v) => Math.round(v / c)), [3, 4]);
  assert.equal(fromMiddle.length, 2);
  const empty = mixProjectToPcm(createProject(), assets);
  assert.equal(empty.length, 0);
  assert.equal(empty.channels.length, 2);
  const silent = mixProjectToPcm(p, { ast_a: pcm }, { fromSec: 2, toSec: 3 });
  assert.equal(silent.length, 0);
  assert.throws(() => mixProjectToPcm(p, {}), (error) => error.code === 'MISSING_ASSET_PCM');
  assert.throws(() => mixProjectToPcm(p, { ast_a: pcmFrom([1, 2], 20) }), (error) => error.code === 'SAMPLE_RATE_MISMATCH');
  // Map input is accepted as well as a plain object.
  const viaMap = mixProjectToPcm(p, new Map([['ast_a', pcm]]), { fromSec: 0.2, toSec: 0.4 });
  assert.equal(viaMap.length, 2);
  assert.ok(Array.from(viaMap.channels[0]).every((v) => v > 0));
  void assets;
});
