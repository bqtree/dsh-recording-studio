# Contributing

## Requirements

- Node.js `^22.19.0` or `>=24.0.0` (the CI matrix runs Node 22 and 24)
- npm (the lockfile is committed)
- Optional for local UI verification: DeepSeek Harness Desktop `0.3.0-rc.3`

## Local workflow

```powershell
npm ci
npm run build       # bundles src/client -> lib/client.js
npm test            # unit + integration tests (Node test runner)
npm run test:coverage
npm run check       # build + tests
```

`lib/client.js` is a generated, committed artifact because DSH loads
`./client` directly from the installed package. Always run `npm run build`
before committing source changes; CI rebuilds and fails if the committed bundle
differs.

To link the plugin into a local DSH desktop profile:

```powershell
dsh plugin --profile desktop add "F:\asmr\dsh-recording-studio"
```

or install the package directory from the DSH Plugins page. After a rebuild,
recompose/reload the `recording-studio` row; the Client bundle reaches open
pages through DSH client HMR.

## Project conventions

- **Client bundle format**: a single `window.__ModuleLoader__.load({ id, factory })`
  wrapper around esbuild's CJS output. `react` stays external and comes from the
  DSH browser module table; do not bundle a second React.
- **No Harness Client UI imports**: import only `react` (plus regular npm
  libraries bundled into the client). Do not require
  `@deepseek-ai/dsh-client-ui-*` packages from the plugin.
- **Theme**: use `--dsw-alias-*` tokens only in `src/client/style.css`; no
  literal hex colours. Canvas colours are read from computed theme tokens at
  runtime.
- **Locale**: add every user-facing string to both `DICTS.zh` and `DICTS.en`;
  tests enforce key and `{placeholder}` parity.
- **Pure logic first**: waveform/PCM editing, WAV encoding, loudness, history
  trimming, formatting and effect parameters live in dependency-free modules
  under `src/shared/` or `src/client/*.js` so they can be unit-tested in Node.
- **Audio invariants**: keep preview and offline export on the same
  `buildEffectGraph` node chain. Offline export compensates the two
  DynamicsCompressor look-aheads (`2 × ceil(0.006 × sampleRate)`); keep that
  logic covered by `tests/unit/engine.test.mjs`.
- **Host safety**: filenames are normalised with `safeName`; save/draft writes
  go through a temp file + rename; draft files stay under `.drafts/` and are
  excluded from the recent list.

## Commit and pull request checklist

1. `npm run check` passes locally.
2. New behaviour has tests; bug fixes include a regression test.
3. `CHANGELOG.md` has an entry under the next version for user-visible changes.
4. Update `README.md` / `docs/DETAIL.md` / `docs/ASMR-RECIPES.md` if user-facing
   behaviour, limits or presets changed.
5. Do not commit `node_modules/`, logs, personal recordings or API keys.

## Manual verification checklist

Automated tests cover pure logic, mocks and Host routes. Before a release,
check in the real DSH desktop app:

- plugins row enabled, sidebar "录音室" opens the panel;
- import a WAV, drag and keyboard selection, trim/delete/undo/redo;
- play/pause with live effect adjustment;
- LUFS normalize, 24-bit export, file appears under recent takes;
- draft banner appears after leaving/reopening the panel, restore and export
  clears it;
- microphone permission prompt, recording, and capture-path hint;
- light and dark themes at desktop and narrow widths.
