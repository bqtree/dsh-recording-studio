/**
 * Waveform peak pyramid and viewport queries.
 *
 * A pyramid stores min/max per bucket at baseBucket, then groups `factor`
 * buckets per level. Rendering only asks for the visible columns: far zoom
 * reads a coarse level, close zoom reads the base level, and when a column
 * spans fewer samples than baseBucket it scans the raw PCM window directly.
 * This keeps redraws independent of total file length.
 */
import { clamp } from './timeline.js';

export const DEFAULT_BASE_BUCKET = 256;
export const DEFAULT_FACTOR = 4;

function emptyChannelBuckets(count) {
  const mins = new Float32Array(count);
  const maxs = new Float32Array(count);
  mins.fill(Infinity);
  maxs.fill(-Infinity);
  return { min: mins, max: maxs };
}

/**
 * Build a multi-resolution peak pyramid from a PCM object
 * `{ sampleRate, channels: Float32Array[] }`.
 */
export function buildPeakPyramid(pcm, { baseBucket = DEFAULT_BASE_BUCKET, factor = DEFAULT_FACTOR, maxLevels = 12 } = {}) {
  if (!pcm || !Array.isArray(pcm.channels) || !pcm.channels.length) {
    return { frames: 0, sampleRate: 0, baseBucket, factor, levels: [] };
  }
  if (!(baseBucket >= 1) || !(factor >= 2) || !Number.isInteger(factor)) {
    throw new RangeError('Peak pyramid requires baseBucket >= 1 and integer factor >= 2');
  }
  const frames = pcm.channels[0].length || 0;
  const sampleRate = pcm.sampleRate || 0;
  const baseChannels = pcm.channels.map((channel) => {
    const bucketCount = Math.ceil(channel.length / baseBucket);
    const mins = new Float32Array(bucketCount);
    const maxs = new Float32Array(bucketCount);
    for (let b = 0; b < bucketCount; b++) {
      const start = b * baseBucket;
      const end = Math.min(channel.length, start + baseBucket);
      let min = Infinity;
      let max = -Infinity;
      for (let i = start; i < end; i++) {
        const v = channel[i];
        if (v < min) min = v;
        if (v > max) max = v;
      }
      if (min === Infinity) { min = 0; max = 0; }
      mins[b] = min;
      maxs[b] = max;
    }
    return { min: mins, max: maxs };
  });
  const levels = [{ bucketSize: baseBucket, channels: baseChannels }];
  let prev = baseChannels;
  for (let level = 1; level < maxLevels; level++) {
    const prevCount = prev[0] ? prev[0].min.length : 0;
    if (prevCount <= 1) break;
    const nextCount = Math.ceil(prevCount / factor);
    const next = prev.map((channel) => {
      const { min: mins, max: maxs } = emptyChannelBuckets(nextCount);
      for (let b = 0; b < nextCount; b++) {
        let min = Infinity;
        let max = -Infinity;
        const from = b * factor;
        const to = Math.min(prevCount, from + factor);
        for (let i = from; i < to; i++) {
          if (channel.min[i] < min) min = channel.min[i];
          if (channel.max[i] > max) max = channel.max[i];
        }
        if (min === Infinity) { min = 0; max = 0; }
        mins[b] = min;
        maxs[b] = max;
      }
      return { min: mins, max: maxs };
    });
    levels.push({ bucketSize: baseBucket * factor ** level, channels: next });
    prev = next;
  }
  return { frames, sampleRate, baseBucket, factor, levels };
}

/** Scan raw samples for one column [from, to) across all channels. */
function rawColumn(pcm, from, to) {
  let pos = 0;
  let neg = 0;
  for (let c = 0; c < pcm.channels.length; c++) {
    const channel = pcm.channels[c];
    for (let i = from; i < to; i++) {
      const v = channel[i];
      if (v > pos) pos = v;
      const a = -v;
      if (a > neg) neg = a;
    }
  }
  return { pos, neg };
}

