import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { createStudioApi } from '../../src/host/api.js';

async function withApi(fn) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'rs-rec-draft-'));
  try {
    const api = createStudioApi({ outputDir: dir, version: 'test' });
    async function call(method, url, body) {
      const req = Readable.from(body ? [Buffer.isBuffer(body) ? body : Buffer.from(body)] : []);
      req.method = method;
      req.url = url;
      req.headers = {};
      const res = {
        statusCode: 200, headers: {}, headersSent: false,
        setHeader(name, value) { this.headers[name.toLowerCase()] = String(value); },
        end(chunk) { this.body = Buffer.from(chunk || ''); this.headersSent = true; },
      };
      await api.handle(req, res);
      return res;
    }
    const jsonOf = (res) => JSON.parse(res.body.toString('utf8'));
    return await fn({ api, dir, call, jsonOf });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('recording draft stores PCM checkpoint chunks and exposes them for recovery', async () => {
  await withApi(async ({ dir, call, jsonOf }) => {
    const health = jsonOf(await call('GET', '/recording-studio/api/health'));
    assert.equal(health.apiRevision, 2);
    assert.ok(health.capabilities.includes('recording-draft-v1'));
    const none = jsonOf(await call('GET', '/recording-studio/api/recording-draft'));
    assert.equal(none.ok, true);
    assert.equal(none.draft, null);
    const missing = await call('GET', '/recording-studio/api/recording-draft/file');
    assert.equal(missing.statusCode, 404);
    assert.equal(jsonOf(missing).code, 'NO_RECOVERABLE_RECORDING_DRAFT');
    const noStart = await call('POST', '/recording-studio/api/recording-draft/chunk?channels=2&sampleRate=10', Buffer.alloc(16));
    assert.equal(noStart.statusCode, 409);
    assert.equal(jsonOf(noStart).code, 'NO_ACTIVE_RECORDING_DRAFT');

    const started = jsonOf(await call('POST', '/recording-studio/api/recording-draft/start?name=%E8%BF%91%E8%80%B3%E5%BD%95%E9%9F%B3&format=pcm-f32&mime=audio%2Fwav&sampleRate=10&channels=0'));
    assert.equal(started.ok, true);
    assert.equal(started.draft.name, '近耳录音');
    assert.equal(started.draft.fileName, '近耳录音.wav');
    assert.equal(started.draft.format, 'pcm-f32');
    assert.equal(started.draft.sampleRate, 10);
    assert.equal(started.draft.frames, 0);
    assert.equal(started.draft.bytes, 0);

    const chunk1 = new Float32Array([0.1, -0.1, 0.2, -0.2]);
    const first = jsonOf(await call('POST', '/recording-studio/api/recording-draft/chunk?channels=2&sampleRate=10', Buffer.from(chunk1.buffer)));
    assert.equal(first.draft.frames, 2);
    assert.equal(first.draft.channels, 2);
    assert.equal(first.draft.sampleRate, 10);
    assert.equal(first.draft.bytes, 16);
    assert.ok(Math.abs(first.draft.durationSec - 0.2) < 1e-9);
    assert.ok(first.draft.savedAt);
    const chunk2 = new Float32Array([0.3, -0.3]);
    const second = jsonOf(await call('POST', '/recording-studio/api/recording-draft/chunk?channels=2&sampleRate=10', Buffer.from(chunk2.buffer)));
    assert.equal(second.draft.frames, 3);
    assert.equal(second.draft.bytes, 24);
    assert.ok(Math.abs(second.draft.durationSec - 0.3) < 1e-9);
    const meta = jsonOf(await call('GET', '/recording-studio/api/recording-draft'));
    assert.equal(meta.draft.frames, 3);
    const file = await call('GET', '/recording-studio/api/recording-draft/file');
    assert.equal(file.statusCode, 200);
    assert.equal(file.headers['content-type'], 'audio/wav');
    assert.equal(file.body.length, 24);
    assert.deepEqual(Array.from(new Float32Array(file.body.buffer, file.body.byteOffset, 6)).map((v) => Math.round(v * 10) / 10), [0.1, -0.1, 0.2, -0.2, 0.3, -0.3]);
    // Validation: wrong channel count, wrong sample rate and misaligned PCM bytes leave the draft intact.
    const wrongChannels = await call('POST', '/recording-studio/api/recording-draft/chunk?channels=1&sampleRate=10', Buffer.alloc(4));
    assert.equal(wrongChannels.statusCode, 400);
    assert.equal(jsonOf(wrongChannels).code, 'RECORDING_CHANNELS_MISMATCH');
    const wrongRate = await call('POST', '/recording-studio/api/recording-draft/chunk?channels=2&sampleRate=20', Buffer.alloc(8));
    assert.equal(wrongRate.statusCode, 400);
    assert.equal(jsonOf(wrongRate).code, 'RECORDING_RATE_MISMATCH');
    const misaligned = await call('POST', '/recording-studio/api/recording-draft/chunk?channels=2&sampleRate=10', Buffer.alloc(6));
    assert.equal(misaligned.statusCode, 400);
    assert.equal(jsonOf(misaligned).code, 'INVALID_RECORDING_DRAFT');
    const empty = await call('POST', '/recording-studio/api/recording-draft/chunk?channels=2&sampleRate=10', Buffer.alloc(0));
    assert.equal(empty.statusCode, 400);
    assert.equal(jsonOf(empty).code, 'EMPTY_RECORDING_CHUNK');
    assert.equal(jsonOf(await call('GET', '/recording-studio/api/recording-draft')).draft.frames, 3);
    // Clear removes both meta and data.
    const cleared = jsonOf(await call('DELETE', '/recording-studio/api/recording-draft'));
    assert.equal(cleared.ok, true);
    assert.equal(jsonOf(await call('GET', '/recording-studio/api/recording-draft')).draft, null);
    assert.equal((await call('GET', '/recording-studio/api/recording-draft/file')).statusCode, 404);
    // Draft lives in its own directory, not the recent recordings list.
    const listed = jsonOf(await call('GET', '/recording-studio/api/recordings'));
    assert.deepEqual(listed.files, []);
    const leftovers = (await readdir(path.join(dir, '.recording-draft'))).filter((name) => name.endsWith('.tmp'));
    assert.deepEqual(leftovers, []);
  });
});

test('recording draft supports encoded fallback chunks and a fresh start discards the previous draft', async () => {
  await withApi(async ({ dir, call, jsonOf }) => {
    await call('POST', '/recording-studio/api/recording-draft/start?name=first&format=pcm-f32&sampleRate=10');
    await call('POST', '/recording-studio/api/recording-draft/chunk?channels=1&sampleRate=10', Buffer.from(new Float32Array([0.5, 0.25]).buffer));
    const started = jsonOf(await call('POST', '/recording-studio/api/recording-draft/start?name=webm-take&format=encoded&mime=audio%2Fwebm&channels=1'));
    assert.equal(started.draft.format, 'encoded');
    assert.equal(started.draft.mime, 'audio/webm');
    assert.equal(started.draft.bytes, 0);
    assert.equal(started.draft.frames, 0);
    const first = jsonOf(await call('POST', '/recording-studio/api/recording-draft/chunk?durationSec=1.25', Buffer.from([1, 2, 3, 4])));
    assert.equal(first.draft.bytes, 4);
    assert.equal(first.draft.durationSec, 1.25);
    const second = jsonOf(await call('POST', '/recording-studio/api/recording-draft/chunk?durationSec=2.5', Buffer.from([5, 6, 7])));
    assert.equal(second.draft.bytes, 7);
    assert.equal(second.draft.durationSec, 2.5);
    const file = await call('GET', '/recording-studio/api/recording-draft/file');
    assert.equal(file.headers['content-type'], 'audio/webm');
    assert.deepEqual(Array.from(file.body), [1, 2, 3, 4, 5, 6, 7]);
    await call('DELETE', '/recording-studio/api/recording-draft');
    // After clearing, a new recording start creates a clean data file.
    await call('POST', '/recording-studio/api/recording-draft/start?name=fresh&format=pcm-f32&sampleRate=8');
    const fresh = jsonOf(await call('POST', '/recording-studio/api/recording-draft/chunk?channels=1&sampleRate=8', Buffer.from(new Float32Array([0.1]).buffer)));
    assert.equal(fresh.draft.frames, 1);
    assert.equal(fresh.draft.bytes, 4);
    await call('DELETE', '/recording-studio/api/recording-draft');
    let exists = true;
    try { await stat(path.join(dir, '.recording-draft', 'current.bin')); } catch { exists = false; }
    assert.equal(exists, false);
  });
});
