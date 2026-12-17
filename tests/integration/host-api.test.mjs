import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { createStudioApi } from '../../src/host/api.js';
import { createPcm } from '../../src/shared/pcm.js';
import { encodeWav16 } from '../../src/shared/wav.js';

function wavBytes() {
  const pcm = createPcm(8000, [new Float32Array(800).fill(0.1)]);
  return Buffer.from(encodeWav16(pcm));
}

test('safeName strips path separators and enforces .wav', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'rs-test-'));
  try {
    const api = createStudioApi({ outputDir: dir });
    assert.equal(api.safeName('../evil.wav'), '_evil.wav');
    assert.equal(api.safeName('a/b\\c:d*e?.wav'), 'a_b_c_d_e_.wav');
    assert.equal(api.safeName('  take 01.WAV  '), 'take 01.wav');
    assert.equal(api.safeName(''), '录音-'.concat(new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)).concat('.wav'));
    assert.ok(!api.safeName('x/../../y').includes('/'));
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('saveBytes writes unique WAV files, lists and reads them back', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'rs-test-'));
  try {
    const api = createStudioApi({ outputDir: path.join(dir, 'nested', 'out') });
    const bytes = wavBytes();
    const first = await api.saveBytes('我的录音', bytes);
    assert.equal(first.name, '我的录音.wav');
    assert.equal(first.bytes, bytes.length);
    const second = await api.saveBytes('我的录音.wav', bytes);
    assert.equal(second.name, '我的录音 (2).wav');
    const listed = await api.listFiles();
    assert.equal(listed.length, 2);
    assert.ok(listed.every((f) => f.name.endsWith('.wav') && f.size === bytes.length));
    const read = await api.readNamed('我的录音.wav');
    assert.equal(read.name, '我的录音.wav');
    assert.deepEqual(Buffer.from(read.bytes), bytes);
    await assert.rejects(() => api.readNamed('missing.wav'), (error) => error.status === 404);
    await assert.rejects(() => api.saveBytes('bad', Buffer.from('not a wav')), (error) => error.status === 400);
    await assert.rejects(() => api.saveBytes('bad', Buffer.alloc(0)), (error) => error.status === 400);
    const leftovers = (await readdir(api.outputDir)).filter((name) => name.endsWith('.tmp'));
    assert.deepEqual(leftovers, []);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('HTTP handler serves health/list/save/file routes', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'rs-test-'));
  try {
    const api = createStudioApi({ outputDir: dir });
    const bytes = wavBytes();

    async function call(method, url, body) {
      const req = Readable.from(body ? [body] : []);
      req.method = method;
      req.url = url;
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

    const health = await call('GET', '/recording-studio/api/health');
    assert.equal(health.statusCode, 200);
    const healthJson = JSON.parse(health.body.toString('utf8'));
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.outputDir, path.resolve(dir));

    const saved = await call('POST', '/recording-studio/api/save?name=take', bytes);
    assert.equal(saved.statusCode, 200);
    const savedJson = JSON.parse(saved.body.toString('utf8'));
    assert.equal(savedJson.ok, true);
    assert.equal(savedJson.name, 'take.wav');
    assert.equal(savedJson.url, '/recording-studio/api/file?name=take.wav');

    const listed = await call('GET', '/recording-studio/api/recordings');
    const listJson = JSON.parse(listed.body.toString('utf8'));
    assert.equal(listJson.files.length, 1);
    assert.equal(listJson.files[0].name, 'take.wav');

    const file = await call('GET', '/recording-studio/api/file?name=take.wav');
    assert.equal(file.statusCode, 200);
    assert.equal(file.headers['content-type'], 'audio/wav');
    assert.deepEqual(file.body, bytes);

    const bad = await call('POST', '/recording-studio/api/save?name=bad', Buffer.from('bad'));
    assert.equal(bad.statusCode, 400);
    assert.equal(JSON.parse(bad.body.toString('utf8')).ok, false);

    const missing = await call('GET', '/recording-studio/api/file?name=nope.wav');
    assert.equal(missing.statusCode, 404);

    const unknown = await call('GET', '/recording-studio/api/nope');
    assert.equal(unknown.statusCode, 404);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('draft save, read and clear round-trip and stay out of the recent list', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'rs-test-'));
  try {
    const api = createStudioApi({ outputDir: dir });
    const bytes = wavBytes();
    assert.equal(await api.readDraftMeta(), null);
    const meta = await api.saveDraft('我的草稿.wav', bytes, '12.5');
    assert.equal(meta.name, '我的草稿');
    assert.equal(meta.fileName, '我的草稿.wav');
    assert.equal(meta.bytes, bytes.length);
    assert.equal(meta.durationSec, 12.5);
    assert.deepEqual(await api.readDraftMeta(), meta);
    assert.deepEqual(Buffer.from(await api.readDraftBytes()), bytes);
    assert.deepEqual(await api.listFiles(), [], 'drafts must not appear as recent exports');
    await api.clearDraft();
    assert.equal(await api.readDraftMeta(), null);
    await assert.rejects(() => api.readDraftBytes(), (error) => error.status === 404);
    await assert.rejects(() => api.saveDraft('bad', Buffer.from('not a wav')), (error) => error.status === 400);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('draft HTTP routes work over the web handler', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'rs-test-'));
  try {
    const api = createStudioApi({ outputDir: dir });
    const bytes = wavBytes();
    async function call(method, url, body) {
      const req = Readable.from(body ? [body] : []);
      req.method = method;
      req.url = url;
      const res = {
        statusCode: 200, headers: {}, headersSent: false,
        setHeader(name, value) { this.headers[name.toLowerCase()] = String(value); },
        end(chunk) { this.body = Buffer.from(chunk || ''); this.headersSent = true; },
      };
      await api.handle(req, res);
      return res;
    }
    const none = await call('GET', '/recording-studio/api/draft');
    assert.equal(JSON.parse(none.body.toString('utf8')).draft, null);
    const saved = await call('POST', '/recording-studio/api/draft?name=draft-take&duration=4.5', bytes);
    assert.equal(saved.statusCode, 200);
    assert.equal(JSON.parse(saved.body.toString('utf8')).draft.name, 'draft-take');
    const meta = await call('GET', '/recording-studio/api/draft');
    assert.equal(JSON.parse(meta.body.toString('utf8')).draft.durationSec, 4.5);
    const file = await call('GET', '/recording-studio/api/draft/file');
    assert.equal(file.statusCode, 200);
    assert.deepEqual(file.body, bytes);
    const cleared = await call('DELETE', '/recording-studio/api/draft');
    assert.equal(cleared.statusCode, 200);
    const after = await call('GET', '/recording-studio/api/draft');
    assert.equal(JSON.parse(after.body.toString('utf8')).draft, null);
    const missing = await call('GET', '/recording-studio/api/draft/file');
    assert.equal(missing.statusCode, 404);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('readNamed rejects path-like names and accepts a normal .wav name', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'rs-test-'));
  try {
    const api = createStudioApi({ outputDir: dir });
    const bytes = wavBytes();
    await api.saveBytes('ok', bytes);
    await assert.rejects(() => api.readNamed('../ok.wav'), (error) => error.status === 400);
    await assert.rejects(() => api.readNamed('sub/ok.wav'), (error) => error.status === 400);
    const read = await api.readNamed('ok.wav');
    assert.equal(read.name, 'ok.wav');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('draft helpers handle overwrite, corrupt metadata and unrelated files', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'rs-test-'));
  try {
    const api = createStudioApi({ outputDir: dir });
    const bytes = wavBytes();
    const first = await api.saveDraft('first', bytes, 1);
    const second = await api.saveDraft('second', bytes, 2);
    assert.notEqual(first.savedAt, undefined);
    assert.equal(second.name, 'second');
    assert.equal((await api.readDraftMeta()).durationSec, 2);
    // Non-WAV files and temp files in the output directory never show up as takes.
    await writeFile(path.join(api.outputDir, 'notes.txt'), 'ignore me');
    await writeFile(path.join(api.outputDir, 'partial.tmp'), 'ignore me');
    assert.deepEqual(await api.listFiles(), []);
    // A corrupt meta file degrades to "no draft" instead of crashing the panel.
    await writeFile(path.join(api.outputDir, '.drafts', 'current.json'), '{broken');
    assert.equal(await api.readDraftMeta(), null);
    await api.clearDraft();
    assert.equal(await api.readDraftMeta(), null);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('HTTP handler returns JSON errors for wrong methods and unknown routes', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'rs-test-'));
  try {
    const api = createStudioApi({ outputDir: dir, version: '0.2.0-test' });
    async function call(method, url, body) {
      const req = Readable.from(body ? [body] : []);
      req.method = method;
      req.url = url;
      const res = {
        statusCode: 200, headers: {}, headersSent: false,
        setHeader(name, value) { this.headers[name.toLowerCase()] = String(value); },
        end(chunk) { this.body = Buffer.from(chunk || ''); this.headersSent = true; },
      };
      await api.handle(req, res);
      return res;
    }
    const health = await call('GET', '/recording-studio/api/health');
    assert.equal(JSON.parse(health.body.toString('utf8')).version, '0.2.0-test');
    const wrong = await call('POST', '/recording-studio/api/health', Buffer.from('x'));
    assert.equal(wrong.statusCode, 404);
    assert.equal(JSON.parse(wrong.body.toString('utf8')).ok, false);
    const unknown = await call('GET', '/recording-studio/other');
    assert.equal(unknown.statusCode, 404);
    assert.equal(unknown.headers['content-type'], 'application/json; charset=utf-8');
    const badDraft = await call('POST', '/recording-studio/api/draft?name=x', Buffer.from('x'));
    assert.equal(badDraft.statusCode, 400);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
