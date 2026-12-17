import test from 'node:test';
import assert from 'node:assert/strict';
import {
  StudioEngine,
  buildEffectGraph,
  effectTailSeconds,
  renderProcessedPcm,
} from '../../src/client/engine.js';
import { paramsForPreset } from '../../src/shared/effects.js';
import { createPcm, pcmPeakDb } from '../../src/shared/pcm.js';

function makeParam(value) {
  return { value };
}

function makeNode(ctx, kind, extra = {}) {
  const node = {
    kind,
    connections: [],
    disconnected: false,
    connect(destination) { this.connections.push(destination); return destination; },
    disconnect() { this.disconnected = true; this.connections = []; },
    ...extra,
  };
  if (kind === 'gain') node.gain = makeParam(1);
  if (kind === 'biquad') {
    node.type = '';
    node.frequency = makeParam(350);
    node.Q = makeParam(1);
    node.gain = makeParam(0);
  }
  if (kind === 'compressor') {
    node.threshold = makeParam(-24);
    node.knee = makeParam(30);
    node.ratio = makeParam(12);
    node.attack = makeParam(0.003);
    node.release = makeParam(0.25);
  }
  if (kind === 'delay') node.delayTime = makeParam(0);
  if (kind === 'convolver') { node.normalize = true; node.buffer = null; }
  if (kind === 'source') {
    node.buffer = null;
    node.started = false;
    node.stopped = false;
    node.onended = null;
    node.start = (...args) => { node.started = args; };
    node.stop = () => { node.stopped = true; };
  }
  node.ctx = ctx;
  return node;
}

class MockAudioContext {
  constructor() {
    this.sampleRate = 48000;
    this.currentTime = 0;
    this.state = 'running';
    this.destination = { kind: 'destination' };
    this.created = [];
    this.closed = false;
    this.resumed = false;
  }
  _track(node) { this.created.push(node); return node; }
  createGain() { return this._track(makeNode(this, 'gain')); }
  createBiquadFilter() { return this._track(makeNode(this, 'biquad')); }
  createDynamicsCompressor() { return this._track(makeNode(this, 'compressor')); }
  createConvolver() { return this._track(makeNode(this, 'convolver')); }
  createDelay(maxDelayTime) { return this._track(makeNode(this, 'delay', { maxDelayTime })); }
  createBufferSource() { return this._track(makeNode(this, 'source')); }
  createBuffer(channels, length, sampleRate) {
    const data = Array.from({ length: channels }, () => new Float32Array(length));
    return {
      numberOfChannels: channels,
      length,
      sampleRate,
      getChannelData: (c) => data[c],
      copyToChannel(source, c) { data[c].set(source); },
    };
  }
  resume() { this.resumed = true; this.state = 'running'; return Promise.resolve(); }
  close() { this.closed = true; this.state = 'closed'; return Promise.resolve(); }
}

test('buildEffectGraph wires EQ, sibilance, compressor, sends and limiter correctly', () => {
  const ctx = new MockAudioContext();
  const graph = buildEffectGraph(ctx, paramsForPreset('asmr'));
  const n = graph.nodes;
  assert.equal(graph.input.connections[0], n.highpass);
  assert.equal(n.highpass.connections[0], n.low);
  assert.equal(n.low.connections[0], n.mid);
  assert.equal(n.mid.connections[0], n.high);
  assert.equal(n.high.connections[0], n.sibilance);
  assert.equal(n.sibilance.connections[0], n.compressor);
  assert.equal(n.compressor.connections[0], n.dry);
  assert.equal(n.compressor.connections[1], n.convolver);
  assert.equal(n.compressor.connections[2], n.delay);
  assert.equal(n.dry.connections[0], n.master);
  assert.equal(n.convolver.connections[0], n.reverbWet);
  assert.equal(n.reverbWet.connections[0], n.master);
  assert.equal(n.delay.connections[0], n.delayWet);
  assert.equal(n.delay.connections[1], n.feedback);
  assert.equal(n.delayWet.connections[0], n.master);
  assert.equal(n.feedback.connections[0], n.delay);
  assert.equal(n.master.connections[0], n.limiter);
  assert.equal(n.limiter.connections[0], graph.output);
  assert.equal(n.highpass.type, 'highpass');
  assert.equal(n.low.type, 'lowshelf');
  assert.equal(n.mid.type, 'peaking');
  assert.equal(n.high.type, 'highshelf');
  assert.equal(n.sibilance.type, 'peaking');
  assert.equal(n.sibilance.frequency.value, 7500);
  assert.equal(n.sibilance.Q.value, 1);
});

