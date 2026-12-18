import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyAssetPatch,
  createAssetRecord,
  displayNameFromFile,
  filterAndSortAssets,
  inferExtension,
  inferRoleFromName,
  LIBRARY_ROLES,
  libraryStats,
  sanitizeDisplayName,
  sanitizeFileName,
  sanitizeTags,
  tagCounts,
  uniqueDisplayName,
} from '../../src/shared/library-model.js';

function asset(overrides = {}) {
  return {
    id: 'ast_one', hash: 'a'.repeat(64), originalName: '雨声.wav', name: '雨声',
    ext: 'wav', mime: 'audio/wav', sizeBytes: 100, source: 'import',
    durationSec: 10, sampleRate: 48000, channels: 2, bitDepth: 16, format: 'wav',
    role: 'ambience', tags: ['雨', '环境'], favorite: false, color: null, notes: '',
    analysis: { peakDb: -3, lufs: -18, thumbPeaks: [0.1, 0.5] },
    createdAt: '2026-12-18T10:00:00.000Z', updatedAt: '2026-12-18T10:00:00.000Z', deletedAt: null,
    ...overrides,
  };
}

test('extension inference accepts audio names and MIME fallbacks', () => {
  assert.equal(inferExtension('take.wav'), 'wav');
  assert.equal(inferExtension('Upper.WAV'), 'wav');
  assert.equal(inferExtension('voice.ogg'), 'ogg');
  assert.equal(inferExtension('voice.oga'), 'ogg');
  assert.equal(inferExtension('unknown.xyz', 'audio/mpeg'), 'mp3');
  assert.equal(inferExtension('unknown.xyz', 'audio/x-m4a'), 'm4a');
  assert.equal(inferExtension('noext', 'audio/ogg; codecs=opus'), 'ogg');
  assert.equal(inferExtension('noext', 'audio/flac'), 'flac');
  assert.equal(inferExtension('bad.txt', 'text/plain'), null);
  assert.equal(inferExtension('', ''), null);
});

test('file and display name sanitizers strip paths, illegal characters and duplicate suffixes', () => {
  assert.equal(sanitizeFileName('C:\\Users\\a\\雨声 01.wav'), '雨声 01.wav');
  assert.equal(sanitizeFileName('../x/evil<>.mp3'), 'evil_.mp3');
  assert.equal(sanitizeFileName('', 'audio'), 'audio');
  assert.equal(displayNameFromFile('C:/a/近耳低语 (Final).wav'), '近耳低语 (Final)');
  assert.equal(sanitizeDisplayName('  ...  '), '未命名素材');
  assert.equal(uniqueDisplayName('雨声', []), '雨声');
  assert.equal(uniqueDisplayName('雨声', ['雨声']), '雨声 (2)');
  assert.equal(uniqueDisplayName('雨声', ['雨声', '雨声 (2)', '雨声 (3)']), '雨声 (4)');
  assert.ok(sanitizeDisplayName('a'.repeat(300)).length <= 120);
});

test('tag sanitization trims, dedupes case-insensitively and handles Chinese separators', () => {
  assert.deepEqual(sanitizeTags(['  雨声 ', '雨声', 'ASMR', 'asmr', '']), ['雨声', 'ASMR']);
  assert.deepEqual(sanitizeTags('近耳，低语,触发'), ['近耳', '低语', '触发']);
  assert.deepEqual(sanitizeTags(null), []);
  const many = sanitizeTags(Array.from({ length: 50 }, (_, i) => `tag${i}`));
  assert.equal(many.length, 24);
  const long = sanitizeTags(['x'.repeat(80)]);
  assert.equal(long[0].length, 32);
});

test('createAssetRecord fills stable metadata defaults', () => {
  const record = createAssetRecord({
    id: 'ast_x', hash: 'b'.repeat(64), originalName: 'voice.MP3', ext: 'mp3',
    mime: '', sizeBytes: 42, source: 'record', createdAt: '2026-12-18T11:00:00.000Z',
  });
  assert.equal(record.name, 'voice');
  assert.equal(record.originalName, 'voice.MP3');
  assert.equal(record.mime, 'audio/mpeg');
  assert.equal(record.source, 'record');
  assert.equal(record.role, null);
  assert.deepEqual(record.tags, []);
  assert.equal(record.favorite, false);
  assert.deepEqual(record.analysis, {});
  assert.equal(record.deletedAt, null);
  assert.equal(record.createdAt, record.updatedAt);
  const badSource = createAssetRecord({ id: 'ast_y', hash: 'c'.repeat(64), originalName: 'a.wav', ext: 'wav', mime: '', sizeBytes: 1, source: 'weird' });
  assert.equal(badSource.source, 'import');
  assert.equal(createAssetRecord({ id: 'ast_z', hash: 'd'.repeat(64), originalName: 'a.wav', ext: 'wav', mime: '', sizeBytes: 1, role: 'nope' }).role, null);
});

