# Architecture

`@local/dsh-recording-studio` is a local-first DeepSeek Harness bundle with a
small Host half and a browser Client half. The active v0.6 workbench is a
single studio screen: local media library on the left, a clip-based
multitrack timeline in the centre, and Properties/Record tabs on the right.
The old single-track editor and full library workspace are kept in the source
for now but are not mounted by the unified page.

## Repository layout

```
index.js                     Host plugin entry (webServer route registration)
src/host/api.js              Host store: WAV save/list/read + draft routes
src/host/library.js          Immutable asset library: blobs, index, dedupe,
                             trash/restore, usage guard, stats/tags
src/shared/pcm.js            PCM types, slicing, range edits, fades, gain, peaks
                             (plus concatPcm for appending assets)
src/shared/wav.js            PCM16 / PCM24 RIFF/WAVE encoder + PCM16 decoder
src/shared/loudness.js       BS.1770 K-weighting, integrated LUFS, alignment,
                             streaming momentary-loudness envelope (LUFS lane)
src/shared/effects.js        Effect parameter schema, presets, bounds
src/shared/limits.js         Shared caps (record/import/save/history)
src/shared/timeline.js       Pure viewport math, ruler ticks, keyboard gesture
                             state, timeline layout, dB/LUFS mapping, scrollbar
src/shared/peaks.js          Multi-resolution min/max peak pyramid + viewport
                             column queries (raw scan when zoomed past buckets)
src/shared/library-model.js  Asset metadata/patch validation, sanitizers,
                             filtering/sorting/pagination, stats, role inference
src/client/index.jsx         DSH Client entry, exported StudioPage, UI state
src/client/TimelineEditor.jsx Canvas timeline editor: base layer (ruler,
                             wave + loudness lanes), overlay (selection, handles,
                             hover, playhead), overview and scrollbar; owns the
                             imperative viewport and time cursor
src/client/LibraryWorkspace.jsx  Asset-library workspace: import, cards/list,
                             filters, audition, inspector edits, trash, add-to-timeline
src/client/library-client.js Browser API client: upload, decode/analyze,
                             PATCH, preview/audition, trash/restore calls
src/client/engine.js         Effect graph, OfflineAudioContext render,
                             StudioEngine live playback, PCM capture worklet
src/client/format.js         Pure display/format helpers
src/client/history.js        Byte-bounded undo/redo stack helpers
src/client/i18n.js           dictionary aggregator + locale resolver
src/client/locales/*.js      zh/en/ja/es/fr/de/ru/pt UI dictionaries
src/client/error-text.js     Error-code -> dictionary key mapping
src/client/style.css         Theme-token-only stylesheet
locale/{zh,en}.json          Plugin metadata for DSH Plugin Manager
docs/                        ASMR recipes, architecture, testing and design notes
scripts/build-client.mjs     esbuild client bundler + module-loader wrapper
lib/client.js                Committed generated Client bundle
tests/unit/                  Pure logic, worklet, presets, mocked audio engine
tests/integration/           Host API routes/drafts, asset library routes,
                             manifest, bundle, library UI wiring, i18n
.github/workflows/ci.yml     Build + deterministic-bundle check + tests
```

## DSH integration

- `cordis.patch.yml` inserts row `recording-studio` named
  `@local/dsh-recording-studio` without a machine-specific config. Host
  `index.js` defaults `outputDir` to `$DSH_HOME/recording-studio`
  (`~/.dsh/recording-studio` when `DSH_HOME` is unset); a profile-level
  override can point at another folder.
- Host `index.js` injects `webServer` and registers an authenticated prefix
  route `/recording-studio` with `src/host/api.js`.
- Client `apply()` registers `sidebar.panellist` (id `recording-studio`, order
  35, localized label) and the matching `main` keyed slot. Selecting the
  sidebar entry renders `StudioPage`. Its visible branch is solely
  `MultiTrackWorkspace` (MediaPanel + timeline + MultiTrack inspector/Record
  + TuningPanel); old workspace tabs are no longer mounted.
