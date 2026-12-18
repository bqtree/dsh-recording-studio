/**
 * Small, dependency-free PCM helpers shared by the studio UI and its tests.
 *
 * A PCM object is { sampleRate, length, channels: Float32Array[] }, with all
 * channels the same length and samples in [-1, 1].
 */

export function createPcm(sampleRate, channels) {
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) throw new Error('Invalid sample rate');
  if (!Array.isArray(channels) || channels.length === 0) throw new Error('At least one channel is required');
  const length = channels[0].length;
  for (const channel of channels) {
    if (!(channel instanceof Float32Array)) throw new Error('Channels must be Float32Array');
    if (channel.length !== length) throw new Error('Channel lengths differ');
  }
  return { sampleRate, length, channels };
}

export function clonePcm(pcm) {
  return createPcm(pcm.sampleRate, pcm.channels.map((channel) => channel.slice()));
}

/**
 * Append one PCM after another. Both must share a sample rate; if channel
 * counts differ, the missing side is filled from its first channel (mono is
 * duplicated to stereo, stereo is reduced to its first channel for a mono
 * target). Returns a fresh PCM object; inputs are never mutated.
 */
export function concatPcm(first, second) {
  if (!first || !second) throw new Error('Both PCM inputs are required');
  if (first.sampleRate !== second.sampleRate) throw new Error('Sample rates must match to concatenate');
  const channelCount = Math.max(first.channels.length, second.channels.length);
  const channels = [];
  for (let c = 0; c < channelCount; c++) {
    const a = first.channels[c] || first.channels[0];
    const b = second.channels[c] || second.channels[0];
    const joined = new Float32Array(first.length + second.length);
    joined.set(a, 0);
    joined.set(b, first.length);
    channels.push(joined);
  }
  return createPcm(first.sampleRate, channels);
}

export function pcmDuration(pcm) {
  return pcm.length / pcm.sampleRate;
}

export function clampTime(pcm, seconds) {
  if (!Number.isFinite(seconds)) return 0;
  return Math.min(pcmDuration(pcm), Math.max(0, seconds));
}

export function timeToSample(pcm, seconds) {
  return Math.min(pcm.length, Math.max(0, Math.round(clampTime(pcm, seconds) * pcm.sampleRate)));
}

export function dbToGain(db) {
  return Math.pow(10, db / 20);
}

export function gainToDb(gain) {
  return gain > 0 ? 20 * Math.log10(gain) : -Infinity;
}

/** Peak level in dBFS; silence is -Infinity. */
export function pcmPeakDb(pcm) {
  let peak = 0;
  for (const channel of pcm.channels) {
    for (let i = 0; i < channel.length; i++) {
      const value = Math.abs(channel[i]);
      if (value > peak) peak = value;
    }
  }
  return gainToDb(peak);
}

export function pcmRmsDb(pcm) {
  let sum = 0;
  let count = 0;
  for (const channel of pcm.channels) {
    for (let i = 0; i < channel.length; i++) {
      const value = channel[i];
      sum += value * value;
    }
    count += channel.length;
  }
  return count ? gainToDb(Math.sqrt(sum / count)) : -Infinity;
}

export function slicePcm(pcm, startSeconds, endSeconds) {
  const start = timeToSample(pcm, startSeconds);
  const end = Math.max(start, timeToSample(pcm, endSeconds));
  return createPcm(pcm.sampleRate, pcm.channels.map((channel) => channel.slice(start, end)));
}

export function deleteRangePcm(pcm, startSeconds, endSeconds) {
  const start = timeToSample(pcm, startSeconds);
  const end = Math.max(start, timeToSample(pcm, endSeconds));
  if (end <= start) return clonePcm(pcm);
  return createPcm(
    pcm.sampleRate,
    pcm.channels.map((channel) => {
      const next = new Float32Array(channel.length - (end - start));
      next.set(channel.subarray(0, start), 0);
      next.set(channel.subarray(end), start);
      return next;
    }),
  );
}

export function silenceRangePcm(pcm, startSeconds, endSeconds) {
  const start = timeToSample(pcm, startSeconds);
  const end = Math.max(start, timeToSample(pcm, endSeconds));
  const next = clonePcm(pcm);
  for (const channel of next.channels) channel.fill(0, start, end);
  return next;
}

export function applyFadePcm(pcm, fadeInSeconds = 0, fadeOutSeconds = 0) {
  const next = clonePcm(pcm);
  const inSamples = Math.min(pcm.length, Math.max(0, Math.round(fadeInSeconds * pcm.sampleRate)));
  const outSamples = Math.min(pcm.length, Math.max(0, Math.round(fadeOutSeconds * pcm.sampleRate)));
  for (const channel of next.channels) {
    for (let i = 0; i < inSamples; i++) {
      channel[i] *= inSamples <= 1 ? 0 : i / (inSamples - 1);
    }
    for (let i = 0; i < outSamples; i++) {
      const index = channel.length - 1 - i;
      channel[index] *= outSamples <= 1 ? 0 : i / (outSamples - 1);
    }
  }
  return next;
}

export function applyGainDbPcm(pcm, startSeconds, endSeconds, db) {
  const next = clonePcm(pcm);
  const gain = dbToGain(db);
  const start = timeToSample(pcm, startSeconds);
  const end = Math.max(start, timeToSample(pcm, endSeconds));
  for (const channel of next.channels) {
    for (let i = start; i < end; i++) channel[i] *= gain;
  }
  return next;
}

export function normalizePcm(pcm, targetDb = -1) {
  const peakDb = pcmPeakDb(pcm);
  if (!Number.isFinite(peakDb) || peakDb <= -120) return clonePcm(pcm);
  const gain = dbToGain(targetDb - peakDb);
  const next = clonePcm(pcm);
  for (const channel of next.channels) {
    for (let i = 0; i < channel.length; i++) {
      const value = channel[i] * gain;
      channel[i] = Math.max(-1, Math.min(1, value));
    }
  }
  return next;
}

export function pcmBytes(pcm) {
  return pcm.channels.length * pcm.length * 4;
}

export function pcmFromAudioBuffer(audioBuffer) {
  const channels = [];
  for (let c = 0; c < audioBuffer.numberOfChannels; c++) {
    channels.push(audioBuffer.getChannelData(c).slice());
  }
  return createPcm(audioBuffer.sampleRate, channels);
}

export function pcmToAudioBuffer(pcm, audioContext) {
  const buffer = audioContext.createBuffer(pcm.channels.length, pcm.length, pcm.sampleRate);
  for (let c = 0; c < pcm.channels.length; c++) buffer.copyToChannel(pcm.channels[c], c);
  return buffer;
}
