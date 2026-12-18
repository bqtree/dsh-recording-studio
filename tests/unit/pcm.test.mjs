import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyFadePcm,
  applyGainDbPcm,
  concatPcm,
  createPcm,
  deleteRangePcm,
  normalizePcm,
  pcmFromAudioBuffer,
  pcmRmsDb,
  pcmToAudioBuffer,
  pcmDuration,
  pcmPeakDb,
  silenceRangePcm,
  slicePcm,
  timeToSample,
} from '../../src/shared/pcm.js';
import { decodeWav16, encodeWav16, encodeWav24, readWavInfo } from '../../src/shared/wav.js';
import { DEFAULT_PARAMS, PARAM_BOUNDS, PRESETS, PRESET_ORDER, paramsForPreset } from '../../src/shared/effects.js';

function tone(sampleRate = 8000, seconds = 1, amplitude = 0.5) {
  const length = Math.round(sampleRate * seconds);
  const left = new Float32Array(length);
  const right = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    left[i] = Math.sin((2 * Math.PI * 220 * i) / sampleRate) * amplitude;
    right[i] = Math.sin((2 * Math.PI * 330 * i) / sampleRate) * amplitude;
  }
  return createPcm(sampleRate, [left, right]);
}

test('slice keeps the selected samples and metadata', () => {
  const pcm = tone(8000, 1, 0.5);
  const cut = slicePcm(pcm, 0.25, 0.5);
  assert.equal(cut.sampleRate, 8000);
  assert.equal(cut.length, 2000);
  assert.equal(cut.channels.length, 2);
  assert.equal(cut.channels[0][0], pcm.channels[0][2000]);
});

test('delete removes the selected range and joins the ends', () => {
  const pcm = tone(1000, 1, 0.25);
  const original = pcm.channels[0][0];
  const cut = deleteRangePcm(pcm, 0.1, 0.3);
  assert.equal(cut.length, 800);
  assert.equal(cut.channels[0][0], original);
  assert.equal(cut.channels[0][100], pcm.channels[0][300]);
  assert.equal(pcm.length, 1000, 'source stays untouched');
});

test('silence, gain, normalize and fades behave as expected', () => {
  const pcm = tone(1000, 1, 0.5);
  const quiet = silenceRangePcm(pcm, 0.2, 0.4);
  assert.equal(quiet.channels[0][300], 0);
  assert.notEqual(quiet.channels[0][100], 0);
  assert.notEqual(pcm.channels[0][300], 0);

  const louder = applyGainDbPcm(pcm, 0, pcmDuration(pcm), 6);
  assert.ok(Math.abs(pcmPeakDb(louder) - (pcmPeakDb(pcm) + 6)) < 0.02);

  const normalized = normalizePcm(pcm, -1);
  assert.ok(Math.abs(pcmPeakDb(normalized) + 1) < 0.02);

  const faded = applyFadePcm(pcm, 0.1, 0.1);
  assert.ok(Math.abs(faded.channels[0][0]) < 1e-6);
  assert.ok(Math.abs(faded.channels[0][faded.length - 1]) < 1e-6);
  let middlePeak = 0;
  for (let i = 400; i <= 600; i++) middlePeak = Math.max(middlePeak, Math.abs(faded.channels[0][i]));
  assert.ok(middlePeak > 0.4);
});

test('WAV encodes a valid stereo PCM16 file and round-trips', () => {
  const pcm = tone(8000, 0.1, 0.5);
  const wav = encodeWav16(pcm);
  assert.equal(String.fromCharCode(...wav.subarray(0, 4)), 'RIFF');
  assert.equal(String.fromCharCode(...wav.subarray(8, 12)), 'WAVE');
  assert.equal(wav.length, 44 + pcm.length * 2 * 2);
  const decoded = decodeWav16(wav);
  assert.equal(decoded.sampleRate, 8000);
  assert.equal(decoded.channels.length, 2);
  assert.equal(decoded.length, pcm.length);
  let maxError = 0;
  for (let i = 0; i < pcm.length; i++) {
    maxError = Math.max(maxError, Math.abs(decoded.channels[0][i] - pcm.channels[0][i]));
    maxError = Math.max(maxError, Math.abs(decoded.channels[1][i] - pcm.channels[1][i]));
  }
  assert.ok(maxError < 1 / 32767 + 1e-6);
});