test('applyAssetPatch updates user and analysis fields with validation', () => {
  const base = asset();
  const next = applyAssetPatch(base, {
    name: '雨夜窗边', role: 'sfx', tags: ['雨', '夜晚', '雨'], favorite: true, notes: '窗边',
    color: 'success', durationSec: 12.5, sampleRate: 44100, channels: 1, bitDepth: 24, format: 'WAV',
    analysis: { peakDb: -1.2, lufs: -16.3, thumbPeaks: [0.2, 2, -1, 0.5] },
  }, '2026-12-18T12:00:00.000Z');
  assert.equal(next.name, '雨夜窗边');
  assert.equal(next.role, 'sfx');
  assert.deepEqual(next.tags, ['雨', '夜晚']);
  assert.equal(next.favorite, true);
  assert.equal(next.notes, '窗边');
  assert.equal(next.sampleRate, 44100);
  assert.equal(next.format, 'wav');
  assert.equal(next.updatedAt, '2026-12-18T12:00:00.000Z');
  assert.deepEqual(next.analysis.thumbPeaks, [0.2, 1, 0, 0.5]);
  assert.equal(base.name, '雨声', 'original asset is not mutated');
  // Nulls clear optional fields; role null allowed.
  const cleared = applyAssetPatch(base, { role: null, color: null, durationSec: null, analysis: { lufs: null } });
  assert.equal(cleared.role, null);
  assert.equal(cleared.color, null);
  assert.equal(cleared.durationSec, null);
  assert.equal(cleared.analysis.lufs, null);
  // Invalid patches are rejected.
  assert.throws(() => applyAssetPatch(base, { id: 'hack' }), /不允许修改字段/);
  assert.throws(() => applyAssetPatch(base, { name: '   ' }), /名称/);
  assert.throws(() => applyAssetPatch(base, { role: 'drums' }), /角色/);
  assert.throws(() => applyAssetPatch(base, { tags: 'rain' }), /数组/);
  assert.throws(() => applyAssetPatch(base, { favorite: 'yes' }), /布尔/);
  assert.throws(() => applyAssetPatch(base, { notes: 3 }), /文本/);
  assert.throws(() => applyAssetPatch(base, { durationSec: -1 }), /durationSec/);
  assert.throws(() => applyAssetPatch(base, { sampleRate: 'fast' }), /sampleRate/);
  assert.throws(() => applyAssetPatch(base, { channels: 0 }), /channels/);
  assert.throws(() => applyAssetPatch(base, { analysis: { unknown: 1 } }), /analysis/);
  assert.throws(() => applyAssetPatch(base, { analysis: [] }), /analysis/);
  assert.throws(() => applyAssetPatch(base, { analysis: { thumbPeaks: 'x' } }), /thumbPeaks/);
  assert.throws(() => applyAssetPatch(base, null), /补丁/);
  assert.throws(() => applyAssetPatch(null, {}), /素材不存在/);
});

test('filterAndSortAssets handles search, role/tag/favorite/usage filters and deleted modes', () => {
  const assets = [
    asset({ id: 'ast_a', name: '雨夜窗边', role: 'ambience', tags: ['雨', '夜'], favorite: true, createdAt: '2026-12-18T10:00:00.000Z', durationSec: 48, sizeBytes: 400 }),
    asset({ id: 'ast_b', name: '近耳低语 01', role: 'voice', tags: ['低语'], createdAt: '2026-12-18T11:00:00.000Z', durationSec: 72, sizeBytes: 900, notes: '耳机麦' }),
    asset({ id: 'ast_c', name: '旧参考', role: 'reference', tags: ['参考'], createdAt: '2026-12-17T09:00:00.000Z', durationSec: null, sizeBytes: 300, deletedAt: '2026-12-18T13:00:00.000Z' }),
    asset({ id: 'ast_d', name: '音乐床', role: 'music', tags: ['钢琴'], createdAt: '2026-12-16T09:00:00.000Z', durationSec: 30, sizeBytes: 1200, favorite: true }),
  ];
  const all = filterAndSortAssets(assets, {});
  assert.equal(all.total, 3);
  assert.equal(all.nextCursor, null);
  assert.deepEqual(all.items.map((a) => a.id), ['ast_b', 'ast_a', 'ast_d']);
  assert.deepEqual(filterAndSortAssets(assets, { q: '低语' }).items.map((a) => a.id), ['ast_b']);
  assert.deepEqual(filterAndSortAssets(assets, { q: '耳机' }).items.map((a) => a.id), ['ast_b']);
  assert.deepEqual(filterAndSortAssets(assets, { q: '钢琴' }).items.map((a) => a.id), ['ast_d']);
  assert.deepEqual(filterAndSortAssets(assets, { role: 'voice' }).items.map((a) => a.id), ['ast_b']);
  assert.deepEqual(filterAndSortAssets(assets, { tag: '雨' }).items.map((a) => a.id), ['ast_a']);
  assert.deepEqual(filterAndSortAssets(assets, { favorite: 'true' }).items.map((a) => a.id), ['ast_a', 'ast_d']);
  assert.deepEqual(filterAndSortAssets(assets, { deleted: 'only' }).items.map((a) => a.id), ['ast_c']);
  assert.equal(filterAndSortAssets(assets, { deleted: 'include' }).total, 4);
  assert.equal(filterAndSortAssets(assets, { includeDeleted: 'true' }).total, 4);
  assert.deepEqual(filterAndSortAssets(assets, { sort: 'name', order: 'asc' }).items.map((a) => a.id), ['ast_a', 'ast_d', 'ast_b'].sort((x, y) => {
    const map = { ast_a: '雨夜窗边', ast_b: '近耳低语 01', ast_d: '音乐床' };
    return map[x].localeCompare(map[y], 'zh-CN');
  }));
  assert.deepEqual(filterAndSortAssets(assets, { sort: 'duration' }).items.map((a) => a.id), ['ast_b', 'ast_a', 'ast_d']);
  assert.deepEqual(filterAndSortAssets(assets, { sort: 'size', order: 'asc' }).items.map((a) => a.id), ['ast_a', 'ast_b', 'ast_d']);
  const usageCounts = { ast_a: 2, ast_b: 0, ast_d: 1 };
  assert.deepEqual(filterAndSortAssets(assets, { used: 'true', usageCounts }).items.map((a) => a.id), ['ast_a', 'ast_d']);
  assert.equal(filterAndSortAssets(assets, { usageCounts }).items.find((a) => a.id === 'ast_a').usageCount, 2);
});

