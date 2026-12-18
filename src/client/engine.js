/**
 * Browser audio engine: live preview through a Web Audio effect chain and
 * offline rendering for WAV export. No network or Node APIs are used here.
 */
import {
  clonePcm,
  createPcm,
  dbToGain,
  pcmFromAudioBuffer,
  pcmToAudioBuffer,
} from '../shared/pcm.js';

// Two DynamicsCompressorNode instances (compressor + limiter) each look
// ahead by 6 ms in Chromium. Offline export removes that fixed lead-in so the
// exported waveform stays aligned with the edit timeline.
const COMPRESSOR_LOOKAHEAD_SECONDS = 0.006;

function makeImpulseResponse(ctx, decaySeconds) {
  const rate = ctx.sampleRate;
  const length = Math.max(1, Math.round(Math.max(0.05, decaySeconds) * rate));
  const impulse = ctx.createBuffer(2, length, rate);
  let seed = 0x9e3779b9;
  const nextNoise = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return (seed / 0x80000000) - 1;
  };
  for (let channel = 0; channel < 2; channel++) {
    const data = impulse.getChannelData(channel);
    for (let i = 0; i < length; i++) {
      const t = i / length;
      const envelope = Math.pow(1 - t, 2.2);
      // A short pre-delay keeps the onset from sounding like a click.
      const preDelay = i < Math.min(length, Math.round(rate * 0.012)) ? i / Math.max(1, Math.round(rate * 0.012)) : 1;
      data[i] = nextNoise() * envelope * 0.6 * preDelay;
    }
  }
  return impulse;
}

/**
 * Builds a native Web Audio effect chain. Every node stays connected so the
 * same object can be updated while previewing and reused for offline render.
 */
export function buildEffectGraph(ctx, params) {
  const input = ctx.createGain();
  const output = ctx.createGain();

  const highpass = ctx.createBiquadFilter();
  highpass.type = 'highpass';
  highpass.Q.value = 0.707;

  const low = ctx.createBiquadFilter();
  low.type = 'lowshelf';
  low.frequency.value = 220;

  const mid = ctx.createBiquadFilter();
  mid.type = 'peaking';
  mid.frequency.value = 1000;
  mid.Q.value = 0.9;

  const high = ctx.createBiquadFilter();
  high.type = 'highshelf';
  high.frequency.value = 6500;

  // Static sibilance band (7.5 kHz) for ASMR: a gentle peaking cut tames
  // "s/sh" harshness, while a small boost adds scratchy trigger detail.
  const sibilance = ctx.createBiquadFilter();
  sibilance.type = 'peaking';
  sibilance.frequency.value = 7500;
  sibilance.Q.value = 1.0;

  const compressor = ctx.createDynamicsCompressor();
  compressor.knee.value = 12;
  compressor.attack.value = 0.01;
  compressor.release.value = 0.15;

  const dry = ctx.createGain();
  const convolver = ctx.createConvolver();
  const reverbWet = ctx.createGain();

  const delay = ctx.createDelay(2);
  const feedback = ctx.createGain();
  const delayWet = ctx.createGain();

  const master = ctx.createGain();
  const limiter = ctx.createDynamicsCompressor();
  limiter.knee.value = 0;
  limiter.attack.value = 0.003;
  limiter.release.value = 0.06;

  input.connect(highpass);
  highpass.connect(low);
  low.connect(mid);
  mid.connect(high);
  high.connect(sibilance);
  sibilance.connect(compressor);

  compressor.connect(dry);
  dry.connect(master);

  compressor.connect(convolver);
  convolver.connect(reverbWet);
  reverbWet.connect(master);

  compressor.connect(delay);
  delay.connect(delayWet);
  delayWet.connect(master);
  delay.connect(feedback);
  feedback.connect(delay);

  master.connect(limiter);
  limiter.connect(output);

  let lastDecay = -1;

  function update(next) {
    const p = next;
    highpass.frequency.value = p.hpHz > 20 ? p.hpHz : 10;
    low.gain.value = p.lowDb;
    mid.gain.value = p.midDb;
    high.gain.value = p.highDb;
    sibilance.gain.value = p.sibDb || 0;

    compressor.threshold.value = p.compThreshold;
    compressor.ratio.value = p.compEnabled ? p.compRatio : 1;

    dry.gain.value = 1;
    reverbWet.gain.value = p.reverbWet;
    delay.delayTime.value = p.delayTime;
    feedback.gain.value = p.delayFeedback;
    delayWet.gain.value = p.delayWet;
    master.gain.value = dbToGain(p.outputDb);

    limiter.threshold.value = p.limiter ? -1 : 0;
    limiter.ratio.value = p.limiter ? 20 : 1;

    if (p.reverbWet > 0 && Math.abs(p.reverbDecay - lastDecay) > 0.005) {
      convolver.buffer = makeImpulseResponse(ctx, p.reverbDecay);
      lastDecay = p.reverbDecay;
    }
  }

  const nodes = {
    input, output, highpass, low, mid, high, sibilance, compressor, dry, convolver, reverbWet,
    delay, feedback, delayWet, master, limiter,
  };

  function disconnect() {
    for (const node of Object.values(nodes)) {
      try { node.disconnect(); } catch { /* already disconnected */ }
    }
  }

  update(params);
  return { nodes, input, output, update, disconnect };
}

