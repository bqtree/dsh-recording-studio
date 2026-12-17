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
| Effect presets | `tests/unit/effects.test.mjs` | preset completeness, bounds, ASMR recipe values, immutable defaults, fresh copies |
| Audio engine | `tests/unit/engine.test.mjs` | node graph wiring, parameter mapping, reverb impulse regeneration, tail formula, offline render latency/tail slicing, raw-copy export, StudioEngine play/time/pause/effect-toggle/destroy with mock AudioContext |
| PCM worklet | `tests/unit/worklet.test.mjs` | blob worklet source evaluated in a VM, 2-channel chunk accumulation, stop flush, sample-exact reassembly |
| Formatting/history | `tests/unit/format.test.mjs`, `tests/unit/history.test.mjs` | time/byte/date formatting, locale project names, undo-stack step/byte caps |
| Host store & routes | `tests/integration/host-api.test.mjs` | safe names, unique saves, atomic temp cleanup, recent listing, read-back, draft save/read/overwrite/clear, corrupt metadata, traversal rejection, HTTP JSON errors |
| Packaging & DSH entry | `tests/integration/repo.test.mjs` | manifest metadata/scripts/exports/files, lockfile sync, docs presence, bundle syntax, lazy factory id, slot registration (sidebar id/order/label + main key), zh/en dictionary key & placeholder parity, theme-token-only CSS, no Harness Client UI imports |

## Manual verification checklist

The following depend on the real DSH Desktop / Electron Web Audio stack and are
verified in the app:

1. Plugin row enabled (`application: applied`), sidebar shows "录音室".
2. Import a WAV and confirm waveform, duration, peak, recent list.
3. Drag-select and Shift+Arrow keyboard-select; trim/delete/silence/fade/undo.
4. Play/pause; adjust EQ/presets while playing; confirm audio preview.
5. LUFS normalize; export 24-bit WAV; verify file exists with 24-bit header and
   decoded loudness near target.
6. Leave/reopen the panel to confirm the draft banner; restore; export clears
   the draft and the next open shows no draft.
7. Microphone recording: first-use permission, capture-path hint (PCM vs
   fallback), 30-minute limit, recording → waveform.
8. Light/dark themes and narrow layout.

## Known manual/device boundaries

- CI has no microphone, speakers, or Electron; real capture and audible playback
  are checked manually in DSH Desktop.
- `AudioWorkletNode` capture is validated by evaluating the processor source and
  by unit-testing the main-thread plumbing contract; the browser-hosted worklet
  path is exercised when a recording is made with mic permission granted.
- 30-minute recordings are memory-heavy (float32 PCM + effect tails + draft);
  stress-test long takes on the target machine before relying on them.
