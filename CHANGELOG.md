# Changelog

All notable changes to this project are documented here. The project follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and uses semantic
versioning for the DSH plugin package.

## [0.2.0] - 2026-12-17

### Added

- **ASMR solo edition**: raw microphone capture with browser echo cancellation,
  noise suppression and automatic gain control disabled; stereo 48 kHz requested.
- **Lossless PCM recording** through an AudioWorklet float32 capture path, with
  MediaRecorder as a lossy fallback that is labelled in the UI.
- Recording limit increased to 30 minutes; import limit 512 MB; save limit 1 GB.
- **24-bit PCM WAV** export (default) and selectable 16-bit WAV export.
- **ITU-R BS.1770 style LUFS measurement**, editor normalization to -18 / -16 /
  -14 LUFS and optional export-time alignment with a -1 dBFS peak ceiling.
- **7.5 kHz sibilance EQ band** plus eight presets: original, ASMR close
  (default), whisper close, dry/natural, trigger detail, warm, vocal clarity and
  podcast clean.
- **Draft auto-save and recovery**: edited dry audio is saved locally after a
  1.5 s debounce; a draft banner offers restore/dismiss on the next panel open.
- Engineering baseline: CI workflow, architecture/testing/contributing docs,
  changelog, editor/line-ending config, split pure helpers (`format.js`,
  `history.js`, `shared/limits.js`, `alignExportLoudness`).
- Expanded automated tests: pure audio utilities, WAV16/24, loudness, presets,
  effect-graph wiring, offline-render latency compensation, StudioEngine
  playback control, AudioWorklet capture chunks, Host routes/drafts, DSH client
  registration, locale parity, packaging and documentation checks.

### Changed

- The recordings list, draft storage and save routes share one output directory;
  drafts live under `.drafts/` and never appear as recent exports.
- `package.json` now publishes repository/homepage/bugs metadata and packs the
  complete Host runtime (`src/host` + `src/shared`).

### Fixed

- Export alignment removes the fixed 12 ms compressor/limiter look-ahead so the
  exported waveform lines up with the edit timeline.
- Replacing audio (record/import/recent load) clears the previous undo history.
- Mixing controls lock while rendering/saving, and the export button clears the
  stale "saved" banner.

## [0.1.0] - 2026-12-17

### Added

- First working single-track DSH recording studio: sidebar icon and main panel,
  microphone recording (MediaRecorder), audio import, waveform selection,
  trim/delete/silence/fade/normalize/undo/redo, EQ/compressor/reverb/delay/
  limiter chain, WAV export to `F:\asmr\recordings`, recent-files list, edit
  history, light/dark theme tokens and Chinese/English UI dictionaries.
