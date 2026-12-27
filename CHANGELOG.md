# Changelog

All notable changes to this project are documented here. The project follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and uses semantic
versioning for the DSH plugin package.

## [Unreleased]

### Documentation

- Added two screenshots of the unified workbench and the recording/tuning panel
  to `README.md`, taken from the 0.7.1 package running in DSH 0.4.0-rc.1.
- Added `screenshots.json` so plugin storefronts can pick up the same images.

## [0.7.1] - 2026-12-27

### Fixed

- Replaced the 0.3-only `engines.dsh` range `^0.3.0-rc.3` with the
  open-ended lower-bound range `>=0.3.0-rc.3`. DSH 0.4 prereleases such as
  `0.4.0-rc.1` and later releases are now accepted instead of being refused
  at install or startup. The plugin relies on stable Host and Client
  surfaces and has no required migration items in the DSH 0.4 upgrade guides.
  Verified by installing the 0.7.1 tarball in a fresh DSH 0.4.0-rc.1 web
  profile: the sidebar entry loaded and the Host health and library routes
  returned successfully.
- Updated the compatibility note in `README.md`, the desktop verification
  target in `CONTRIBUTING.md`, the footer version in all eight locale
  dictionaries, and the related test assertions.

### Added

- Raster storefront icons under `assets/` (`icon-180.png` and
  `icon-512.png`), included in the npm package's `files` list.

## [0.7.0] - 2026-12-19

### Added — every DSH language

- Complete UI dictionaries for all eight languages shipped with DSH common
  copy: Simplified Chinese, English, Japanese, Spanish, French, German,
  Russian and Portuguese. Every key and `{placeholder}` matches across all
  eight modules under `src/client/locales/`.
- Plugin Manager metadata (`locale/{ja,es,fr,de,ru,pt}.json`) added for the six
  new languages; title and creator-facing description stay short and fall
  back to the README for details.
- Locale resolution follows exact DSH locale ids, region variants
  (`ja-JP`, `pt-BR`, `zh-CN`, …), the DSH catalog fallback chain for language
  packs, and finally English. All eight dictionaries register with
  `ctx.locale`, `locale/change` re-renders the studio, and default
  project/recording filenames and checkpoint clock labels are language-neutral.

### Changed

- Split dictionaries from the monolithic `i18n.js` into one module per
  language; the aggregator exports `DICTS`, `LOCALE_IDS` and `resolveLocale`
  for UI and tests.
- Published the package on npm as `dsh-recording-studio` and made the GitHub
  repository public. The bundle patch and built client module id use the same
  package name; the README carries an npm version badge and npm install steps.
- Rewrote `README.md` in a neutral documentation tone while keeping the same
  usage, configuration, sharing and limitation information.
- Documented the release cadence in `CONTRIBUTING.md`: changes accumulate under
  `[Unreleased]`; the version number is bumped only when cutting a release.

## [0.6.0] - 2026-12-19

### Changed — DSH-native look, language and sharing docs

- Client styles stay on DSH theme tokens only; the import sheet now uses the
  host overlay surface, and the page inherits the host `color-scheme` so native
  controls follow light/dark themes.
- The sidebar glyph and `icon.svg` now share one microphone-with-waveform
  motif. The plugin icon is a self-contained 36-unit SVG that reads at row
  size and in both themes.
- Finished localizing the unified workbench: project/mix/asset/recording
  fallbacks, recorded-role assignment and client/Host error messages now go
  through the zh/en dictionaries instead of hardcoded Chinese. Changing the
  DSH language keeps an untouched project title in step.
- Kept the main transport in reach: the right inspector scrolls inside a
  bounded sticky panel, the transport bar sticks to the bottom, and the
  tuning header has its own Play/Pause button. Each library item also has an
  explicit “add to new track at playhead” button, and library search now
  includes notes and original filenames.
- Unified creator-facing terminology on “轨道 / track” (instead of mixing
  “轴” and “轨道”), corrected the empty-state guidance, and localized
  recording-checkpoint and mixdown error codes returned by the Host.
- `locale/{zh,en}.json` now carry a shorter, creator-facing plugin
  description and no longer point at the stale v0.2 detail page; Plugin
  Manager falls back to the rewritten README.
- Rewrote `README.md` for creators and for sharing: what the unified
  workbench actually does today, honest limitations, install/update steps,
  local file layout, configuration, packaging notes and troubleshooting.
- `cordis.patch.yml` no longer hardcodes a machine-specific `outputDir`. The
  default is `$DSH_HOME/recording-studio`; existing installations can keep
  their own recordings folder through a profile-level override.

### Changed

- Removed the visible `剪辑｜多轨｜素材库` page tabs. The studio is now one
  CapCut-style workbench: **media bay on the left, tracks/timeline in the
  centre, contextual panel on the right**, with transport/export below.
- Added `MediaPanel.jsx`: searchable/favourite-able media list with waveform
  thumbnails, audition, library import and native drag (`draggable`) onto the
  timeline. Dropping on a lane adds a clip at the pointer time; dropping over
  the empty editor creates a new axis. Full file drop on the media bay imports
  into the asset library.
