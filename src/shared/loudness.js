/**
 * ITU-R BS.1770 style integrated loudness for the ASMR loudness button.
 * K-weighting is built from the standard analog prototypes, so it works at
 * 44.1 kHz, 48 kHz and other sample rates rather than only at one rate.
 */
import { applyGainDbPcm, clonePcm, pcmDuration, pcmPeakDb } from './pcm.js';

export const LUFS_TARGETS = Object.freeze([-14, -16, -18]);
export const DEFAULT_LUFS_TARGET = -16;

function kWeightingCoefficients(sampleRate) {
  const fs = sampleRate;
  // Stage 1: high-shelf pre-filter (head-related acoustic weighting).
  const f0 = 1681.974450955533;
  const G = 3.999843853973347;
  const Q = 0.7071752369554196;
  const K = Math.tan(Math.PI * f0 / fs);
  const Vh = Math.pow(10, G / 20);
  const Vb = Math.pow(Vh, 0.4996667741545416);
  const a0 = 1 + K / Q + K * K;
  const shelf = {
    b: [
      (Vh + Vb * K / Q + K * K) / a0,
      2 * (K * K - Vh) / a0,
      (Vh - Vb * K / Q + K * K) / a0,
    ],
    a: [
      1,
      2 * (K * K - 1) / a0,
      (1 - K / Q + K * K) / a0,
    ],
  };
  // Stage 2: RLB high-pass weighting.
  const f1 = 38.13547087602444;
  const Q1 = 0.5003270373238773;
  const K1 = Math.tan(Math.PI * f1 / fs);
  const d0 = 1 + K1 / Q1 + K1 * K1;
  const highpass = {
    b: [1 / d0, -2 / d0, 1 / d0],
    a: [1, 2 * (K1 * K1 - 1) / d0, (1 - K1 / Q1 + K1 * K1) / d0],
  };
  return { shelf, highpass };
}

function biquad(samples, coeff) {
  const out = new Float32Array(samples.length);
  const [b0, b1, b2] = coeff.b;
  const [a0, a1, a2] = coeff.a;
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < samples.length; i++) {
    const x = samples[i];
    const y = (b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
    out[i] = y;
    x2 = x1;
    x1 = x;
    y2 = y1;
    y1 = y;
  }
  return out;
}

function loudnessOfPower(power) {
  return power > 0 ? -0.691 + 10 * Math.log10(power) : -Infinity;
}

/**
 * Integrated loudness in LUFS. A clip shorter than one 400 ms block is
 * measured as a single block.
 */
export function measureLufs(pcm) {
  if (!pcm || pcm.length === 0) return -Infinity;
  const coeff = kWeightingCoefficients(pcm.sampleRate);
  const weighted = pcm.channels.map((channel) => biquad(biquad(channel, coeff.shelf), coeff.highpass));
  const block = Math.min(pcm.length, Math.max(1, Math.round(0.4 * pcm.sampleRate)));
  const hop = Math.max(1, Math.round(0.1 * pcm.sampleRate));
  const starts = [];
  if (pcm.length <= block) starts.push(0);
  else for (let start = 0; start + block <= pcm.length; start += hop) starts.push(start);
  const powers = [];
  for (const start of starts) {
    let sum = 0;
    for (const channel of weighted) {
      let channelSum = 0;
      for (let i = start; i < start + block; i++) {
        const v = channel[i] || 0;
        channelSum += v * v;
      }
      sum += channelSum / block;
    }
    powers.push(sum);
  }
  const loudness = powers.map(loudnessOfPower);
  const absoluteGated = powers.filter((_, i) => loudness[i] > -70);
  if (!absoluteGated.length) return -Infinity;
  const ungatedMean = absoluteGated.reduce((a, b) => a + b, 0) / absoluteGated.length;
  const relativeThreshold = loudnessOfPower(ungatedMean) - 10;
  const relativeGated = powers.filter((_, i) => loudness[i] > -70 && loudness[i] > relativeThreshold);
  if (!relativeGated.length) return -Infinity;
  const mean = relativeGated.reduce((a, b) => a + b, 0) / relativeGated.length;
  return loudnessOfPower(mean);
}

export function normalizeLoudnessPcm(pcm, targetLufs = DEFAULT_LUFS_TARGET) {
  const lufsBefore = measureLufs(pcm);
  if (!Number.isFinite(lufsBefore)) {
    return { pcm: clonePcm(pcm), lufsBefore, lufsAfter: lufsBefore, gainDb: 0, peakDb: pcmPeakDb(pcm) };
  }
  const gainDb = targetLufs - lufsBefore;
  const next = applyGainDbPcm(pcm, 0, pcmDuration(pcm), gainDb);
  return {
    pcm: next,
    lufsBefore,
    lufsAfter: measureLufs(next),
    gainDb,
    peakDb: pcmPeakDb(next),
  };
}

/**
 * Align a finished mix to the LUFS target, holding peaks at or below the
 * ceiling. Used by both WAV export paths in the UI.
 */
export function alignExportLoudness(pcm, targetLufs = DEFAULT_LUFS_TARGET, ceilingDb = -1) {
  const lufs = measureLufs(pcm);
  if (!Number.isFinite(lufs)) return clonePcm(pcm);
  let gainDb = Number(targetLufs) - lufs;
  const peakDb = pcmPeakDb(pcm);
  if (peakDb + gainDb > ceilingDb) gainDb = ceilingDb - peakDb;
  if (!Number.isFinite(gainDb) || Math.abs(gainDb) < 0.05) return clonePcm(pcm);
  return applyGainDbPcm(pcm, 0, pcmDuration(pcm), gainDb);
}
