const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const java = fs.readFileSync(path.join(root, 'android/app/src/main/java/com/ys7554249/otomephone/MainActivity.java'), 'utf8');

function helpers() {
  const start = html.indexOf('// ===== 聊天字号百分比 =====');
  const end = html.indexOf('// ===== 自由气泡 CSS 系统 =====', start);
  assert.ok(start >= 0 && end > start, 'chat font helper section exists');
  const ctx = vm.createContext({});
  vm.runInContext(html.slice(start, end), ctx);
  return code => vm.runInContext(code, ctx);
}

test('percent helpers map legacy presets, clamp, snap and convert px', () => {
  const run = helpers();
  assert.equal(run('_normalizeChatFontSize("13")'), '100');
  assert.equal(run('_normalizeChatFontSize("12")'), '90');
  assert.equal(run('_normalizeChatFontSize("16")'), '130');
  assert.equal(run('_normalizeChatFontSize("70")'), '70');
  assert.equal(run('_normalizeChatFontSize("150")'), '150');
  assert.equal(run('_normalizeChatFontSize("20")'), '70');
  assert.equal(run('_normalizeChatFontSize("999")'), '150');
  assert.equal(run('_normalizeChatFontSize("82")'), '80');
  assert.equal(run('_normalizeChatFontSize("abc")'), '100');
  assert.equal(run('_normalizeChatFontSize(null)'), '100');
  assert.equal(run('_chatFontPx("100")'), 13);
  assert.equal(run('_chatFontPx("70")'), 9.1);
  assert.equal(run('_chatFontPx("130")'), 16.9);
  assert.equal(run('_chatFontPx("12")'), 11.7);
  assert.equal(run('_uiFontRootPx("100")'), 16);
  assert.equal(run('_uiFontRootPx("150")'), 24);
  assert.equal(run('_uiFontRootPx("70")'), 11.2);
});

test('validators accept percent grid and legacy presets while rejecting junk', () => {
  const run = helpers();
  for (const ok of ['70', '85', '100', '150', '13', '12', '16', 100]) {
    assert.equal(run(`_validChatFontSize(${JSON.stringify(ok)})`), true, String(ok));
  }
  for (const bad of ['', '100%', '65', '155', '102', '0', '-100', 'NaN', null, {}, '12.5']) {
    assert.equal(run(`_validChatFontSize(${JSON.stringify(bad)})`), false, String(bad));
  }
});

test('beauty page renders a percent slider with live preview and persists normalized values', () => {
  assert.match(html, /id="_chatFontPct" min="\$\{CHAT_FONT_MIN\}" max="\$\{CHAT_FONT_MAX\}" step="\$\{CHAT_FONT_STEP\}"/);
  assert.match(html, /id="_chatFontPctLabel"/);
  assert.match(html, /id="_chatFontPreview"[^>]*font-size:0\.8125rem/);
  assert.doesNotMatch(html, /_fsopt/, 'legacy preset buttons removed');
  const handler = html.slice(html.indexOf("const _chatFontRange=body.querySelector('#_chatFontPct')"), html.indexOf('// 字体库功能'));
  assert.match(handler, /store\.set\('chatFontSize',pct\)/);
  assert.match(handler, /applyBeauty\(\)/);
  assert.doesNotMatch(handler, /preview\.style\.fontSize/);
});

test('defaults, import validation and applyBeauty use percent values and migrate legacy storage', () => {
  assert.match(html, /chatFontSize:'100'/);
  const imp = html.slice(html.indexOf("if('chatFontSize' in s){"), html.indexOf(";[['wallpaper','桌面壁纸']"));
  assert.match(imp, /_validChatFontSize\(s\.chatFontSize\)/);
  assert.match(imp, /_normalizeChatFontSize\(s\.chatFontSize\)/);
  assert.match(imp, /skipped\.push\('界面字号'\)/);
  const apply = html.slice(html.indexOf('// 【聊天字号】按百分比换算'), html.indexOf('// 强制层放在独立 style 里'));
  assert.match(apply, /_normalizeChatFontSize\(_chatFontRaw===null\?'100':_chatFontRaw\)/);
  assert.match(apply, /String\(_chatFontRaw\)!==_chatPct\)store\.set\('chatFontSize',_chatPct\)/);
  assert.match(apply, /document\.documentElement\.style\.fontSize=_uiFontRootPx\(_chatPct\)\+'px'/);
  assert.match(apply, /const _chatFs=\(CHAT_FONT_BASE_PX\/16\)\+'rem'/);
  assert.match(apply, /font-size:\$\{_chatFs\}!important/);
  assert.match(apply, /const _chatLh=Number\(_chatPct\)>=120\?'1\.9':'1\.8'/);
});

test('global UI font scale drives root rem sizes across styles and external css', () => {
  assert.match(html, /html\{font-size:16px;-webkit-text-size-adjust:100%;text-size-adjust:100%\}/);
  assert.match(html, /document\.documentElement\.style\.fontSize=_uiFontRootPx\(_chatPct\)\+'px'/);
  assert.match(html, /\.card-t\{font-size:0\.6875rem/);
  assert.doesNotMatch(html.replace('html{font-size:16px;', 'html{'), /font-size\s*:\s*[0-9.]+px/);
  assert.doesNotMatch(html, /fontSize\s*[=:]\s*['"][0-9.]+px/);
  for (const css of ['builtin-ui.css', 'desktop-widgets.css', 'sticker-panel.css']) {
    const text = fs.readFileSync(path.join(root, css), 'utf8');
    assert.doesNotMatch(text, /font-size\s*:\s*[0-9.]+px/, css);
  }
});

test('android WebView pins text zoom so system font scale does not enlarge the app', () => {
  assert.match(java, /webView\.getSettings\(\)\.setTextZoom\(100\)/);
  assert.match(html, /-webkit-text-size-adjust:100%;text-size-adjust:100%/);
});

test('all inline scripts parse', () => {
  for (const match of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) new vm.Script(match[1]);
});
