/**
 * Pure PCM mixdown for the multi-track workbench. Tracks and clips are mixed
 * with track/clip gain, track pan, mute/solo, clip fades and channel selection.
 * The result is a stereo PCM ready for preview (StudioEngine) or offline
 * master processing (existing renderProcessedPcm + loudness/WAV helpers).
 */
import { createPcm, dbToGain } from './pcm.js';
import { effectiveAudible, projectDurationSec } from './project-model.js';

function getAsset(assetPcms, assetId) {
  if (assetPcms instanceof Map) return assetPcms.get(assetId);
  return assetPcms ? assetPcms[assetId] : undefined;
}

export function mixProjectToPcm(project, assetPcms, {
  sampleRate = project?.sampleRate || 48000,
  fromSec = 0,
  toSec = null,
  forExport = true,
} = {}) {
  const rate = Math.max(1, Math.round(Number(sampleRate) || 48000));
  const totalEnd = projectDurationSec(project);
  const start = Math.max(0, Number(fromSec) || 0);
  const end = toSec == null ? totalEnd : Math.max(start, Math.min(totalEnd, Number(toSec) || 0));
  const frames = Math.max(0, Math.round((end - start) * rate));
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  if (!frames || !project) return createPcm(rate, [left, right]);
  const audible = effectiveAudible(project, { forExport });
  const audibleIds = new Set(audible.map((track) => track.id));

  for (const track of audible) {
    const trackGain = dbToGain(Number(track.gainDb) || 0);
    const pan = Math.min(1, Math.max(-1, Number(track.pan) || 0));
    const monoGainL = Math.cos(((pan + 1) * Math.PI) / 4);
    const monoGainR = Math.sin(((pan + 1) * Math.PI) / 4);
    const balanceL = pan > 0 ? 1 - pan : 1;
    const balanceR = pan < 0 ? 1 + pan : 1;
    for (const clip of project.clips || []) {
      if (clip.trackId !== track.id || !audibleIds.has(track.id)) continue;
      const asset = getAsset(assetPcms, clip.assetId);
      if (!asset || !Array.isArray(asset.channels) || !asset.channels.length || !(asset.length > 0)) {
        const error = new Error(`缺少素材数据：${clip.assetId || clip.name || clip.id}`);
        error.code = 'MISSING_ASSET_PCM';
        throw error;
      }
      if (asset.sampleRate !== rate) {
        const error = new Error(`素材采样率 ${asset.sampleRate} 与工程采样率 ${rate} 不一致`);
        error.code = 'SAMPLE_RATE_MISMATCH';
        throw error;
      }
      const clipStart = Math.max(0, Number(clip.startSec) || 0);
      const clipDuration = Math.max(0, Number(clip.durationSec) || 0);
      const clipEnd = clipStart + clipDuration;
      const overlapStart = Math.max(clipStart, start);
      const overlapEnd = Math.min(clipEnd, end);
      if (!(overlapEnd > overlapStart)) continue;
      const clipGain = trackGain * dbToGain(Number(clip.gainDb) || 0);
      const outStart = Math.round((overlapStart - start) * rate);
      const copyFrames = Math.round((overlapEnd - overlapStart) * rate);
      const inStart = Math.round((Math.max(0, Number(clip.inSec) || 0) + (overlapStart - clipStart)) * rate);
      const clipFrames = Math.round(clipDuration * rate);
      const fadeInFrames = Math.max(0, (Number(clip.fadeInSec) || 0) * rate);
      const fadeOutFrames = Math.max(0, (Number(clip.fadeOutSec) || 0) * rate);
      const posInClipStart = Math.round((overlapStart - clipStart) * rate);
      const numericChannel = typeof clip.channel === 'number' ? clip.channel : null;
      const stereoSource = numericChannel === null && asset.channels.length > 1;
      for (let i = 0; i < copyFrames; i++) {
        const outIndex = outStart + i;
        if (outIndex < 0 || outIndex >= frames) continue;
        const inIndex = inStart + i;
        if (inIndex < 0 || inIndex >= asset.length) continue;
        const posInClip = posInClipStart + i;
        let fade = 1;
        if (fadeInFrames > 0 && posInClip < fadeInFrames) fade *= Math.max(0, posInClip / fadeInFrames);
        const remaining = clipFrames - posInClip;
        if (fadeOutFrames > 0 && remaining < fadeOutFrames) fade *= Math.max(0, remaining / fadeOutFrames);
        const gain = clipGain * fade;
        if (numericChannel !== null) {
          const source = asset.channels[Math.min(numericChannel, asset.channels.length - 1)] || asset.channels[0];
          const value = source[inIndex] || 0;
          left[outIndex] += value * gain * monoGainL;
          right[outIndex] += value * gain * monoGainR;
        } else if (stereoSource) {
          const l = asset.channels[0][inIndex] || 0;
          const r = asset.channels[1][inIndex] || 0;
          left[outIndex] += l * gain * balanceL;
          right[outIndex] += r * gain * balanceR;
        } else {
          const value = asset.channels[0][inIndex] || 0;
          left[outIndex] += value * gain * monoGainL;
          right[outIndex] += value * gain * monoGainR;
        }
      }
    }
  }
  return createPcm(rate, [left, right]);
}