- Right panel now has two tabs: **属性 / 录音**. Tuning is a child setting of
  recording, not a top-level tab: the record tab renders `RecorderPanel.jsx`
  followed by a "Recording & tuning settings" section using `TuningPanel.jsx`
  (preset, EQ, compressor, reverb, delay, output, limiter, LUFS target); `RecorderPanel.jsx` records through the
  existing AudioWorklet/MediaRecorder path and drops the finished WAV into the
  asset library plus a new voice axis at the playhead.
- Left media bay and all right-panel tabs are independent components; layout
  collapses to a vertical stack on narrow widths and the right inspector can
  still be hidden to give the timeline the full width.
- Tests updated for the unified shell; 121 tests remain green.

### Added (recording fault tolerance)

- Host recording-checkpoint endpoints: `POST /recording-draft/start`,
  `POST /recording-draft/chunk` (append-only), `GET /recording-draft`,
  `GET /recording-draft/file`, `DELETE /recording-draft`, stored under
  `<outputDir>/.recording-draft/` with atomic meta updates and serialized
  writes. PCM chunks are validated for channels/sample-rate/misalignment.
- AudioWorklet capture now exposes an `onChunk` observer; `RecorderPanel`
  appends PCM (interleaved float32) or MediaRecorder chunks to the Host draft
  about once per second, shows the last autosave time and retries queued
  chunks when a checkpoint upload fails. Recording refuses to start without a
  durable checkpoint target.
- Recovery banner on reopening the Record panel: fetch the draft, rebuild PCM
  (or decode encoded fallback), encode WAV, import it into the asset library
  and create a new voice axis, then clear the draft; upload failure keeps the
  draft and re-offers recovery. Also auto-stops and saves when the mic device
  disconnects or MediaRecorder errors. Final captured PCM has a fallback
  assembly from observed chunks if the worklet stop reply is lost.
- Pure `shared/recording-recovery.js` helpers (interleave/assemble/deinterleave
  float32 draft), new unit and Host integration tests.

### Fixed (recorder host preflight / state)

- Clicking "Start recording" against an older Host plugin produced a raw
  `接口不存在` error after asking for microphone access. RecorderPanel now
  preflights `GET /recording-draft` before any microphone request and keeps an
  explicit `checking | ready | missing | error` host state; the Record button
  stays disabled until the checkpoint service is ready, with a visible banner
  and a "Check again" action. 404/405 are classified as a client/Host version
  mismatch with restart/reload guidance. Host `/health` now advertises
  `apiRevision: 2` and `capabilities: ['library-v1', 'recording-draft-v1']`.
- Start failures clean up the acquired stream/AudioContext and reset busy
  state; no orphan draft or mic prompt occurs when the Host route is missing.

## [0.5.0] - 2026-12-19

### Added

- **Componentized workspace shell**: `WorkspaceTabs` is a generic keyboard-
  navigable tab strip driven by a workspace registry; `StudioPage` now mounts
  `TimelineEditor` (single-track), `MultiTrackWorkspace` and `LibraryWorkspace`
  as independent components instead of hard-coding two page branches.
- **Multi-track workspace MVP**: `MultiTrackWorkspace.jsx` composed of track
  headers, shared rulers/lanes/clips, collapsible inspector and transport.
  Tracks support inline rename, role colour, M/S, gain, remove; clips support
  horizontal drag with 0.05 s snapping, select, inspector edits (start,
  duration, source in, gain, target track), split at playhead and delete.
  Inspector also edits track role/pan/include-in-export; layout stacks on
  narrow screens and the inspector can be collapsed.
- **Per-axis ImportSheet**: reusable `ImportSheet.jsx` with multi-file picker
  and drag/drop, upload + analysis via the asset library, role inference,
  destination (new axis per file / existing track), start (playhead / project
  0), stereo/multichannel split into mono axes named L/R (or 1/2…), per-file
  status, remove, Escape/overlay close and confirm plan callback.
- **Pure multi-track model** (`src/shared/project-model.js`): schema v2
  Project/Track/Clip factories, immutable add/remove/update/move track,
  clip add/update/remove/split, project duration, effective audible tracks
  (mute wins over solo; reference `exportEnabled=false` excluded on export)
  and single-track migration helper.
- **Pure mixdown** (`src/shared/mixdown.js`): shared sample-rate stereo mix
  with track/clip gain, mute/solo, reference export exclusion, pan (constant
  power mono / stereo balance), per-channel clip selection, fades, offsets,
  range extraction and explicit missing-asset / sample-rate errors.
- **Multi-track preview/export**: bounce via `mixProjectToPcm` + existing
  `StudioEngine` live playback with play/pause/stop and playhead display;
  export/download uses the master effect chain, `alignExportLoudness` and
  24-bit WAV.
- **Reusable `WaveThumb`** extracted from the library workspace and shared by
  library cards and multi-track clips; new `mt-*` responsive styles using
  theme tokens only; 96+ new translation keys in zh/en.
