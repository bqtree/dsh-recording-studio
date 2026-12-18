import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { DICTS, LOCALE_IDS, resolveLocale } from '../../src/client/i18n.js';
import { errorMessage } from '../../src/client/error-text.js';
import { PRESET_ORDER } from '../../src/shared/effects.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));

test('package manifest declares a bundle, client and display resources', async () => {
  assert.equal(pkg.name, '@local/dsh-recording-studio');
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml');
  assert.equal(pkg.dsh.client.platform, 'web');
  assert.equal(pkg.exports['./client'], './lib/client.js');
  assert.match(pkg.engines.dsh, /0\.3\.0-rc\.3/);
  const patch = await readFile(path.join(root, 'cordis.patch.yml'), 'utf8');
  assert.match(patch, /id: recording-studio/);
  assert.match(patch, /name: '@local\/dsh-recording-studio'/);
  for (const file of ['index.js', 'lib/client.js', 'icon.svg', ...LOCALE_IDS.map((id) => `locale/${id}.json`)]) {
    const info = await stat(path.join(root, file));
    assert.ok(info.size > 0, `${file} is empty`);
  }
});

test('manifest is release-ready: metadata, scripts and runtime files are all present', async () => {
  assert.equal(pkg.private, true);
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.license, 'MIT');
  assert.equal(pkg.author, 'bqtree');
  assert.match(pkg.repository.url, /bqtree\/dsh-recording-studio/);
  assert.equal(pkg.homepage, 'https://github.com/bqtree/dsh-recording-studio#readme');
  for (const script of ['build', 'test', 'test:coverage', 'check', 'prepack']) {
    assert.equal(typeof pkg.scripts[script], 'string', `missing script ${script}`);
  }
  for (const entry of pkg.files) {
    const info = await stat(path.join(root, entry));
    assert.ok(info.size >= 0, `files entry missing: ${entry}`);
  }
  assert.ok(pkg.files.includes('src/host'), 'Host runtime source must be packed');
  for (const target of [pkg.exports['.'], pkg.exports['./client'], pkg.exports['./icon']]) {
    assert.ok((await stat(path.join(root, target))).size > 0, `export target missing: ${target}`);
  }
  const lock = JSON.parse(await readFile(path.join(root, 'package-lock.json'), 'utf8'));
  assert.equal(lock.name, pkg.name);
  assert.equal(lock.version, pkg.version);
  for (const file of ['README.md', 'CHANGELOG.md', 'CONTRIBUTING.md', 'docs/ARCHITECTURE.md', 'docs/TESTING.md', 'docs/ASMR-RECIPES.md', 'docs/EDITOR-REDESIGN.md', 'docs/MULTI-TRACK-LIBRARY.md', '.github/workflows/ci.yml']) {
    assert.ok((await stat(path.join(root, file))).size > 0, `engineering file missing: ${file}`);
  }
});

test('locale metadata is modest, localized and falls back to the README; the icon is self-contained SVG', async () => {
  for (const id of LOCALE_IDS) {
    const meta = JSON.parse(await readFile(path.join(root, 'locale', `${id}.json`), 'utf8')).meta;
    assert.ok(meta.title && meta.description);
    assert.equal(meta.detail, undefined, 'stale text detail page should yield to the README');
    assert.ok(meta.description.length < 220, 'plugin row description should stay concise');
  }
  const icon = await readFile(path.join(root, 'icon.svg'), 'utf8');
  assert.match(icon, /^<svg[^>]*viewBox="0 0 36 36"/);
  assert.match(icon, /<linearGradient/);
  assert.ok(!/<script|<style|<image|<foreignObject|<text/i.test(icon));
  assert.ok((await stat(path.join(root, 'icon.svg'))).size < 256 * 1024);
});

test('client bundle is syntax-valid and registers the expected lazy factory id', async () => {
  const code = await readFile(path.join(root, 'lib/client.js'), 'utf8');
  const script = new vm.Script(code);
  assert.ok(script);
  let registered = null;
  const context = vm.createContext({
    window: { __ModuleLoader__: { load(definition) { registered = definition; } } },
    console,
    setTimeout, clearTimeout, requestAnimationFrame() {}, cancelAnimationFrame() {},
  });
  new vm.Script(code).runInContext(context, { timeout: 2000 });
  assert.ok(registered);
  assert.equal(registered.id, pkg.name);
  assert.equal(typeof registered.factory, 'function');
  const react = {
    createElement() { return null; },
    Fragment: 'Fragment',
    useState(initial) { return [typeof initial === 'function' ? initial() : initial, () => {}]; },
    useEffect() {},
    useRef(initial) { return { current: initial }; },
    useCallback(fn) { return fn; },
    useMemo(fn) { return fn(); },
  };
  const require = (id) => {
    if (id === 'react') return react;
    return {};
  };
  const exported = registered.factory(require);
  assert.equal(typeof exported.apply, 'function');
  assert.equal(JSON.stringify(exported.inject), JSON.stringify(['slots']));
});

