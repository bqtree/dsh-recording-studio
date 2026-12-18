/**
 * Pure helpers for recording checkpoints and crash recovery.
 * PCM drafts are stored as interleaved little-endian float32 frames.
 */
import { createPcm } from './pcm.js';

export function interleavePcmChunks(chunks) {
  if (!Array.isArray(chunks) || chunks.length === 0) {
    return { buffer: new ArrayBuffer(0), frames: 0, channels: 0, sampleRate: 0 };
  }
  let channelCount = 1;
  let sampleRate = 0;
  let totalFrames = 0;
  for (const chunk of chunks) {
    if (!chunk || !Array.isArray(chunk.channels) || !chunk.channels.length) continue;
    channelCount = Math.max(channelCount, chunk.channels.length);
    if (!sampleRate && chunk.sampleRate) sampleRate = chunk.sampleRate;
    totalFrames += chunk.channels[0]?.length || 0;
  }
  const out = new Float32Array(totalFrames * channelCount);
  let offset = 0;
  for (const chunk of chunks) {
    if (!chunk || !Array.isArray(chunk.channels) || !chunk.channels.length) continue;
    const frames = chunk.channels[0].length;
    for (let i = 0; i < frames; i++) {
      for (let c = 0; c < channelCount; c++) {
        const source = chunk.channels[Math.min(c, chunk.channels.length - 1)];
        out[(offset + i) * channelCount + c] = source ? source[i] || 0 : 0;
      }
    }
    offset += frames;
  }
  return { buffer: out.buffer, frames: totalFrames, channels: channelCount, sampleRate };
}

export function assemblePcmChunks(chunks) {
  const { buffer, frames, channels, sampleRate } = interleavePcmChunks(chunks);
  if (!frames || !channels || !sampleRate) return null;
  const interleaved = new Float32Array(buffer);
  const data = Array.from({ length: channels }, () => new Float32Array(frames));
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < channels; c++) data[c][i] = interleaved[i * channels + c];
  }
  return createPcm(sampleRate, data);
}

export function deinterleaveFloat32Draft(bytes, channels, sampleRate) {
  if (!(bytes instanceof Uint8Array)) throw new Error('录音草稿数据无效');
  const channelCount = Number(channels);
  const rate = Number(sampleRate);
  if (!Number.isInteger(channelCount) || channelCount < 1 || channelCount > 32) throw new Error('录音草稿声道信息无效');
  if (!Number.isFinite(rate) || rate <= 0) throw new Error('录音草稿采样率无效');
  const frames = Math.floor(bytes.byteLength / (4 * channelCount));
  if (!(frames > 0)) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const data = Array.from({ length: channelCount }, () => new Float32Array(frames));
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < channelCount; c++) {
      data[c][i] = view.getFloat32((i * channelCount + c) * 4, true);
    }
  }
  return createPcm(rate, data);
}
