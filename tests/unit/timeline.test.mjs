import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTicks,
  centerOnTime,
  chooseTickStep,
  clampViewport,
  fitViewport,
  followViewport,
  formatTickLabel,
  formatZoomFactor,
  keyboardStepSeconds,
  lufsNorm,
  nudgeTimeState,
  panByScrollbarDrag,
  panViewport,
  peakDbNorm,
  scrollbarMetrics,
  timelineLayout,
  timeToX,
  visibleSeconds,
  xToTime,
  zoomByFactor,
  zoomLimits,
  zoomToRange,
  zoomViewport,
} from '../../src/shared/timeline.js';

const W = 1000;

test('fitViewport and zoom limits cover empty, normal and ultra-short audio', () => {
  assert.deepEqual(fitViewport(0, W), { viewStart: 0, pxPerSec: 0 });
  assert.deepEqual(fitViewport(60, 0), { viewStart: 0, pxPerSec: 0 });
  assert.deepEqual(fitViewport(60, W), { viewStart: 0, pxPerSec: W / 60 });
  assert.equal(zoomLimits(60, W).minPxPerSec, W / 60);
  assert.equal(zoomLimits(60, W).maxPxPerSec, 1000);
  // A 0.5 s file already fits above 1000 px/s, so fit wins as the upper limit.
  assert.equal(zoomLimits(0.5, W).maxPxPerSec, 2000);
});

test('clampViewport keeps zoom between fit and max and start inside bounds', () => {
  const fit = W / 60;
  const tooFar = clampViewport({ viewStart: 999, pxPerSec: 1 }, { duration: 60, width: W });
  assert.equal(tooFar.pxPerSec, fit);
  assert.equal(tooFar.viewStart, 0);
  const zoomed = clampViewport({ viewStart: 59, pxPerSec: 100 }, { duration: 60, width: W });
  assert.equal(zoomed.pxPerSec, 100);
  assert.equal(zoomed.viewStart, 50);
  const tooTight = clampViewport({ viewStart: 0, pxPerSec: 99999 }, { duration: 60, width: W });
  assert.equal(tooTight.pxPerSec, 1000);
});

test('timeToX/xToTime are inverses and clamp outside the file', () => {
  const view = { viewStart: 10, pxPerSec: 50 };
  assert.equal(timeToX(12, view), 100);
  assert.equal(xToTime(100, view, 60), 12);
  assert.equal(xToTime(-999, view, 60), 0);
  assert.equal(xToTime(999999, view, 60), 60);
  assert.equal(visibleSeconds(view, W), 20);
});

test('zoomViewport keeps the anchored time under the cursor', () => {
  const base = { viewStart: 0, pxPerSec: 20 }; // 50 s visible in 1000px
  const anchorX = 730;
  const anchorSec = xToTime(anchorX, base, 120);
  const next = zoomViewport(base, {
    duration: 120, width: W, nextPxPerSec: 80, anchorSec, anchorRatio: anchorX / W,
  });
  assert.equal(next.pxPerSec, 80);
  assert.ok(Math.abs(timeToX(anchorSec, next) - anchorX) < 1e-6, 'anchor shifted');
  // Anchor in the last 10% when zooming out: clamped at start 0.
  const out = zoomViewport({ viewStart: 40, pxPerSec: 50 }, { duration: 120, width: W, nextPxPerSec: 20, anchorSec: 45 });
  assert.equal(out.pxPerSec, 20);
  assert.ok(out.viewStart >= 0 && out.viewStart <= 120 - visibleSeconds(out, W));
});

