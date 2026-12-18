import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { pcmDuration } from '../shared/pcm.js';
import { buildPeakPyramid, queryPeakColumns } from '../shared/peaks.js';
import { measureMomentaryLoudness } from '../shared/loudness.js';
import {
  buildTicks,
  centerOnTime,
  clamp,
  clampViewport,
  fitViewport,
  followViewport,
  formatTickLabel,
  formatZoomFactor,
  lufsNorm,
  nudgeTimeState,
  panByScrollbarDrag,
  panViewport,
  peakDbNorm,
  scrollbarMetrics,
  timeToX,
  timelineLayout,
  visibleSeconds,
  xToTime,
  zoomLimits,
  zoomToRange,
  zoomViewport,
} from '../shared/timeline.js';

const OVERVIEW_HEIGHT = 30;
const HANDLE_TOLERANCE = 8;
const MAX_CANVAS_DPR = 3;

function readCanvasTheme(el) {
  const read = (name, fallback) => {
    try {
      const target = el || document.documentElement;
      const value = getComputedStyle(target).getPropertyValue(name).trim();
      return value || fallback;
    } catch { return fallback; }
  };
  return {
    bg: read('--dsw-alias-bg-layer-2', 'Canvas'),
    panel: read('--dsw-alias-bg-layer-1', 'Canvas'),
    text: read('--dsw-alias-label-primary', 'CanvasText'),
    muted: read('--dsw-alias-label-secondary', 'GrayText'),
    border: read('--dsw-alias-border-l1', 'GrayText'),
    strong: read('--dsw-alias-border-l2', 'GrayText'),
    brand: read('--dsw-alias-brand-primary', 'Highlight'),
    error: read('--dsw-alias-state-error-primary', 'red'),
    warn: read('--dsw-alias-state-warn-primary', 'orange'),
    success: read('--dsw-alias-state-success-primary', 'green'),
  };
}

/** Size a canvas for the current DPR and return a CSS-pixel 2D context. */
function setupCanvas(canvas, cssWidth, cssHeight) {
  if (!canvas || !(cssWidth > 0) || !(cssHeight > 0)) return null;
  const rawDpr = typeof window !== 'undefined' && window.devicePixelRatio ? window.devicePixelRatio : 1;
  const dpr = Math.max(1, Math.min(MAX_CANVAS_DPR, rawDpr));
  const pixelWidth = Math.max(1, Math.round(cssWidth * dpr));
  const pixelHeight = Math.max(1, Math.round(cssHeight * dpr));
  if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
    canvas.width = pixelWidth;
    canvas.height = pixelHeight;
  }
  const ctx = canvas.getContext && canvas.getContext('2d');
  if (!ctx) return null;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssWidth, cssHeight);
  return ctx;
}

