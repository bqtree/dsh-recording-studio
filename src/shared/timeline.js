/**
 * Pure viewport / ruler / timeline-geometry math for the studio editor.
 * No DOM, no React: the same functions drive rendering, pointer hit-testing
 * and unit tests. Times are seconds unless a name says otherwise.
 */

export const MAX_PX_PER_SEC = 1000;
export const MAX_ZOOM_FACTOR = 100000;

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

/** Minimum zoom: the whole recording fits the available timeline width. */
export function fitViewport(duration, width) {
  if (!(duration > 0) || !(width > 0)) return { viewStart: 0, pxPerSec: 0 };
  return { viewStart: 0, pxPerSec: width / duration };
}

export function visibleSeconds(viewport, width) {
  if (!viewport || !(viewport.pxPerSec > 0) || !(width > 0)) return 0;
  return width / viewport.pxPerSec;
}

export function zoomLimits(duration, width) {
  const fit = fitViewport(duration, width).pxPerSec;
  return { minPxPerSec: fit, maxPxPerSec: Math.max(fit, MAX_PX_PER_SEC) };
}

/** Keep zoom inside [fit, max] and the viewport inside [0, duration]. */
export function clampViewport(viewport, { duration, width }) {
  if (!(duration > 0) || !(width > 0)) return { viewStart: 0, pxPerSec: 0 };
  const limits = zoomLimits(duration, width);
  const rawPx = Number(viewport && viewport.pxPerSec) || 0;
  const pxPerSec = clamp(rawPx, limits.minPxPerSec, limits.maxPxPerSec);
  const visible = Math.min(duration, width / pxPerSec);
  const maxStart = visible >= duration - 1e-9 ? 0 : Math.max(0, duration - visible);
  const rawStart = Number(viewport && viewport.viewStart) || 0;
  return { viewStart: clamp(rawStart, 0, maxStart), pxPerSec };
}

export function timeToX(time, viewport) {
  return (time - viewport.viewStart) * viewport.pxPerSec;
}

export function xToTime(x, viewport, duration) {
  if (!viewport || !(viewport.pxPerSec > 0)) return 0;
  const t = viewport.viewStart + x / viewport.pxPerSec;
  return duration > 0 ? clamp(t, 0, duration) : Math.max(0, t);
}

/**
 * Zoom so that the time under the cursor stays under the cursor.
 * anchorSec + anchorRatio describe where that point sits in the viewport;
 * if only anchorSec is supplied its current on-screen ratio is used.
 */
export function zoomViewport(viewport, { duration, width, nextPxPerSec, anchorSec, anchorRatio }) {
  if (!(duration > 0) || !(width > 0) || !(nextPxPerSec > 0)) {
    return { viewStart: 0, pxPerSec: 0 };
  }
  const beforeVisible = visibleSeconds(viewport, width) || duration;
  const anchor = Number.isFinite(anchorSec)
    ? anchorSec
    : (viewport ? viewport.viewStart : 0) + beforeVisible / 2;
  const ratio = Number.isFinite(anchorRatio)
    ? clamp(anchorRatio, 0, 1)
    : clamp((anchor - (viewport ? viewport.viewStart : 0)) / beforeVisible, 0, 1);
  const limits = zoomLimits(duration, width);
  const pxPerSec = clamp(nextPxPerSec, limits.minPxPerSec, limits.maxPxPerSec);
  const visible = Math.min(duration, width / pxPerSec);
  const viewStart = clamp(anchor - ratio * visible, 0, Math.max(0, duration - visible));
  return { viewStart, pxPerSec };
}

export function zoomByFactor(viewport, options, factor) {
  const current = viewport && viewport.pxPerSec > 0 ? viewport.pxPerSec : 0;
  return zoomViewport(viewport, { ...options, nextPxPerSec: current * factor });
}

export function panViewport(viewport, deltaSec, { duration, width }) {
  return clampViewport(
    { viewStart: (viewport ? viewport.viewStart : 0) + deltaSec, pxPerSec: viewport ? viewport.pxPerSec : 0 },
    { duration, width },
  );
}

/** Put a time at a given horizontal ratio inside the viewport (no zoom change). */
export function centerOnTime(viewport, time, { duration, width, ratio = 0.5 }) {
  const visible = visibleSeconds(viewport, width);
  if (!(visible > 0)) return viewport;
  return clampViewport(
    { ...viewport, viewStart: time - ratio * visible },
    { duration, width },
  );
}

/**
 * Playback follow: when the playhead leaves the viewport or crosses the
 * trigger ratio, page ahead by putting it at leadRatio. Returns the same
 * object when no shift is needed so callers can skip redraws.
 */
export function followViewport(viewport, time, { duration, width, triggerRatio = 0.85, leadRatio = 0.12 }) {
  const visible = Math.min(duration, visibleSeconds(viewport, width));
  if (!(visible > 0)) return viewport;
  const start = viewport.viewStart;
  if (time >= start && time <= start + visible * triggerRatio) return viewport;
  return clampViewport(
    { ...viewport, viewStart: time - visible * leadRatio },
    { duration, width },
  );
}

