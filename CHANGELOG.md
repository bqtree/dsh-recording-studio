# Changelog

All notable changes to this project are documented here. The project follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and uses semantic
versioning for the DSH plugin package.

## [0.3.0] - 2026-12-18

### Added

- **Zoomable Canvas timeline** replaces the fixed full-span WaveSurfer view:
  shared time viewport, adaptive 1/2/5×10ⁿ time ruler, dBFS amplitude waveform
  lane, custom horizontal scrollbar, muted overview strip with draggable
  viewport rectangle and resize handles, and a playhead/selection/hover overlay.
- **Zoom & navigation controls**: `−`/`+` buttons with log zoom slider, zoom
  factor readout, fit-all, zoom-to-selection, `Ctrl/⌘+wheel` cursor-anchored
  zoom, `Shift+wheel` horizontal pan, middle-button drag pan, click-to-seek,
  overview click/drag/resize and playback follow with page-flip and a
  "back to playhead" recovery action.
- **Multi-axis readout**: optional momentary loudness lane computed with
  K-weighting (400 ms window / 100 ms hop), LUFS scale and target line, shown
  below the waveform lane on the same time axis.
- **Precision editing UX**: draggable selection handles, adaptive keyboard
  stepping (~1% of visible span, 1 ms–1 s), `Alt+arrow` 1 ms nudge (selection
  preserved), Shift extension semantics for mouse-created selections, `Home`/
  `End`, `+`/`-` zoom and `0` fit-all; hover time bubble.
- **Shared pure modules**: `src/shared/timeline.js` (viewport math, ticks,
  keyboard gesture state, layout, dB/LUFS mapping, scrollbar math) and
  `src/shared/peaks.js` (multi-resolution min/max peak pyramid + viewport
  queries).
- **Tests**: new unit suites for timeline math, peak pyramid/query, momentary
  loudness envelope and keyboard nudges; integration checks for timeline UI
  wiring, dictionary keys, theme-token-only stylesheet, built bundle and removal
  of WaveSurfer. Test count grows from 47 to 79.

### Changed

- Client editing surface is now `src/client/TimelineEditor.jsx`; `StudioPage`
  is exported for tests/harnesses, and parent transport/trim/delete/undo/draft
  behaviour is preserved.
- Updated zh/en dictionaries with timeline labels and hints; version bumped to
  0.3.0; `wavesurfer.js` removed from devDependencies and the bundle.
- Design doc `docs/EDITOR-REDESIGN.md` is now partially implemented: M0 pure
  geometry/peaks, M1 single-track viewport/ruler/overview/follow, and the first
  auxiliary lane (LUFS) from M2.

### Known limitations

- Single audio track only in this release; editable volume automation,
  spectrogram lane, multi-track mixing, track headers and draft v2 remain on
  the roadmap.
- Peak pyramid and loudness envelope are computed synchronously on the main
  thread; long-audio chunked assets, worker computation and realtime recording
  waveform rendering remain M4 work.
- Touch pinch zoom and the mobile transport sheet are not implemented yet.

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