- The client module is generated as:
  `window.__ModuleLoader__.load({ id, factory(require) { ... } })`. `react` is
  resolved from the Harness browser module table. The timeline is rendered by
  the bundled `TimelineEditor` with native Canvas 2D; WaveSurfer is no longer a
  dependency.
- Visible strings go through lazily-bound `ctx.locale` dictionaries (all eight
  DSH common languages); colours come from `--dsw-alias-*` tokens read at
  runtime for canvas use.

## Unified workbench (v0.6.0)

- **State**: `MultiTrackWorkspace` owns the project object in React memory,
  calls pure helpers from `src/shared/project-model.js`, and loads asset PCM
  lazily into a shared decode cache. Playback mixes with `mixProjectToPcm`
  then runs the master Web Audio chain; export mixes again, renders the same
  chain offline, aligns to the chosen LUFS target and encodes 24-bit WAV.
  Project arrangement is not persisted yet; only library assets and recording
  checkpoints survive a reload.
- **Media bay**: `MediaPanel.jsx` imports into the Host asset library, searches
  by name/role/tags/notes, toggles favourite, auditions with Web Audio and
  publishes drag data (`application/x-rs-asset`) for the timeline.
- **Timeline**: clips reference assets and carry start, source-in, duration,
  gain and channel. Tracks carry name, role, mute, solo, gain, pan and
  exportEnabled. Horizontal drag snaps to 0.05 s; other edits happen in the
  inspector. There is no multitrack undo stack or cross-track drag yet.
- **Record**: `RecorderPanel.jsx` preflights the checkpoint API, captures via
  AudioWorklet or MediaRecorder, appends checkpoints roughly once per second
  and offers recovery from `<outputDir>/.recording-draft/`.
- **Theme/locale**: CSS uses only DSH `--dsw-alias-*` tokens (including the
  overlay surface for the import sheet); the icon is a self-contained SVG;
  visible copy, project defaults and known client/Host error codes follow the
  DSH locale (all eight dictionaries; region tags, language-pack fallback
  chains, then English).

## Timeline editor (v0.3.0)

- **Viewport model** (`src/shared/timeline.js`): `{ viewStart, pxPerSec }`.
  Minimum zoom fits the whole take; maximum is 1000 px/s (about 1 ms/px for a
  48 kHz source; the remaining precision comes from the dB waveform plus
  keyboard/Alt micro-nudges). Fitting is `pxPerSec = width / duration`; cursor
  zoom keeps the time under the pointer fixed; `viewStart` is always clamped.
- **Rendering** (`src/client/TimelineEditor.jsx`): a base canvas draws the
  ruler/ticks, dBFS grid, waveform envelope and optional loudness lane; an
  overlay canvas draws selection fill/borders/handles, hover line/time bubble
  and playhead. A separate overview canvas shows the whole take with the
  viewport rectangle; a DOM scrollbar thumb mirrors the viewport. Canvas sizes
  follow `devicePixelRatio` and `ResizeObserver`.
- **Peak pyramid** (`src/shared/peaks.js`): `buildPeakPyramid(pcm)` stores
  min/max per channel starting at 256-sample buckets and grouping ×4 per level.
  `queryPeakColumns` picks the largest level that fits one screen column and
  falls back to scanning the raw PCM window for close zoom. Stereo channels are
  combined for display; sound data is not touched.
- **Loudness axis**: `measureMomentaryLoudness(pcm)` streams K-weighting per
  channel, accumulates 100 ms mean-square blocks and reports 400 ms windowed
  LUFS at each hop, displayed against -6..-60 LUFS grid and the export target
  line. It is computed lazily when the lane is enabled and repeated when PCM
  changes (main thread in v0.3.0; see the roadmap for Worker/chunk work).
- **State split**: React state holds PCM, selection, playback flags, zoom
  readout, follow flags and lane visibility. Viewport, current time, hover,
  drag state and caches live in refs; draws are invoked imperatively so
  playback ticks and pointer moves don't re-render the React tree. The parent
  calls `setTime(seconds)` during playback; the overlay draws the playhead.