/** Zoom to a selection/range with padding on both sides (bounded by max zoom). */
export function zoomToRange(viewport, range, { duration, width, paddingRatio = 0.1, maxPxPerSec = MAX_PX_PER_SEC }) {
  if (!range || !(range.end > range.start) || !(duration > 0) || !(width > 0)) {
    return clampViewport(viewport, { duration, width });
  }
  const limits = zoomLimits(duration, width);
  const usable = width * Math.max(0.1, 1 - 2 * paddingRatio);
  const target = usable / (range.end - range.start);
  const pxPerSec = clamp(target, limits.minPxPerSec, Math.min(limits.maxPxPerSec, maxPxPerSec));
  const visible = Math.min(duration, width / pxPerSec);
  const center = (range.start + range.end) / 2;
  const viewStart = clamp(center - visible / 2, 0, Math.max(0, duration - visible));
  return { viewStart, pxPerSec };
}

/** Keyboard nudge: about 1% of what is visible, clamped to 1ms..1s, 1ms grid. */
export function keyboardStepSeconds(visibleSec, { minStep = 0.001, maxStep = 1 } = {}) {
  if (!(visibleSec > 0)) return Math.max(minStep, 0.1);
  const raw = visibleSec / 100;
  return Math.max(minStep, Math.round(clamp(raw, minStep, maxStep) * 1000) / 1000);
}

/**
 * Apply a keyboard transport/selection gesture.
 * Returns null for keys that are not navigation keys. Otherwise returns the
 * next { time, selection, anchor } state:
 * - plain arrows/Home/End move the playhead and clear the selection;
 * - Shift extends from the existing selection, or from the keyboard anchor;
 * - Alt arrows nudge by a fixed 1 ms and never clear an existing selection
 *   unless Shift is also held.
 */
export function nudgeTimeState({
  time = 0,
  selection = null,
  anchor = null,
  key,
  shiftKey = false,
  altKey = false,
  visibleSec = 0,
  duration = 0,
}) {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(key)) return null;
  const safeDuration = Math.max(0, Number(duration) || 0);
  const startTime = clamp(Number(time) || 0, 0, safeDuration);
  const existing = selection && selection.end - selection.start > 0.0005
    ? { start: clamp(selection.start, 0, safeDuration), end: clamp(selection.end, 0, safeDuration) }
    : null;
  let before = startTime;
  let shiftAnchor = anchor;
  if (shiftKey && existing) {
    // A mouse-created selection has no keyboard cursor side yet. Extend the
    // edge the user is pushing: Right grows the end, Left grows the start,
    // Home/End grow toward the respective file boundary.
    if (key === 'ArrowRight') { shiftAnchor = existing.start; before = existing.end; }
    else if (key === 'ArrowLeft') { shiftAnchor = existing.end; before = existing.start; }
    else if (key === 'Home') { shiftAnchor = existing.end; before = existing.end; }
    else if (key === 'End') { shiftAnchor = existing.start; before = existing.start; }
  }
  let pos = before;
  if (key === 'Home') pos = 0;
  else if (key === 'End') pos = safeDuration;
  else {
    const step = altKey ? 0.001 : keyboardStepSeconds(visibleSec);
    const delta = key === 'ArrowRight' ? step : -step;
    pos = Math.round(clamp(before + delta, 0, safeDuration) * 1000) / 1000;
  }
  if (shiftKey) {
    if (shiftAnchor == null) shiftAnchor = before;
    const nextAnchor = shiftAnchor;
    const nextSelection = {
      start: Math.min(nextAnchor, pos),
      end: Math.max(nextAnchor, pos),
    };
    return {
      time: pos,
      anchor: nextAnchor,
      selection: nextSelection.end - nextSelection.start > 0.0005 ? nextSelection : null,
    };
  }
  if (altKey && existing && (key === 'ArrowLeft' || key === 'ArrowRight')) {
    return { time: pos, anchor, selection: existing };
  }
  return { time: pos, anchor: pos, selection: null };
}

/** Smallest 1/2/5*10^n step whose major ticks are at least minMajorPx apart. */
export function chooseTickStep(pxPerSec, { minMajorPx = 80 } = {}) {
  if (!(pxPerSec > 0)) return 1;
  const target = minMajorPx / pxPerSec;
  const base = 10 ** Math.floor(Math.log10(target));
  const candidates = [base, base * 2, base * 5, base * 10];
  for (const step of candidates) {
    if (step >= target * (1 - 1e-9)) return step;
  }
  return base * 10;
}

