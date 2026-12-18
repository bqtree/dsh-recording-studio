import test from 'node:test';
import assert from 'node:assert/strict';
import { measureLufs, measureMomentaryLoudness } from '../../src/shared/loudness.js';

function tone(seconds, amplitude = 0.1, sampleRate = 48000, freq = 1000, channels = 2) {
  const frames = Math.round(seconds * sampleRate);
  const data = [];
  for (let c = 0; c < channels; c++) {
    const ch = new Float32Array(frames);
    for (let i = 0; i < frames; i++) ch[i] = amplitude * Math.sin((2 * Math.PI * freq * i) / sampleRate);
    data.push(ch);
  }
  return { sampleRate, channels: data, length: frames };
}

test('momentary loudness of a steady 1 kHz stereo tone matches integrated LUFS', () => {
  const pcm = tone(2, 0.1);
  const integrated = measureLufs(pcm);
  const env = measureMomentaryLoudness(pcm);
  assert.equal(env.hopSec, 0.1);
  assert.equal(env.windowSec, 0.4);
  assert.equal(env.points.length, 17);
  const first = env.points[0];
  const last = env.points[env.points.length - 1];
  assert.ok(Math.abs(first.time - 0.2) < 1e-9);
  assert.ok(Math.abs(last.time - 1.8) < 1e-9);
  for (const point of env.points) {
    assert.ok(Number.isFinite(point.lufs));
    // A stable tone must not drift; K-weighting filter transients settle
    // within a couple of blocks.
    assert.ok(Math.abs(point.lufs - integrated) < 0.2, `point ${point.time}s off: ${point.lufs} vs ${integrated}`);
  }
});

test('momentary loudness supports other sample rates and mono input', () => {
  const pcm = tone(1.5, 0.08, 44100, 440, 1);
  const env = measureMomentaryLoudness(pcm);
  assert.ok(env.points.length > 5);
  const integrated = measureLufs(pcm);
  const last = env.points[env.points.length - 1].lufs;
  assert.ok(Math.abs(last - integrated) < 0.25);
});

test('momentary loudness returns -Infinity for silence and handles short clips', () => {
  const silent = tone(1, 0);
  const env = measureMomentaryLoudness(silent);
  assert.ok(env.points.length > 0);
  assert.ok(env.points.every((p) => p.lufs === -Infinity));
  // Shorter than one hop: single point, finite for a tone.
  const tiny = tone(0.03, 0.2);
  const tinyEnv = measureMomentaryLoudness(tiny);
  assert.equal(tinyEnv.points.length, 1);
  assert.ok(Math.abs(tinyEnv.points[0].time - 0.015) < 1e-9);
  assert.ok(Number.isFinite(tinyEnv.points[0].lufs));
  // 0.25s: only two full hop blocks -> 0.2s window, one point.
  const short = tone(0.25, 0.2);
  const shortEnv = measureMomentaryLoudness(short);
  assert.equal(shortEnv.points.length, 1);
  assert.ok(shortEnv.windowSec <= 0.2 + 1e-9);
  // Empty/absent input.
  assert.deepEqual(measureMomentaryLoudness(null).points, []);
  assert.deepEqual(measureMomentaryLoudness({ channels: [], length: 0, sampleRate: 48000 }).points, []);
});

test('momentary loudness grows with level and tracks an amplitude step', () => {
  const sr = 48000;
  const frames = sr * 2;
  const ch = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    const level = i < sr ? 0.02 : 0.2;
    ch[i] = level * Math.sin((2 * Math.PI * 1000 * i) / sr);
  }
  const env = measureMomentaryLoudness({ sampleRate: sr, channels: [ch], length: frames });
  const early = env.points.find((p) => Math.abs(p.time - 0.6) < 0.06);
  const late = env.points.find((p) => Math.abs(p.time - 1.6) < 0.06);
  assert.ok(early && late);
  assert.ok(late.lufs - early.lufs > 15, 'expected roughly +20 dB after the step');
});