/**
 * Positive/negative peak magnitude per output column for a visible range.
 * Returns { pos, neg, peak } as Float32Arrays of length `width`.
 */
export function queryPeakColumns(pcm, pyramid, startSec, endSec, width) {
  const outPos = new Float32Array(Math.max(0, width | 0));
  const outNeg = new Float32Array(Math.max(0, width | 0));
  const outPeak = new Float32Array(Math.max(0, width | 0));
  if (!pcm || !pyramid || !(width > 0) || !(pcm.length > 0) || !(pcm.sampleRate > 0)) {
    return { pos: outPos, neg: outNeg, peak: outPeak };
  }
  const frames = pcm.length;
  const duration = frames / pcm.sampleRate;
  const t0 = clamp(Math.min(startSec, endSec), 0, duration);
  const t1 = clamp(Math.max(startSec, endSec), 0, duration);
  if (!(t1 > t0)) return { pos: outPos, neg: outNeg, peak: outPeak };
  const framesSpan = (t1 - t0) * pcm.sampleRate;
  const samplesPerColumn = framesSpan / width;
  const levels = pyramid.levels || [];
  let chosen = null;
  if (samplesPerColumn >= (pyramid.baseBucket || Infinity)) {
    for (const level of levels) {
      if (level.bucketSize <= samplesPerColumn) chosen = level;
      else break;
    }
    if (!chosen) chosen = levels[0] || null;
  }
  for (let x = 0; x < width; x++) {
    const startSample = Math.floor((t0 + ((t1 - t0) * x) / width) * pcm.sampleRate);
    const endSample = Math.max(startSample + 1, Math.floor((t0 + ((t1 - t0) * (x + 1)) / width) * pcm.sampleRate));
    const from = clamp(startSample, 0, frames - 1);
    const to = clamp(endSample, from + 1, frames);
    let pos = 0;
    let neg = 0;
    if (chosen) {
      const bucketSize = chosen.bucketSize;
      const firstBucket = Math.floor(from / bucketSize);
      const lastBucket = Math.floor((to - 1) / bucketSize);
      for (let c = 0; c < chosen.channels.length; c++) {
        const mins = chosen.channels[c].min;
        const maxs = chosen.channels[c].max;
        const len = mins.length;
        for (let b = firstBucket; b <= lastBucket && b < len; b++) {
          if (maxs[b] > pos) pos = maxs[b];
          const n = -mins[b];
          if (n > neg) neg = n;
        }
      }
    } else {
      const column = rawColumn(pcm, from, to);
      pos = column.pos;
      neg = column.neg;
    }
    outPos[x] = pos;
    outNeg[x] = neg;
    outPeak[x] = Math.max(pos, neg);
  }
  return { pos: outPos, neg: outNeg, peak: outPeak };
}

/**
 * Compact peak summary (value 0..1 per bucket, max across channels) stored
 * in asset metadata for library waveform thumbnails. This scans the source
 * once and does not build a pyramid, so cards can render before any detailed
 * analysis exists.
 */
export function summarizePeaks(pcm, buckets = 256) {
  const count = Math.max(1, Math.min(512, Math.floor(Number(buckets) || 256)));
  const out = new Array(count).fill(0);
  if (!pcm || !Array.isArray(pcm.channels) || !pcm.channels.length || !(pcm.length > 0)) return out;
  for (let b = 0; b < count; b++) {
    const from = Math.floor((b * pcm.length) / count);
    const to = Math.max(from + 1, Math.floor(((b + 1) * pcm.length) / count));
    let peak = 0;
    for (let c = 0; c < pcm.channels.length; c++) {
      const channel = pcm.channels[c];
      const end = Math.min(channel.length, to);
      for (let i = from; i < end; i++) {
        const value = Math.abs(channel[i]);
        if (value > peak) peak = value;
      }
    }
    out[b] = Math.round(Math.max(0, Math.min(1, peak)) * 10000) / 10000;
  }
  return out;
}
