# Testing

## Commands

```powershell
npm test                 # node --test "tests/**/*.test.mjs"
npm run test:coverage    # same with --experimental-test-coverage
npm run check            # build client bundle, then run tests
```

The suite uses only the Node built-in test runner and mock Web Audio objects;
CI runs `npm ci`, `npm run build`, a `git diff --exit-code -- lib/client.js`
check, and the tests on Node 22 and 24.

## Automated coverage map

| Area | Test file | What is exercised |
|---|---|---|
| PCM editing | `tests/unit/pcm.test.mjs` | validation, sample/time conversion, slice/delete/silence, overlapping fades, gain, peak normalize, RMS, WAV16/24 encode & decode header/precision, AudioBuffer round-trip |
| Loudness | `tests/unit/loudness.test.mjs` | BS.1770 reference tone at 48 kHz/44.1 kHz, short clips, target normalization, silence, export alignment + peak ceiling |
| Loudness axis | `tests/unit/loudness-envelope.test.mjs` | momentary K-weighted envelope: 400 ms/100 ms point timing, 48 kHz/44.1 kHz stereo/mono, short clips/silence, level step response, agreement with integrated LUFS on steady tones |
| Timeline viewport | `tests/unit/timeline.test.mjs` | fit/zoom limits and clamping, cursor-anchored zoom invariance, pan/center/follow page logic, zoom-to-range bounds, adaptive keyboard steps, 1/2/5×10ⁿ tick spacing and labels, scrollbar metrics/thumb drag mapping, layout, dBFS/LUFS mapping, keyboard selection/nudge state |
| Peak pyramid | `tests/unit/peaks.test.mjs` | pyramid grouping/extrema, validation/empty inputs, raw-scan close zoom sample accuracy, coarse-level far zoom, stereo combining, out-of-range clamping, noisy brute-force superset check |
| PCM helpers & WAV header | `tests/unit/pcm.test.mjs` | existing PCM/WAV16/WAV24 coverage plus `concatPcm` append/channel mismatch/sample-rate guard and `readWavInfo` metadata for PCM16/24 |
| Library metadata | `tests/unit/library-model.test.mjs` | extension/MIME inference, filename/display-name sanitizers, tag dedupe/limits, asset defaults, patch whitelist/validation/analysis clamps, filter/sort/pagination/stats/tag counts, role inference |
| Effect presets | `tests/unit/effects.test.mjs` | preset completeness, bounds, ASMR recipe values, immutable defaults, fresh copies |
| Audio engine | `tests/unit/engine.test.mjs` | node graph wiring, parameter mapping, reverb impulse regeneration, tail formula, offline render latency/tail slicing, raw-copy export, StudioEngine play/time/pause/effect-toggle/destroy with mock AudioContext |
| PCM worklet | `tests/unit/worklet.test.mjs` | blob worklet source evaluated in a VM, 2-channel chunk accumulation, stop flush, sample-exact reassembly |
| Formatting/history | `tests/unit/format.test.mjs`, `tests/unit/history.test.mjs` | time/byte/date formatting, locale project names, undo-stack step/byte caps |
| Host store & routes | `tests/integration/host-api.test.mjs` | safe names, unique saves, atomic temp cleanup, recent listing, read-back, draft save/read/overwrite/clear, corrupt metadata, traversal rejection, HTTP JSON errors |
| Asset library Host | `tests/integration/library.test.mjs` | blob write/dedupe/name uniqueness/WAV validation/limits; patch validation; sorting/pagination/tags/stats; trash/restore/name collision/permanent delete/empty-trash; usage guard 409; corrupt index and missing blob errors; HTTP import/list/patch/audio full+Range+416/trash/restore/permanent/405 |
| Packaging & DSH entry | `tests/integration/repo.test.mjs` | manifest metadata/scripts/exports/files, lockfile sync, docs presence, bundle syntax, lazy factory id, slot registration (sidebar id/order/label + main key), eight-language key/placeholder parity, locale resolution, theme-token-only CSS, no Harness Client UI imports |
| Timeline UI wiring | `tests/integration/timeline-ui.test.mjs` | every TimelineEditor dictionary key exists in all eight languages; entry uses TimelineEditor + apiRef and no WaveSurfer/loadBlob; canvas refs + pointer/keyboard handlers; viewport kept in refs; batched redraw; ResizeObserver/DPR/non-passive wheel; token-only canvas colours; new workspace classes; built bundle contents and dependency removal |
| Library UI wiring | `tests/integration/library-ui.test.mjs` | all `library.*`/`workspace.*` keys exist in all eight languages (including dynamic role/sort/stage/scope keys); StudioPage mounts LibraryWorkspace behind tabs and wires add-to-timeline; import/edit/audition/trash/drag action presence; file-list copy-before-clear; tag queue; client helper error fields; library/workspace CSS classes + responsive/reduced-motion; bundle markers and version footer |

