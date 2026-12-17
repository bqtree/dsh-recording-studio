import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_PARAMS,
  PARAM_BOUNDS,
  PRESETS,
  PRESET_ORDER,
  paramsForPreset,
} from '../../src/shared/effects.js';

test('every preset is complete, bounded and has a stable id', () => {
  assert.equal(new Set(PRESET_ORDER).size, PRESET_ORDER.length);
  for (const id of PRESET_ORDER) {
    const preset = PRESETS[id];
    assert.ok(preset, `missing preset ${id}`);
    assert.deepEqual(Object.keys(preset).sort(), Object.keys(DEFAULT_PARAMS).sort(), `${id} keys`);
    for (const [key, [min, max]] of Object.entries(PARAM_BOUNDS)) {
      assert.ok(preset[key] >= min && preset[key] <= max, `${id}.${key} out of bounds`);
    }
  }
});

test('ASMR presets follow the researched conservative recipe', () => {
  const asmr = paramsForPreset('asmr');
  assert.equal(asmr.hpHz, 70);
  assert.equal(asmr.sibDb, -2);
  assert.equal(asmr.compEnabled, true);
  assert.equal(asmr.compRatio, 2);
  assert.equal(asmr.compThreshold, -20);
  assert.ok(asmr.reverbWet <= 0.1, 'reverb should stay subtle');
  assert.equal(asmr.delayWet, 0);
  assert.equal(paramsForPreset('whisper').compRatio, 2);
  assert.equal(paramsForPreset('dry').compEnabled, false);
  assert.equal(paramsForPreset('dry').hpHz, 30);
  assert.ok(paramsForPreset('trigger').sibDb > 0, 'trigger preset boosts scratchy detail');
  assert.ok(paramsForPreset('trigger').compRatio <= 1.5, 'trigger preset preserves transients');
});

test('paramsForPreset returns fresh copies and falls back to flat for unknown ids', () => {
  const first = paramsForPreset('asmr');
  const second = paramsForPreset('asmr');
  assert.deepEqual(first, second);
  assert.notEqual(first, second);
  first.midDb = 99;
  assert.equal(paramsForPreset('asmr').midDb, 1);
  assert.deepEqual(paramsForPreset('does-not-exist'), DEFAULT_PARAMS);
  assert.ok(Object.isFrozen(DEFAULT_PARAMS));
});
