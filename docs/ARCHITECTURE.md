# Architecture

`@local/dsh-recording-studio` is a local-first DeepSeek Harness bundle with a
small Host half and a browser Client half. It records or imports one audio
stream, edits it destructively with undo/redo, runs it through a Web Audio
effect chain, and writes a WAV to a configured local directory. Multi-track
mixing is intentionally out of scope for the solo ASMR edition.

## Repository layout

```
index.js                     Host plugin entry (webServer route registration)
src/host/api.js              Host store: WAV save/list/read + draft routes
src/shared/pcm.js            PCM types, slicing, range edits, fades, gain, peaks
src/shared/wav.js            PCM16 / PCM24 RIFF/WAVE encoder + PCM16 decoder
src/shared/loudness.js       BS.1770 K-weighting, integrated LUFS, alignment,
                             streaming momentary-loudness envelope (LUFS lane)
src/shared/effects.js        Effect parameter schema, presets, bounds
src/shared/limits.js         Shared caps (record/import/save/history)
src/shared/timeline.js       Pure viewport math, ruler ticks, keyboard gesture
                             state, timeline layout, dB/LUFS mapping, scrollbar
src/shared/peaks.js          Multi-resolution min/max peak pyramid + viewport
                             column queries (raw scan when zoomed past buckets)
src/client/index.jsx         DSH Client entry, exported StudioPage, UI state
src/client/TimelineEditor.jsx Canvas timeline editor: base layer (ruler,
                             wave + loudness lanes), overlay (selection, handles,
                             hover, playhead), overview and scrollbar; owns the
                             imperative viewport and time cursor
src/client/engine.js         Effect graph, OfflineAudioContext render,
                             StudioEngine live playback, PCM capture worklet
src/client/format.js         Pure display/format helpers
src/client/history.js        Byte-bounded undo/redo stack helpers
src/client/i18n.js           zh/en UI dictionaries
src/client/style.css         Theme-token-only stylesheet
locale/{zh,en}.json          Plugin metadata for DSH Plugin Manager
docs/                        Detail page, ASMR recipes, architecture, testing
scripts/build-client.mjs     esbuild client bundler + module-loader wrapper
lib/client.js                Committed generated Client bundle
tests/unit/                  Pure logic, worklet, presets, mocked audio engine
tests/integration/           Host API routes/drafts, manifest, bundle, i18n
.github/workflows/ci.yml     Build + deterministic-bundle check + tests
```

## DSH integration

- `cordis.patch.yml` inserts row `recording-studio` named
  `@local/dsh-recording-studio`; `config.outputDir` defaults to
  `F:\asmr\recordings` in this workspace.
- Host `index.js` injects `webServer` and registers an authenticated prefix
  route `/recording-studio` with `src/host/api.js`.
- Client `apply()` registers `sidebar.panellist` (id `recording-studio`, order
  35, localized label) and the matching `main` keyed slot. Selecting the
  sidebar entry renders `StudioPage`.
- The client module is generated as:
  `window.__ModuleLoader__.load({ id, factory(require) { ... } })`. `react` is
  resolved from the Harness browser module table. The timeline is rendered by
  the bundled `TimelineEditor` with native Canvas 2D; WaveSurfer is no longer a
  dependency.
- Visible strings go through lazily-bound `ctx.locale` dictionaries (zh/en);
  colours come from `--dsw-alias-*` tokens read at runtime for canvas use.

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

## Host HTTP surface

All routes are same-origin JSON/raw-binary endpoints beneath
`/recording-studio/api` (auth required by the route registration):

| Method | Path | Purpose |
|---|---|---|
| GET | `/health` | Version, output directory, save cap |
| GET | `/recordings` | Recent `.wav` exports (newest first, max 100) |
| POST | `/save?name=` | Raw WAV body -> atomic unique save |
| GET | `/file?name=` | Read back a saved WAV |
| POST | `/draft?name=&duration=` | Raw WAV body -> `.drafts/current.wav` + meta |
| GET | `/draft` | Draft metadata or `null` |
| GET | `/draft/file` | Draft WAV bytes |
| DELETE | `/draft` | Remove draft audio + metadata |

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