test('zoomByFactor and zoomToRange stay bounded and frame the selection', () => {
  const base = fitViewport(300, W);
  const doubled = zoomByFactor(base, { duration: 300, width: W }, 2);
  assert.equal(doubled.pxPerSec, 2 * W / 300);
  const framed = zoomToRange(doubled, { start: 100, end: 110 }, { duration: 300, width: W });
  assert.ok(framed.pxPerSec > doubled.pxPerSec);
  const visible = visibleSeconds(framed, W);
  assert.ok(framed.viewStart <= 100 && framed.viewStart + visible >= 110);
  // Selection at the very end clamps to the right edge.
  const atEnd = zoomToRange(base, { start: 295, end: 300 }, { duration: 300, width: W });
  assert.ok(Math.abs(atEnd.viewStart + visibleSeconds(atEnd, W) - 300) < 1e-6);
  // Degenerate selection returns a clamped viewport.
  assert.deepEqual(zoomToRange(base, { start: 5, end: 5 }, { duration: 300, width: W }), clampViewport(base, { duration: 300, width: W }));
});

test('zoomToRange caps extreme zoom on millisecond selections', () => {
  const fit = fitViewport(600, W);
  const tiny = zoomToRange(fit, { start: 100, end: 100.0005 }, { duration: 600, width: W });
  assert.equal(tiny.pxPerSec, 1000);
  const visible = visibleSeconds(tiny, W);
  assert.ok(visible >= 1 - 1e-9);
});

test('panViewport, centerOnTime and followViewport behave like a transport camera', () => {
  const view = { viewStart: 10, pxPerSec: 50 }; // 20 s visible
  const opts = { duration: 100, width: W };
  assert.equal(panViewport(view, 3, opts).viewStart, 13);
  assert.equal(panViewport(view, 1000, opts).viewStart, 80);
  assert.equal(panViewport(view, -1000, opts).viewStart, 0);
  assert.equal(centerOnTime(view, 60, opts).viewStart, 50);
  // Inside the trigger window: same object, no redraw.
  assert.equal(followViewport(view, 20, opts), view);
  const paged = followViewport(view, 28, opts); // 28 > 10 + 20*0.85
  assert.ok(paged !== view);
  assert.ok(Math.abs(paged.viewStart - (28 - 20 * 0.12)) < 1e-9);
  // Playhead behind the viewport also pages back.
  const back = followViewport(view, 2, opts);
  assert.ok(back.viewStart < view.viewStart);
});

test('keyboardStepSeconds adapts to visible span and honours bounds', () => {
  assert.equal(keyboardStepSeconds(0), 0.1);
  assert.equal(keyboardStepSeconds(1000), 1);
  assert.equal(keyboardStepSeconds(10), 0.1);
  assert.equal(keyboardStepSeconds(1.234), 0.012);
  assert.equal(keyboardStepSeconds(0.01), 0.001);
  assert.equal(keyboardStepSeconds(500, { maxStep: 0.25 }), 0.25);
});

test('nudgeTimeState moves the playhead, clears selection on plain arrows and keeps it during Alt nudge', () => {
  const base = { time: 10, selection: { start: 4, end: 6 }, anchor: 6, visibleSec: 10, duration: 60 };
  const left = nudgeTimeState({ ...base, key: 'ArrowLeft' });
  assert.equal(left.time, 9.9);
  assert.equal(left.selection, null);
  assert.equal(left.anchor, 9.9);
  const home = nudgeTimeState({ ...base, key: 'Home' });
  assert.equal(home.time, 0);
  const end = nudgeTimeState({ ...base, key: 'End' });
  assert.equal(end.time, 60);
  // Alt+Arrow is a fixed 1 ms nudge, rounded to the millisecond grid.
  const micro = nudgeTimeState({ ...base, time: 10.0004, key: 'ArrowRight', altKey: true });
  assert.equal(micro.time, 10.001);
  assert.deepEqual(micro.selection, base.selection, 'Alt nudge preserves an existing selection');
  assert.equal(micro.anchor, 6);
  const microLeft = nudgeTimeState({ ...base, time: 0.0004, key: 'ArrowLeft', altKey: true });
  assert.equal(microLeft.time, 0);
  // Step adapts to visible span.
  const oneSecond = nudgeTimeState({ ...base, time: 10, selection: null, key: 'ArrowRight', visibleSec: 1 });
  assert.equal(oneSecond.time, 10.01);
});

