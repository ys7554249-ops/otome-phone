const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const { execFileSync } = require('node:child_process');
// Install once with npm install -g jsdom@26, or provide a local jsdom.
let JSDOM;
try { ({ JSDOM } = require('jsdom')); } catch {
  ({ JSDOM } = require(path.join(execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim(), 'jsdom')));
}
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const start = html.indexOf('  const _cssTa =');
const preview = html.slice(start, html.indexOf("  body.querySelector('#_savecss').onclick", start));
const home = html.slice(html.indexOf('pages.home='), html.indexOf('  // ===== 滑动手势 =====')) + '\n}';

function harness() {
  const dom = new JSDOM('<!doctype html><html><head><style>.card{border-radius:14px}</style><style id="_customCSS">.old{color:red}</style><style id="_userForceCSS">.force{color:blue}</style></head><body><div id="app"><div id="editor"><textarea id="_customcss"></textarea><button id="_previewcss"></button><button id="_savecss"></button></div></div></body></html>', { url: 'https://preview.invalid/' });
  const { document } = dom.window;
  let saved = 0, writes = 0, applied = 0, battery = 0;
  const data = new Map();
  const app = document.querySelector('#app'), body = document.querySelector('#editor');
  body.querySelector('#_savecss').onclick = () => { saved++; data.set('customCSS', body.querySelector('#_customcss').value); };
  const context = {
    DesktopWidgets: require('../desktop-widgets'),
    document, window: dom.window, MutationObserver: dom.window.MutationObserver, app, body,
    pages: {}, applyBeauty() { applied++; }, updateActiveChar() { writes++; },
    isN: () => false, getMyChars: () => [], activeCharId: '', bgNow: () => '#fef8f4',
    ce(tag, cls) { const el = document.createElement(tag); if (cls) el.className = cls; return el; },
    lockPhotos: [], getApi: () => ({}), now: () => new Date('2026-12-05T12:00:00'),
    fdate: () => '12/05', ftime: () => '12:00', pad: n => String(n).padStart(2, '0'),
    getMsgs: () => [], navigator: { getBattery() { battery++; } },
    musicList: [], musicState: {}, store: { get: (key, fallback) => data.has(key) ? data.get(key) : fallback, set(key, value) { writes++; data.set(key, value); } },
    I: new Proxy({}, { get: () => () => '<svg></svg>' }), avatarEl: () => '<div class="avatar">A</div>',
    escHtml: value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
    getNotificationCount: () => 0, greet: () => 'Hello', _usageIcon: () => '<svg></svg>',
    roomBtn(icon, label) { const node = document.createElement('div'); node.innerHTML = icon + '<span>' + label + '</span>'; return node; },
    getBubbleStyle: () => ({ style: 'background:pink;border-radius:18px', color: '#333' }),
    showModal(title, build) { const mask = document.createElement('div'); mask.className = 'modal-mask'; const mb = document.createElement('div'); mask.append(mb); app.append(mask); build(mb, () => mask.remove()); },
  };
  vm.createContext(context);
  vm.runInContext(home + '\n' + preview, context);
  return { dom, document, app, body, context, node: id => document.getElementById(id), counts: () => ({ saved, writes, applied, battery }), open() { this.node('_previewcss').click(); }, frame() { return new JSDOM(this.node('_cssPvFrame').srcdoc); } };
}

test('home preview reuses real three-screen DOM without application side effects', () => {
  const h = harness(); h.open();
  const doc = h.frame().window.document;
  assert.ok(doc.querySelector('body > #app > .page > #_homeslider'));
  for (const id of ['_widget_char', '_app_beauty', '_homeav', '_polScroll', '_s3body', '_s3grid']) assert.ok(doc.getElementById(id), id);
  assert.equal(doc.querySelector('#_homeslider').children.length, 3);
  assert.deepEqual(h.counts(), { saved: 0, writes: 0, applied: 0, battery: 0 });
  assert.equal(doc.querySelector('[onclick]'), null);
  h.dom.window.close();
});