export function formatTickLabel(seconds, stepSeconds = 1) {
  const sign = seconds < 0 ? '-' : '';
  const s = Math.abs(seconds || 0);
  const decimals = stepSeconds >= 1 ? 0 : stepSeconds >= 0.1 ? 1 : stepSeconds >= 0.01 ? 2 : 3;
  const scale = 10 ** decimals;
  const rounded = Math.round(s * scale) / scale;
  const hours = Math.floor(rounded / 3600);
  const minutes = Math.floor(rounded / 60) % 60;
  const secs = rounded - hours * 3600 - minutes * 60;
  const pad = (value, length = 2) => String(value).padStart(length, '0');
  if (hours > 0) {
    const secText = decimals > 0 ? secs.toFixed(decimals).padStart(decimals + 3, '0') : pad(Math.round(secs));
    return `${sign}${hours}:${pad(minutes)}:${secText}`;
  }
  const secText = decimals > 0 ? secs.toFixed(decimals).padStart(decimals + 3, '0') : pad(Math.round(secs));
  return `${sign}${pad(minutes)}:${secText}`;
}

/**
 * Build major/minor ruler ticks for the visible range. Minor ticks whose
 * spacing would be below minMinorPx are skipped. Major ticks are the
 * 1/2/5*10^n steps from chooseTickStep().
 */
export function buildTicks(viewStart, visibleSec, pxPerSec, { minMajorPx = 80, minMinorPx = 12 } = {}) {
  if (!(visibleSec > 0) || !(pxPerSec > 0)) return { step: 0, minorStep: 0, major: [], minor: [] };
  const step = chooseTickStep(pxPerSec, { minMajorPx });
  let minorStep = step;
  for (const div of [5, 2, 1]) {
    if ((step / div) * pxPerSec >= minMinorPx) { minorStep = step / div; break; }
  }
  const start = Math.max(0, viewStart);
  const end = viewStart + visibleSec;
  const eps = 1e-9;
  const major = [];
  const minor = [];
  const firstMajor = Math.ceil((start - eps) / step) * step;
  for (let i = 0; i < 2000; i++) {
    const t = firstMajor + i * step;
    if (t > end + eps) break;
    major.push({ time: t, x: (t - viewStart) * pxPerSec, label: formatTickLabel(t, step) });
  }
  if (minorStep < step - eps) {
    const firstMinor = Math.ceil((start - eps) / minorStep) * minorStep;
    for (let i = 0; i < 4000; i++) {
      const t = firstMinor + i * minorStep;
      if (t > end + eps) break;
      const ratio = t / step;
      if (Math.abs(ratio - Math.round(ratio)) < 1e-6) continue;
      minor.push({ time: t, x: (t - viewStart) * pxPerSec });
    }
  }
  return { step, minorStep, major, minor };
}

export function formatZoomFactor(factor) {
  if (!(factor > 0) || !Number.isFinite(factor)) return '1×';
  if (factor < 9.95) return `${factor.toFixed(1)}×`;
  if (factor < 99.5) return `${Math.round(factor)}×`;
  if (factor < 999.5) return `${Math.round(factor)}×`;
  if (factor < 99950) return `${(factor / 1000).toFixed(factor < 9950 ? 1 : 0)}k×`;
  return `${Math.round(factor / 1000)}k×`;
}

/** Fractional thumb size/position for the custom horizontal scrollbar. */
export function scrollbarMetrics(viewStart, visibleSec, duration) {
  if (!(duration > 0)) return { thumbFraction: 0, leftFraction: 0 };
  const visible = clamp(visibleSec || 0, 0, duration);
  return {
    thumbFraction: Math.max(0, Math.min(1, visible / duration)),
    leftFraction: Math.max(0, Math.min(1, (viewStart || 0) / duration)),
  };
}

/**
 * Translate a drag on the scrollbar thumb into a new viewStart. The thumb
 * travel is (1 - visible/duration) of the track, so the mapping is exact
 * even for very short recordings.
 */
export function panByScrollbarDrag(startView, dxPx, trackWidthPx, visibleSec, duration) {
  if (!(duration > 0) || !(trackWidthPx > 0)) return 0;
  const visible = clamp(visibleSec || 0, 0, duration);
  const maxStart = Math.max(0, duration - visible);
  const travel = trackWidthPx * (1 - visible / duration);
  if (!(travel > 0)) return clamp(startView, 0, maxStart);
  return clamp((startView || 0) + (dxPx / travel) * maxStart, 0, maxStart);
}

export function timelineLayout({ showLoudness = false, waveHeight = 150, loudnessHeight = 64, rulerHeight = 26, gap = 6, padBottom = 6 } = {}) {
  const ruler = { top: 0, height: rulerHeight };
  const wave = { top: ruler.height + 4, height: waveHeight };
  let cursor = wave.top + wave.height;
  let loudness = null;
  if (showLoudness) {
    cursor += gap;
    loudness = { top: cursor, height: loudnessHeight };
    cursor += loudnessHeight;
  }
  return { ruler, wave, loudness, height: cursor + padBottom };
}

/** Map a linear peak amplitude (0..1) to a 0..1 fraction on a dBFS scale. */
export function peakDbNorm(peak, floorDb = -60) {
  if (!(peak > 0)) return 0;
  const db = 20 * Math.log10(peak);
  return clamp((db - floorDb) / (0 - floorDb), 0, 1);
}

export function lufsNorm(lufs, top = -6, bottom = -60) {
  if (!Number.isFinite(lufs)) return 0;
  return clamp((lufs - bottom) / (top - bottom), 0, 1);
}
