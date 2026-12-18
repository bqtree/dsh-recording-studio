/**
 * Map stable error codes (browser capabilities and Host API responses) to
 * dictionary keys so error headings follow the DSH language as well.
 */
const ERROR_KEYS = {
  OFFLINE_AUDIO_UNSUPPORTED: 'error.offlineUnsupported',
  WEBAUDIO_UNSUPPORTED: 'error.audioUnsupported',
  AUDIO_DECODE_UNSUPPORTED: 'error.decodeUnsupported',
  NO_FILE_SELECTED: 'error.noFile',
  EMPTY_ASSET: 'error.emptyAsset',
  ASSET_TOO_LARGE: 'error.assetTooLarge',
  UNSUPPORTED_AUDIO_TYPE: 'error.unsupportedAudio',
  INVALID_WAV: 'error.invalidWav',
  ASSET_NOT_FOUND: 'error.assetNotFound',
  ASSET_DELETED: 'error.assetDeleted',
  ASSET_BLOB_MISSING: 'error.assetMissing',
  ASSET_IN_USE: 'error.assetInUse',
  ASSET_NOT_TRASHED: 'error.assetNotTrashed',
  LIBRARY_INDEX_CORRUPT: 'error.libraryCorrupt',
  INVALID_ASSET_ID: 'error.invalidAsset',
  INVALID_ASSET_HASH: 'error.invalidAsset',
  INVALID_ASSET_EXT: 'error.invalidAsset',
  METHOD_NOT_ALLOWED: 'error.methodNotAllowed',
  EMPTY_RECORDING_CHUNK: 'error.emptyRecordingChunk',
  RECORDING_CHUNK_TOO_LARGE: 'error.recordingChunkTooLarge',
  NO_ACTIVE_RECORDING_DRAFT: 'error.noActiveRecordingDraft',
  INVALID_RECORDING_DRAFT: 'error.invalidRecordingDraft',
  RECORDING_CHANNELS_MISMATCH: 'error.recordingChannelsMismatch',
  RECORDING_RATE_MISMATCH: 'error.recordingRateMismatch',
  NO_RECOVERABLE_RECORDING_DRAFT: 'error.noRecoverableRecordingDraft',
  MISSING_ASSET_PCM: 'error.missingAssetPcm',
  SAMPLE_RATE_MISMATCH: 'error.sampleRateMismatch',
};

export function errorKeyFor(error) {
  const code = error && error.code;
  return (code && ERROR_KEYS[code]) || '';
}

/** Return a localized message for known codes, otherwise the original text. */
export function errorMessage(error, t) {
  const key = errorKeyFor(error);
  if (key && typeof t === 'function') return t(key);
  return String((error && error.message) || error);
}
