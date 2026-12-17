import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { PCM_WORKLET_SOURCE } from '../../src/client/engine.js';

test('PCM capture worklet collects stereo float32 chunks and flushes on stop', () => {
  let ProcessorClass = null;
  const posted = [];
  class FakeAudioWorkletProcessor {
    constructor() {
      this.port = { onmessage: null, postMessage: (message) => posted.push(message) };
    }
  }
  const sandbox = {
    AudioWorkletProcessor: FakeAudioWorkletProcessor,
    registerProcessor: (name, klass) => { assert.equal(name, 'pcm-capture'); ProcessorClass = klass; },
    sampleRate: 48000,
    Float32Array,
    Array,
    Math,
  };
  vm.runInNewContext(PCM_WORKLET_SOURCE, sandbox);
  assert.equal(typeof ProcessorClass, 'function');
  const processor = new ProcessorClass({ processorOptions: { chunkFrames: 256 } });
  const frames = 300;
  const left = Float32Array.from({ length: frames }, (_, i) => Math.sin(i / 7));
  const right = Float32Array.from({ length: frames }, (_, i) => Math.cos(i / 11));
  // Feed the audio in two process quanta, as Chromium would.
  processor.process([[left.subarray(0, 128), right.subarray(0, 128)]]);
  processor.process([[left.subarray(128, 256), right.subarray(128, 256)]]);
  processor.process([[left.subarray(256, 300), right.subarray(256, 300)]]);
  const chunkBeforeStop = posted.filter((m) => m.type === 'chunk');
  assert.equal(chunkBeforeStop.length, 1);
  assert.equal(chunkBeforeStop[0].channels.length, 2);
  assert.equal(chunkBeforeStop[0].channels[0].length, 256);
  processor.port.onmessage({ data: 'stop' });
  const chunks = posted.filter((m) => m.type === 'chunk');
  assert.equal(chunks.length, 2);
  assert.equal(chunks[1].channels[0].length, 44);
  assert.ok(posted.some((m) => m.type === 'done'));
  // Reassemble exactly like the main-thread helper does.
  let total = 0;
  for (const chunk of chunks) total += chunk.channels[0].length;
  const outL = new Float32Array(total);
  const outR = new Float32Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    outL.set(chunk.channels[0], offset);
    outR.set(chunk.channels[1], offset);
    offset += chunk.channels[0].length;
  }
  assert.equal(total, frames);
  for (let i = 0; i < frames; i++) {
    assert.equal(outL[i], left[i]);
    assert.equal(outR[i], right[i]);
  }
  for (const chunk of chunks) assert.equal(chunk.sampleRate, 48000);
});