/** Extra time rendered for effect tails so echoes and reverb are not clipped. */
export function effectTailSeconds(params, enabled) {
  if (!enabled) return 0;
  let tail = 0;
  if (params.reverbWet > 0.005) tail += Math.min(5, params.reverbDecay);
  if (params.delayWet > 0.005) {
    const feedback = Math.max(0.001, Math.min(0.95, params.delayFeedback));
    const repeats = feedback > 0.01 ? Math.log(0.001) / Math.log(feedback) : 1;
    tail += Math.min(4, repeats * params.delayTime);
  }
  return Math.min(6, tail);
}

export async function renderProcessedPcm(pcm, params, enabled = true) {
  if (!enabled) return clonePcm(pcm);
  const Offline = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
  if (!Offline) {
    const error = new Error('Offline audio rendering is not available');
    error.code = 'OFFLINE_AUDIO_UNSUPPORTED';
    throw error;
  }
  const tail = effectTailSeconds(params, enabled);
  const latencyFrames = 2 * Math.ceil(COMPRESSOR_LOOKAHEAD_SECONDS * pcm.sampleRate);
  const tailFrames = Math.ceil(tail * pcm.sampleRate);
  const outputFrames = pcm.length + tailFrames;
  const ctx = new Offline(2, outputFrames + latencyFrames, pcm.sampleRate);
  const graph = buildEffectGraph(ctx, params);
  const buffer = ctx.createBuffer(pcm.channels.length, pcm.length, pcm.sampleRate);
  for (let c = 0; c < pcm.channels.length; c++) buffer.copyToChannel(pcm.channels[c], c);
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  source.connect(graph.input);
  graph.output.connect(ctx.destination);
  source.start(0);
  const rendered = await ctx.startRendering();
  const channels = [];
  for (let c = 0; c < rendered.numberOfChannels; c++) {
    channels.push(rendered.getChannelData(c).slice(latencyFrames, latencyFrames + outputFrames));
  }
  return createPcm(pcm.sampleRate, channels);
}

/**
 * Live preview engine. WaveSurfer is used only to draw the waveform and cursor;
 * audible preview runs through this engine so effects are heard in real time.
 */
export class StudioEngine {
  constructor() {
    this.ctx = null;
    this.graph = null;
    this.pcm = null;
    this.audioBuffer = null;
    this.params = null;
    this.enabled = true;
    this.playing = null;
    this.position = 0;
  }

  async ensureContext() {
    if (!this.ctx) {
      const Ctor = globalThis.AudioContext || globalThis.webkitAudioContext;
      if (!Ctor) {
        const error = new Error('Web Audio is not available');
        error.code = 'WEBAUDIO_UNSUPPORTED';
        throw error;
      }
      this.ctx = new Ctor({ latencyHint: 'interactive' });
    }
    if (this.ctx.state === 'suspended') await this.ctx.resume();
    return this.ctx;
  }

