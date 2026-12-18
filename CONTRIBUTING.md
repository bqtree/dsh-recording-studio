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
dsh plugin --profile desktop add "<path-to-this-repo>"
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
- **Locale**: add every user-facing string to all eight modules in
  `src/client/locales/` (zh, en, ja, es, fr, de, ru, pt) and to any dynamic
  key lists used by the UI; tests enforce key and `{placeholder}` parity
  across all eight. New locale ids come from DSH's locale catalog; unknown
  ids follow the catalog fallback chain and finally English.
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
3. `CHANGELOG.md` has an entry under `[Unreleased]` for user-visible changes.
   Do not bump the package version for every change; bump it only when
   cutting a release, and then update `package.json`, `package-lock.json`,
   every locale `footer`, and the footer assertions in tests together.
4. Update `README.md` / `CHANGELOG.md` / `docs/ASMR-RECIPES.md` if user-facing
   behaviour, limits or presets changed.
5. Do not commit `node_modules/`, logs, personal recordings or API keys.

## Manual verification checklist

Automated tests cover pure logic, mocks and Host routes. Before a release,
check in the real DSH desktop app:

- plugins row enabled with the intended title, short description and icon in
  all eight plugin-metadata locales; sidebar "录音室" opens the unified panel;
- import audio into the left media bay, search/favourite/audition, drag a
  library item onto a lane and onto empty space;
- batch "Import to timeline" into a new or existing track, split channels,
  drag clips, edit start/duration/source-in/gain/track in Properties, split at
  the playhead and delete, use M/S, track gain/pan and export inclusion;
- play, adjust master tuning while playing, download a WAV and save a WAV to
  the configured folder; confirm the project arrangement is understood to be
  in-memory only;
- recording preflight, microphone permission, a short take with the checkpoint
  timestamp, discard/recover a checkpoint, and (when hardware allows) device
  unplug auto-stop;
- light and dark themes, language switching across the eight supported
  languages (at least one CJK, one Cyrillic and one Latin-script locale
  besides Chinese/English), narrow-width stacking, and no
  clipped controls in the import sheet.

## Sharing and publishing checklist

The repository currently uses the placeholder package name
`@local/dsh-recording-studio` and `"private": true` so it can be linked into a
local DSH profile. Before publishing to npm or sharing under your own scope:

1. Rename the package in `package.json`, `cordis.patch.yml`,
   `scripts/build-client.mjs`, `package-lock.json`, tests and docs; remove
   `"private": true`. The built client module id and the patch row's `name`
   must match the new package name.
2. Run `npm ci`, `npm run check`, then `npm pack --dry-run` and confirm the
   tarball contains `lib/client.js`, `src/host`, `src/shared`,
   `cordis.patch.yml`, `locale`, `icon.svg`, `README.md`, `CHANGELOG.md` and
   `LICENSE`. `src/client` is development-only because it is bundled into
   `lib/client.js`.
3. Keep `cordis.patch.yml` free of personal `outputDir`/`libraryDir` values.
   Users override those in their own DSH profile patch.
4. Test a clean install from the shared artifact in a fresh DSH profile, or at
   least from a copied directory outside the development checkout, before
   announcing the package.
