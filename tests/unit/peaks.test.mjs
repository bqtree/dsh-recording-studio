import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPeakPyramid, queryPeakColumns, summarizePeaks } from '../../src/shared/peaks.js';

function pcmFrom(channels, sampleRate = 1000) {
  return {
    sampleRate,
    channels: channels.map((c) => Float32Array.from(c)),
    length: channels[0].length,
  };
}

function approxArray(actual, expected, eps = 1e-6) {
  assert.equal(actual.length, expected.length);
  for (let i = 0; i < expected.length; i++) {
    assert.ok(Math.abs(actual[i] - expected[i]) <= eps, `index ${i}: ${actual[i]} vs ${expected[i]}`);
  }
}

test('peak pyramid levels reduce by factor and preserve global extrema', () => {
  const pcm = pcmFrom([[0.1, -0.2, 0.3, -0.4, 0.5, -0.6, 0.7, -0.8, 0.9]]);
  const pyramid = buildPeakPyramid(pcm, { baseBucket: 2, factor: 2 });
  assert.deepEqual(pyramid.levels.map((l) => l.bucketSize), [2, 4, 8, 16]);
  const base = pyramid.levels[0].channels[0];
  approxArray(base.min, [-0.2, -0.4, -0.6, -0.8, 0.9]);
  approxArray(base.max, [0.1, 0.3, 0.5, 0.7, 0.9]);
  const top = pyramid.levels[3].channels[0];
  approxArray(top.min, [-0.8]);
  approxArray(top.max, [0.9]);
  assert.equal(pyramid.levels[3].channels[0].min.length, 1);
});

test('buildPeakPyramid validates inputs and handles empty PCM', () => {
  assert.deepEqual(buildPeakPyramid(null).levels, []);
  assert.deepEqual(buildPeakPyramid({ channels: [] }).levels, []);
  const pcm = pcmFrom([[0.2, -0.3]]);
  assert.throws(() => buildPeakPyramid(pcm, { baseBucket: 0 }), /baseBucket/);
  assert.throws(() => buildPeakPyramid(pcm, { baseBucket: 2, factor: 1 }), /factor/);
  assert.throws(() => buildPeakPyramid(pcm, { factor: 2.5 }), /factor/);
  // Single sample bucket has only one level.
  assert.equal(buildPeakPyramid(pcmFrom([[0.5]]), { baseBucket: 4 }).levels.length, 1);
});

test('queryPeakColumns at close zoom scans raw PCM sample-accurately', () => {
  const pcm = pcmFrom([[0, 0.2, -0.5, 0.8, 0, -1, 0.4, 0.1]]);
  const pyramid = buildPeakPyramid(pcm, { baseBucket: 4, factor: 2 });
  // duration = 8 samples / 1000 Hz = 0.008 s; 8 columns => one sample per column.
  const q = queryPeakColumns(pcm, pyramid, 0, 0.008, 8);
  approxArray(q.pos, [0, 0.2, 0, 0.8, 0, 0, 0.4, 0.1]);
  approxArray(q.neg, [0, 0, 0.5, 0, 0, 1, 0, 0]);
  approxArray(q.peak, [0, 0.2, 0.5, 0.8, 0, 1, 0.4, 0.1]);
});

test('queryPeakColumns at far zoom reads a coarse pyramid level', () => {
  const pcm = pcmFrom([[0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8]]);
  const pyramid = buildPeakPyramid(pcm, { baseBucket: 2, factor: 2 });
  // 2 columns for 8 samples => 4 samples/column; bucket 4 exists.
  const q = queryPeakColumns(pcm, pyramid, 0, 0.008, 2);
  approxArray(q.pos, [0.4, 0.8]);
  approxArray(q.neg, [0, 0]);
  // Every column has valid finite values.
  for (const v of [...q.pos, ...q.neg, ...q.peak]) assert.ok(Number.isFinite(v));
});

