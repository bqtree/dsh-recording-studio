import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { DICTS } from '../../src/client/i18n.js';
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
  for (const file of ['index.js', 'lib/client.js', 'locale/zh.json', 'locale/en.json', 'icon.svg', 'docs/DETAIL.md']) {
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

test('locale metadata names existing detail documents and the icon is self-contained SVG', async () => {
  for (const id of ['zh', 'en']) {
    const meta = JSON.parse(await readFile(path.join(root, 'locale', `${id}.json`), 'utf8')).meta;
    assert.ok(meta.title && meta.description && meta.detail);
    await stat(path.join(root, meta.detail));
  }
  const icon = await readFile(path.join(root, 'icon.svg'), 'utf8');
  assert.match(icon, /^<svg[^>]*viewBox="0 0 36 36"/);
  assert.ok(!/<script|<style|<image|<foreignObject/i.test(icon));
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
  const locale = {
    getLocale: () => ({ id: 'zh-CN', active: 'zh-CN' }),
    register: () => () => {},
    subscribe: () => () => {},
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
  assert.deepEqual(injections, ['sidebar.panellist', 'main']);
  assert.equal(slots.length, 2);
  const nav = slots.find((entry) => entry.options.name === 'sidebar.panellist');
  assert.equal(nav.options.id, 'recording-studio');
  assert.equal(nav.options.order, 35);
  assert.equal(nav.options.label(), '录音室');
  const main = slots.find((entry) => entry.options.name === 'main');
  assert.equal(main.options.key, 'recording-studio');
  assert.equal(typeof main.component, 'function');
  assert.equal(effects.length, 2);
  for (const dispose of effects) { if (typeof dispose === 'function') dispose(); }
});

test('zh and en dictionaries have identical keys, placeholders and preset labels', () => {
  const zhKeys = Object.keys(DICTS.zh).sort();
  const enKeys = Object.keys(DICTS.en).sort();
  assert.deepEqual(zhKeys, enKeys);
  const placeholder = (text) => (String(text).match(/\{\w+\}/g) || []).sort();
  for (const key of zhKeys) {
    assert.ok(String(DICTS.zh[key]).trim().length > 0, `empty zh.${key}`);
    assert.ok(String(DICTS.en[key]).trim().length > 0, `empty en.${key}`);
    assert.deepEqual(placeholder(DICTS.zh[key]), placeholder(DICTS.en[key]), `placeholder mismatch: ${key}`);
  }
  for (const id of PRESET_ORDER) {
    assert.ok(DICTS.zh[`preset.${id}`], `missing zh preset label ${id}`);
    assert.ok(DICTS.en[`preset.${id}`], `missing en preset label ${id}`);
  }
  assert.match(DICTS.zh['footer'], /v0\.4\.0/);
  assert.match(DICTS.en['footer'], /v0\.4\.0/);
});

test('client stylesheet uses DSH theme tokens and no literal hex colors', async () => {
  const css = await readFile(path.join(root, 'src/client/style.css'), 'utf8');
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(css), 'literal hex color found in stylesheet');
  assert.match(css, /var\(--dsw-alias-bg-base\)/);
  assert.match(css, /var\(--dsw-alias-brand-primary\)/);
  for (const file of ['index.jsx', 'TimelineEditor.jsx', 'engine.js', 'format.js', 'i18n.js', 'history.js']) {
    const source = await readFile(path.join(root, 'src/client', file), 'utf8');
    assert.ok(!/@deepseek-ai\/dsh-client-ui-/.test(source), `${file} imports a Harness Client UI package`);
  }
});
