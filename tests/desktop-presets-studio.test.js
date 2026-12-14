const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');
let JSDOM;
try { ({ JSDOM } = require('jsdom')); } catch {
  ({ JSDOM } = require(path.join(execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim(), 'jsdom')));
}

const W = require('../desktop-widgets');
const source = fs.readFileSync(path.join(__dirname, '..', 'desktop-studio.js'), 'utf8');
const originalDocument = global.document, originalWindow = global.window;
test.after(() => {
  global.document = originalDocument;
  global.window = originalWindow;
});

// Build the minimal home DOM shape that openDesktopStudio queries during paint().
function fakeHome(document) {
  const home = document.createElement('div');
  const slider = document.createElement('div'); slider.id = '_homeslider';
  for (let i = 0; i < 3; i++) {
    const screen = document.createElement('div');
    const scroll = document.createElement('div'); scroll.className = 'dw-page-scroll';
    const canvas = document.createElement('div'); canvas.className = 'dw-canvas';
    screen.append(scroll, canvas); slider.appendChild(screen);
  }
  home.appendChild(slider);
  return home;
}

function harness() {
  const dom = new JSDOM('<!doctype html><html><body><div id="app"></div></body></html>', { url: 'https://studio.invalid/' });
  const { window } = dom, { document } = window;
  // desktop-widgets.js renders cards against the ambient document; point it at this jsdom.
  global.document = document;
  global.window = window;

  const storeData = { desktopWidgets: [], desktopLayout: null };
  const writes = new Map();
  let applied = 0;
  const store = {
    cache: {},
    get: (k, d) => storeData[k] !== undefined ? storeData[k] : d,
    set: (k, v) => { storeData[k] = v; },
    _realKey: (k) => k,
  };
  const dataDB = {
    _db: {
      transaction() {
        const tx = { objectStore: () => ({ put: (row) => writes.set(row.key, row.value) }) };
        queueMicrotask(() => tx.oncomplete?.());
        return tx;
      },
    },
  };
  const ctx = {
    app: document.querySelector('#app'),
    store, dataDB,
    home: () => fakeHome(document),
    getRoles: () => [],
    loadImage: async () => '',
    uid: () => 'x' + Math.random().toString(36).slice(2, 8),
    imgDB: { save: async () => {} },
    onApplied: () => { applied++; },
  };
  const context = {
    ...ctx, window, document, DesktopWidgets: W, DesktopCSS: { compile: (css) => css },
    queueMicrotask, setTimeout, clearTimeout, confirm: () => true,
  };
  vm.createContext(context);
  vm.runInContext(source, context);
  return { window, document, ctx, store, writes, applied: () => applied, open: () => context.openDesktopStudio(ctx) };
}

test('studio renders one chip per preset and labels it by name', () => {
  const h = harness();
  h.open();
  const chips = h.document.querySelectorAll('.dw-presets .dw-preset');
  assert.equal(chips.length, W.presets.length);
  assert.deepEqual([...chips].map(c => c.dataset.presetId), W.presets.map(p => p.id));
  assert.deepEqual([...chips].map(c => c.textContent), W.presets.map(p => p.name));
});

test('clicking a preset rewrites the draft layout and applying saves it', async () => {
  const h = harness();
  h.open();
  const chip = h.document.querySelector('.dw-presets .dw-preset[data-preset-id="clock"]');
  chip.click();
  assert.match(h.document.querySelector('.dw-status').textContent, /时钟优先/);

  h.document.querySelector('[data-action="apply"]').click();
  // apply() awaits image conversion and IndexedDB writes; let microtasks drain.
  await new Promise(r => setTimeout(r, 20));
  assert.equal(h.applied(), 1, 'onApplied fires after save');
  const savedLayout = h.writes.get('desktopLayout');
  assert.ok(savedLayout, 'layout written to storage');
  const expected = W.applyPreset(W.layout(null, []), 'clock');
  assert.deepEqual(savedLayout.nodes.clock, expected.nodes.clock);
  assert.deepEqual(savedLayout.nodes.character, expected.nodes.character);
});

test('default preset chip restores the original three-page layout', async () => {
  const h = harness();
  // Pretend the user moved the clock far away before opening the studio.
  h.ctx.store.get = (k, d) => k === 'desktopLayout'
    ? W.layout({ nodes: { clock: { x: 10, y: 900, w: 100, h: 100, z: 5, page: 2 } } })
    : d;
  h.open();
  h.document.querySelector('.dw-presets .dw-preset[data-preset-id="default"]').click();
  h.document.querySelector('[data-action="apply"]').click();
  await new Promise(r => setTimeout(r, 20));
  const saved = h.writes.get('desktopLayout');
  assert.deepEqual(saved, W.layout(null, []));
});