test('Shift+arrows extend the pushed selection edge and respect boundaries', () => {
  const base = { selection: { start: 4, end: 6 }, anchor: 6, visibleSec: 10, duration: 60 };
  const growEnd = nudgeTimeState({ ...base, time: 0, key: 'ArrowRight', shiftKey: true });
  assert.deepEqual(growEnd.selection, { start: 4, end: 6.1 });
  assert.equal(growEnd.time, 6.1);
  assert.equal(growEnd.anchor, 4);
  const growStart = nudgeTimeState({ ...base, time: 60, key: 'ArrowLeft', shiftKey: true });
  assert.deepEqual(growStart.selection, { start: 3.9, end: 6 });
  assert.equal(growStart.time, 3.9);
  const toHome = nudgeTimeState({ ...base, key: 'Home', shiftKey: true });
  assert.deepEqual(toHome.selection, { start: 0, end: 6 });
  const toEnd = nudgeTimeState({ ...base, key: 'End', shiftKey: true });
  assert.deepEqual(toEnd.selection, { start: 4, end: 60 });
  const clampRight = nudgeTimeState({ time: 59.95, selection: { start: 4, end: 60 }, anchor: 4, key: 'ArrowRight', shiftKey: true, visibleSec: 10, duration: 60 });
  assert.equal(clampRight.time, 60);
  // Keyboard-only flow: no selection yet, Shift+Right creates one from the anchor.
  const fresh = nudgeTimeState({ time: 5, selection: null, anchor: 5, key: 'ArrowRight', shiftKey: true, visibleSec: 10, duration: 60 });
  assert.deepEqual(fresh.selection, { start: 5, end: 5.1 });
  // Zero-width keyboard ranges yield null rather than an invalid range.
  const collapse = nudgeTimeState({ time: 0, selection: null, anchor: 0, key: 'Home', shiftKey: true, visibleSec: 10, duration: 60 });
  assert.equal(collapse.selection, null);
  // Non-navigation keys are ignored by the pure helper.
  assert.equal(nudgeTimeState({ key: 'a', time: 1, duration: 60 }), null);
});

test('tick step is always 1/2/5*10^n and gives >= 80px major spacing', () => {
  for (const px of [0.01, 0.5, 1.3, 7, 33, 120, 999]) {
    const step = chooseTickStep(px, { minMajorPx: 80 });
    const mantissa = step / 10 ** Math.floor(Math.log10(step));
    assert.ok([1, 2, 5].some((m) => Math.abs(m - mantissa) < 1e-9) || Math.abs(mantissa - 10) < 1e-9, `bad mantissa ${mantissa}`);
    assert.ok(step * px >= 80 - 1e-6, `${step} * ${px} too tight`);
  }
});

test('buildTicks filters to the visible window and separates major/minor ticks', () => {
  const ticks = buildTicks(60, 60, 1000 / 60, { minMajorPx: 80 });
  assert.ok(ticks.major.length >= 4);
  for (const tick of ticks.major) {
    assert.ok(tick.x >= -1e-6 && tick.x <= 1000 + 1e-6);
    assert.ok(tick.time >= 60 - 1e-6 && tick.time <= 120 + 1e-6);
  }
  for (const tick of ticks.minor) {
    assert.ok(tick.time >= 60 - 1e-6 && tick.time <= 120 + 1e-6);
    const ratio = tick.time / ticks.step;
    assert.ok(Math.abs(ratio - Math.round(ratio)) > 1e-4, 'minor overlaps major');
  }
  assert.ok(ticks.major.every((tick, i, arr) => i === 0 || tick.time > arr[i - 1].time));
  const zoomed = buildTicks(12.3, 1.2, 800, { minMajorPx: 80 });
  assert.ok(zoomed.major.length >= 2);
  assert.ok(zoomed.step < 1, 'zoomed ruler should use sub-second majors');
  assert.ok(zoomed.major.some((tick) => /\.\d+$/.test(tick.label)));
  assert.deepEqual(buildTicks(0, 0, 100).major, []);
});

