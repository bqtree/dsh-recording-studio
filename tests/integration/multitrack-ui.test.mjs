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
  for (const match of source.matchAll(/(?:text|tr|t)\((?:'([^']+)'|`([^`]+)`)/g)) keys.add(match[1] || match[2]);
  for (const match of source.matchAll(/tr\('([^']+)'/g)) keys.add(match[1]);
  return keys;
}

test('multi-track and import-sheet translation keys exist in every supported language', async () => {
  const files = ['src/client/MultiTrackWorkspace.jsx', 'src/client/ImportSheet.jsx', 'src/client/MediaPanel.jsx', 'src/client/TuningPanel.jsx', 'src/client/RecorderPanel.jsx', 'src/client/WorkspaceTabs.jsx', 'src/client/index.jsx'];
  const keys = new Set();
  for (const file of files) for (const key of literalKeys(await read(file))) keys.add(key);
  for (const key of keys) {
    if (!/^(multitrack|workspace)\./.test(key) || key.includes('${')) continue;
    for (const id of LOCALE_IDS) assert.ok(DICTS[id][key], `missing ${id} key: ${key}`);
  }
  for (const required of [
    'workspace.multitrack', 'multitrack.subtitle', 'multitrack.import.title',
    'multitrack.import.destNew', 'multitrack.import.destExisting', 'multitrack.import.splitChannels',
    'multitrack.import.startPlayhead', 'multitrack.addTrack', 'multitrack.exportSave',
  ]) {
    for (const id of LOCALE_IDS) assert.ok(DICTS[id][required], `missing ${id} required key ${required}`);
  }
});

test('StudioPage renders one unified workspace: media, tracks, recording and tuning in a single interface', async () => {
  const index = await read('src/client/index.jsx');
  assert.match(index, /import MultiTrackWorkspace from '\.\/MultiTrackWorkspace\.jsx'/);
  assert.match(index, /<MultiTrackWorkspace[\s\S]*?t=\{tr\}[\s\S]*?params=\{params\}[\s\S]*?effectsOn=\{effectsOn\}/);
  assert.ok(!/import WorkspaceTabs from/.test(index), 'no page-level workspace tab bar is mounted');
  const workbench = await read('src/client/MultiTrackWorkspace.jsx');
  for (const token of ['import MediaPanel from', 'import TuningPanel from', 'import RecorderPanel from', '<MediaPanel', '<TuningPanel', '<RecorderPanel', 'onLaneDragOver', 'onLaneDrop', 'onEditorDropNew', 'st-inspector-tabs']) {
    assert.ok(workbench.includes(token), `unified workbench missing ${token}`);
  }
  assert.ok(!/multitrack\.tabTuning/.test(workbench), 'tuning is no longer a top-level inspector tab');
  assert.match(workbench, /rightTab === 'record'[\s\S]*?<RecorderPanel[\s\S]*?st-record-settings[\s\S]*?multitrack\.recordSettings[\s\S]*?<TuningPanel/);
  const media = await read('src/client/MediaPanel.jsx');
  for (const token of ['draggable', 'onDragStart', 'application/x-rs-asset', 'uploadLibraryFile', 'audition', 'onDrop', 'onAddToTimeline', 'asset.notes', 'st-media-add']) {
    assert.ok(media.includes(token), `MediaPanel missing ${token}`);
  }
});

test('WorkspaceTabs is generic and keyboard navigable', async () => {
  const source = await read('src/client/WorkspaceTabs.jsx');
  assert.match(source, /export default function WorkspaceTabs\(\{ items = \[\], value, onChange, ariaLabel = '', className = '' \}\)/);
  assert.match(source, /role="tablist"/);
  assert.match(source, /role="tab"/);
  assert.match(source, /ArrowLeft/);
  assert.match(source, /ArrowRight/);
  assert.match(source, /items\.map/);
});

test('MultiTrackWorkspace is composed from small pieces and wires import, mixdown, playback and export', async () => {
  const source = await read('src/client/MultiTrackWorkspace.jsx');
  for (const token of [
    'import ImportSheet from', 'import WaveThumb from', 'mixProjectToPcm', 'StudioEngine', 'renderProcessedPcm',
    'alignExportLoudness', 'encodeWav', 'fetchAllAssets', 'decodeAudioBytes', 'onClipPointerDown',
    'setInspectorOpen', 'setZoomFactor', 'ImportSheet', 'selectedClipId', 'playheadRef',
    'handleImportPlan', 'exportMix', 'inspectorOpen', 'ResizeObserver',
    'addAssetToTimeline', 'onTogglePlay', 'playDisabled',
  ]) assert.ok(source.includes(token), `MultiTrackWorkspace missing ${token}`);
  assert.match(source, /plan\.splitChannels && asset\.channels > 1/);
  assert.match(source, /channelCount === 2 \? \(channelIndex === 0 \? 'L' : 'R'\)/);
  assert.match(source, /forExport: false/);
  assert.match(source, /forExport: true/);
  assert.match(source, /packet|mt-track-head|mt-lane|mt-clip|mt-playhead/);
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(source), 'literal hex colour in MultiTrackWorkspace');
});

test('ImportSheet supports new-axis/existing-track/start/channel options and emits a plan', async () => {
  const source = await read('src/client/ImportSheet.jsx');
  for (const token of [
    'uploadLibraryFile', 'patchAsset', 'inferRoleFromName', 'destNew', 'destExisting', 'startPlayhead',
    'startZero', 'splitChannels', 'targetTrackId', 'onImport({', 'assets: doneRows.map((row) => row.asset)',
    'targetTrackId:', 'splitChannels:', 'role="dialog"', 'aria-modal="true"',
  ]) assert.ok(source.includes(token), `ImportSheet missing ${token}`);
  assert.match(source, /const files = Array\.from\(event\.target\.files \|\| \[\]\);\s*event\.target\.value = '';\s*processFiles\(files\);/);
  assert.match(source, /dest === 'existing' && targetTrack \? 'existing' : 'new'/);
  assert.match(source, /splitChannels: dest === 'new' && splitChannels/);
});

test('multi-track styles and built bundle include the new workspace', async () => {
  const css = await read('src/client/style.css');
  for (const cls of ['.mt', '.mt-toolbar', '.mt-workbench', '.mt-grid', '.mt-track-head', '.mt-lane', '.mt-clip', '.mt-playhead', '.mt-inspector', '.mt-transport', '.mt-import-sheet', '.mt-import-table', '.mt-pill', '.st-media-add', '.st-tuning-actions']) {
    assert.ok(css.includes(cls), `missing multi-track style ${cls}`);
  }
  assert.match(css, /\.mt-inspector \{[^}]*max-height: calc\(100vh - 220px\)[^}]*overflow-y: auto/);
  assert.match(css, /\.mt-transport \{[^}]*position: sticky; bottom: 8px/);
  assert.match(css, /\.mt-workbench\.is-inspector-hidden \{ grid-template-columns: minmax\(0, 1fr\); \}/);
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(css));
  const bundle = await read('lib/client.js');
  for (const marker of ['mt-workbench', 'mt-import-sheet', 'multitrack.import.title', 'multitrack.addTrack', 'rs-workspace-tabs']) {
    assert.ok(bundle.includes(marker), `bundle missing ${marker}`);
  }
});

