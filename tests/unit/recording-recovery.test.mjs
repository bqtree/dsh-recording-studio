import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assemblePcmChunks,
  deinterleaveFloat32Draft,
  interleavePcmChunks,
} from '../../src/shared/recording-recovery.js';

test('interleavePcmChunks / assemblePcmChunks round-trip stereo chunks', () => {
  const chunks = [
    { sampleRate: 8, channels: [Float32Array.from([0.1, 0.2]), Float32Array.from([-0.1, -0.2])] },
    { sampleRate: 8, channels: [Float32Array.from([0.3]), Float32Array.from([-0.3])] },
  ];
  const interleaved = interleavePcmChunks(chunks);
  assert.equal(interleaved.frames, 3);
  assert.equal(interleaved.channels, 2);
  assert.equal(interleaved.sampleRate, 8);
  assert.equal(interleaved.buffer.byteLength, 3 * 2 * 4);
  const values = Array.from(new Float32Array(interleaved.buffer));
  assert.deepEqual(values.map((v) => Math.round(v * 10) / 10), [0.1, -0.1, 0.2, -0.2, 0.3, -0.3]);
  const pcm = assemblePcmChunks(chunks);
  assert.equal(pcm.sampleRate, 8);
  assert.equal(pcm.length, 3);
  assert.equal(pcm.channels.length, 2);
  assert.deepEqual(Array.from(pcm.channels[0]).map((v) => Math.round(v * 10) / 10), [0.1, 0.2, 0.3]);
  assert.deepEqual(Array.from(pcm.channels[1]).map((v) => Math.round(v * 10) / 10), [-0.1, -0.2, -0.3]);
});

test('interleave/assemble handle empty and mono chunks safely', () => {
  const empty = interleavePcmChunks([]);
  assert.equal(empty.frames, 0);
  assert.equal(empty.channels, 0);
  assert.equal(empty.buffer.byteLength, 0);
  assert.equal(assemblePcmChunks([]), null);
  assert.equal(assemblePcmChunks(null), null);
  assert.equal(interleavePcmChunks([{ sampleRate: 8, channels: [new Float32Array(0)] }]).frames, 0);
  const mono = [{ sampleRate: 8, channels: [Float32Array.from([0.5, -0.5])] }];
  const pcm = assemblePcmChunks(mono);
  assert.equal(pcm.channels.length, 1);
  assert.deepEqual(Array.from(pcm.channels[0]), [0.5, -0.5]);
});

test('deinterleaveFloat32Draft parses little-endian float32 with byte offsets and rejects bad metadata', () => {
  const chunks = [{ sampleRate: 10, channels: [Float32Array.from([0.25, -0.5, 0.75]), Float32Array.from([0.1, -0.2, 0.3])] }];
  const { buffer } = interleavePcmChunks(chunks);
  // Prefix two bytes to verify byteOffset handling.
  const padded = new Uint8Array(2 + buffer.byteLength);
  padded.set(new Uint8Array(buffer), 2);
  const view = padded.subarray(2);
  const pcm = deinterleaveFloat32Draft(view, 2, 10);
  assert.equal(pcm.length, 3);
  assert.equal(pcm.sampleRate, 10);
  assert.deepEqual(Array.from(pcm.channels[0]).map((v) => Math.round(v * 100) / 100), [0.25, -0.5, 0.75]);
  assert.deepEqual(Array.from(pcm.channels[1]).map((v) => Math.round(v * 100) / 100), [0.1, -0.2, 0.3]);
  assert.equal(deinterleaveFloat32Draft(new Uint8Array(0), 2, 10), null);
  assert.equal(deinterleaveFloat32Draft(new Uint8Array(3), 2, 10), null);
  assert.throws(() => deinterleaveFloat32Draft(new Uint8Array(8), 0, 10), /声道/);
  assert.throws(() => deinterleaveFloat32Draft(new Uint8Array(8), 2, 0), /采样率/);
  assert.throws(() => deinterleaveFloat32Draft(null, 2, 10), /无效/);
});