test('pagination uses cursor offsets and clamps page size', () => {
  const assets = Array.from({ length: 5 }, (_, i) => asset({ id: `ast_${i}`, name: `素材 ${i}`, createdAt: `2026-12-18T1${i}:00:00.000Z` }));
  const page1 = filterAndSortAssets(assets, { limit: '2' });
  assert.equal(page1.items.length, 2);
  assert.equal(page1.total, 5);
  assert.equal(page1.nextCursor, '2');
  const page2 = filterAndSortAssets(assets, { limit: 2, cursor: page1.nextCursor });
  assert.deepEqual(page2.items.map((a) => a.id), ['ast_2', 'ast_1']);
  assert.equal(page2.nextCursor, '4');
  const page3 = filterAndSortAssets(assets, { limit: 2, cursor: page2.nextCursor });
  assert.deepEqual(page3.items.map((a) => a.id), ['ast_0']);
  assert.equal(page3.nextCursor, null);
  assert.equal(filterAndSortAssets(assets, { limit: 9999 }).items.length, 5);
  assert.equal(filterAndSortAssets(assets, { limit: -3 }).items.length, 5);
  assert.deepEqual(filterAndSortAssets(null, {}), { items: [], total: 0, nextCursor: null });
});

test('libraryStats and tagCounts summarize active assets and exclude trashed ones', () => {
  const assets = [
    asset({ id: 'ast_a', role: 'ambience', tags: ['雨', '环境'], sizeBytes: 100, favorite: true, analysis: { thumbPeaks: [0.1] }, durationSec: 5 }),
    asset({ id: 'ast_b', role: 'voice', tags: ['雨'], sizeBytes: 200, analysis: {}, durationSec: 0 }),
    asset({ id: 'ast_c', role: 'reference', tags: ['参考'], sizeBytes: 300, deletedAt: '2026-12-18T12:00:00.000Z', favorite: true }),
    asset({ id: 'ast_d', role: null, tags: [], sizeBytes: 400, durationSec: null, favorite: false }),
  ];
  const stats = libraryStats(assets);
  assert.equal(stats.totalAssets, 4);
  assert.equal(stats.activeAssets, 3);
  assert.equal(stats.trashAssets, 1);
  assert.equal(stats.totalBytes, 1000);
  assert.equal(stats.activeBytes, 700);
  assert.equal(stats.trashBytes, 300);
  assert.equal(stats.favorites, 1);
  assert.equal(stats.analyzed, 1);
  assert.deepEqual(stats.byRole, { voice: 1, ambience: 1, music: 0, sfx: 0, reference: 0, none: 1 });
  assert.deepEqual(libraryStats(null).activeAssets, 0);
  assert.deepEqual(tagCounts(assets), [{ tag: '雨', count: 2 }, { tag: '环境', count: 1 }]);
  assert.deepEqual(tagCounts(null), []);
});

test('role inference is conservative and always returns a known role or null', () => {
  assert.equal(inferRoleFromName('人声_近耳_01.wav'), 'voice');
  assert.equal(inferRoleFromName('雨夜窗边.wav'), 'ambience');
  assert.equal(inferRoleFromName('bgm_piano.mp3'), 'music');
  assert.equal(inferRoleFromName('敲门触发.wav'), 'sfx');
  assert.equal(inferRoleFromName('原版参考.wav'), 'reference');
  assert.equal(inferRoleFromName('unknown.wav'), null);
  for (const name of ['人声', '雨', '风', '音乐', 'click', 'test']) {
    const role = inferRoleFromName(name);
    assert.ok(role === null || LIBRARY_ROLES.includes(role));
  }
});