test('formatTickLabel upgrades precision and handles hours', () => {
  assert.equal(formatTickLabel(0, 1), '00:00');
  assert.equal(formatTickLabel(62, 1), '01:02');
  assert.equal(formatTickLabel(62.5, 0.1), '01:02.5');
  assert.equal(formatTickLabel(62.35, 0.01), '01:02.35');
  assert.equal(formatTickLabel(62.351, 0.001), '01:02.351');
  assert.equal(formatTickLabel(3661.5, 0.1), '1:01:01.5');
  assert.equal(formatTickLabel(0.2, 0.2), '00:00.2');
  assert.equal(formatTickLabel(-1.5, 0.1), '-00:01.5');
});

test('formatZoomFactor keeps readouts readable across orders of magnitude', () => {
  assert.equal(formatZoomFactor(1), '1.0×');
  assert.equal(formatZoomFactor(3.24), '3.2×');
  assert.equal(formatZoomFactor(12.6), '13×');
  assert.equal(formatZoomFactor(1200), '1.2k×');
  assert.equal(formatZoomFactor(45000), '45k×');
  assert.equal(formatZoomFactor(0), '1×');
  assert.equal(formatZoomFactor(NaN), '1×');
});

test('scrollbar metrics and thumb drag pan accurately including the end', () => {
  const metrics = scrollbarMetrics(30, 20, 100);
  assert.equal(metrics.thumbFraction, 0.2);
  assert.equal(metrics.leftFraction, 0.3);
  // 20 s visible of 100 s means 20 % thumb; travel = 800px. maxStart = 80.
  const atEnd = panByScrollbarDrag(0, 800, 1000, 20, 100);
  assert.ok(Math.abs(atEnd - 80) < 1e-9);
  assert.equal(panByScrollbarDrag(10, 1e9, 1000, 20, 100), 80);
  assert.equal(panByScrollbarDrag(10, -1e9, 1000, 20, 100), 0);
  // Whole file visible: no travel, view stays.
  assert.equal(panByScrollbarDrag(0, 100, 1000, 100, 100), 0);
  assert.equal(panByScrollbarDrag(5, 100, 0, 20, 100), 0);
});

test('timelineLayout stacks ruler, wave and optional loudness without overlap', () => {
  const compact = timelineLayout({ showLoudness: false });
  assert.equal(compact.ruler.top, 0);
  assert.equal(compact.wave.top, compact.ruler.height + 4);
  assert.equal(compact.loudness, null);
  assert.ok(compact.height > compact.wave.top + compact.wave.height);
  const full = timelineLayout({ showLoudness: true });
  assert.ok(full.loudness);
  assert.equal(full.loudness.top, full.wave.top + full.wave.height + 6);
  assert.ok(full.height > full.loudness.top + full.loudness.height);
  assert.ok(full.height > compact.height);
});

test('dBFS and LUFS mapping functions clamp and are monotonic', () => {
  assert.equal(peakDbNorm(0), 0);
  assert.equal(peakDbNorm(1), 1);
  assert.ok(Math.abs(peakDbNorm(0.5) - (20 * Math.log10(0.5) + 60) / 60) < 1e-9);
  assert.ok(peakDbNorm(0.1) > peakDbNorm(0.01));
  assert.equal(peakDbNorm(10), 1);
  assert.equal(peakDbNorm(-1), 0);
  assert.equal(lufsNorm(-Infinity), 0);
  assert.equal(lufsNorm(-60), 0);
  assert.equal(lufsNorm(-6), 1);
  assert.ok(lufsNorm(-16) > lufsNorm(-24));
  assert.equal(lufsNorm(0), 1);
});
