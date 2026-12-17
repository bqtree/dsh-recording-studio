import test from 'node:test';
import assert from 'node:assert/strict';
import { createPcm, pcmPeakDb } from '../../src/shared/pcm.js';
import { alignExportLoudness, measureLufs, normalizeLoudnessPcm } from '../../src/shared/loudness.js';

function sinePcm({ sampleRate = 48000, seconds = 3, freq = 1000, amplitude = 0.1, channels = 2 } = {}) {
  const length = Math.round(sampleRate * seconds);
  const data = Array.from({ length: channels }, () => {
    const channel = new Float32Array(length);
    for (let i = 0; i < length; i++) channel[i] = Math.sin((2 * Math.PI * freq * i) / sampleRate) * amplitude;
    return channel;
  });
  return createPcm(sampleRate, data);
}

test('BS.1770 integrated loudness matches a stereo 1 kHz reference tone', () => {
  const pcm = sinePcm({ sampleRate: 48000, seconds: 3, amplitude: 0.1 });
  const lufs = measureLufs(pcm);
  // A stereo 1 kHz sine at -20 dBFS peak reads about -20 LUFS: the stereo
  // sum (+3 dB) cancels the RMS offset of a sine, and K-weighting adds back
  // the 0.691 LU calibration offset at 1 kHz.
  assert.ok(Math.abs(lufs - (-20.0)) < 0.3, `unexpected loudness ${lufs}`);
});

test('loudness measurement works at 44.1 kHz and on short clips', () => {
  const pcm = sinePcm({ sampleRate: 44100, seconds: 0.2, amplitude: 0.1 });
  const lufs = measureLufs(pcm);
  assert.ok(Math.abs(lufs - (-20.0)) < 0.4, `unexpected loudness ${lufs}`);
});

test('normalizeLoudnessPcm reaches the target and reports gain', () => {
  const pcm = sinePcm({ sampleRate: 48000, seconds: 2, amplitude: 0.05 });
  const result = normalizeLoudnessPcm(pcm, -16);
  assert.ok(Math.abs(result.lufsAfter + 16) < 0.2, `after=${result.lufsAfter}`);
  assert.ok(result.gainDb > 0);
  assert.ok(pcmPeakDb(result.pcm) > pcmPeakDb(pcm));
  assert.ok(pcmPeakDb(pcm) < -20);
});

test('silence has no finite loudness and is returned unchanged', () => {
  const silent = createPcm(48000, [new Float32Array(4800), new Float32Array(4800)]);
  assert.equal(measureLufs(silent), -Infinity);
  const result = normalizeLoudnessPcm(silent, -16);
  assert.equal(result.gainDb, 0);
  assert.equal(result.lufsAfter, -Infinity);
  assert.equal(result.pcm.length, silent.length);
});

test('alignExportLoudness hits the target when the peak ceiling allows it', () => {
  const pcm = sinePcm({ sampleRate: 48000, seconds: 2, amplitude: 0.05 });
  const out = alignExportLoudness(pcm, -16);
  assert.ok(Math.abs(measureLufs(out) + 16) < 0.1, `lufs=${measureLufs(out)}`);
  assert.ok(pcmPeakDb(out) <= -1);
});

test('alignExportLoudness stops at the peak ceiling instead of clipping', () => {
  // Reaching 0 LUFS would need +20 dB and push peaks past full scale, so the
  // -1 dBFS ceiling must win over the loudness target.
  const pcm = sinePcm({ sampleRate: 48000, seconds: 1, amplitude: 0.1 });
  const out = alignExportLoudness(pcm, 0);
  assert.ok(pcmPeakDb(out) <= -0.99, `peak=${pcmPeakDb(out)}`);
  assert.ok(measureLufs(out) < -0.5, 'ceiling should leave loudness below the target');
  const silent = createPcm(48000, [new Float32Array(100)]);
  const unchanged = alignExportLoudness(silent, -16);
  assert.equal(unchanged.length, silent.length);
});