test('queryPeakColumns combines stereo channels and clamps ranges', () => {
  const pcm = pcmFrom([[0.2, -0.4, 0.1, 0.3], [-0.7, 0.05, 0.6, -0.2]], 1000);
  const pyramid = buildPeakPyramid(pcm, { baseBucket: 2, factor: 2 });
  const q = queryPeakColumns(pcm, pyramid, 0, 0.004, 4);
  approxArray(q.peak, [0.7, 0.4, 0.6, 0.3]);
  // Out-of-range range -> zeros.
  const empty = queryPeakColumns(pcm, pyramid, 5, 6, 4);
  approxArray(empty.peak, [0, 0, 0, 0]);
  // Partial window before zero clamps to the file start.
  const partial = queryPeakColumns(pcm, pyramid, -1, 0.002, 2);
  assert.ok(partial.peak[0] > 0);
  // Degenerate inputs yield zero-filled arrays of requested width.
  const zero = queryPeakColumns(null, pyramid, 0, 1, 3);
  assert.equal(zero.peak.length, 3);
  approxArray(zero.peak, [0, 0, 0]);
  assert.equal(queryPeakColumns(pcm, pyramid, 0, 1, 0).peak.length, 0);
});

test('pyramid queries agree with brute-force min/max for a noisy signal', () => {
  const frames = 8192;
  const samples = new Float32Array(frames);
  let seed = 123456789;
  for (let i = 0; i < frames; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    samples[i] = (seed / 0xffffffff) * 2 - 1;
  }
  const pcm = pcmFrom([samples], 8192);
  const pyramid = buildPeakPyramid(pcm, { baseBucket: 32, factor: 4 });
  for (const width of [16, 64, 256, 1024]) {
    const q = queryPeakColumns(pcm, pyramid, 0, 1, width);
    for (let x = 0; x < width; x++) {
      const from = Math.floor((x / width) * frames);
      const to = Math.max(from + 1, Math.floor(((x + 1) / width) * frames));
      let expected = 0;
      for (let i = from; i < to; i++) expected = Math.max(expected, Math.abs(samples[i]));
      // Pyramid buckets can include up to baseBucket boundary samples at
      // coarse zoom; the returned peak is a superset peak, never smaller.
      assert.ok(q.peak[x] >= expected - 1e-6, `width ${width} column ${x} smaller than raw peak`);
      assert.ok(q.peak[x] <= 1);
    }
  }
});

test('summarizePeaks produces a fixed-length normalized thumbnail summary', () => {
  const frames = 1000;
  const a = new Float32Array(frames);
  const b = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    a[i] = i < 500 ? 0.2 : 0.8;
    b[i] = i < 500 ? -0.5 : 0.1;
  }
  const pcm = { sampleRate: 1000, channels: [a, b], length: frames };
  const summary = summarizePeaks(pcm, 10);
  assert.equal(summary.length, 10);
  // First half is dominated by the left channel at 0.2 (|-0.5| on right => 0.5); second half by left 0.8.
  for (let i = 0; i < 5; i++) assert.ok(Math.abs(summary[i] - 0.5) < 1e-4);
  for (let i = 5; i < 10; i++) assert.ok(Math.abs(summary[i] - 0.8) < 1e-4);
  // Requested bucket count is capped at 512 and invalid counts fall back to 256.
  assert.equal(summarizePeaks(pcm, 5000).length, 512);
  assert.equal(summarizePeaks(pcm, 0).length, 256);
  // Silent and empty inputs stay finite and zero-filled.
  assert.deepEqual(summarizePeaks(pcmFrom([[0, 0, 0]]), 3), [0, 0, 0]);
  assert.deepEqual(summarizePeaks(null, 4), [0, 0, 0, 0]);
  // Values saturate at 1 for out-of-range samples.
  const loud = summarizePeaks(pcmFrom([[2, -3, 0.5]]), 3);
  assert.equal(loud[0], 1);
  assert.equal(loud[1], 1);
});