test('buildEffectGraph.update maps ASMR parameters and rebuilds the reverb impulse', () => {
  const ctx = new MockAudioContext();
  const params = paramsForPreset('asmr');
  const graph = buildEffectGraph(ctx, params);
  const n = graph.nodes;
  assert.equal(n.highpass.frequency.value, 70);
  assert.equal(n.low.gain.value, -1);
  assert.equal(n.mid.gain.value, 1);
  assert.equal(n.high.gain.value, 0.5);
  assert.equal(n.sibilance.gain.value, -2);
  assert.equal(n.compressor.threshold.value, -20);
  assert.equal(n.compressor.ratio.value, 2);
  assert.equal(n.low.frequency.value, 220);
  assert.equal(n.mid.frequency.value, 1000);
  assert.equal(n.high.frequency.value, 6500);
  assert.equal(n.limiter.threshold.value, -1);
  assert.equal(n.limiter.ratio.value, 20);
  assert.ok(n.convolver.buffer, 'ASMR preset should create a reverb impulse');
  const firstImpulse = n.convolver.buffer;
  assert.equal(firstImpulse.numberOfChannels, 2);
  assert.equal(firstImpulse.sampleRate, 48000);
  assert.equal(firstImpulse.length, Math.round(1.2 * 48000));
  graph.update({ ...params, reverbDecay: 2.0, hpHz: 0, limiter: false });
  assert.equal(n.highpass.frequency.value, 10);
  assert.equal(n.limiter.threshold.value, 0);
  assert.equal(n.limiter.ratio.value, 1);
  assert.notEqual(n.convolver.buffer, firstImpulse);
  assert.equal(n.convolver.buffer.length, 96000);
  graph.disconnect();
  for (const node of Object.values(n)) {
    if (node && node.disconnected !== undefined) assert.equal(node.disconnected, true);
  }
});

test('effectTailSeconds accounts for reverb and delay feedback and caps the tail', () => {
  assert.equal(effectTailSeconds(paramsForPreset('asmr'), false), 0);
  assert.equal(effectTailSeconds(paramsForPreset('flat'), true), 0);
  assert.ok(Math.abs(effectTailSeconds(paramsForPreset('asmr'), true) - 1.2) < 1e-9);
  const delayOnly = { ...paramsForPreset('flat'), delayTime: 0.25, delayFeedback: 0.5, delayWet: 0.5 };
  const expected = Math.min(4, (Math.log(0.001) / Math.log(0.5)) * 0.25);
  assert.ok(Math.abs(effectTailSeconds(delayOnly, true) - expected) < 1e-9);
  const huge = { ...paramsForPreset('flat'), reverbWet: 0.5, reverbDecay: 5, delayTime: 0.8, delayFeedback: 0.7, delayWet: 0.5 };
  assert.equal(effectTailSeconds(huge, true), 6);
});

class FakeOfflineContext extends MockAudioContext {
  constructor(channels, frames, sampleRate) {
    super();
    this.sampleRate = sampleRate;
    this.renderedChannels = channels;
    this.renderedFrames = frames;
    this.rendered = Array.from({ length: channels }, (_, c) => {
      const data = new Float32Array(frames);
      for (let i = 0; i < frames; i++) data[i] = c + i / Math.max(1, frames);
      return data;
    });
  }
  startRendering() {
    return Promise.resolve({
      numberOfChannels: this.renderedChannels,
      length: this.renderedFrames,
      sampleRate: this.sampleRate,
      getChannelData: (c) => this.rendered[c],
    });
  }
}