function roundedPath(ctx, x, y, w, h, r) {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

/** Fill a mirrored peak envelope around centerY using the dBFS scale. */
function fillEnvelope(ctx, columns, centerY, halfHeight, direction) {
  if (!columns || !columns.length) return;
  ctx.beginPath();
  ctx.moveTo(0, centerY);
  for (let x = 0; x < columns.length; x++) {
    const h = peakDbNorm(columns[x]) * halfHeight;
    ctx.lineTo(x + 0.5, centerY + direction * h);
  }
  ctx.lineTo(columns.length, centerY);
  ctx.closePath();
  ctx.fill();
}

/**
 * Canvas timeline editor for the single working PCM. It renders a shared
 * time axis with a dBFS waveform lane, an optional LUFS loudness lane, a
 * global overview strip, and an interactive overlay (selection, handles,
 * hover, playhead). Zoom/pan live in a ref and redraw canvases directly so
 * playback and drags never re-render the React tree per frame.
 */
export default function TimelineEditor({
  pcm,
  selection,
  onSelectionChange,
  onUserSeek,
  isPlaying,
  viewResetKey = 0,
  runtimeRev = 0,
  lufsTarget = -16,
  apiRef,
  t,
}) {
  const tr = typeof t === 'function' ? t : (key) => key;
  const containerRef = useRef(null);
  const frameRef = useRef(null);
  const overviewRef = useRef(null);
  const baseRef = useRef(null);
  const overlayRef = useRef(null);
  const scrollRef = useRef(null);
  const thumbRef = useRef(null);
  const rangeRef = useRef(null);

  const pcmRef = useRef(pcm);
  const selectionRef = useRef(selection);
  const isPlayingRef = useRef(isPlaying);
  const runtimeRevRef = useRef(runtimeRev);
  const lufsTargetRef = useRef(lufsTarget);
  const tRef = useRef(tr);
  const onSelectionChangeRef = useRef(onSelectionChange);
  const onUserSeekRef = useRef(onUserSeek);
  const themeRef = useRef(null);
  const layoutRef = useRef(timelineLayout({ showLoudness: false }));
  const themeKeyRef = useRef(runtimeRev);

  const [width, setWidth] = useState(0);
  const widthRef = useRef(0);
  const [showLoudness, setShowLoudness] = useState(false);
  const showLoudnessRef = useRef(false);
  const [followEnabled, setFollowEnabled] = useState(true);
  const followEnabledRef = useRef(true);
  const [followSuspended, setFollowSuspended] = useState(false);
  const followSuspendedRef = useRef(false);
  const [zoomPx, setZoomPx] = useState(0);
  const zoomPxRef = useRef(0);

  const peaks = useMemo(() => (pcm ? buildPeakPyramid(pcm) : null), [pcm]);
  const peaksRef = useRef(peaks);
  const loudness = useMemo(() => (pcm && showLoudness ? measureMomentaryLoudness(pcm) : null), [pcm, showLoudness]);
  const loudnessRef = useRef(loudness);

  const layout = timelineLayout({ showLoudness });

  // Latest props/state for imperative handlers and draw callbacks.
  pcmRef.current = pcm;
  selectionRef.current = selection;
  isPlayingRef.current = isPlaying;
  runtimeRevRef.current = runtimeRev;
  lufsTargetRef.current = lufsTarget;
  tRef.current = tr;
  onSelectionChangeRef.current = onSelectionChange;
  onUserSeekRef.current = onUserSeek;
  layoutRef.current = layout;
  peaksRef.current = peaks;
  loudnessRef.current = loudness;
  widthRef.current = width;
  showLoudnessRef.current = showLoudness;
  followEnabledRef.current = followEnabled;
  followSuspendedRef.current = followSuspended;
  zoomPxRef.current = zoomPx;
  if (runtimeRev !== themeKeyRef.current) {
    themeKeyRef.current = runtimeRev;
    themeRef.current = null;
  }

  const viewRef = useRef({ viewStart: 0, pxPerSec: 0 });
  const viewInitializedRef = useRef(false);
  const prevWidthRef = useRef(0);
  const prevDurationRef = useRef(0);
  const prevResetKeyRef = useRef(viewResetKey);
  const currentTimeRef = useRef(0);
  const anchorRef = useRef(0);
  const hoverRef = useRef(null);
  const dragRef = useRef(null);
  const scrollDragRef = useRef(null);
  const overviewDragRef = useRef(null);
  const overviewCacheRef = useRef(null);

  const getTheme = useCallback(() => {
    if (!themeRef.current) themeRef.current = readCanvasTheme(containerRef.current);
    return themeRef.current;
  }, []);

  const geometry = useCallback(() => {
    const current = pcmRef.current;
    const duration = current ? pcmDuration(current) : 0;
    const measured = widthRef.current || (frameRef.current && frameRef.current.clientWidth) || 0;
    const view = viewRef.current;
    const visible = duration > 0 && view.pxPerSec > 0 ? Math.min(duration, measured / view.pxPerSec) : 0;
    return { pcm: current, duration, width: measured, view, visible, layout: layoutRef.current };
  }, []);

  /* ---------------------------- draw: base ---------------------------- */
  const drawBase = useCallback(() => {
    const { pcm: current, width: w, view, visible, layout: lay } = geometry();
    const canvas = baseRef.current;
    if (!canvas || !(w > 0)) return;
    const ctx = setupCanvas(canvas, w, lay.height);
    if (!ctx) return;
    const theme = getTheme();
    ctx.fillStyle = theme.panel;
    ctx.fillRect(0, 0, w, lay.height);
    ctx.fillStyle = theme.bg;
    ctx.fillRect(0, 0, w, lay.ruler.height);

    const hasVisible = !!current && visible > 0 && view.pxPerSec > 0;
    if (hasVisible) {
      const ticks = buildTicks(view.viewStart, visible, view.pxPerSec, { minMajorPx: 80, minMinorPx: 12 });
      // Vertical grid through every lane.
      ctx.save();
      ctx.strokeStyle = theme.border;
      ctx.lineWidth = 1;
      ctx.globalAlpha = 0.45;
      for (const tick of ticks.major) {
        if (tick.x < 0 || tick.x > w) continue;
        const x = Math.round(tick.x) + 0.5;
        ctx.beginPath();
        ctx.moveTo(x, lay.ruler.height);
        ctx.lineTo(x, lay.height);
        ctx.stroke();
      }
      ctx.restore();
      // Ruler ticks + labels.
      ctx.save();
      ctx.strokeStyle = theme.muted;
      ctx.lineWidth = 1;
      ctx.globalAlpha = 0.45;
      for (const tick of ticks.minor) {
        if (tick.x < 0 || tick.x > w) continue;
        const x = Math.round(tick.x) + 0.5;
        ctx.beginPath();
        ctx.moveTo(x, lay.ruler.height - 4);
        ctx.lineTo(x, lay.ruler.height);
        ctx.stroke();
      }
      ctx.globalAlpha = 0.8;
      ctx.strokeStyle = theme.strong;
      ctx.fillStyle = theme.muted;
      ctx.font = '11px ui-monospace, SFMono-Regular, Consolas, monospace';
      ctx.textBaseline = 'top';
      ctx.textAlign = 'left';
      for (const tick of ticks.major) {
        if (tick.x < -60 || tick.x > w + 2) continue;
        const x = Math.round(tick.x) + 0.5;
        ctx.strokeStyle = theme.border;
        ctx.beginPath();
        ctx.moveTo(x, lay.ruler.height - 7);
        ctx.lineTo(x, lay.ruler.height);
        ctx.stroke();
        const labelX = Math.max(3, Math.min(w - 54, tick.x + 4));
        ctx.fillText(tick.label, labelX, 6);
      }
      ctx.restore();
    } else {
      ctx.fillStyle = theme.muted;
      ctx.font = '11px ui-monospace, SFMono-Regular, Consolas, monospace';
      ctx.textBaseline = 'top';
      ctx.fillText('00:00', 8, 6);
    }
    ctx.save();
    ctx.strokeStyle = theme.border;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, lay.ruler.height + 0.5);
    ctx.lineTo(w, lay.ruler.height + 0.5);
    ctx.stroke();
    ctx.restore();

    // Wave lane.
    const wave = lay.wave;
    roundedPath(ctx, 0.5, wave.top + 0.5, w - 1, wave.height - 1, 8);
    ctx.fillStyle = theme.bg;
    ctx.fill();
    ctx.save();
    ctx.strokeStyle = theme.border;
    ctx.lineWidth = 1;
    ctx.globalAlpha = 0.7;
    ctx.stroke();
    ctx.restore();

    const centerY = wave.top + wave.height / 2;
    const halfHeight = wave.height / 2 - 4;
    ctx.save();
    ctx.font = '10px ui-monospace, SFMono-Regular, Consolas, monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'top';
    for (const db of [0, -12, -24, -36, -48]) {
      const offset = halfHeight * ((db + 60) / 60);
      const topY = centerY - offset;
      const bottomY = centerY + offset;
      ctx.strokeStyle = theme.border;
      ctx.globalAlpha = 0.24;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, topY);
      ctx.lineTo(w, topY);
      ctx.moveTo(0, bottomY);
      ctx.lineTo(w, bottomY);
      ctx.stroke();
      ctx.globalAlpha = 0.82;
      ctx.fillStyle = theme.muted;
      ctx.fillText(db === 0 ? '0 dBFS' : `${db} dB`, w - 7, Math.min(topY + 2, centerY - 12));
    }
    ctx.globalAlpha = 0.45;
    ctx.strokeStyle = theme.border;
    ctx.beginPath();
    ctx.moveTo(0, centerY);
    ctx.lineTo(w, centerY);
    ctx.stroke();
    ctx.restore();

    if (current && visible > 0 && view.pxPerSec > 0 && peaksRef.current) {
      const columns = queryPeakColumns(current, peaksRef.current, view.viewStart, view.viewStart + visible, Math.max(1, Math.round(w)));
      ctx.save();
      ctx.fillStyle = theme.brand;
      ctx.globalAlpha = 0.8;
      fillEnvelope(ctx, columns.pos, centerY, halfHeight, -1);
      fillEnvelope(ctx, columns.neg, centerY, halfHeight, 1);
      // Clip markers: a small warning tick where a column reaches ~0 dBFS.
      ctx.fillStyle = theme.error;
      ctx.globalAlpha = 0.9;
      for (let x = 0; x < columns.peak.length; x++) {
        if (columns.peak[x] >= 0.994) ctx.fillRect(x, wave.top + 2, 1, 3);
      }
      ctx.restore();
    }

    // Optional loudness lane (LUFS axis).
    if (showLoudnessRef.current && lay.loudness) {
      const lane = lay.loudness;
      roundedPath(ctx, 0.5, lane.top + 0.5, w - 1, lane.height - 1, 8);
      ctx.fillStyle = theme.bg;
      ctx.fill();
      ctx.save();
      ctx.strokeStyle = theme.border;
      ctx.lineWidth = 1;
      ctx.globalAlpha = 0.7;
      ctx.stroke();
      ctx.restore();

      const yForLufs = (value) => lane.top + (1 - lufsNorm(value)) * lane.height;
      ctx.save();
      ctx.font = '10px ui-monospace, SFMono-Regular, Consolas, monospace';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.lineWidth = 1;
      for (const value of [-12, -24, -36, -48]) {
        const y = yForLufs(value);
        ctx.strokeStyle = theme.border;
        ctx.globalAlpha = 0.22;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
        ctx.stroke();
        ctx.fillStyle = theme.muted;
        ctx.globalAlpha = 0.85;
        ctx.fillText(`${value}`, w - 7, y);
      }
      ctx.restore();

      const target = Number(lufsTargetRef.current);
      if (Number.isFinite(target)) {
        const y = yForLufs(target);
        ctx.save();
        ctx.strokeStyle = theme.success;
        ctx.globalAlpha = 0.65;
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = theme.success;
        ctx.globalAlpha = 0.95;
        ctx.font = '10px ui-monospace, SFMono-Regular, Consolas, monospace';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'bottom';
        ctx.fillText(tRef.current('timeline.targetLine', { target }), 8, Math.max(lane.top + 12, y - 3));
        ctx.restore();
      }

      const envelope = loudnessRef.current;
      if (envelope && envelope.points && envelope.points.length) {
        const points = [];
        for (const point of envelope.points) {
          if (!Number.isFinite(point.lufs)) continue;
          if (point.time < view.viewStart - 0.5 || point.time > view.viewStart + visible + 0.5) continue;
          points.push({ x: timeToX(point.time, view), y: yForLufs(point.lufs) });
        }
        ctx.save();
        roundedPath(ctx, 0.5, lane.top + 0.5, w - 1, lane.height - 1, 8);
        ctx.clip();
        if (points.length === 1) {
          ctx.fillStyle = theme.brand;
          ctx.globalAlpha = 0.9;
          ctx.beginPath();
          ctx.arc(points[0].x, points[0].y, 2.5, 0, Math.PI * 2);
          ctx.fill();
        } else if (points.length > 1) {
          ctx.beginPath();
          ctx.moveTo(points[0].x, lane.top + lane.height);
          for (const point of points) ctx.lineTo(point.x, point.y);
          ctx.lineTo(points[points.length - 1].x, lane.top + lane.height);
          ctx.closePath();
          ctx.fillStyle = theme.brand;
          ctx.globalAlpha = 0.1;
          ctx.fill();
          ctx.beginPath();
          points.forEach((point, index) => (index ? ctx.lineTo(point.x, point.y) : ctx.moveTo(point.x, point.y)));
          ctx.strokeStyle = theme.brand;
          ctx.globalAlpha = 0.9;
          ctx.lineWidth = 1.5;
          ctx.lineJoin = 'round';
          ctx.stroke();
        }
        ctx.restore();
      } else if (current) {
        ctx.save();
        ctx.fillStyle = theme.muted;
        ctx.font = '11px ui-sans-serif, system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(tRef.current('timeline.loudnessComputing'), w / 2, lane.top + lane.height / 2);
        ctx.restore();
      }
    }
  }, [geometry, getTheme]);

  /* --------------------------- draw: overlay -------------------------- */
  const drawOverlay = useCallback(() => {
    const { pcm: current, width: w, view, visible, layout: lay, duration } = geometry();
    const canvas = overlayRef.current;
    if (!canvas || !(w > 0)) return;
    const ctx = setupCanvas(canvas, w, lay.height);
    if (!ctx || !current || !(visible > 0) || !(duration > 0) || !(view.pxPerSec > 0)) return;
    const theme = getTheme();
    const laneTop = lay.wave.top;
    const laneBottom = lay.loudness ? lay.loudness.top + lay.loudness.height : lay.wave.top + lay.wave.height;
    const sel = selectionRef.current;

    if (sel && sel.end > sel.start) {
      const xs = timeToX(sel.start, view);
      const xe = timeToX(sel.end, view);
      const x0 = Math.max(0, Math.min(w, xs));
      const x1 = Math.max(0, Math.min(w, xe));
      if (xe > 0 && xs < w && x1 > x0) {
        ctx.save();
        ctx.fillStyle = theme.panel;
        ctx.globalAlpha = 0.5;
        if (x0 > 0) ctx.fillRect(0, laneTop, x0, laneBottom - laneTop);
        if (x1 < w) ctx.fillRect(x1, laneTop, w - x1, laneBottom - laneTop);
        ctx.restore();
        ctx.save();
        ctx.fillStyle = theme.brand;
        ctx.globalAlpha = 0.16;
        ctx.fillRect(x0, laneTop, x1 - x0, laneBottom - laneTop);
        ctx.globalAlpha = 0.9;
        ctx.strokeStyle = theme.brand;
        ctx.lineWidth = 1.5;
        for (const x of [xs, xe]) {
          if (x < -1 || x > w + 1) continue;
          ctx.beginPath();
          ctx.moveTo(x, laneTop);
          ctx.lineTo(x, laneBottom);
          ctx.stroke();
        }
        ctx.globalAlpha = 0.8;
        ctx.fillRect(x0, lay.ruler.height - 3, Math.max(1, x1 - x0), 2);
        ctx.restore();
        // Draggable selection handles on the wave lane.
        ctx.save();
        ctx.fillStyle = theme.brand;
        ctx.globalAlpha = 1;
        const handleHeight = Math.min(30, lay.wave.height * 0.34);
        const handleY = lay.wave.top + lay.wave.height / 2 - handleHeight / 2;
        for (const hx of [xs, xe]) {
          if (hx < -4 || hx > w + 4) continue;
          const hx0 = clamp(hx - 2, -2, w - 2);
          roundedPath(ctx, hx0, handleY, 4, handleHeight, 2);
          ctx.fill();
        }
        ctx.restore();
      }
    }

    const hover = hoverRef.current;
    if (hover && !dragRef.current && hover.x >= 0 && hover.x <= w) {
      ctx.save();
      ctx.strokeStyle = theme.text;
      ctx.globalAlpha = 0.32;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(hover.x, lay.ruler.height);
      ctx.lineTo(hover.x, laneBottom);
      ctx.stroke();
      ctx.globalAlpha = 1;
      const step = visible < 1 ? 0.001 : visible < 10 ? 0.01 : 0.1;
      const label = formatTickLabel(hover.time, step);
      ctx.font = '10px ui-monospace, SFMono-Regular, Consolas, monospace';
      const textWidth = ctx.measureText(label).width;
      const boxW = textWidth + 12;
      const boxH = 18;
      const bx = clamp(hover.x + 8, 4, Math.max(4, w - boxW - 4));
      const by = lay.wave.top + 8;
      roundedPath(ctx, bx, by, boxW, boxH, 5);
      ctx.fillStyle = theme.panel;
      ctx.globalAlpha = 0.95;
      ctx.fill();
      ctx.strokeStyle = theme.border;
      ctx.globalAlpha = 0.9;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.fillStyle = theme.text;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, bx + 6, by + boxH / 2 + 0.5);
      ctx.restore();
    }

    // Playhead needle across every lane + ruler triangle.
    const pxTime = timeToX(currentTimeRef.current, view);
    if (pxTime >= -2 && pxTime <= w + 2) {
      const x = clamp(pxTime, 0, w);
      ctx.save();
      ctx.strokeStyle = theme.text;
      ctx.globalAlpha = 0.92;
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.moveTo(x, lay.ruler.height);
      ctx.lineTo(x, laneBottom);
      ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.fillStyle = theme.text;
      ctx.beginPath();
      ctx.moveTo(x - 4.5, lay.ruler.height - 8);
      ctx.lineTo(x + 4.5, lay.ruler.height - 8);
      ctx.lineTo(x, lay.ruler.height - 1);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
  }, [geometry, getTheme]);

  /* -------------------------- draw: overview -------------------------- */
  const drawOverview = useCallback(() => {
    const { pcm: current, width: frameWidth, view, visible, duration } = geometry();
    const canvas = overviewRef.current;
    if (!canvas) return;
    const w = canvas.clientWidth || frameWidth;
    if (!(w > 0)) return;
    const ctx = setupCanvas(canvas, w, OVERVIEW_HEIGHT);
    if (!ctx) return;
    const theme = getTheme();
    ctx.fillStyle = theme.bg;
    ctx.fillRect(0, 0, w, OVERVIEW_HEIGHT);
    if (!current || !(duration > 0) || !(visible > 0) || !(view.pxPerSec > 0)) return;
    const cache = overviewCacheRef.current;
    let columns;
    if (cache && cache.pcm === current && cache.width === w && cache.peaks === peaksRef.current) {
      columns = cache.columns;
    } else {
      columns = queryPeakColumns(current, peaksRef.current, 0, duration, Math.max(1, Math.round(w)));
      overviewCacheRef.current = { pcm: current, width: w, peaks: peaksRef.current, columns };
    }
    const centerY = OVERVIEW_HEIGHT / 2;
    const halfHeight = OVERVIEW_HEIGHT / 2 - 3;
    ctx.save();
    ctx.fillStyle = theme.muted;
    ctx.globalAlpha = 0.6;
    fillEnvelope(ctx, columns.pos, centerY, halfHeight, -1);
    fillEnvelope(ctx, columns.neg, centerY, halfHeight, 1);
    ctx.restore();

    const xOf = (time) => clamp(time / duration, 0, 1) * w;
    const sel = selectionRef.current;
    if (sel && sel.end > sel.start) {
      const x0 = xOf(sel.start);
      const x1 = xOf(sel.end);
      ctx.save();
      ctx.fillStyle = theme.brand;
      ctx.globalAlpha = 0.22;
      ctx.fillRect(x0, 0, Math.max(1, x1 - x0), OVERVIEW_HEIGHT);
      ctx.globalAlpha = 0.85;
      ctx.fillRect(x0, 0, 1, OVERVIEW_HEIGHT);
      ctx.fillRect(Math.max(0, x1 - 1), 0, 1, OVERVIEW_HEIGHT);
      ctx.restore();
    }
    const vx0 = xOf(view.viewStart);
    const vx1 = xOf(view.viewStart + visible);
    ctx.save();
    ctx.fillStyle = theme.panel;
    ctx.globalAlpha = 0.45;
    if (vx0 > 0) ctx.fillRect(0, 0, vx0, OVERVIEW_HEIGHT);
    if (vx1 < w) ctx.fillRect(vx1, 0, w - vx1, OVERVIEW_HEIGHT);
    ctx.restore();
    ctx.save();
    ctx.fillStyle = theme.brand;
    ctx.globalAlpha = 0.09;
    ctx.fillRect(vx0, 0, Math.max(1, vx1 - vx0), OVERVIEW_HEIGHT);
    ctx.globalAlpha = 0.92;
    ctx.strokeStyle = theme.brand;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(vx0 + 0.75, 0.75, Math.max(1, vx1 - vx0 - 1.5), OVERVIEW_HEIGHT - 1.5);
    ctx.fillStyle = theme.brand;
    ctx.fillRect(vx0 - 1, OVERVIEW_HEIGHT / 2 - 6, 2, 12);
    ctx.fillRect(vx1 - 1, OVERVIEW_HEIGHT / 2 - 6, 2, 12);
    ctx.restore();

    const px = xOf(currentTimeRef.current);
    ctx.save();
    ctx.strokeStyle = theme.text;
    ctx.globalAlpha = 0.7;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(px, 0);
    ctx.lineTo(px, OVERVIEW_HEIGHT);
    ctx.stroke();
    ctx.restore();
  }, [geometry, getTheme]);

  /* ------------------------- draw: scroll/readout --------------------- */
  const drawChrome = useCallback(() => {
    const { duration, width: w, view, visible } = geometry();
    const thumb = thumbRef.current;
    const track = scrollRef.current;
    const trackWidth = track ? track.clientWidth : 0;
    if (thumb) {
      if (duration > 0 && visible > 0 && trackWidth > 0) {
        const metrics = scrollbarMetrics(view.viewStart, visible, duration);
        const thumbPx = Math.max(12, Math.min(trackWidth, metrics.thumbFraction * trackWidth));
        const leftPx = Math.min(metrics.leftFraction * trackWidth, Math.max(0, trackWidth - thumbPx));
        thumb.style.display = 'block';
        thumb.style.width = `${thumbPx}px`;
        thumb.style.left = `${leftPx}px`;
      } else {
        thumb.style.display = 'none';
      }
    }
    const range = rangeRef.current;
    if (range) {
      if (duration > 0 && visible > 0) {
        const step = visible < 1 ? 0.001 : visible < 10 ? 0.01 : 0.1;
        range.textContent = `${formatTickLabel(view.viewStart, step)} – ${formatTickLabel(Math.min(duration, view.viewStart + visible), step)}`;
      } else {
        range.textContent = '00:00';
      }
    }
    // Width is used only for the readout dependency in dev builds; keeps lint quiet.
    void w;
  }, [geometry]);

  const redrawAll = useCallback(() => {
    drawBase();
    drawOverlay();
    drawOverview();
    drawChrome();
  }, [drawBase, drawOverlay, drawOverview, drawChrome]);

  /* ------------------------------ viewport ---------------------------- */
  const suspendFollowIfPlaying = useCallback(() => {
    if (isPlayingRef.current && followEnabledRef.current) {
      followSuspendedRef.current = true;
      setFollowSuspended(true);
    }
  }, []);

  const applyViewport = useCallback((next, { manual = false } = {}) => {
    const current = pcmRef.current;
    if (!current) return;
    const duration = pcmDuration(current);
    const w = widthRef.current;
    if (!(duration > 0) || !(w > 0)) return;
    const clamped = clampViewport(next, { duration, width: w });
    const prev = viewRef.current;
    if (prev.viewStart === clamped.viewStart && prev.pxPerSec === clamped.pxPerSec) {
      if (manual) suspendFollowIfPlaying();
      return;
    }
    viewRef.current = clamped;
    if (manual) suspendFollowIfPlaying();
    redrawAll();
    if (Math.abs(clamped.pxPerSec - zoomPxRef.current) > 1e-9) {
      zoomPxRef.current = clamped.pxPerSec;
      setZoomPx(clamped.pxPerSec);
    }
  }, [redrawAll, suspendFollowIfPlaying]);

  const zoomAtPlayhead = useCallback((factor) => {
    const { duration, width: w, view, visible } = geometry();
    if (!(duration > 0) || !(w > 0) || !(view.pxPerSec > 0)) return;
    const time = currentTimeRef.current;
    const inView = time >= view.viewStart && time <= view.viewStart + visible;
    const anchor = inView ? time : view.viewStart + visible / 2;
    const next = zoomViewport(view, { duration, width: w, nextPxPerSec: view.pxPerSec * factor, anchorSec: anchor });
    applyViewport(next, { manual: true });
  }, [applyViewport, geometry]);

  const zoomIn = useCallback(() => zoomAtPlayhead(1.6), [zoomAtPlayhead]);
  const zoomOut = useCallback(() => zoomAtPlayhead(1 / 1.6), [zoomAtPlayhead]);

  const fitView = useCallback(() => {
    const current = pcmRef.current;
    if (!current) return;
    const duration = pcmDuration(current);
    const w = widthRef.current;
    if (!(duration > 0) || !(w > 0)) return;
    applyViewport(fitViewport(duration, w), { manual: true });
  }, [applyViewport]);

  const zoomSelection = useCallback(() => {
    const sel = selectionRef.current;
    const current = pcmRef.current;
    if (!sel || !current) return;
    const duration = pcmDuration(current);
    const w = widthRef.current;
    if (!(duration > 0) || !(w > 0)) return;
    applyViewport(zoomToRange(viewRef.current, sel, { duration, width: w }), { manual: true });
  }, [applyViewport]);

  const resumeFollow = useCallback(() => {
    followSuspendedRef.current = false;
    setFollowSuspended(false);
    const current = pcmRef.current;
    if (!current) return;
    const duration = pcmDuration(current);
    const w = widthRef.current;
    const view = viewRef.current;
    const visible = visibleSeconds(view, w);
    const time = currentTimeRef.current;
    if (visible > 0 && (time < view.viewStart || time > view.viewStart + visible * 0.85)) {
      applyViewport(centerOnTime(view, time, { duration, width: w, ratio: 0.25 }), { manual: false });
    }
    drawOverlay();
  }, [applyViewport, drawOverlay]);

  const toggleFollow = useCallback(() => {
    const next = !followEnabledRef.current;
    followEnabledRef.current = next;
    setFollowEnabled(next);
    followSuspendedRef.current = false;
    setFollowSuspended(false);
    if (next && isPlayingRef.current) {
      // Re-enabling while playing should immediately bring the playhead back.
      const current = pcmRef.current;
      if (current) {
        const duration = pcmDuration(current);
        const w = widthRef.current;
        const view = viewRef.current;
        const visible = visibleSeconds(view, w);
        const time = currentTimeRef.current;
        if (visible > 0 && (time < view.viewStart || time > view.viewStart + visible * 0.85)) {
          applyViewport(centerOnTime(view, time, { duration, width: w, ratio: 0.25 }), { manual: false });
        }
      }
    }
  }, [applyViewport]);

  const seekInternal = useCallback((seconds) => {
    const current = pcmRef.current;
    const duration = current ? pcmDuration(current) : 0;
    currentTimeRef.current = clamp(Number(seconds) || 0, 0, duration);
    drawOverlay();
    if (onUserSeekRef.current) onUserSeekRef.current(currentTimeRef.current);
  }, [drawOverlay]);

  /** Imperative setter used by playback ticks and by the parent transport. */
  const setTime = useCallback((seconds) => {
    const current = pcmRef.current;
    const duration = current ? pcmDuration(current) : 0;
    const time = clamp(Number(seconds) || 0, 0, duration);
    currentTimeRef.current = time;
    let paged = false;
    if (isPlayingRef.current && followEnabledRef.current && !followSuspendedRef.current) {
      const w = widthRef.current;
      const view = viewRef.current;
      if (duration > 0 && w > 0 && view.pxPerSec > 0 && w / view.pxPerSec > 0) {
        const next = followViewport(view, time, { duration, width: w });
        if (next.viewStart !== view.viewStart) {
          viewRef.current = next;
          redrawAll();
          paged = true;
        }
      }
    }
    if (!paged) drawOverlay();
  }, [drawOverlay, redrawAll]);

  const pauseForManualView = useCallback(() => {
    // Manual view changes only suspend follow; playback keeps running.
    suspendFollowIfPlaying();
  }, [suspendFollowIfPlaying]);

  /* ------------------------------ sizing ------------------------------ */
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return undefined;
    const measure = () => {
      const next = Math.max(0, Math.round(frame.clientWidth));
      if (next > 0) setWidth((prev) => (prev === next ? prev : next));
    };
    measure();
    if (typeof ResizeObserver === 'function') {
      const observer = new ResizeObserver(measure);
      observer.observe(frame);
      return () => observer.disconnect();
    }
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);

  // Fit on a new project, keep the zoom (and clamp) on normal edits/resizes.
  useEffect(() => {
    const current = pcmRef.current;
    const duration = current ? pcmDuration(current) : 0;
    if (!(width > 0) || !(duration > 0)) {
      viewInitializedRef.current = false;
      viewRef.current = { viewStart: 0, pxPerSec: 0 };
      if (zoomPxRef.current !== 0) { zoomPxRef.current = 0; setZoomPx(0); }
      return;
    }
    const old = viewRef.current;
    const prevW = prevWidthRef.current;
    const prevDur = prevDurationRef.current;
    const wasFit = viewInitializedRef.current && prevW > 0 && prevDur > 0
      && Math.abs(old.pxPerSec - prevW / prevDur) < 1e-6;
    const reset = !viewInitializedRef.current || viewResetKey !== prevResetKeyRef.current;
    let next;
    if (reset) {
      next = fitViewport(duration, width);
      currentTimeRef.current = 0;
      hoverRef.current = null;
      followSuspendedRef.current = false;
      setFollowSuspended(false);
    } else if (width !== prevW && wasFit) {
      next = fitViewport(duration, width);
    } else {
      next = clampViewport(old, { duration, width });
    }
    viewRef.current = next;
    viewInitializedRef.current = true;
    prevWidthRef.current = width;
    prevDurationRef.current = duration;
    prevResetKeyRef.current = viewResetKey;
    if (Math.abs(next.pxPerSec - zoomPxRef.current) > 1e-9) {
      zoomPxRef.current = next.pxPerSec;
      setZoomPx(next.pxPerSec);
    }
    redrawAll();
  }, [pcm, width, viewResetKey, redrawAll]);

  useEffect(() => {
    drawOverlay();
    drawOverview();
    if (!selection) anchorRef.current = currentTimeRef.current;
  }, [selection, drawOverlay, drawOverview]);

  useEffect(() => {
    redrawAll();
  }, [loudness, showLoudness, lufsTarget, redrawAll]);

  useEffect(() => {
    themeRef.current = null;
    themeKeyRef.current = runtimeRev;
    redrawAll();
  }, [runtimeRev, redrawAll]);

  // Starting playback clears an earlier manual-browse suspension.
  const wasPlayingRef = useRef(false);
  useEffect(() => {
    if (isPlaying && !wasPlayingRef.current) {
      followSuspendedRef.current = false;
      setFollowSuspended(false);
    }
    wasPlayingRef.current = isPlaying;
  }, [isPlaying]);

  // Expose the small imperative surface the parent needs.
  useEffect(() => {
    if (!apiRef) return undefined;
    apiRef.current = { setTime, zoomIn, zoomOut, fitView, zoomSelection, getViewport: () => ({ ...viewRef.current }) };
    return () => { if (apiRef.current && apiRef.current.setTime === setTime) apiRef.current = null; };
  }, [apiRef, setTime, zoomIn, zoomOut, fitView, zoomSelection]);

  /* ----------------------------- wheel -------------------------------- */
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return undefined;
    const onWheel = (event) => {
      const current = pcmRef.current;
      if (!current) return;
      const duration = pcmDuration(current);
      const w = widthRef.current;
      if (!(duration > 0) || !(w > 0) || !(viewRef.current.pxPerSec > 0)) return;
      // Use the overlay rect (inner content box) so pointer x and the
      // viewport width share the same origin, without the frame border.
      const overlay = overlayRef.current;
      const rect = overlay ? overlay.getBoundingClientRect() : frame.getBoundingClientRect();
      const x = clamp(event.clientX - rect.left, 0, w);
      const view = viewRef.current;
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        const factor = Math.exp(-event.deltaY * 0.0015);
        if (!Number.isFinite(factor)) return;
        const next = zoomViewport(view, {
          duration,
          width: w,
          nextPxPerSec: view.pxPerSec * clamp(factor, 0.2, 5),
          anchorSec: xToTime(x, view, duration),
          anchorRatio: w > 0 ? x / w : 0.5,
        });
        applyViewport(next, { manual: true });
      } else if (event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
        event.preventDefault();
        const deltaPx = event.deltaX !== 0 ? event.deltaX : event.deltaY;
        applyViewport(panViewport(view, deltaPx / view.pxPerSec, { duration, width: w }), { manual: true });
      }
    };
    frame.addEventListener('wheel', onWheel, { passive: false });
    return () => frame.removeEventListener('wheel', onWheel);
  }, [applyViewport]);

  /* --------------------------- overlay pointer ------------------------ */
  const onOverlayPointerDown = useCallback((event) => {
    const current = pcmRef.current;
    const overlay = overlayRef.current;
    if (!current || !overlay) return;
    if (event.button === 1) {
      event.preventDefault();
      try { overlay.setPointerCapture(event.pointerId); } catch { /* optional */ }
      dragRef.current = { mode: 'pan', pointerId: event.pointerId, startX: event.clientX, startView: viewRef.current.viewStart };
      hoverRef.current = null;
      return;
    }
    if (event.button !== 0) return;
    event.preventDefault();
    try { overlay.focus({ preventScroll: true }); } catch { /* best effort */ }
    try { overlay.setPointerCapture(event.pointerId); } catch { /* optional */ }
    const rect = overlay.getBoundingClientRect();
    const duration = pcmDuration(current);
    const view = viewRef.current;
    if (!(rect.width > 0) || !(view.pxPerSec > 0)) return;
    const x = clamp(event.clientX - rect.left, 0, rect.width);
    const t = xToTime(x, view, duration);
    const sel = selectionRef.current;
    let mode = 'select';
    if (sel && sel.end > sel.start) {
      const xs = timeToX(sel.start, view);
      const xe = timeToX(sel.end, view);
      const dStart = Math.abs(x - xs);
      const dEnd = Math.abs(x - xe);
      if (dStart <= HANDLE_TOLERANCE && (dEnd > HANDLE_TOLERANCE || dStart <= dEnd)) mode = 'resize-start';
      else if (dEnd <= HANDLE_TOLERANCE) mode = 'resize-end';
    }
    dragRef.current = {
      mode, pointerId: event.pointerId, startX: event.clientX, startTime: t,
      lastTime: t, startY: event.clientY, moved: false, initialSelection: sel ? { ...sel } : null,
    };
    hoverRef.current = null;
    anchorRef.current = t;
  }, []);

  const onOverlayPointerMove = useCallback((event) => {
    const current = pcmRef.current;
    const overlay = overlayRef.current;
    if (!current || !overlay) return;
    const rect = overlay.getBoundingClientRect();
    if (!(rect.width > 0)) return;
    const duration = pcmDuration(current);
    const drag = dragRef.current;
    if (!drag) {
      if (event.pointerType === 'touch') return;
      const x = clamp(event.clientX - rect.left, 0, rect.width);
      hoverRef.current = { x, time: xToTime(x, viewRef.current, duration) };
      drawOverlay();
      return;
    }
    if (drag.pointerId !== event.pointerId) return;
    if (drag.mode === 'pan') {
      const dx = event.clientX - drag.startX;
      const px = viewRef.current.pxPerSec;
      if (!(px > 0)) return;
      const next = clampViewport({ ...viewRef.current, viewStart: drag.startView - dx / px }, { duration, width: widthRef.current });
      if (next.viewStart !== viewRef.current.viewStart) {
        viewRef.current = next;
        pauseForManualView();
        redrawAll();
      }
      return;
    }
    const x = clamp(event.clientX - rect.left, 0, rect.width);
    const t = xToTime(x, viewRef.current, duration);
    if (drag.mode === 'select') {
      if (Math.abs(event.clientX - drag.startX) > 3) drag.moved = true;
      if (!drag.moved) return;
      const sel = { start: Math.min(drag.startTime, t), end: Math.max(drag.startTime, t) };
      drag.lastTime = t;
      selectionRef.current = sel;
      anchorRef.current = sel.end;
      if (onSelectionChangeRef.current) onSelectionChangeRef.current(sel);
      drawOverlay();
    } else if (drag.mode === 'resize-start') {
      const end = drag.initialSelection ? drag.initialSelection.end : duration;
      const start = clamp(Math.min(t, end - 0.001), 0, Math.max(0, end - 0.001));
      const sel = { start, end };
      selectionRef.current = sel;
      anchorRef.current = end;
      drawOverlay();
      if (onSelectionChangeRef.current) onSelectionChangeRef.current(sel);
    } else if (drag.mode === 'resize-end') {
      const start = drag.initialSelection ? drag.initialSelection.start : 0;
      const end = clamp(Math.max(t, start + 0.001), Math.min(duration, start + 0.001), duration);
      const sel = { start, end };
      selectionRef.current = sel;
      anchorRef.current = end;
      drawOverlay();
      if (onSelectionChangeRef.current) onSelectionChangeRef.current(sel);
    }
  }, [drawOverlay, pauseForManualView, redrawAll]);

  const onOverlayPointerUp = useCallback((event) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    const overlay = overlayRef.current;
    if (overlay) {
      try { overlay.releasePointerCapture(event.pointerId); } catch { /* optional */ }
    }
    if (drag.mode === 'pan') return;
    const current = pcmRef.current;
    if (!current || !overlay) return;
    const rect = overlay.getBoundingClientRect();
    if (!(rect.width > 0)) return;
    const duration = pcmDuration(current);
    const x = clamp(event.clientX - rect.left, 0, rect.width);
    const t = clamp((drag.mode === 'select' ? xToTime(x, viewRef.current, duration) : drag.lastTime), 0, duration);
    if (drag.mode === 'select' && !drag.moved) {
      if (selectionRef.current) {
        selectionRef.current = null;
        if (onSelectionChangeRef.current) onSelectionChangeRef.current(null);
      }
      anchorRef.current = t;
      currentTimeRef.current = t;
      drawOverlay();
      if (onUserSeekRef.current) onUserSeekRef.current(t);
      return;
    }
    if (drag.mode === 'select') {
      const start = Math.min(drag.startTime, t);
      const end = Math.max(drag.startTime, t);
      if (end - start > 0.005) {
        const sel = { start, end };
        selectionRef.current = sel;
        anchorRef.current = end;
        if (onSelectionChangeRef.current) onSelectionChangeRef.current(sel);
      } else {
        selectionRef.current = null;
        if (onSelectionChangeRef.current) onSelectionChangeRef.current(null);
      }
      drawOverlay();
    } else {
      drawOverlay();
    }
  }, [drawOverlay]);

  const onOverlayPointerCancel = useCallback(() => {
    dragRef.current = null;
  }, []);

  const onOverlayPointerLeave = useCallback(() => {
    if (dragRef.current) return;
    if (hoverRef.current) {
      hoverRef.current = null;
      drawOverlay();
    }
  }, [drawOverlay]);

  /* ---------------------------- keyboard ------------------------------ */
  const onOverlayKeyDown = useCallback((event) => {
    const current = pcmRef.current;
    if (!current) return;
    const duration = pcmDuration(current);
    const key = event.key;
    if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(key)) {
      event.preventDefault();
      const view = viewRef.current;
      const visible = visibleSeconds(view, widthRef.current) || duration;
      const next = nudgeTimeState({
        time: currentTimeRef.current,
        selection: selectionRef.current,
        anchor: anchorRef.current,
        key,
        shiftKey: event.shiftKey,
        altKey: event.altKey,
        visibleSec: visible,
        duration,
      });
      if (!next) return;
      const pos = next.time;
      currentTimeRef.current = pos;
      anchorRef.current = next.anchor;
      const selectionChanged = JSON.stringify(selectionRef.current) !== JSON.stringify(next.selection);
      selectionRef.current = next.selection;
      drawOverlay();
      if (selectionChanged && onSelectionChangeRef.current) onSelectionChangeRef.current(next.selection);
      if (onUserSeekRef.current) onUserSeekRef.current(pos);
      return;
    }
    if (key === '+' || key === '=') {
      event.preventDefault();
      zoomIn();
    } else if (key === '-' || key === '_') {
      event.preventDefault();
      zoomOut();
    } else if (key === '0') {
      event.preventDefault();
      fitView();
    }
  }, [drawOverlay, fitView, zoomIn, zoomOut]);

  /* ----------------------------- overview ----------------------------- */
  const overviewTimeAt = useCallback((clientX) => {
    const canvas = overviewRef.current;
    const current = pcmRef.current;
    if (!canvas || !current) return 0;
    const rect = canvas.getBoundingClientRect();
    if (!(rect.width > 0)) return 0;
    const x = clamp(clientX - rect.left, 0, rect.width);
    return clamp((x / rect.width) * pcmDuration(current), 0, pcmDuration(current));
  }, []);

  const onOverviewPointerDown = useCallback((event) => {
    const current = pcmRef.current;
    const canvas = overviewRef.current;
    if (!current || !canvas) return;
    if (event.button !== 0) return;
    const duration = pcmDuration(current);
    const w = widthRef.current;
    const view = viewRef.current;
    const visible = visibleSeconds(view, w);
    if (!(duration > 0) || !(visible > 0) || !(w > 0)) return;
    event.preventDefault();
    try { canvas.setPointerCapture(event.pointerId); } catch { /* optional */ }
    const rect = canvas.getBoundingClientRect();
    if (!(rect.width > 0)) return;
    const x = clamp(event.clientX - rect.left, 0, rect.width);
    const x0 = (view.viewStart / duration) * rect.width;
    const x1 = ((view.viewStart + visible) / duration) * rect.width;
    let mode = 'move';
    const edge = 8;
    const nearLeft = Math.abs(x - x0) <= edge;
    const nearRight = Math.abs(x - x1) <= edge;
    if (nearLeft && !nearRight) mode = 'resize-left';
    else if (nearRight && !nearLeft) mode = 'resize-right';
    if (mode === 'move' && (x < x0 - 2 || x > x1 + 2)) {
      const time = (x / rect.width) * duration;
      applyViewport(centerOnTime(view, time, { duration, width: w, ratio: 0.5 }), { manual: true });
    }
    overviewDragRef.current = {
      mode, pointerId: event.pointerId, startX: x, startView: viewRef.current.viewStart,
      startTime: (x / rect.width) * duration, anchorEnd: viewRef.current.viewStart + visible,
      anchorStart: viewRef.current.viewStart, moved: false,
      rectWidth: rect.width,
    };
  }, [applyViewport]);

  const onOverviewPointerMove = useCallback((event) => {
    const drag = overviewDragRef.current;
    const current = pcmRef.current;
    if (!drag || !current || drag.pointerId !== event.pointerId) return;
    const canvas = overviewRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (!(rect.width > 0)) return;
    const duration = pcmDuration(current);
    const w = widthRef.current;
    const x = clamp(event.clientX - rect.left, 0, rect.width);
    if (Math.abs(x - drag.startX) > 2) drag.moved = true;
    if (!drag.moved) return;
    const time = (x / rect.width) * duration;
    if (drag.mode === 'move') {
      const delta = ((x - drag.startX) / rect.width) * duration;
      applyViewport(clampViewport({ ...viewRef.current, viewStart: drag.startView + delta }, { duration, width: w }), { manual: true });
    } else if (drag.mode === 'resize-left') {
      const limits = zoomLimits(duration, w);
      const minVisible = w / limits.maxPxPerSec;
      const maxStart = Math.max(0, drag.anchorEnd - minVisible);
      const start = clamp(time, 0, maxStart);
      const visible = Math.max(minVisible, drag.anchorEnd - start);
      applyViewport({ viewStart: start, pxPerSec: w / visible }, { manual: true });
    } else if (drag.mode === 'resize-right') {
      const limits = zoomLimits(duration, w);
      const minVisible = w / limits.maxPxPerSec;
      const end = clamp(time, drag.anchorStart + minVisible, duration);
      const visible = Math.max(minVisible, end - drag.anchorStart);
      applyViewport({ viewStart: drag.anchorStart, pxPerSec: w / visible }, { manual: true });
    }
  }, [applyViewport]);

  const onOverviewPointerUp = useCallback((event) => {
    const drag = overviewDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    overviewDragRef.current = null;
    const canvas = overviewRef.current;
    if (canvas) {
      try { canvas.releasePointerCapture(event.pointerId); } catch { /* optional */ }
    }
    if (!drag.moved && drag.mode !== 'resize-left' && drag.mode !== 'resize-right') {
      // A plain click on the overview moves the playhead.
      seekInternal(drag.startTime);
    }
  }, [seekInternal]);

  /* ---------------------------- scrollbar ----------------------------- */
  const onScrollPointerDown = useCallback((event) => {
    const current = pcmRef.current;
    const track = scrollRef.current;
    if (!current || !track || event.button !== 0) return;
    const rect = track.getBoundingClientRect();
    const w = widthRef.current;
    const duration = pcmDuration(current);
    const view = viewRef.current;
    const visible = visibleSeconds(view, w);
    if (!(rect.width > 0) || !(duration > 0) || !(visible > 0)) return;
    event.preventDefault();
    try { track.setPointerCapture(event.pointerId); } catch { /* optional */ }
    if (event.target !== thumbRef.current) {
      const ratio = clamp((event.clientX - rect.left) / rect.width, 0, 1);
      const time = ratio * duration;
      applyViewport(centerOnTime(view, time, { duration, width: w, ratio: 0.5 }), { manual: true });
    }
    scrollDragRef.current = {
      pointerId: event.pointerId, startX: event.clientX, startView: viewRef.current.viewStart,
      trackWidth: rect.width,
    };
  }, [applyViewport]);

  const onScrollPointerMove = useCallback((event) => {
    const drag = scrollDragRef.current;
    const current = pcmRef.current;
    if (!drag || !current || drag.pointerId !== event.pointerId) return;
    const duration = pcmDuration(current);
    const w = widthRef.current;
    const visible = visibleSeconds(viewRef.current, w);
    if (!(duration > 0) || !(visible > 0)) return;
    const nextStart = panByScrollbarDrag(drag.startView, event.clientX - drag.startX, drag.trackWidth, visible, duration);
    applyViewport(clampViewport({ ...viewRef.current, viewStart: nextStart }, { duration, width: w }), { manual: true });
  }, [applyViewport]);

  const onScrollPointerUp = useCallback((event) => {
    const drag = scrollDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    scrollDragRef.current = null;
    const track = scrollRef.current;
    if (track) { try { track.releasePointerCapture(event.pointerId); } catch { /* optional */ } }
  }, []);

  /* ------------------------------ render ------------------------------ */
  const current = pcm;
  const duration = current ? pcmDuration(current) : 0;
  const fitPx = width > 0 && duration > 0 ? width / duration : 0;
  const limits = zoomLimits(duration, width);
  const factor = fitPx > 0 && zoomPx > 0 ? zoomPx / fitPx : 1;
  const canZoomMore = fitPx > 0 && limits.maxPxPerSec > fitPx + 1e-9;
  const zoomSlider = canZoomMore && zoomPx > 0
    ? clamp(Math.log(Math.max(fitPx, zoomPx) / fitPx) / Math.log(limits.maxPxPerSec / fitPx), 0, 1)
    : 0;
  const onZoomSlider = (event) => {
    const value = Number(event.target.value);
    if (!(fitPx > 0) || !(limits.maxPxPerSec > fitPx)) return;
    const nextPx = fitPx * (limits.maxPxPerSec / fitPx) ** value;
    const view = viewRef.current;
    const visible = visibleSeconds(view, width);
    const time = currentTimeRef.current;
    const inView = time >= view.viewStart && time <= view.viewStart + visible;
    const anchor = inView ? time : view.viewStart + visible / 2;
    applyViewport(zoomViewport(view, { duration, width, nextPxPerSec: nextPx, anchorSec: anchor }), { manual: true });
  };

  return (
    <div className="rs-tl" ref={containerRef}>
      <div className="rs-tl-toolbar" role="toolbar" aria-label={tr('timeline.toolbarAria')}>
        <div className="rs-tl-tools">
          <button type="button" className="rs-tl-icon-btn" onClick={zoomOut} disabled={!current || !canZoomMore} aria-label={tr('timeline.zoomOut')} title={tr('timeline.zoomOut')}>−</button>
          <input
            className="rs-tl-zoom-slider"
            type="range"
            min="0"
            max="1"
            step="0.001"
            value={zoomSlider}
            onChange={onZoomSlider}
            disabled={!current || !canZoomMore}
            aria-label={tr('timeline.zoomAria')}
            title={tr('timeline.zoomAria')}
          />
          <button type="button" className="rs-tl-icon-btn" onClick={zoomIn} disabled={!current || !canZoomMore} aria-label={tr('timeline.zoomIn')} title={tr('timeline.zoomIn')}>+</button>
          <span className="rs-tl-zoom-readout" title={`${zoomPx.toFixed(1)} px/s`}>{formatZoomFactor(factor)}</span>
          <span className="rs-tl-sep" aria-hidden="true" />
          <button type="button" className="rs-tl-btn" onClick={fitView} disabled={!current} title={tr('timeline.fitHint')}>{tr('timeline.fit')}</button>
          <button type="button" className="rs-tl-btn" onClick={zoomSelection} disabled={!current || !selection} title={tr('timeline.zoomSelectionHint')}>{tr('timeline.zoomSelection')}</button>
        </div>
        <div className="rs-tl-tools">
          <button
            type="button"
            className={`rs-tl-toggle${showLoudness ? ' is-on' : ''}`}
            aria-pressed={showLoudness}
            onClick={() => setShowLoudness((value) => !value)}
            disabled={!current}
            title={tr('timeline.loudnessLaneHint')}
          >
            <span className="rs-tl-toggle-dot" aria-hidden="true" />
            {tr('timeline.loudnessLane')}
          </button>
          <button
            type="button"
            className={`rs-tl-toggle${followEnabled ? ' is-on' : ''}`}
            aria-pressed={followEnabled}
            onClick={toggleFollow}
            title={tr('timeline.followHint')}
          >
            <span className="rs-tl-toggle-dot" aria-hidden="true" />
            {tr('timeline.follow')}
          </button>
          {followEnabled && followSuspended ? (
            <button type="button" className="rs-tl-btn rs-tl-btn-accent" onClick={resumeFollow} title={tr('timeline.returnPlayheadHint')}>{tr('timeline.returnPlayhead')}</button>
          ) : null}
        </div>
      </div>

      <div className="rs-tl-overview">
        <canvas
          ref={overviewRef}
          className="rs-tl-overview-canvas"
          aria-label={tr('timeline.overviewAria')}
          title={tr('timeline.overviewAria')}
          onPointerDown={onOverviewPointerDown}
          onPointerMove={onOverviewPointerMove}
          onPointerUp={onOverviewPointerUp}
          onPointerCancel={onOverviewPointerUp}
        />
      </div>

      <div className="rs-tl-frame" ref={frameRef} style={{ height: `${layout.height}px` }}>
        <canvas ref={baseRef} className="rs-tl-base" aria-hidden="true" />
        <canvas
          ref={overlayRef}
          className={`rs-tl-overlay${current ? '' : ' disabled'}`}
          tabIndex={current ? 0 : -1}
          role="group"
          aria-label={tr('timeline.rulerAria')}
          onPointerDown={onOverlayPointerDown}
          onPointerMove={onOverlayPointerMove}
          onPointerUp={onOverlayPointerUp}
          onPointerCancel={onOverlayPointerCancel}
          onPointerLeave={onOverlayPointerLeave}
          onKeyDown={onOverlayKeyDown}
        />
        {!current ? <div className="rs-tl-empty">{tr('emptyWave')}</div> : null}
      </div>

      <div
        className="rs-tl-scroll"
        ref={scrollRef}
        role="scrollbar"
        aria-label={tr('timeline.hScrollAria')}
        aria-orientation="horizontal"
        aria-valuemin={0}
        aria-valuemax={Math.round(duration)}
        aria-valuenow={Math.round(viewRef.current.viewStart)}
        onPointerDown={onScrollPointerDown}
        onPointerMove={onScrollPointerMove}
        onPointerUp={onScrollPointerUp}
        onPointerCancel={onScrollPointerUp}
      >
        <div className="rs-tl-scroll-thumb" ref={thumbRef} />
      </div>

      <div className="rs-tl-foot">
        <span className="rs-tl-range" ref={rangeRef}>{tr('timeline.visibleRangeEmpty')}</span>
        <span className="rs-tl-legend">
          {showLoudness ? tr('timeline.axesBoth') : tr('timeline.axesWave')}
        </span>
      </div>
    </div>
  );
}