  async decodeToPcm(bytes) {
    const ctx = await this.ensureContext();
    const copy = bytes instanceof ArrayBuffer ? bytes.slice(0) : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    const audioBuffer = await ctx.decodeAudioData(copy);
    return pcmFromAudioBuffer(audioBuffer);
  }

  setPcm(pcm) {
    this.stopSource();
    this.pcm = pcm;
    this.audioBuffer = null;
    this.position = 0;
  }

  setParams(params, enabled) {
    const wasEnabled = this.enabled;
    this.params = params;
    this.enabled = enabled;
    if (this.graph) this.graph.update(params);
    if (this.playing && wasEnabled !== enabled) {
      const current = this.currentTime();
      const playing = this.playing;
      this.stopSource();
      this._start(current, playing.to, playing.callbacks);
    }
  }

  _ensureGraph() {
    if (!this.ctx) return null;
    if (!this.graph) {
      this.graph = buildEffectGraph(this.ctx, this.params);
      this.graph.output.connect(this.ctx.destination);
    }
    return this.graph;
  }

  async play(fromSeconds, toSeconds, callbacks = {}) {
    const ctx = await this.ensureContext();
    if (!this.pcm || this.pcm.length === 0) return false;
    this.stopSource();
    if (!this.audioBuffer) this.audioBuffer = pcmToAudioBuffer(this.pcm, ctx);
    const from = Math.max(0, Math.min(fromSeconds, this.pcm.length / this.pcm.sampleRate));
    const to = Math.max(from + 0.01, Math.min(toSeconds, this.pcm.length / this.pcm.sampleRate));
    this.position = from;
    this._start(from, to, callbacks);
    return true;
  }

  _start(from, to, callbacks) {
    const ctx = this.ctx;
    if (!ctx || !this.audioBuffer) return;
    const source = ctx.createBufferSource();
    source.buffer = this.audioBuffer;
    if (this.enabled) {
      const graph = this._ensureGraph();
      graph.update(this.params);
      source.connect(graph.input);
    } else {
      source.connect(ctx.destination);
    }
    const startAt = ctx.currentTime + 0.025;
    const duration = Math.max(0.01, to - from);
    try {
      source.start(startAt, from, duration);
    } catch {
      source.start(startAt);
    }
    const state = {
      source, from, to, startAt, callbacks,
      raf: null,
    };
    this.playing = state;
    const tick = () => {
      if (this.playing !== state) return;
      const current = Math.min(to, from + Math.max(0, ctx.currentTime - startAt));
      this.position = current;
      if (typeof callbacks.onTime === 'function') callbacks.onTime(current);
      if (current >= to - 0.008) {
        this.stopSource();
        if (typeof callbacks.onEnded === 'function') callbacks.onEnded(to);
        return;
      }
      state.raf = requestAnimationFrame(tick);
    };
    state.raf = requestAnimationFrame(tick);
    if (typeof callbacks.onStarted === 'function') callbacks.onStarted();
  }

  currentTime() {
    if (!this.playing || !this.ctx) return this.position;
    const state = this.playing;
    return Math.min(state.to, state.from + Math.max(0, this.ctx.currentTime - state.startAt));
  }

  isPlaying() {
    return !!this.playing;
  }

  stopSource() {
    const state = this.playing;
    this.playing = null;
    if (!state) return;
    if (state.raf) cancelAnimationFrame(state.raf);
    try { state.source.onended = null; state.source.stop(); } catch { /* already stopped */ }
    try { state.source.disconnect(); } catch { /* already disconnected */ }
  }

  pause() {
    const at = this.currentTime();
    this.position = at;
    this.stopSource();
    return at;
  }

  stop() {
    this.position = 0;
    this.stopSource();
  }

  destroy() {
    this.stopSource();
    if (this.graph) {
      this.graph.disconnect();
      this.graph = null;
    }
    if (this.ctx) {
      try { this.ctx.close(); } catch { /* already closed */ }
      this.ctx = null;
    }
    this.audioBuffer = null;
    this.pcm = null;
  }
}

/**
 * Lossless PCM capture. MediaRecorder's Opus/WebM pipeline is convenient but
 * lossy; ASMR detail benefits from taking the float32 samples straight out of
 * the Web Audio graph through an AudioWorklet.
 */