- **Tests**: new unit suites `project-model.test.mjs`, `mixdown.test.mjs`;
  new integration suite `multitrack-ui.test.mjs` (translation parity, generic
  WorkspaceTabs, component wiring, ImportSheet options, styles/bundle);
  total 121 tests. Multi-track page additionally verified in headless Edge
  against the real Host API (2-file import with stereo split → 3 axes,
  mute, select/seek/split/delete, inspector collapse, play/pause, download
  WAV header check).

### Changed

- Package/release version 0.5.0; footer and docs updated.
- `WorkspaceTabs` is now the only workspace tab markup (the previous inline
  two-tab markup in `index.jsx` was removed).
- README/ARCHITECTURE/TESTING/changelog describe the MVP boundary.

### Known limitations

- Per-track independent effect chains are not wired yet; preview and export
  share the master ASMR chain.
- Recording overdub, Project v2 draft auto-save/restore, vertical clip drag,
  OS-file drop directly onto the multi-track timeline, media drawer, batch
  library operations and asset usage-count wiring remain next stages.
- Multi-track timeline uses a DOM/CSS composition with native horizontal
  scroll (not the Canvas engine), so very large clip counts/long zooms need
  the planned virtualization pass.

## [0.4.0] - 2026-12-18

### Added

- **Local asset library (Stage A of the multi-track roadmap)**: a new
  `剪辑｜素材库` workspace switch with a complete library surface:
  sidebar scopes (all / favorites / last 7 days / trash), role and tag
  filters, search, sorting, card and list views, waveform-first cards,
  inspector with audition, technical metrics and editable metadata.
- **Library Host store** (`src/host/library.js`): immutable originals under
  `outputDir/library/blobs/<sha256>.<ext>`, atomically rewritten `index.json`,
  sha256 dedupe with duplicate reuse, unique display names, soft delete →
  trash → restore → permanent delete, empty-trash skipping referenced assets,
  tag counts, stats, and an optional `usageProvider` reference guard.
- **Library HTTP API**: `GET /library`, `POST /library/import`,
  `GET /library/trash`, `DELETE /library/trash`, `GET /library/tags`,
  `GET /library/stats`, `GET/PATCH/DELETE /library/assets/:id`,
  `POST /library/assets/:id/restore`, and `GET /library/assets/:id/audio`
  with ETag + byte-range responses (200/206/416).
- **Library client**: `src/client/library-client.js` uploads raw bytes,
  decodes in the browser, computes duration / sample rate / channels /
  bit depth (WAV header) / peak dBFS / BS.1770 LUFS / 256-bucket thumbnail
  peaks and PATCHes the analysis back; cursor-walked listing; audition via
  the shared AudioContext; error objects preserve HTTP status, code and usage.
- **Library workspace UI** (`src/client/LibraryWorkspace.jsx`): drag-and-drop
  or picker batch import with per-file stages and partial-failure reporting,
  duplicate notice, automatic role inference with manual override, inline
  name/role/tags/notes editing, favorite toggles, inline audition with
  progress, inline confirmation for permanent deletion, loading/empty/error
  states, and accessibility attributes (tabs, aria-pressed, live regions,
  focus-visible).
- **Add to timeline (single-track bridge)**: load/replace current audio or
  append the selected asset to the end; both go through the existing undo
  stack and draft auto-save; project name follows the loaded asset.
- **Shared pure helpers**: `concatPcm` (`pcm.js`), `readWavInfo` (`wav.js`),
  `summarizePeaks` (`peaks.js`), and `src/shared/library-model.js`
  (extension inference, filename/display-name sanitizers, tag sanitization,
  patch validation, filtering/sorting/pagination, stats, tag counts, role
  keyword inference).
- **Tests**: 26 new tests (105 total) covering library metadata/patch
  validation, filtering/pagination/stats, PCM concatenation, WAV header
  parsing, thumbnail peak summaries, Host store dedupe/trash/usage guards/
  corruption/range routes, and library UI wiring/dictionary parity/bundle.
  The full StudioPage was additionally exercised in headless Edge against
  the real Host API (batch import, dedupe, analysis, edit, audition, filter,
  list/grid, trash/restore/permanent delete, load/replace/append + undo,
  draft autosave).

### Changed

- `StudioPage` now exposes a tabbed workspace; `LibraryWorkspace` mounts in
  the library tab and `index.jsx` owns the load/append/replace transaction.
- `createStudioApi` accepts `libraryDir` (default `<outputDir>/library`) and
  an optional `usageProvider`, and reports `libraryDir` from `/health`.
- `src/client/index.jsx` and the new library UI remain on DSH theme tokens;
  the bundle is regenerated and the package version is 0.4.0.

### Known limitations

- Multi-track project model, per-axis import sheet, MixEngine, media drawer,
  batch multi-select and drag-to-timeline remain the next stage (0.5.0).
- The current single-track project does not yet write a v2 project draft, so
  the Host usage guard is implemented and tested but asset cards show
  usage 0 until the multi-track project store is wired.
- Library thumbnails use the imported summary peaks; audition decodes the
  whole asset in the browser (acceptable for minutes-long takes; long-audio
  chunking/worker analysis remains on the roadmap).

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