test('client entry registers the sidebar icon and main panel with the expected ids', async () => {
  const code = await readFile(path.join(root, 'lib/client.js'), 'utf8');
  let registered = null;
  const context = vm.createContext({
    window: { __ModuleLoader__: { load(definition) { registered = definition; } } },
    console, setTimeout, clearTimeout, requestAnimationFrame() {}, cancelAnimationFrame() {},
  });
  new vm.Script(code).runInContext(context, { timeout: 2000 });
  const react = {
    createElement() { return null; }, Fragment: 'Fragment',
    useState(initial) { return [typeof initial === 'function' ? initial() : initial, () => {}]; },
    useEffect() {}, useRef(initial) { return { current: initial }; },
    useCallback(fn) { return fn; }, useMemo(fn) { return fn(); },
  };
  const exported = registered.factory((id) => (id === 'react' ? react : {}));
  const slots = [];
  const injections = [];
  const effects = [];
  const registeredLocales = [];
  let currentLocale = 'zh';
  let localeCatalog = LOCALE_IDS.map((id) => ({ id, fallback: 'en' }));
  let subscribed = false;
  const locale = {
    getLocale: () => ({ active: currentLocale, locales: localeCatalog }),
    register: (ns, id) => { registeredLocales.push([ns, id]); return () => {}; },
    subscribe: () => { subscribed = true; return () => {}; },
  };
  const ctx = {
    get: (name) => (name === 'locale' ? locale : undefined),
    locale,
    effect(fn) { const dispose = fn(); effects.push(dispose); return dispose; },
    on: () => () => {},
    slots: {
      inject(key, callback) { injections.push(key); callback(); return () => {}; },
      register(options, component) { slots.push({ options, component }); return () => {}; },
    },
  };
  exported.apply(ctx);
  assert.deepEqual(registeredLocales, LOCALE_IDS.map((id) => ['recording-studio', id]));
  assert.equal(subscribed, true);
  assert.deepEqual(injections, ['sidebar.panellist', 'main']);
  assert.equal(slots.length, 2);
  const nav = slots.find((entry) => entry.options.name === 'sidebar.panellist');
  assert.equal(nav.options.id, 'recording-studio');
  assert.equal(nav.options.order, 35);
  assert.equal(nav.options.label(), '录音室');
  const main = slots.find((entry) => entry.options.name === 'main');
  assert.equal(main.options.key, 'recording-studio');
  assert.equal(typeof main.component, 'function');
  for (const id of LOCALE_IDS) {
    currentLocale = id;
    assert.equal(nav.options.label(), DICTS[id].nav);
  }
  currentLocale = 'pt-BR';
  assert.equal(nav.options.label(), DICTS.pt.nav);
  currentLocale = 'ko';
  localeCatalog = [...localeCatalog, { id: 'ko', fallback: 'ja' }];
  assert.equal(nav.options.label(), DICTS.ja.nav);
  assert.equal(effects.length, 2);
  for (const dispose of effects) { if (typeof dispose === 'function') dispose(); }
});

test('all supported dictionaries have identical keys, placeholders and preset labels', () => {
  assert.deepEqual(LOCALE_IDS, ['zh', 'en', 'ja', 'es', 'fr', 'de', 'ru', 'pt']);
  const zhKeys = Object.keys(DICTS.zh).sort();
  const placeholder = (text) => (String(text).match(/\{\w+\}/g) || []).sort();
  for (const lang of LOCALE_IDS) {
    assert.deepEqual(Object.keys(DICTS[lang]).sort(), zhKeys, `${lang} keys differ from zh`);
    for (const key of zhKeys) {
      assert.ok(String(DICTS[lang][key]).trim().length > 0, `empty ${lang}.${key}`);
      assert.deepEqual(placeholder(DICTS[lang][key]), placeholder(DICTS.zh[key]), `placeholder mismatch: ${lang}.${key}`);
    }
    for (const id of PRESET_ORDER) {
      assert.ok(DICTS[lang][`preset.${id}`], `missing ${lang} preset label ${id}`);
    }
    assert.match(DICTS[lang]['footer'], /v0\.7\.0/);
  }
});