test('RecorderPanel checkpoints chunks, handles recovery and stops on device loss', async () => {
  const recorder = await read('src/client/RecorderPanel.jsx');
  for (const token of [
    "DRAFT_API = '/recording-studio/api/recording-draft'",
    'flushPcmCheckpoint', 'flushEncodedCheckpoint', 'recoverDraft', 'discardDraft',
    'deinterleaveFloat32Draft', 'assemblePcmChunks', 'interleavePcmChunks',
    'checkpointTimer', 'onCheckpointChange', 'audioTrack.onended', 'deviceLost',
    '/start?', 'recoveryFound', 'recoveryHint', 'checkpointSaved',
    'state.capture.stop()', 'state.pendingPcm', 'state.pendingEncoded',
    'hostState', 'checkHost', 'checkpointHostMissing', 'hostNotReady', 'retryHost',
    "hostState !== 'ready'",
  ]) {
    assert.ok(recorder.includes(token), `RecorderPanel missing fault-tolerance token: ${token}`);
  }
  assert.match(recorder, /createPcmCapture\(ctx, \{[\s\S]*?onChunk: \(chunk\) =>/);
  assert.match(recorder, /if \(!state\.capture\) \{[\s\S]*?state\.recorder\.start\(250\)/);
  assert.match(recorder, /await flushCheckpoint\(state\);[\s\S]*?await onRecordedFile\(file\)/);
  assert.match(recorder, /draftRequest\('', \{ method: 'DELETE' \}\)/);
  // Host capability is checked before asking for mic access / starting a draft.
  assert.match(recorder, /const checkHost = useCallback\(async \(\) => \{[\s\S]*?await draftRequest\(''\)/);
  assert.match(recorder, /if \(hostState !== 'ready'\) \{[\s\S]*?checkHost\(\)[\s\S]*?return;/);
  assert.match(recorder, /status === 404 \|\| status === 405[\s\S]*?setHostState\('missing'\)/);
  const engine = await read('src/client/engine.js');
  assert.match(engine, /export async function createPcmCapture\(ctx, \{ onChunk \} = \{\}\)/);
  assert.match(engine, /onChunk\(\{ channels: data\.channels, sampleRate: data\.sampleRate \|\| sampleRate \}\)/);
});