export const PCM_WORKLET_SOURCE = `
class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const opts = (options && options.processorOptions) || {};
    this.chunkFrames = Math.max(128, opts.chunkFrames || 4096);
    this.buffers = null;
    this.positions = null;
    this.port.onmessage = (event) => {
      if (event.data === 'stop') {
        this.flush();
        this.port.postMessage({ type: 'done' });
      }
    };
  }
  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0) return true;
    const channelCount = input.length;
    if (!this.buffers || this.buffers.length !== channelCount) {
      this.buffers = [];
      this.positions = new Array(channelCount).fill(0);
      for (let c = 0; c < channelCount; c++) this.buffers.push(new Float32Array(this.chunkFrames));
    }
    const frames = input[0].length;
    let offset = 0;
    while (offset < frames) {
      const room = this.chunkFrames - this.positions[0];
      const take = Math.min(room, frames - offset);
      for (let c = 0; c < channelCount; c++) {
        this.buffers[c].set(input[c].subarray(offset, offset + take), this.positions[c]);
      }
      for (let c = 0; c < channelCount; c++) this.positions[c] += take;
      offset += take;
      if (this.positions[0] >= this.chunkFrames) this.flush();
    }
    return true;
  }
  flush() {
    if (!this.buffers || !this.positions || this.positions[0] === 0) return;
    const frames = this.positions[0];
    const channels = [];
    for (let c = 0; c < this.buffers.length; c++) {
      channels.push(this.buffers[c].slice(0, frames));
    }
    this.port.postMessage({ type: 'chunk', channels, sampleRate });
    for (let c = 0; c < this.positions.length; c++) this.positions[c] = 0;
  }
}
registerProcessor('pcm-capture', PcmCaptureProcessor);
`;

const workletLoadedContexts = new WeakSet();

export async function createPcmCapture(ctx, { onChunk } = {}) {
  if (!ctx || !ctx.audioWorklet || typeof AudioWorkletNode !== 'function') return null;
  if (!workletLoadedContexts.has(ctx)) {
    const blob = new Blob([PCM_WORKLET_SOURCE], { type: 'application/javascript' });
    const url = URL.createObjectURL(blob);
    try {
      await ctx.audioWorklet.addModule(url);
    } finally {
      URL.revokeObjectURL(url);
    }
    workletLoadedContexts.add(ctx);
  }
  const node = new AudioWorkletNode(ctx, 'pcm-capture', {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    outputChannelCount: [1],
    channelCount: 2,
    channelCountMode: 'explicit',
    channelInterpretation: 'speakers',
    processorOptions: { chunkFrames: 4096 },
  });
  const chunks = [];
  let sampleRate = ctx.sampleRate;
  let doneResolve = null;
  node.port.onmessage = (event) => {
    const data = event.data;
    if (!data) return;
    if (data.type === 'chunk') {
      chunks.push(data.channels);
      if (data.sampleRate) sampleRate = data.sampleRate;
      if (typeof onChunk === 'function') {
        try { onChunk({ channels: data.channels, sampleRate: data.sampleRate || sampleRate }); } catch { /* observer failures must not break capture */ }
      }
    } else if (data.type === 'done') {
      const resolve = doneResolve;
      doneResolve = null;
      if (resolve) resolve();
    }
  };
  function assemble() {
    const channelCount = chunks.length ? chunks[0].length : 0;
    let total = 0;
    for (const chunk of chunks) total += chunk[0].length;
    if (!total || !channelCount) return null;
    const channels = Array.from({ length: channelCount }, () => new Float32Array(total));
    let offset = 0;
    for (const chunk of chunks) {
      for (let c = 0; c < channelCount; c++) channels[c].set(chunk[c], offset);
      offset += chunk[0].length;
    }
    return createPcm(sampleRate, channels);
  }
  return {
    node,
    stop() {
      return new Promise((resolve) => {
        doneResolve = () => resolve(assemble());
        try {
          node.port.postMessage('stop');
        } catch {
          resolve(assemble());
        }
      });
    },
  };
}
