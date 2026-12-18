import test from 'node:test';
import assert from 'node:assert/strict';
import {
  defaultProjectName,
  fmtBytes,
  fmtClock,
  fmtDate,
  fmtTime,
} from '../../src/client/format.js';

test('fmtTime and fmtClock format playback and recording clocks', () => {
  assert.equal(fmtTime(0), '00:00.0');
  assert.equal(fmtTime(61.26), '01:01.3');
  assert.equal(fmtTime(-3), '00:00.0');
  assert.equal(fmtTime(3600), '60:00.0');
  assert.equal(fmtTime('not a number'), '00:00.0');
  assert.equal(fmtClock(0), '00:00');
  assert.equal(fmtClock(125.9), '02:05');
  assert.equal(fmtClock(-1), '00:00');
});

test('fmtBytes picks readable units', () => {
  assert.equal(fmtBytes(0), '0 B');
  assert.equal(fmtBytes(512), '512 B');
  assert.equal(fmtBytes(1024), '1.0 KB');
  assert.equal(fmtBytes(5 * 1024 * 1024), '5.0 MB');
  assert.equal(fmtBytes(-10), '0 B');
});

test('fmtDate returns local date text and tolerates invalid input', () => {
  const local = new Date(2026, 11, 17, 22, 9);
  assert.equal(fmtDate(local.getTime()), '2026-12-17 22:09');
  assert.equal(fmtDate('not a date'), '');
});

test('defaultProjectName follows locale and timestamp deterministically', () => {
  const now = new Date(2026, 11, 17, 22, 9);
  assert.equal(defaultProjectName('zh-CN', now), '录音-20261217-2209');
  assert.equal(defaultProjectName('en-US', now), 'recording-20261217-2209');
  assert.equal(defaultProjectName('ja-JP', now), '録音-20261217-2209');
  assert.equal(defaultProjectName('pt-BR', now), 'gravação-20261217-2209');
  assert.equal(defaultProjectName('ru-RU', now), 'запись-20261217-2209');
  assert.equal(defaultProjectName('ko-KR', now), 'recording-20261217-2209');
  assert.equal(defaultProjectName(undefined, now), '录音-20261217-2209');
});
