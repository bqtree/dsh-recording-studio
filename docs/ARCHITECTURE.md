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
src/shared/loudness.js       BS.1770 K-weighting, integrated LUFS, alignment
src/shared/effects.js        Effect parameter schema, presets, bounds
src/shared/limits.js         Shared caps (record/import/save/history)
src/client/index.jsx         DSH Client entry, React StudioPage, UI state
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
  resolved from the Harness browser module table; WaveSurfer is bundled.
- Visible strings go through lazily-bound `ctx.locale` dictionaries (zh/en);
  colours come from `--dsw-alias-*` tokens read at runtime for canvas use.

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