## Manual verification checklist

The following depend on the real DSH Desktop / Electron Web Audio stack and are
verified in the app:

1. Plugin row enabled (`application: applied`), sidebar shows "录音室".
2. Import a WAV and confirm waveform, ruler, overview, duration, peak, recent list.
3. Zoom: buttons/slider, Ctrl/⌘+wheel around the cursor, fit-all, zoom-to-selection; Shift+wheel/middle-drag/scrollbar/overview pan; confirm cursor-anchored time doesn't jump.
4. Drag-select and drag handles; Shift+Arrow extend, Alt+Arrow 1 ms nudge; trim/delete/silence/fade/undo.
5. Enable loudness axis: lane grows, LUFS curve + target line align with the same time positions; toggle off/on.
6. Play/pause and follow page-flip; pan manually during playback to see "Back to playhead"; adjust EQ/presets while playing; confirm audio preview.
7. LUFS normalize; export 24-bit WAV; verify file exists with 24-bit header and
   decoded loudness near target.
8. Leave/reopen the panel to confirm the draft banner; restore; export clears
   the draft and the next open shows no draft.
9. Microphone recording: first-use permission, capture-path hint (PCM vs
   fallback), 30-minute limit, recording → waveform.
10. Light/dark themes and narrow layout.
11. Library: switch to 素材库 → empty state; import multiple files plus a duplicate and an unsupported file → cards appear, duplicate reused, failure reported; check role inference and metrics.
12. Library editing: rename/role/tags/notes/favorite persist after switching tabs or reloading; audition plays and stops.
13. Library filters: search, role, tag, sort, card/list; trash a used/unused asset, restore from trash, permanently delete with inline confirm; blob count drops.
14. Add to timeline: load a library asset, append it to the current take, undo; replace current take; verify draft auto-save and exported WAV still work.

## Known manual/device boundaries

- CI has no microphone, speakers, or Electron; real capture and audible playback
  are checked manually in DSH Desktop.
- `AudioWorkletNode` capture is validated by evaluating the processor source and
  by unit-testing the main-thread plumbing contract; the browser-hosted worklet
  path is exercised when a recording is made with mic permission granted.
- 30-minute recordings are memory-heavy (float32 PCM + effect tails + draft);
  stress-test long takes on the target machine before relying on them.
- The Canvas timeline/loudness/peak math is covered by Node tests and the
  component wiring by integration tests; pointer/wheel/playback/follow gestures
  were additionally exercised in a real headless Edge browser harness during
  0.3.0 development. Real DSH desktop input remains the final manual check.
- Main-thread peak/loudness computation is O(total samples) and currently runs
  on load/edit; measure with 10–30 minute takes before relying on M4 budgets.
- v0.4.0 library UI was additionally exercised in a real headless Edge page
  against the real Host API (import batch with duplicate + invalid file,
  analysis, metadata edits, audition, filters, list/grid, trash/restore/
  permanent delete, load/replace/append + undo, draft autosave). Library usage
  count/guard is implemented and tested at the Host layer; the single-track
  UI does not yet provide a usageProvider, and the unified workbench does not
  wire project usage into it either, so usage counts remain 0.
- The unified v0.6 workbench was checked in the running DSH desktop app for
  plugin metadata/icon, README fallback details, light zh UI, record-tab Host
  preflight, local output directory override and responsive source rules.
  Real microphone capture, dark theme rendering and visual passes for the
  six new languages remain manual checks in DSH Desktop.