- **Follow**: when playing and a time crosses 85% of the visible window (or
  leaves it), the viewport pages ahead/back to put it at ~12% lead. Manual
  wheel/pan/scrollbar/overview drags suspend following while playback keeps
  running; the toolbar shows "Back to playhead" to resume.
- **Editing integration**: pointer mapping uses the same viewport math as the
  renderer. Selection stays in seconds and is cleared by parent `applyPcm`;
  trim/delete/undo call the existing PCM helpers and `setTime(0)`. New
  project/recording/import bumps `projectEpoch` to reset fit; edits clamp the
  viewport while keeping zoom. Keyboard gestures are pure
  `nudgeTimeState()` in `timeline.js`.

## Asset library (v0.4.0 storage; full workspace retained, not mounted)

- **Storage** (`src/host/library.js`): `libraryDir` defaults to
  `<outputDir>/library`. Originals live at `blobs/<sha256>.<ext>` and are
  immutable; `index.json` is rewritten atomically (temp file + rename) and all
  mutations are serialized through one promise queue. The blob is written
  before the index; duplicate hashes reuse the existing asset/blob. The
  library directory is not scanned by the recent-recordings list (which only
  reads `.wav` files directly in `outputDir`).
- **Metadata**: `createAssetRecord` stores id/hash/originalName/name/ext/mime/
  size/source/duration/sampleRate/channels/bitDepth/format/role/tags/
  favorite/color/notes/analysis/createdAt/updatedAt/deletedAt. `applyAssetPatch`
  rejects unknown fields and invalid values, sanitizes tags/notes/analysis
  arrays and keeps `updatedAt` current. Thumbnail peaks are stored as `0..1`
  numbers under `analysis.thumbPeaks` (max 512, library uses 256).
- **Import pipeline** (`library-client.js` + `LibraryWorkspace.jsx`): raw file
  bytes upload → Host dedupe → browser decodes with the shared AudioContext →
  WAV header metadata when applicable, peak dBFS, integrated LUFS and
  `summarizePeaks` → PATCH analysis. Files already analyzed (duplicates) skip
  decode. Role inference from the display name fills `role` only when empty;
  users can override it in the inspector. Imports are sequential per batch;
  failures are collected per file and shown in the notice while successful
  assets remain.
- **Trash & references**: soft delete only sets `deletedAt` (blob stays);
  restore clears it and de-duplicates the display name if needed; permanent
  deletion requires the asset to be in trash and removes the index entry, then
  unlinks the blob when no other asset references the same hash/ext. An
  optional `usageProvider` callback (Map or object assetId→count) feeds
  `usageCount`, filtering (`used=true`) and the 409 guard; the unified
  workbench does not wire project usage into it yet.
- **Audio route**: serves raw bytes with the stored MIME, ETag (`"<sha256>"`),
  `accept-ranges: bytes`; supports closed/open/suffix byte ranges and returns
  416 with `content-range: bytes */N` for invalid ranges. Deleted assets
  return 410.
- **Workspace UI**: `LibraryWorkspace` owns its asset/trash fetches, filters
  client-side with the same pure `filterAndSortAssets` used by the Host,
  draws waveform thumbnails as SVG from `analysis.thumbPeaks`, previews via
  the shared AudioContext (one preview at a time, stopped on unmount), and
  queues tag patches so rapid Enter presses cannot overwrite each other.
  The earlier `StudioPage` workspace tab bar and
  `addLibraryAssetToTimeline` transaction are kept in the legacy branch only;
  the unified page uses `MediaPanel` plus `MultiTrackWorkspace`.

## Host HTTP surface

All routes are same-origin JSON/raw-binary endpoints beneath
`/recording-studio/api` (auth required by the route registration):