test('24-bit WAV header, byte length and sample precision', () => {
  const pcm = tone(8000, 0.05, 0.5);
  const wav = encodeWav24(pcm);
  const view = new DataView(wav.buffer);
  assert.equal(wav.length, 44 + pcm.length * 2 * 3);
  assert.equal(view.getUint16(34, true), 24);
  assert.equal(view.getUint32(28, true), 8000 * 2 * 3);
  assert.equal(view.getUint16(32, true), 6);
  // Decode the first frame by hand (little-endian signed 24-bit).
  const read24 = (offset) => {
    let v = wav[offset] | (wav[offset + 1] << 8) | (wav[offset + 2] << 16);
    if (v & 0x800000) v -= 0x1000000;
    return v / 8388608;
  };
  const left = read24(44);
  const right = read24(47);
  assert.ok(Math.abs(left - pcm.channels[0][0]) < 1 / 8388608);
  assert.ok(Math.abs(right - pcm.channels[1][0]) < 1 / 8388608);
});

test('presets stay inside UI bounds and all keys resolve', () => {
  for (const id of PRESET_ORDER) {
    assert.ok(PRESETS[id], `missing preset ${id}`);
    const params = paramsForPreset(id);
    for (const [key, [min, max]] of Object.entries(PARAM_BOUNDS)) {
      assert.ok(params[key] >= min && params[key] <= max, `${id}.${key}=${params[key]} out of bounds`);
    }
  }
  for (const [key, [min, max]] of Object.entries(PARAM_BOUNDS)) {
    assert.ok(DEFAULT_PARAMS[key] >= min && DEFAULT_PARAMS[key] <= max, `default ${key} out of bounds`);
  }
  assert.equal(paramsForPreset('missing').midDb, DEFAULT_PARAMS.midDb);
  assert.notEqual(paramsForPreset('voice'), paramsForPreset('flat'));
});

test('createPcm validates inputs and timeToSample clamps at both ends', () => {
  assert.throws(() => createPcm(0, [new Float32Array(1)]));
  assert.throws(() => createPcm(8000, []));
  assert.throws(() => createPcm(8000, [[1, 2]]));
  assert.throws(() => createPcm(8000, [new Float32Array(2), new Float32Array(3)]));
  const pcm = tone(8000, 1, 0.25);
  assert.equal(timeToSample(pcm, -1), 0);
  assert.equal(timeToSample(pcm, 99), 8000);
  assert.equal(timeToSample(pcm, 0.5), 4000);
  assert.equal(pcmRmsDb(createPcm(8000, [new Float32Array(100)])), -Infinity);
});

test('editing ranges outside the clip and overlapping fades stay well-defined', () => {
  const pcm = tone(8000, 1, 0.4);
  const emptyDelete = deleteRangePcm(pcm, 2, 3);
  assert.equal(emptyDelete.length, pcm.length);
  assert.notEqual(emptyDelete, pcm);
  const reversedDelete = deleteRangePcm(pcm, 0.7, 0.2);
  assert.equal(reversedDelete.length, pcm.length);
  const silenceAll = silenceRangePcm(pcm, -5, 99);
  assert.ok(silenceAll.channels.every((ch) => ch.every((v) => v === 0)));
  const fadeAll = applyFadePcm(pcm, 2, 2);
  assert.equal(Math.abs(fadeAll.channels[0][0]), 0);
  assert.equal(Math.abs(fadeAll.channels[0][fadeAll.length - 1]), 0);
  const silentNormalized = normalizePcm(createPcm(8000, [new Float32Array(100)]), -1);
  assert.equal(pcmPeakDb(silentNormalized), -Infinity);
  assert.equal(silentNormalized.length, 100);
});

