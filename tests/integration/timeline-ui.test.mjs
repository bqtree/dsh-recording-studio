import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DICTS } from '../../src/client/i18n.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (relative) => readFile(path.join(root, relative), 'utf8');

test('TimelineEditor translation keys all exist in zh and en dictionaries', async () => {
  const source = await read('src/client/TimelineEditor.jsx');
  const keys = new Set();
  for (const match of source.matchAll(/(?:tr|tRef\.current)\('([^']+)'/g)) keys.add(match[1]);
  for (const match of source.matchAll(/\btr\('([^']+)',\s*\{/g)) keys.add(match[1]);
  assert.ok(keys.size >= 15, `expected the timeline UI to use dictionary keys, found ${keys.size}`);
  for (const key of keys) {
    assert.ok(DICTS.zh[key], `missing zh key: ${key}`);
    assert.ok(DICTS.en[key], `missing en key: ${key}`);
  }
  for (const required of [
    'timeline.zoomIn', 'timeline.zoomOut', 'timeline.fit', 'timeline.zoomSelection',
    'timeline.follow', 'timeline.loudnessLane', 'timeline.returnPlayhead', 'timeline.targetLine',
  ]) {
    assert.ok(keys.has(required), `TimelineEditor does not reference ${required}`);
  }
});

test('client entry uses the canvas timeline and no longer imports WaveSurfer', async () => {
  const index = await read('src/client/index.jsx');
  const editor = await read('src/client/TimelineEditor.jsx');
  assert.match(index, /import TimelineEditor from '\.\/TimelineEditor\.jsx'/);
  assert.match(index, /<TimelineEditor[\s\S]*?apiRef=\{timelineRef\}/);
  assert.match(index, /projectEpoch/);
  assert.ok(!/wavesurfer/i.test(index + editor), 'WaveSurfer should be fully replaced');
  assert.ok(!/loadBlob/.test(index + editor), 'the old full-file blob decode path should be gone');
  for (const element of ['baseRef', 'overlayRef', 'overviewRef', 'thumbRef']) {
    assert.match(editor, new RegExp(`ref=\\{${element}\\}`), `${element} canvas/thumb should be rendered`);
  }
  for (const hook of ['onPointerDown', 'onPointerMove', 'onPointerUp', 'onPointerCancel', 'onPointerLeave', 'onKeyDown']) {
    assert.match(editor, new RegExp(hook), `missing ${hook} handler`);
  }
});

test('timeline renderer keeps the hot path out of React state and batches redraws', async () => {
  const editor = await read('src/client/TimelineEditor.jsx');
  assert.match(editor, /useRef\(\{ viewStart: 0, pxPerSec: 0 \}\)/);
  assert.match(editor, /const redrawAll = useCallback\(\(\) => \{[\s\S]*?drawBase\(\);[\s\S]*?drawOverlay\(\);[\s\S]*?drawOverview\(\);[\s\S]*?drawChrome\(\);/);
  assert.match(editor, /ResizeObserver/);
  assert.match(editor, /devicePixelRatio/);
  assert.match(editor, /addEventListener\('wheel', onWheel, \{ passive: false \}\)/);
  assert.match(editor, /queryPeakColumns\(/);
  assert.match(editor, /measureMomentaryLoudness\(/);
  assert.match(editor, /window/);
  // The canvas colours come from DSH tokens, never from hard-coded colours.
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(editor), 'literal hex colour in TimelineEditor');
  for (const token of [
    '--dsw-alias-bg-layer-2', '--dsw-alias-label-primary', '--dsw-alias-brand-primary',
    '--dsw-alias-state-error-primary', '--dsw-alias-state-success-primary',
  ]) {
    assert.ok(editor.includes(token), `TimelineEditor missing theme token ${token}`);
  }
});

test('timeline stylesheet defines the canvas workspace and keeps token-only colours', async () => {
  const css = await read('src/client/style.css');
  for (const cls of [
    '.rs-tl-toolbar', '.rs-tl-icon-btn', '.rs-tl-zoom-slider', '.rs-tl-toggle',
    '.rs-tl-overview', '.rs-tl-frame', '.rs-tl-base', '.rs-tl-overlay',
    '.rs-tl-empty', '.rs-tl-scroll', '.rs-tl-scroll-thumb', '.rs-tl-foot',
  ]) {
    assert.ok(css.includes(cls), `missing timeline style ${cls}`);
  }
  assert.ok(!/\.rs-wave-/.test(css), 'legacy WaveSurfer shell styles should be removed');
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(css));
  assert.match(css, /\.rs-tl-overlay\s*\{[^}]*touch-action:\s*none/);
  assert.match(css, /\.rs-tl-scroll\s*\{[^}]*touch-action:\s*none/);
});

test('built client bundle contains the unified workbench and not the old WaveSurfer dependency', async () => {
  const bundle = await read('lib/client.js');
  assert.match(bundle, /mt-workbench/);
  assert.match(bundle, /st-media-panel/);
  assert.match(bundle, /st-inspector-tabs/);
  assert.match(bundle, /multitrack\.import\.title/);
  assert.match(bundle, /multitrack\.recordSettings/);
  assert.ok(!/wavesurfer\.js/i.test(bundle), 'bundle still references wavesurfer.js');
  assert.ok(await read('package.json').then((text) => !/"wavesurfer\.js"/.test(text)), 'unused wavesurfer dependency should be gone');
});
