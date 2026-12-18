/**
 * PCM WAV encoder (16-bit or 24-bit). Works in the browser and in Node.
 * 24-bit is the default recommendation for ASMR masters; 16-bit is kept for
 * lightweight previews and compatibility exports.
 */

export function encodeWav(pcm, bitDepth = 16) {
  const bits = bitDepth === 24 ? 24 : 16;
  const channelCount = pcm.channels.length;
  const frames = pcm.length;
  const bytesPerSample = bits / 8;
  const dataBytes = frames * channelCount * bytesPerSample;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);

  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(view, 8, 'WAVE');
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, channelCount, true);
  view.setUint32(24, pcm.sampleRate, true);
  view.setUint32(28, pcm.sampleRate * channelCount * bytesPerSample, true);
  view.setUint16(32, channelCount * bytesPerSample, true);
  view.setUint16(34, bits, true);
  writeAscii(view, 36, 'data');
  view.setUint32(40, dataBytes, true);

  let offset = 44;
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < channelCount; c++) {
      const sample = Math.max(-1, Math.min(1, pcm.channels[c][i] || 0));
      if (bits === 16) {
        const int = Math.round(sample < 0 ? sample * 32768 : sample * 32767);
        view.setInt16(offset, Math.max(-32768, Math.min(32767, int)), true);
        offset += 2;
      } else {
        const int = Math.round(sample < 0 ? sample * 8388608 : sample * 8388607);
        const clamped = Math.max(-8388608, Math.min(8388607, int));
        view.setUint8(offset, clamped & 0xff);
        view.setUint8(offset + 1, (clamped >> 8) & 0xff);
        view.setUint8(offset + 2, (clamped >> 16) & 0xff);
        offset += 3;
      }
    }
  }
  return new Uint8Array(buffer);
}

export function encodeWav16(pcm) {
  return encodeWav(pcm, 16);
}

export function encodeWav24(pcm) {
  return encodeWav(pcm, 24);
}

function writeAscii(view, offset, text) {
  for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
}

/**
 * Read basic RIFF/WAVE format metadata without decoding samples. Throws on
 * non-WAV input. Handles extra chunks (LIST/fact/JUNK) via a chunk walk.
 */
export function readWavInfo(bytes) {
  if (!bytes || bytes.length < 44) throw new Error('Not a WAV file');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ascii = (offset, length) => String.fromCharCode(...bytes.subarray(offset, offset + length));
  if (ascii(0, 4) !== 'RIFF' || ascii(8, 4) !== 'WAVE') throw new Error('Not a WAV file');
  let offset = 12;
  let format = null;
  let dataBytes = 0;
  while (offset + 8 <= bytes.length) {
    const id = ascii(offset, 4);
    const size = view.getUint32(offset + 4, true);
    const body = offset + 8;
    if (id === 'fmt ' && body + 16 <= bytes.length) {
      format = {
        audioFormat: view.getUint16(body, true),
        channels: view.getUint16(body + 2, true),
        sampleRate: view.getUint32(body + 4, true),
        byteRate: view.getUint32(body + 8, true),
        blockAlign: view.getUint16(body + 12, true),
        bitsPerSample: view.getUint16(body + 14, true),
      };
    } else if (id === 'data') {
      dataBytes = Math.min(size, Math.max(0, bytes.length - body));
      break;
    }
    offset = body + size + (size % 2);
  }
  if (!format || !format.channels || !format.sampleRate) throw new Error('Missing fmt chunk');
  const blockAlign = format.blockAlign || Math.max(1, format.channels * Math.ceil((format.bitsPerSample || 8) / 8));
  const frames = dataBytes > 0 ? Math.floor(dataBytes / blockAlign) : 0;
  const durationSec = frames > 0 ? frames / format.sampleRate : 0;
  return {
    audioFormat: format.audioFormat,
    channels: format.channels,
    sampleRate: format.sampleRate,
    bitsPerSample: format.bitsPerSample,
    byteRate: format.byteRate,
    blockAlign,
    frames,
    durationSec,
  };
}

/** Parses a PCM16 RIFF/WAVE byte array. Used by tests and by sanity checks. */
export function decodeWav16(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ascii = (offset, length) => String.fromCharCode(...bytes.subarray(offset, offset + length));
  if (ascii(0, 4) !== 'RIFF' || ascii(8, 4) !== 'WAVE') throw new Error('Not a WAV file');
  let offset = 12;
  let format = null;
  let data = null;
  while (offset + 8 <= bytes.length) {
    const id = ascii(offset, 4);
    const size = view.getUint32(offset + 4, true);
    const body = offset + 8;
    if (id === 'fmt ') {
      format = {
        audioFormat: view.getUint16(body, true),
        channels: view.getUint16(body + 2, true),
        sampleRate: view.getUint32(body + 4, true),
        bitsPerSample: view.getUint16(body + 14, true),
      };
    } else if (id === 'data') {
      data = bytes.subarray(body, Math.min(bytes.length, body + size));
      break;
    }
    offset = body + size + (size % 2);
  }
  if (!format || !data) throw new Error('Missing fmt or data chunk');
  if (format.audioFormat !== 1 || format.bitsPerSample !== 16) throw new Error('Only PCM16 WAV is supported');
  const frames = data.length / (2 * format.channels);
  const channels = Array.from({ length: format.channels }, () => new Float32Array(frames));
  const dataView = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let p = 0;
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < format.channels; c++) {
      channels[c][i] = dataView.getInt16(p, true) / 32768;
      p += 2;
    }
  }
  return { sampleRate: format.sampleRate, length: frames, channels };
}