test('pcmToAudioBuffer / pcmFromAudioBuffer round-trip through an AudioBuffer-like host', () => {
  const pcm = tone(8000, 0.1, 0.3);
  const fakeContext = {
    createBuffer(channels, length, sampleRate) {
      const data = Array.from({ length: channels }, () => new Float32Array(length));
      return {
        numberOfChannels: channels, length, sampleRate,
        getChannelData: (c) => data[c],
        copyToChannel(source, c) { data[c].set(source); },
      };
    },
  };
  const buffer = pcmToAudioBuffer(pcm, fakeContext);
  assert.equal(buffer.numberOfChannels, 2);
  assert.equal(buffer.length, pcm.length);
  const restored = pcmFromAudioBuffer(buffer);
  assert.deepEqual(Array.from(restored.channels[0]), Array.from(pcm.channels[0]));
  assert.deepEqual(Array.from(restored.channels[1]), Array.from(pcm.channels[1]));
});

test('concatPcm appends channels, handles mono/stereo mismatch and rejects sample-rate mismatch', () => {
  const first = createPcm(8000, [Float32Array.from([0.1, 0.2]), Float32Array.from([-0.1, -0.2])]);
  const second = createPcm(8000, [Float32Array.from([0.3, 0.4]), Float32Array.from([-0.3, -0.4])]);
  const joined = concatPcm(first, second);
  assert.equal(joined.length, 4);
  assert.deepEqual(Array.from(joined.channels[0]), [0.1, 0.2, 0.3, 0.4].map((v) => Math.fround(v)));
  assert.deepEqual(Array.from(joined.channels[1]), [-0.1, -0.2, -0.3, -0.4].map((v) => Math.fround(v)));
  // Inputs are not mutated and the result owns fresh buffers.
  assert.equal(first.length, 2);
  joined.channels[0][0] = 0.9;
  assert.equal(first.channels[0][0], Math.fround(0.1));
  // Mono + stereo -> stereo: mono fills both channels; stereo + mono -> stereo.
  const mono = createPcm(8000, [Float32Array.from([0.5, 0.6])]);
  const mixed = concatPcm(mono, second);
  assert.equal(mixed.channels.length, 2);
  assert.deepEqual(Array.from(mixed.channels[1]), [0.5, 0.6, -0.3, -0.4].map((v) => Math.fround(v)));
  const mixed2 = concatPcm(first, mono);
  assert.equal(mixed2.channels.length, 2);
  assert.deepEqual(Array.from(mixed2.channels[1]), [-0.1, -0.2, 0.5, 0.6].map((v) => Math.fround(v)));
  assert.throws(() => concatPcm(first, createPcm(44100, [new Float32Array(2)])), /Sample rates/);
  assert.throws(() => concatPcm(first, null), /required/);
});

test('readWavInfo exposes format metadata for PCM16 and PCM24 without decoding', () => {
  const pcm = tone(8000, 0.5, 0.25);
  for (const [encoded, bits, bytesPerSample] of [[encodeWav16(pcm), 16, 2], [encodeWav24(pcm), 24, 3]]) {
    const info = readWavInfo(encoded);
    assert.equal(info.sampleRate, 8000);
    assert.equal(info.channels, 2);
    assert.equal(info.bitsPerSample, bits);
    assert.equal(info.audioFormat, 1);
    assert.equal(info.frames, pcm.length);
    assert.equal(info.blockAlign, 2 * bytesPerSample);
    assert.ok(Math.abs(info.durationSec - 0.5) < 1e-9);
  }
  assert.throws(() => readWavInfo(new Uint8Array(10)), /WAV/);
  assert.throws(() => readWavInfo(new Uint8Array(64)), /WAV/);
});
