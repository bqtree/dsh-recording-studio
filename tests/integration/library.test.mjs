import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { createStudioApi } from '../../src/host/api.js';
import { createAssetLibrary } from '../../src/host/library.js';
import { createPcm } from '../../src/shared/pcm.js';
import { encodeWav16 } from '../../src/shared/wav.js';

function wavBytes(amplitude = 0.1, sampleRate = 8000, frames = 800) {
  const pcm = createPcm(sampleRate, [new Float32Array(frames).fill(amplitude)]);
  return Buffer.from(encodeWav16(pcm));
}

async function withTempLibrary(fn, options = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'rs-lib-test-'));
  try {
    const root = path.join(dir, 'library');
    const library = createAssetLibrary({ root, ...options });
    return await fn(library, root, dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function withTempApi(fn) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'rs-api-test-'));
  try {
    const api = createStudioApi({ outputDir: dir, version: 'test-version' });
    async function call(method, url, body, headers = {}) {
      const req = Readable.from(body ? [Buffer.isBuffer(body) ? body : Buffer.from(body)] : []);
      req.method = method;
      req.url = url;
      req.headers = headers;
      const res = {
        statusCode: 200,
        headers: {},
        headersSent: false,
        setHeader(name, value) { this.headers[name.toLowerCase()] = String(value); },
        end(chunk) { this.body = Buffer.from(chunk || ''); this.headersSent = true; },
      };
      await api.handle(req, res);
      return res;
    }
    const jsonOf = (res) => JSON.parse(res.body.toString('utf8'));
    return await fn(api, dir, call, jsonOf);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('library import stores a content-addressed blob, dedupes and makes names unique', async () => {
  await withTempLibrary(async (library, root) => {
    const bytes = wavBytes();
    const first = await library.importBytes('雨声.wav', 'audio/wav', bytes);
    assert.equal(first.duplicate, false);
    assert.equal(first.asset.name, '雨声');
    assert.equal(first.asset.originalName, '雨声.wav');
    assert.equal(first.asset.ext, 'wav');
    assert.equal(first.asset.mime, 'audio/wav');
    assert.equal(first.asset.sizeBytes, bytes.length);
    assert.match(first.asset.id, /^ast_[a-z0-9_]+$/);
    assert.match(first.asset.hash, /^[a-f0-9]{64}$/);
    assert.equal(first.asset.deletedAt, null);
    const blob = path.join(root, 'blobs', `${first.asset.hash}.wav`);
    assert.deepEqual(await readFile(blob), bytes);
    // Re-importing the same bytes reuses the asset and blob.
    const duplicate = await library.importBytes('另一个名字.wav', 'audio/wav', bytes);
    assert.equal(duplicate.duplicate, true);
    assert.equal(duplicate.asset.id, first.asset.id);
    assert.equal((await library.list()).total, 1);
    // Same display name with different content gets " (2)".
    const second = await library.importBytes('雨声.wav', 'audio/wav', wavBytes(0.2));
    assert.equal(second.duplicate, false);
    assert.equal(second.asset.name, '雨声 (2)');
    assert.notEqual(second.asset.id, first.asset.id);
    assert.equal((await library.list()).total, 2);
    // Path-like names are reduced to a safe basename.
    const third = await library.importBytes('../evil/雨声.wav', 'audio/wav', wavBytes(0.3));
    assert.equal(third.asset.name, '雨声 (3)');
    assert.equal(third.asset.originalName, '雨声.wav');
    // MIME inference and unsupported/empty/oversize rejection.
    const mp3Like = await library.importBytes('voice.xyz', 'audio/mpeg', Buffer.from([1, 2, 3, 4]));
    assert.equal(mp3Like.asset.ext, 'mp3');
    assert.equal(mp3Like.asset.mime, 'audio/mpeg');
    await assert.rejects(() => library.importBytes('x.txt', 'text/plain', Buffer.from('x')), (error) => error.status === 415 && error.code === 'UNSUPPORTED_AUDIO_TYPE');
    await assert.rejects(() => library.importBytes('empty.wav', 'audio/wav', Buffer.alloc(0)), (error) => error.status === 400);
    await assert.rejects(() => library.importBytes('x.wav', 'audio/wav', Buffer.alloc(10)), (error) => error.status === 400);
    // No temp files left behind.
    const leftover = (await readdir(root)).filter((name) => name.endsWith('.tmp'));
    assert.deepEqual(leftover, []);
    const blobsLeftover = (await readdir(path.join(root, 'blobs'))).filter((name) => name.endsWith('.tmp'));
    assert.deepEqual(blobsLeftover, []);
  });
});

test('library import enforces its size cap before writing', async () => {
  await withTempLibrary(async (library) => {
    await assert.rejects(() => library.importBytes('big.wav', 'audio/wav', Buffer.alloc(100)), (error) => error.status === 413 && error.code === 'ASSET_TOO_LARGE');
    assert.deepEqual((await library.list()).items, []);
  }, { maxBytes: 20 });
});

test('library metadata patches validate fields and are visible through list/get', async () => {
  await withTempLibrary(async (library) => {
    const { asset } = await library.importBytes('雨声.wav', 'audio/wav', wavBytes());
    const patched = await library.updateAsset(asset.id, {
      name: '雨夜窗边', role: 'ambience', tags: ['雨', '夜晚'], favorite: true, notes: '靠窗',
      durationSec: 0.1, sampleRate: 8000, channels: 1, bitDepth: 16, format: 'wav',
      analysis: { peakDb: -20, lufs: -23, thumbPeaks: [0.1, 0.2, 1.2] },
    });
    assert.equal(patched.name, '雨夜窗边');
    assert.equal(patched.role, 'ambience');
    assert.deepEqual(patched.tags, ['雨', '夜晚']);
    assert.equal(patched.favorite, true);
    assert.equal(patched.notes, '靠窗');
    assert.equal(patched.durationSec, 0.1);
    assert.deepEqual(patched.analysis.thumbPeaks, [0.1, 0.2, 1]);
    assert.equal(patched.usageCount, 0);
    const fetched = await library.getAsset(asset.id);
    assert.equal(fetched.name, '雨夜窗边');
    assert.equal((await library.list({ favorite: 'true' })).total, 1);
    assert.equal((await library.list({ role: 'ambience', tag: '雨' })).total, 1);
    assert.equal((await library.list({ q: '窗边' })).total, 1);
    await assert.rejects(() => library.updateAsset(asset.id, { hash: 'x' }), (error) => error.status === 400 && error.code === 'INVALID_PATCH');
    await assert.rejects(() => library.updateAsset(asset.id, { role: 'drums' }), (error) => error.status === 400);
    await assert.rejects(() => library.updateAsset('ast_missing', { name: 'x' }), (error) => error.status === 404);
    await assert.rejects(() => library.updateAsset('bad id!', { name: 'x' }), (error) => error.status === 400);
    const { bytes } = await library.readAsset(asset.id);
    assert.deepEqual(bytes, wavBytes());
    await assert.rejects(() => library.readAsset('ast_nope'), (error) => error.status === 404);
    await assert.rejects(() => library.readAsset('../x'), (error) => error.status === 400);
  });
});

test('library list supports sorting, pagination, tags and stats', async () => {
  await withTempLibrary(async (library) => {
    const a = (await library.importBytes('alpha.wav', 'audio/wav', wavBytes(0.1))).asset;
    await library.updateAsset(a.id, { role: 'voice', tags: ['人声', '近耳'], favorite: true, durationSec: 2, analysis: { thumbPeaks: [0.1] } });
    const b = (await library.importBytes('beta.wav', 'audio/wav', wavBytes(0.2, 8000, 1600))).asset;
    await library.updateAsset(b.id, { role: 'ambience', tags: ['雨'], durationSec: 5, analysis: { thumbPeaks: [0.2] } });
    const c = (await library.importBytes('gamma.wav', 'audio/wav', wavBytes(0.3, 8000, 400))).asset;
    await library.updateAsset(c.id, { role: 'music', tags: ['音乐'] });
    assert.deepEqual((await library.list({ sort: 'name', order: 'asc' })).items.map((x) => x.name), ['alpha', 'beta', 'gamma']);
    assert.deepEqual((await library.list({ sort: 'duration' })).items.map((x) => x.name), ['beta', 'alpha', 'gamma']);
    const page = await library.list({ limit: '2', sort: 'name', order: 'asc' });
    assert.equal(page.items.length, 2);
    assert.equal(page.total, 3);
    assert.equal(page.nextCursor, '2');
    const page2 = await library.list({ limit: '2', cursor: page.nextCursor, sort: 'name', order: 'asc' });
    assert.deepEqual(page2.items.map((x) => x.name), ['gamma']);
    assert.equal(page2.nextCursor, null);
    assert.equal((await library.list({ favorite: true })).total, 1);
    assert.equal((await library.list({ q: '雨' })).total, 1);
    assert.equal((await library.list({ tag: '近耳' })).total, 1);
    assert.equal((await library.list({ role: 'music' })).total, 1);
    const tags = await library.tags();
    assert.deepEqual(tags.find((x) => x.tag === '人声'), { tag: '人声', count: 1 });
    const stats = await library.stats();
    assert.equal(stats.activeAssets, 3);
    assert.equal(stats.trashAssets, 0);
    assert.equal(stats.libraryDir, library.root);
    assert.equal(stats.favorites, 1);
    assert.equal(stats.analyzed, 2);
    assert.equal(stats.byRole.voice, 1);
    assert.equal(stats.byRole.music, 1);
  });
});

test('library trash, restore, reference guard and permanent deletion keep index and blobs consistent', async () => {
  let usage = {};
  await withTempLibrary(async (library, root) => {
    const { asset } = await library.importBytes('rain.wav', 'audio/wav', wavBytes());
    const blob = path.join(root, 'blobs', `${asset.hash}.wav`);
    usage = { [asset.id]: 2 };
    await assert.rejects(() => library.trashAsset(asset.id), (error) => error.status === 409 && error.code === 'ASSET_IN_USE' && error.usage === 2);
    await assert.rejects(() => library.deleteAssetPermanently(asset.id), (error) => error.status === 409 && error.code === 'ASSET_NOT_TRASHED');
    usage = {};
    const trashed = await library.trashAsset(asset.id);
    assert.ok(trashed.deletedAt);
    assert.equal((await library.list()).total, 0);
    assert.equal((await library.list({ deleted: 'only' })).total, 1);
    assert.equal((await library.list({ deleted: 'include' })).total, 1);
    await assert.rejects(() => library.readAsset(asset.id), (error) => error.status === 410 && error.code === 'ASSET_DELETED');
    assert.deepEqual((await library.readAsset(asset.id, { allowDeleted: true })).bytes, wavBytes());
    // Importing the same bytes restores the trashed asset instead of duplicating it.
    const reimport = await library.importBytes('renamed.wav', 'audio/wav', wavBytes());
    assert.equal(reimport.duplicate, true);
    assert.equal(reimport.asset.id, asset.id);
    assert.equal(reimport.asset.deletedAt, null);
    await library.trashAsset(asset.id);
    // Restore handles a name collision with an asset created while trashed.
    const other = await library.importBytes('rain.wav', 'audio/wav', wavBytes(0.9));
    assert.equal(other.asset.name, 'rain');
    const restored = await library.restoreAsset(asset.id);
    assert.equal(restored.deletedAt, null);
    assert.equal(restored.name, 'rain (2)');
    // Restoring an active asset is a harmless no-op.
    assert.equal((await library.restoreAsset(asset.id)).id, asset.id);
    // Permanent deletion: first trash, then remove meta + blob.
    await library.trashAsset(asset.id);
    const removed = await library.deleteAssetPermanently(asset.id);
    assert.equal(removed.removedId, asset.id);
    assert.equal((await library.list({ deleted: 'include' })).total, 1);
    await assert.rejects(() => stat(blob), (error) => error.code === 'ENOENT');
    // The other asset with a different hash keeps its blob.
    const otherBlob = path.join(root, 'blobs', `${other.asset.hash}.wav`);
    assert.ok((await stat(otherBlob)).size > 0);
    assert.equal((await library.stats()).trashAssets, 0);
  }, { usageProvider: () => usage });
});

test('emptyTrash removes unreferenced trash and skips referenced assets', async () => {
  let usage = {};
  await withTempLibrary(async (library, root) => {
    const a = (await library.importBytes('a.wav', 'audio/wav', wavBytes(0.1))).asset;
    const b = (await library.importBytes('b.wav', 'audio/wav', wavBytes(0.2))).asset;
    const c = (await library.importBytes('c.wav', 'audio/wav', wavBytes(0.3))).asset;
    await library.trashAsset(a.id);
    await library.trashAsset(b.id);
    await library.trashAsset(c.id);
    usage = { [b.id]: 1 };
    const result = await library.emptyTrash();
    assert.equal(result.removed, 2);
    assert.deepEqual(result.skipped, [b.id]);
    assert.deepEqual(result.removedIds.sort(), [a.id, c.id].sort());
    assert.equal((await library.list({ deleted: 'only' })).total, 1);
    for (const asset of [a, b, c]) {
      const blob = path.join(root, 'blobs', `${asset.hash}.wav`);
      if (asset.id === b.id) assert.ok((await stat(blob)).size > 0);
      else await assert.rejects(() => stat(blob), (error) => error.code === 'ENOENT');
    }
    usage = {};
    const rest = await library.emptyTrash();
    assert.equal(rest.removed, 1);
    assert.equal((await library.list({ deleted: 'include' })).total, 0);
    assert.deepEqual(await library.emptyTrash(), { ok: true, removed: 0, removedIds: [], skipped: [] });
  }, { usageProvider: () => usage });
});

test('library reports corrupt index and missing blob errors explicitly', async () => {
  await withTempLibrary(async (library, root) => {
    const { asset } = await library.importBytes('x.wav', 'audio/wav', wavBytes());
    await rm(path.join(root, 'blobs', `${asset.hash}.wav`));
    await assert.rejects(() => library.readAsset(asset.id), (error) => error.status === 404 && error.code === 'ASSET_BLOB_MISSING');
    await writeFile(path.join(root, 'index.json'), '{not json', 'utf8');
    await assert.rejects(() => library.list(), (error) => error.status === 500 && error.code === 'LIBRARY_INDEX_CORRUPT');
    await writeFile(path.join(root, 'index.json'), JSON.stringify({ version: 1, assets: [] }), 'utf8');
    await assert.rejects(() => library.stats(), (error) => error.code === 'LIBRARY_INDEX_CORRUPT');
  });
});

test('HTTP library routes cover import, listing, metadata, audio ranges, trash and stats', async () => {
  await withTempApi(async (api, dir, call, jsonOf) => {
    const bytes = wavBytes();
    const health = jsonOf(await call('GET', '/recording-studio/api/health'));
    assert.equal(health.ok, true);
    assert.equal(health.version, 'test-version');
    assert.equal(health.libraryDir, path.join(dir, 'library'));

    const imported = jsonOf(await call('POST', '/recording-studio/api/library/import?name=%E9%9B%A8%E5%A3%B0.wav&mime=audio%2Fwav', bytes));
    assert.equal(imported.ok, true);
    assert.equal(imported.duplicate, false);
    const asset = imported.asset;
    assert.equal(asset.name, '雨声');
    assert.equal(imported.libraryDir, path.join(dir, 'library'));
    const duplicate = jsonOf(await call('POST', '/recording-studio/api/library/import?name=dup.wav', bytes));
    assert.equal(duplicate.duplicate, true);
    assert.equal(duplicate.asset.id, asset.id);

    const badType = await call('POST', '/recording-studio/api/library/import?name=x.txt', Buffer.from('hello'));
    assert.equal(badType.statusCode, 415);
    assert.equal(jsonOf(badType).code, 'UNSUPPORTED_AUDIO_TYPE');

    const list = jsonOf(await call('GET', '/recording-studio/api/library?sort=name&order=asc'));
    assert.equal(list.ok, true);
    assert.equal(list.total, 1);
    assert.equal(list.items[0].id, asset.id);
    const search = jsonOf(await call('GET', '/recording-studio/api/library?q=nothing'));
    assert.equal(search.total, 0);

    const patched = jsonOf(await call('PATCH', `/recording-studio/api/library/assets/${asset.id}`, JSON.stringify({ role: 'ambience', tags: ['雨'], favorite: true, analysis: { thumbPeaks: [0.1, 0.4] } }), { 'content-type': 'application/json' }));
    assert.equal(patched.ok, true);
    assert.equal(patched.asset.role, 'ambience');
    assert.equal(patched.asset.favorite, true);
    assert.deepEqual(patched.asset.analysis.thumbPeaks, [0.1, 0.4]);
    const badPatch = await call('PATCH', `/recording-studio/api/library/assets/${asset.id}`, '{bad json', { 'content-type': 'application/json' });
    assert.equal(badPatch.statusCode, 400);
    const unknownPatch = await call('PATCH', `/recording-studio/api/library/assets/${asset.id}`, JSON.stringify({ id: 'nope' }));
    assert.equal(unknownPatch.statusCode, 400);

    const tags = jsonOf(await call('GET', '/recording-studio/api/library/tags'));
    assert.deepEqual(tags.tags, [{ tag: '雨', count: 1 }]);
    const stats = jsonOf(await call('GET', '/recording-studio/api/library/stats'));
    assert.equal(stats.stats.activeAssets, 1);
    assert.equal(stats.stats.favorites, 1);
    assert.equal(stats.stats.libraryDir, path.join(dir, 'library'));

    const full = await call('GET', `/recording-studio/api/library/assets/${asset.id}/audio`);
    assert.equal(full.statusCode, 200);
    assert.equal(full.headers['content-type'], 'audio/wav');
    assert.equal(full.headers['accept-ranges'], 'bytes');
    assert.equal(full.headers.etag, `"${asset.hash}"`);
    assert.deepEqual(full.body, bytes);
    const range = await call('GET', `/recording-studio/api/library/assets/${asset.id}/audio`, null, { range: 'bytes=0-3' });
    assert.equal(range.statusCode, 206);
    assert.equal(range.headers['content-range'], `bytes 0-3/${bytes.length}`);
    assert.equal(range.body.toString('ascii'), 'RIFF');
    const suffix = await call('GET', `/recording-studio/api/library/assets/${asset.id}/audio`, null, { range: 'bytes=-4' });
    assert.equal(suffix.statusCode, 206);
    assert.equal(suffix.body.length, 4);
    const badRange = await call('GET', `/recording-studio/api/library/assets/${asset.id}/audio`, null, { range: 'bytes=999999-' });
    assert.equal(badRange.statusCode, 416);
    assert.equal(badRange.headers['content-range'], `bytes */${bytes.length}`);

    const one = jsonOf(await call('GET', `/recording-studio/api/library/assets/${asset.id}`));
    assert.equal(one.asset.name, '雨声');
    const missing = await call('GET', '/recording-studio/api/library/assets/ast_missing');
    assert.equal(missing.statusCode, 404);
    const junk = await call('GET', '/recording-studio/api/library/assets/..%2F..%2Fetc%2Fpasswd');
    assert.equal(junk.statusCode, 400);
    const wrongMethod = await call('PUT', `/recording-studio/api/library/assets/${asset.id}`);
    assert.equal(wrongMethod.statusCode, 405);

    const trashed = jsonOf(await call('DELETE', `/recording-studio/api/library/assets/${asset.id}`));
    assert.equal(trashed.ok, true);
    assert.ok(trashed.asset.deletedAt);
    const trashList = jsonOf(await call('GET', '/recording-studio/api/library/trash'));
    assert.equal(trashList.total, 1);
    const inUse = await call('GET', `/recording-studio/api/library/assets/${asset.id}/audio`);
    assert.equal(inUse.statusCode, 410);
    const restored = jsonOf(await call('POST', `/recording-studio/api/library/assets/${asset.id}/restore`));
    assert.equal(restored.asset.deletedAt, null);
    const notTrashed = await call('DELETE', `/recording-studio/api/library/assets/${asset.id}?permanent=1`);
    assert.equal(notTrashed.statusCode, 409);
    await call('DELETE', `/recording-studio/api/library/assets/${asset.id}`);
    const permanently = jsonOf(await call('DELETE', `/recording-studio/api/library/assets/${asset.id}?permanent=1`));
    assert.equal(permanently.removedId, asset.id);
    const emptyTrash = jsonOf(await call('DELETE', '/recording-studio/api/library/trash'));
    assert.equal(emptyTrash.removed, 0);
    // Library files stay out of the recent recordings list.
    const recordings = jsonOf(await call('GET', '/recording-studio/api/recordings'));
    assert.deepEqual(recordings.files, []);
  });
});