| Method | Path | Purpose |
|---|---|---|
| GET | `/health` | Version, output/library directories, API revision and capabilities |
| GET | `/recordings` | Recent `.wav` exports (newest first, max 100) |
| POST | `/save?name=` | Raw WAV body -> atomic unique save |
| GET | `/file?name=` | Read back a saved WAV |
| POST | `/draft?name=&duration=` | Raw WAV body -> `.drafts/current.wav` + meta |
| GET | `/draft` | Draft metadata or `null` |
| GET | `/draft/file` | Draft WAV bytes |
| DELETE | `/draft` | Remove draft audio + metadata |
| GET | `/library` | List/search assets (`q`, `role`, `tag`, `favorite`, `used`, `deleted`, `sort`, `order`, `cursor`, `limit`) |
| POST | `/library/import?name=&mime=` | Raw bytes → validate/hash/dedupe → blob + index → `{ asset, duplicate }` |
| GET | `/library/assets/:id` | Metadata + `usageCount` |
| PATCH | `/library/assets/:id` | Whitelisted user/analysis patch (400 on unknown/invalid fields) |
| GET | `/library/assets/:id/audio` | Original bytes with ETag, `Accept-Ranges: bytes`, 206/416 handling |
| DELETE | `/library/assets/:id` | Soft delete (409 `ASSET_IN_USE` with usage when referenced); `?permanent=1` only from trash |
| POST | `/library/assets/:id/restore` | Restore from trash (rename if the display name was reused) |
| GET / DELETE | `/library/trash` | Deleted assets list / empty trash (referenced entries skipped) |
| GET | `/library/tags`, `/library/stats` | Tag counts and library totals |
| POST | `/recording-draft/start` | Create a recording checkpoint under `.recording-draft/` |
| POST | `/recording-draft/chunk` | Append a PCM/encoded chunk and update metadata |
| GET / DELETE | `/recording-draft` | Read metadata / discard the checkpoint |
| GET | `/recording-draft/file` | Read checkpoint bytes for recovery |

`safeName` strips path separators/illegal characters, enforces `.wav`, and
falls back to a timestamped name. Saves use a unique suffix ` (2)`, ` (3)`… and
write to a temporary file before rename. Drafts live under `.drafts/`, so the
recent list only shows real exports.

## Audio pipeline

1. **Capture/Import** — microphone `getUserMedia` requests raw stereo 48 kHz
   with browser DSP off. If `AudioWorklet` is available, `createPcmCapture`
   registers a blob module containing `PcmCaptureProcessor`; it collects
   fixed-size float32 chunks and flushes on `stop`. Otherwise MediaRecorder
   supplies an Opus/WebM blob decoded via `decodeAudioData`. Imported files
   decode the same way. Everything becomes `{ sampleRate, length, channels }`.
2. **Edit** — selections are time ranges; operations in `shared/pcm.js` return
   new PCM objects (copy-on-write), and undo/redo keeps previous PCM snapshots
   bounded by 300 MB / 30 steps. Replacing audio clears history.
3. **Effects** — `buildEffectGraph` wires native Web Audio nodes:
   `input → highpass → low shelf → peaking → high shelf → sibilance peaking
   → compressor → [dry + convolver→wet + delay→wet / feedback] → master
   → limiter → output`. Live preview updates node parameters in place; offline
   export recreates the same graph inside `OfflineAudioContext` and compensates
   the two 6 ms compressor look-aheads. Effect tails (reverb decay + delay
   feedback, capped at 6 s) are rendered and retained.
4. **Loudness/Export** — `measureLufs` applies BS.1770 K-weighting and gated
   400 ms blocks. The editor button can normalize raw PCM to -18/-16/-14 LUFS.
   Export optionally aligns the final rendered mix to the same target while
   capping peaks at -1 dBFS, then encodes PCM24 (default) or PCM16 WAV.
5. **Draft** — a 1.5 s debounced effect saves the raw edited PCM as a WAV draft
   when dirty; successful export deletes the draft. Drafts do not include effect
   parameters or undo history.

## Build and packaging

- `npm run build` runs `scripts/build-client.mjs` (esbuild → CJS → module-loader
  wrapper) and writes `lib/client.js`.
- `package.json#files` includes the Host runtime (`src/host`, `src/shared`),
  generated `lib`, patch, locales, docs and metadata. The Client source
  (`src/client`) and tests are development-only and not required at runtime.
- CI rebuilds the bundle, fails on an out-of-date committed `lib/client.js`,
  then runs the full test suite on Node 22 and 24.
