import React from 'react';

/** SVG path for a compact mirrored waveform thumbnail from peak summaries. */
export function waveformPath(peaks) {
  if (!Array.isArray(peaks) || !peaks.length) return 'M8 28 L232 28';
  const count = peaks.length;
  const max = Math.max(1e-4, ...peaks.map((value) => Number(value) || 0));
  const top = [];
  const bottom = [];
  for (let i = 0; i < count; i++) {
    const x = count === 1 ? 120 : 8 + (i / (count - 1)) * 224;
    const amplitude = Math.pow(Math.max(0, Math.min(1, (Number(peaks[i]) || 0) / max)), 0.6);
    top.push([x, 28 - amplitude * 24]);
    bottom.push([x, 28 + amplitude * 24]);
  }
  const topPath = top.map(([x, y]) => `${x.toFixed(2)} ${y.toFixed(2)}`).join(' L');
  const bottomPath = bottom.reverse().map(([x, y]) => `${x.toFixed(2)} ${y.toFixed(2)}`).join(' L');
  return `M8 28 L${topPath} L${bottomPath} Z`;
}

/** Reusable waveform thumbnail; color comes from `currentColor` and CSS. */
export default function WaveThumb({ peaks, className = '' }) {
  return (
    <svg className={`rs-lib-wave ${className}`} viewBox="0 0 240 56" preserveAspectRatio="none" aria-hidden="true" focusable="false">
      <path d={waveformPath(peaks)} />
    </svg>
  );
}