test('all scenes switch with current draft, shared base styles and scroll containers', () => {
  const h = harness(); h.open();
  const editor = h.node('_cssPvEditor'); editor.value = 'body #app .card{color:purple}'; editor.oninput();
  for (const scene of ['desktop', 'calendar', 'chat', 'components', 'home']) {
    h.node('_cssPvScene').onchange({ target: { value: scene } });
    const doc = h.frame().window.document;
    assert.equal(doc.querySelector('#_pvUserCss').textContent, editor.value);
    assert.equal(doc.querySelector('#_customCSS'), null);
    assert.ok(doc.head.textContent.includes('.card{border-radius:14px}'));
    assert.equal(doc.head.lastElementChild.id, '_userForceCSS');
    if (scene === 'chat') assert.equal(doc.querySelectorAll('#_msglist ._msgrow ._bubble').length, 4);
    else if (scene === 'components') assert.ok(doc.querySelector('.list-item') && doc.querySelector('select.inp'));
    else {
      const slider = doc.querySelector('#_homeslider');
      assert.equal(slider.style.transform, `translateX(-${['home', 'desktop', 'calendar'].indexOf(scene) * 100 / 3}%)`);
      assert.equal(slider.firstElementChild.style.overflowY, 'auto');
      assert.equal(slider.firstElementChild.lastElementChild.style.minHeight, '620px');
    }
  }
  assert.equal(h.node('_customcss').value, editor.value);
  h.node('_customcss').value = '';
  h.node('_customcss').dispatchEvent(new h.dom.window.Event('input'));
  assert.equal(editor.value, '');
  assert.equal(h.frame().window.document.querySelector('#_pvUserCss').textContent, '');
  assert.deepEqual(h.counts(), { saved: 0, writes: 0, applied: 0, battery: 0 });
  h.dom.window.close();
});

test('preview has empty sandbox and script-disabled CSP', () => {
  const h = harness(); h.open();
  assert.equal(h.node('_cssPvFrame').getAttribute('sandbox'), '');
  assert.equal(h.node('_cssPvFrame').getAttribute('referrerpolicy'), 'no-referrer');
  const doc = h.frame().window.document;
  assert.match(doc.querySelector('meta[http-equiv]').content, /script-src 'none'/);
  assert.equal(doc.querySelector('script'), null);
  h.dom.window.close();
});

test('close, overlay removal and navigation clean listeners and allow reopening', async () => {
  for (const mode of ['button', 'overlay', 'navigation']) {
    const h = harness(); h.open();
    const frame = h.node('_cssPvFrame'), before = frame.srcdoc;
    if (mode === 'button') h.node('_cssPvCloseBtn').click();
    else if (mode === 'overlay') h.document.querySelector('.modal-mask').remove();
    else h.body.remove();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.document.querySelector('.modal-mask'), null);
    assert.equal(h.body.querySelector('#_previewcss').textContent, '预览效果');
    const textarea = h.body.querySelector('#_customcss'); textarea.value = '.new{}'; textarea.dispatchEvent(new h.dom.window.Event('input'));
    assert.equal(frame.srcdoc, before);
    if (mode !== 'navigation') { h.open(); assert.match(h.node('_cssPvFrame').srcdoc, /\.new\{\}/); }
    assert.equal(h.counts().saved, 0);
    h.dom.window.close();
  }
});

test('explicit apply saves exactly once after closing', () => {
  const h = harness(); h.open();
  h.node('_cssPvEditor').value = '.card{color:green}'; h.node('_cssPvEditor').oninput();
  h.node('_cssPvApply').click();
  assert.equal(h.counts().saved, 1);
  assert.equal(h.node('_customcss').value, '.card{color:green}');
  assert.equal(h.document.querySelector('.modal-mask'), null);
  h.open();
  assert.match(h.node('_cssPvStatus').textContent, /当前 CSS 已保存/);
  assert.equal(h.node('_cssPvEditorLabel').textContent, '编辑 CSS（已保存）');
  h.node('_cssPvEditor').value = '.card{color:red}'; h.node('_cssPvEditor').oninput();
  assert.match(h.node('_cssPvStatus').textContent, /有未保存的修改/);
  h.node('_cssPvScene').onchange({ target: { value: 'chat' } });
  assert.match(h.node('_cssPvEditorLabel').textContent, /有未保存的修改/);
  h.node('_cssPvEditor').value = '.card{color:green}'; h.node('_cssPvEditor').oninput();
  assert.equal(h.node('_cssPvEditorLabel').textContent, '编辑 CSS（已保存）');
  h.dom.window.close();
});
