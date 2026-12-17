/** Byte-bounded undo/redo stacks (pure helpers, unit-testable in Node). */
import { MAX_HISTORY_BYTES, MAX_HISTORY_STEPS } from '../shared/limits.js';

export function stackBytes(stack) {
  let total = 0;
  for (const entry of stack) total += entry.bytes;
  return total;
}

export function trimStack(stack, { maxSteps = MAX_HISTORY_STEPS, maxBytes = MAX_HISTORY_BYTES } = {}) {
  while (stack.length > maxSteps || (stack.length > 1 && stackBytes(stack) > maxBytes)) {
    stack.shift();
  }
  return stack;
}
