import test from 'node:test';
import assert from 'node:assert/strict';
import { stackBytes, trimStack } from '../../src/client/history.js';
import { MAX_HISTORY_BYTES, MAX_HISTORY_STEPS } from '../../src/shared/limits.js';

const entry = (bytes) => ({ pcm: null, bytes });

test('stackBytes sums entry byte counts', () => {
  assert.equal(stackBytes([]), 0);
  assert.equal(stackBytes([entry(10), entry(20), entry(30)]), 60);
});

test('trimStack drops the oldest entries when over the step limit', () => {
  const stack = Array.from({ length: MAX_HISTORY_STEPS + 5 }, (_, i) => entry(i + 1));
  trimStack(stack);
  assert.equal(stack.length, MAX_HISTORY_STEPS);
  assert.equal(stack[0].bytes, 6);
  assert.equal(stack.at(-1).bytes, MAX_HISTORY_STEPS + 5);
});

test('trimStack drops the oldest entries when over the byte cap', () => {
  const stack = [entry(60), entry(60), entry(60), entry(60)];
  trimStack(stack, { maxSteps: 30, maxBytes: 100 });
  assert.deepEqual(stack.map((e) => e.bytes), [60]);
  // One oversized entry is retained so a single edit stays reversible.
  const huge = [entry(MAX_HISTORY_BYTES + 1)];
  trimStack(huge);
  assert.equal(huge.length, 1);
});