test('locale resolution covers DSH region tags, language packs and English fallback', () => {
  for (const id of LOCALE_IDS) assert.equal(resolveLocale(id), id);
  assert.equal(resolveLocale('ja-JP'), 'ja');
  assert.equal(resolveLocale('pt_BR'), 'pt');
  assert.equal(resolveLocale('de-DE'), 'de');
  assert.equal(resolveLocale('fr-CA'), 'fr');
  assert.equal(resolveLocale('es-419'), 'es');
  assert.equal(resolveLocale('ru-RU'), 'ru');
  assert.equal(resolveLocale('zh-CN'), 'zh');
  assert.equal(resolveLocale('ko', [{ id: 'ko', fallback: 'en' }]), 'en');
  assert.equal(resolveLocale('ko', [{ id: 'ko', fallback: 'ja' }]), 'ja');
  assert.equal(resolveLocale('xx-YY'), 'en');
});

test('client stylesheet uses only known DSH theme tokens and no literal hex colors', async () => {
  const css = await readFile(path.join(root, 'src/client/style.css'), 'utf8');
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(css), 'literal hex color found in stylesheet');
  assert.match(css, /var\(--dsw-alias-bg-base\)/);
  assert.match(css, /var\(--dsw-alias-brand-primary\)/);
  assert.match(css, /var\(--dsw-alias-bg-overlay\)/);
  assert.match(css, /color-scheme: inherit/);
  const known = new Set([
    '--dsw-alias-bg-base', '--dsw-alias-bg-layer-1', '--dsw-alias-bg-layer-2',
    '--dsw-alias-bg-overlay', '--dsw-alias-border-l1', '--dsw-alias-border-l2',
    '--dsw-alias-brand-primary', '--dsw-alias-label-primary', '--dsw-alias-label-secondary',
    '--dsw-alias-state-error-primary', '--dsw-alias-state-idle-primary',
    '--dsw-alias-state-success-primary', '--dsw-alias-state-warn-primary',
    '--dsw-specific-sidebar-fill',
  ]);
  for (const match of css.matchAll(/var\((--dsw-[a-z0-9-]+)\)/g)) {
    assert.ok(known.has(match[1]), `unknown DSH theme token: ${match[1]}`);
  }
  for (const file of ['index.jsx', 'TimelineEditor.jsx', 'engine.js', 'format.js', 'i18n.js', 'history.js', 'error-text.js']) {
    const source = await readFile(path.join(root, 'src/client', file), 'utf8');
    assert.ok(!/@deepseek-ai\/dsh-client-ui-/.test(source), `${file} imports a Harness Client UI package`);
  }
});

test('the bundle patch stays machine-independent for sharing', async () => {
  const patch = await readFile(path.join(root, 'cordis.patch.yml'), 'utf8');
  assert.ok(!/outputDir|libraryDir|[A-Za-z]:\\/.test(patch), 'personal paths belong in a profile override');
  assert.match(patch, /id: recording-studio/);
  assert.match(patch, /name: '@local\/dsh-recording-studio'/);
});

test('unified workbench strings and known error codes follow the DSH locale', async () => {
  for (const file of ['index.jsx', 'MultiTrackWorkspace.jsx', 'MediaPanel.jsx', 'ImportSheet.jsx', 'TuningPanel.jsx', 'RecorderPanel.jsx']) {
    const lines = (await readFile(path.join(root, 'src/client', file), 'utf8')).split(/\r?\n/);
    lines.forEach((line, index) => {
      if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;
      assert.ok(!/[\u4e00-\u9fff]/.test(line), `hardcoded CJK copy in ${file}:${index + 1}`);
    });
  }
  const en = (key) => DICTS.en[key] || key;
  const zh = (key) => DICTS.zh[key] || key;
  assert.equal(errorMessage({ code: 'ASSET_TOO_LARGE', message: 'x' }, en), DICTS.en['error.assetTooLarge']);
  assert.equal(errorMessage({ code: 'OFFLINE_AUDIO_UNSUPPORTED', message: 'x' }, zh), DICTS.zh['error.offlineUnsupported']);
  assert.equal(errorMessage({ code: 'NO_ACTIVE_RECORDING_DRAFT', message: 'x' }, en), DICTS.en['error.noActiveRecordingDraft']);
  assert.equal(errorMessage({ code: 'MISSING_ASSET_PCM', message: 'x' }, en), DICTS.en['error.missingAssetPcm']);
  assert.equal(errorMessage({ code: 'SAMPLE_RATE_MISMATCH', message: 'x' }, en), DICTS.en['error.sampleRateMismatch']);
  assert.equal(errorMessage({ message: 'raw detail' }, en), 'raw detail');
  for (const key of ['multitrack.projectName', 'multitrack.mixName', 'multitrack.assetFallback', 'multitrack.recoveredName', 'recordingName']) {
    assert.ok(DICTS.zh[key] && DICTS.en[key], `missing localized fallback ${key}`);
  }
});
