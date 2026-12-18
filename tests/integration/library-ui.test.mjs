import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DICTS, LOCALE_IDS } from '../../src/client/i18n.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (relative) => readFile(path.join(root, relative), 'utf8');

function literalKeys(source) {
  const keys = new Set();
  for (const match of source.matchAll(/(?:text|tr|t)\('([^']+)'/g)) keys.add(match[1]);
  return keys;
}

test('library UI translation keys exist in every supported dictionary', async () => {
  const source = await read('src/client/LibraryWorkspace.jsx');
  const index = await read('src/client/index.jsx');
  const keys = new Set([...literalKeys(source), ...literalKeys(index)]);
  const dynamic = [
    ...['voice', 'ambience', 'music', 'sfx', 'reference', 'none'].map((r) => `library.role.${r}`),
    ...['recent', 'name', 'duration', 'size', 'deleted'].map((s) => `library.sort.${s}`),
    ...['upload', 'analyze', 'patch', 'done'].map((s) => `library.stage.${s}`),
    ...['all', 'favorite', 'recent', 'trash'].map((s) => `library.scope.${s}`),
  ];
  for (const key of [...keys, ...dynamic]) {
    if (!/^(library|workspace)\./.test(key)) continue;
    for (const id of LOCALE_IDS) assert.ok(DICTS[id][key], `missing ${id} key: ${key}`);
  }
  for (const required of ['workspace.editor', 'workspace.library', 'library.importButton', 'library.addTitle', 'library.appendCurrent', 'library.trashHint']) {
    for (const id of LOCALE_IDS) assert.ok(DICTS[id][required], `missing ${id} required translation ${required}`);
  }
  assert.ok(keys.has('library.appendCurrent') || source.includes('appendCurrent'), 'timeline add actions should use dictionary keys');
});

test('StudioPage mounts one unified studio workbench with media, tuning and recording wired in', async () => {
  const index = await read('src/client/index.jsx');
  assert.match(index, /import LibraryWorkspace from '\.\/LibraryWorkspace\.jsx'/);
  assert.match(index, /import MultiTrackWorkspace from '\.\/MultiTrackWorkspace\.jsx'/);
  assert.match(index, /<MultiTrackWorkspace[\s\S]*?t=\{tr\}[\s\S]*?params=\{params\}[\s\S]*?effectsOn=\{effectsOn\}[\s\S]*?presetId=\{presetId\}[\s\S]*?onParamChange=\{updateParam\}[\s\S]*?onPresetChange=\{applyPreset\}[\s\S]*?onToggleEffects=\{toggleEffects\}[\s\S]*?onLufsChange=\{setLufsTarget\}/);
  assert.ok(!/rs-workspace-tabs|WorkspaceTabs/.test(index.split('const workspaceItems')[0].replace(/^\s*\/\/.*$/gm, '')), 'visible page should not render workspace tabs');
  assert.match(index, /const addLibraryAssetToTimeline = useCallback\(async \(asset, mode = 'replace'\)/);
  assert.match(index, /concatPcm\(previous, decoded\)/);
  assert.match(index, /applyPcm\(decoded, \{ recordHistory: Boolean\(previous\), clearHistory: false \}\)/);
  assert.match(index, /recordHistory: true/);
  assert.match(index, /decodeAudioBytes\(bytes\)/);
  const multitrack = await read('src/client/MultiTrackWorkspace.jsx');
  for (const component of ['MediaPanel', 'TuningPanel', 'RecorderPanel', 'ImportSheet']) {
    assert.match(multitrack, new RegExp(`<${component}|import ${component} from`), `unified workbench should mount ${component}`);
  }
});

test('LibraryWorkspace implements import, analysis, editing, audition, trash and timeline actions', async () => {
  const source = await read('src/client/LibraryWorkspace.jsx');
  for (const token of [
    'fetchAllAssets', 'uploadLibraryFile', 'patchAsset', 'fetchAssetBytes', 'decodeAudioBuffer',
    'trashLibraryAsset', 'restoreLibraryAsset', 'deleteLibraryAssetPermanently',
    'onDragEnter', 'onDragOver', 'onDragLeave', 'onDrop', 'onFileInput',
    'toggleAudition', 'stopAudition', 'toggleFavorite', 'saveName', 'saveNotes', 'enqueueTagUpdate',
    'inferRoleFromName', 'filterAndSortAssets', 'tagCounts', 'libraryStats',
    'aria-pressed', 'aria-live="polite"', 'role="alertdialog"', 'tabIndex={0}',
  ]) {
    assert.ok(source.includes(token), `LibraryWorkspace is missing ${token}`);
  }
  assert.match(source, /const files = Array\.from\(event\.target\.files \|\| \[\]\);\s*event\.target\.value = '';\s*importFiles\(files\);/);
  assert.match(source, /enqueueTagUpdate\(\(tags\) => \[\.\.\.tags, \.\.\.draft\]\)/);
  assert.match(source, /className="rs-lib-file-input"[\s\S]*?multiple/);
  assert.match(source, /hasPcm \? \([\s\S]*?library\.replaceCurrent[\s\S]*?\) : \(/);
  assert.match(source, /onAddToTimeline\(selected, mode\)/);
});

test('library client helper keeps analysis and fetch error handling explicit', async () => {
  const client = await read('src/client/library-client.js');
  for (const token of [
    'uploadLibraryFile', 'analyzeAudioBytes', 'decodeAudioBytes', 'decodeAudioBuffer',
    'summarizePeaks', 'measureLufs', 'readWavInfo', 'fetchAllAssets', 'patchAsset',
    'trashLibraryAsset', 'restoreLibraryAsset', 'deleteLibraryAssetPermanently', 'fetchAssetBytes',
  ]) {
    assert.ok(client.includes(token), `library-client missing ${token}`);
  }
  assert.match(client, /mime: file\.type \|\| ''/);
  assert.match(client, /content-type': 'application\/octet-stream'/);
  assert.match(client, /const needsAnalysis = !\(asset\.durationSec >= 0 && Array\.isArray\(asset\.analysis\?\.thumbPeaks\) && asset\.analysis\.thumbPeaks\.length\);/);
  assert.match(client, /error\.status = res\.status;/);
  assert.match(client, /error\.usage = data && data\.usage;/);
});

test('library and workspace styles define the new surfaces with theme tokens only', async () => {
  const css = await read('src/client/style.css');
  for (const cls of [
    '.rs-workspace-tabs', '.rs-workspace-tab', '.rs-lib', '.rs-lib-layout', '.rs-lib-side',
    '.rs-lib-main', '.rs-lib-toolbar', '.rs-lib-grid', '.rs-lib-card', '.rs-lib-card-wave',
    '.rs-lib-list', '.rs-lib-row', '.rs-lib-inspector', '.rs-lib-tag', '.rs-lib-play',
    '.rs-lib-dropmask', '.rs-lib-progress', '.rs-lib-confirm', '.rs-lib-statusbar',
  ]) {
    assert.ok(css.includes(cls), `missing library style ${cls}`);
  }
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(css), 'literal hex colours are not allowed');
  assert.match(css, /@media \(max-width: 980px\)[\s\S]*?\.rs-lib-layout \{ grid-template-columns: minmax\(0, 1fr\); \}/);
  assert.match(css, /prefers-reduced-motion: reduce/);
});

test('built client bundle includes the asset library workspace and current translation version', async () => {
  const bundle = await read('lib/client.js');
  for (const marker of ['rs-lib-card', 'rs-lib-dropmask', 'library.appendCurrent', 'library.singleTrackHint', 'workspace.library', 'v0.7.0']) {
    assert.ok(bundle.includes(marker), `bundle missing ${marker}`);
  }
});