test('renderProcessedPcm renders offline, trims compressor latency and keeps the tail', async () => {
  const previous = globalThis.OfflineAudioContext;
  let created = null;
  globalThis.OfflineAudioContext = class extends FakeOfflineContext {
    constructor(channels, frames, sampleRate) {
      super(channels, frames, sampleRate);
      created = this;
    }
  };
  try {
    const pcm = createPcm(8000, [new Float32Array(8000).fill(0.1), new Float32Array(8000).fill(-0.1)]);
    const params = paramsForPreset('asmr');
    const out = await renderProcessedPcm(pcm, params, true);
    const latency = 2 * Math.ceil(0.006 * 8000);
    const tail = Math.ceil(1.2 * 8000);
    assert.ok(created);
    assert.equal(created.renderedChannels, 2);
    assert.equal(created.renderedFrames, pcm.length + latency + tail);
    assert.equal(out.sampleRate, 8000);
    assert.equal(out.channels.length, 2);
    assert.equal(out.length, pcm.length + tail);
    assert.equal(out.channels[0][0], created.rendered[0][latency]);
    assert.equal(out.channels[1][out.length - 1], created.rendered[1][latency + out.length - 1]);
    const source = created.created.find((node) => node.kind === 'source');
    assert.ok(source.started);
    assert.equal(source.buffer.length, pcm.length);
  } finally {
    if (previous === undefined) delete globalThis.OfflineAudioContext;
    else globalThis.OfflineAudioContext = previous;
  }
});

test('renderProcessedPcm with effects disabled returns an independent raw copy', async () => {
  const pcm = createPcm(8000, [new Float32Array([0.25, -0.5]), new Float32Array([0.75, -0.25])]);
  const out = await renderProcessedPcm(pcm, paramsForPreset('asmr'), false);
  assert.deepEqual(Array.from(out.channels[0]), [0.25, -0.5]);
  out.channels[0][0] = 9;
  assert.equal(pcm.channels[0][0], 0.25);
});

test('StudioEngine plays, reports time, pauses, toggles effects and destroys cleanly', async () => {
  const previousAudio = globalThis.AudioContext;
  const previousRaf = globalThis.requestAnimationFrame;
  const previousCancel = globalThis.cancelAnimationFrame;
  let rafQueue = new Map();
  let rafId = 0;
  globalThis.AudioContext = class extends MockAudioContext {};
  globalThis.requestAnimationFrame = (cb) => { rafId += 1; rafQueue.set(rafId, cb); return rafId; };
  globalThis.cancelAnimationFrame = (id) => { rafQueue.delete(id); };
  const runFrame = () => {
    const list = Array.from(rafQueue.entries());
    rafQueue.clear();
    for (const [, cb] of list) cb();
  };
  try {
    const engine = new StudioEngine();
    const ctx = await engine.ensureContext();
    assert.ok(ctx instanceof MockAudioContext);
    const pcm = createPcm(48000, [new Float32Array(48000).fill(0.1), new Float32Array(48000).fill(0.1)]);
    engine.setPcm(pcm);
    engine.setParams(paramsForPreset('asmr'), true);
    const times = [];
    let started = 0;
    let ended = 0;
    await engine.play(0, 1, {
      onStarted: () => { started += 1; },
      onTime: (t) => { times.push(t); },
      onEnded: () => { ended += 1; },
    });
    assert.equal(started, 1);
    assert.equal(engine.isPlaying(), true);
    ctx.currentTime = 0.5;
    runFrame();
    assert.ok(times.length > 0);
    assert.ok(Math.abs(engine.currentTime() - 0.475) < 1e-6);
    const paused = engine.pause();
    assert.ok(paused > 0.4 && paused < 0.6);
    assert.equal(engine.isPlaying(), false);
    ctx.currentTime = 1.0;
    await engine.play(0, 1, { onEnded: () => { ended += 1; } });
    engine.setParams(paramsForPreset('dry'), false);
    assert.equal(engine.enabled, false);
    ctx.currentTime = 2.2;
    runFrame();
    assert.equal(ended, 1);
    assert.equal(engine.isPlaying(), false);
    engine.destroy();
    assert.equal(ctx.closed, true);
  } finally {
    if (previousAudio === undefined) delete globalThis.AudioContext;
    else globalThis.AudioContext = previousAudio;
    globalThis.requestAnimationFrame = previousRaf;
    globalThis.cancelAnimationFrame = previousCancel;
  }
});
