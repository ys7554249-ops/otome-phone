const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const source = html.slice(html.indexOf('function normalizeTtsText('), html.indexOf('// Keep words,')) + html.slice(html.indexOf('async function genTTS('), html.indexOf('// 生图', html.indexOf('async function genTTS(')));
const character = html.slice(html.indexOf("  bindTtsPreviewButton(body.querySelector('#_cvoicetest')"), html.indexOf("  body.querySelector('#_pickwb').onclick"));
const groupStart = html.indexOf('      bindTtsPreviewButton(btn,async()=>{');
const group = html.slice(groupStart, html.indexOf('\n    })', groupStart));
const settingsStart = html.indexOf("    bindTtsPreviewButton(mb.querySelector('#_tatest')");
const settings = html.slice(settingsStart, html.indexOf('\n  })\n}', settingsStart));

function harness() {
  const requests = [], urls = new Map(), revoked = [], notices = [];
  const config = { key: 'mock-only', provider: 'openai', voice: 'nova' };
  let respond = async () => ({ ok: true, headers: { get: () => 'audio/mpeg' }, blob: async () => new Blob(['audio']) });
  let count = 0;
  const nodes = new Map();
  const node = id => {
    if (!nodes.has(id)) nodes.set(id, {
      value: '', textContent: '试听', style: {}, dataset: { cid: 'character' }, src: '',
      setAttribute(k, v) { this[k] = v; }, removeAttribute(k) { delete this[k]; },
      pause() {}, async play() {},
    });
    return nodes.get(id);
  };
  const root = { isConnected: true, querySelector: node };
  const context = {
    ttsApi: config, window: {}, Blob, URL: {
      createObjectURL(blob) { const url = `blob:mock-${++count}`; urls.set(url, blob); return url; },
      revokeObjectURL(url) { revoked.push(url); urls.delete(url); },
    },
    fetch: async (url, options) => { requests.push({ url, ...options, body: JSON.parse(options.body) }); return respond(); },
    _ttsErrMsg(message) { context.window._lastTTSErr = message; return null; },
    showToast: message => notices.push(message), alert: message => notices.push(message),
    playTtsUrl: url => context.URL.revokeObjectURL(url),
    body: root, mb: root, mb2: root, btn: node('group'), provEl: { value: 'openai' },
    c: { quote: '长'.repeat(1500) },
  };
  vm.createContext(context);
  vm.runInContext(source + '\nglobalThis.api={genTTS,genTtsPreview,bindTtsPreviewButton,cache:_ttsPreviewCache,pending:_ttsPreviewPending,text:TTS_PREVIEW_TEXT}', context);
  return { context, api: context.api, requests, urls, revoked, notices, node, root, config, respond(fn) { respond = fn; } };
}

test('all three real entry handlers use a fixed short sentence and suppress synchronous repeat clicks', async () => {
  for (const [code, button] of [[character, '#_cvoicetest'], [group, 'group'], [settings, '#_tatest']]) {
    const h = harness();
    h.node('#_cvoice').value = 'nova';
    h.node('#_takey').value = 'mock-only';
    let release;
    h.respond(() => new Promise(resolve => { release = () => resolve({ ok: true, headers: { get: () => 'audio/mpeg' }, blob: async () => new Blob(['audio']) }); }));
    vm.runInContext(code, h.context);
    const btn = h.node(button);
    const first = btn.onclick();
    await btn.onclick();
    assert.equal(h.requests.length, 1);
    assert.equal(btn.textContent, '生成中...');
    assert.equal(h.requests[0].body.input, h.api.text);
    assert.ok(h.api.text.length < 20);
    release();
    await first;
    assert.equal(btn.textContent, '试听');
    assert.equal(btn['aria-busy'], undefined);
    await btn.onclick();
    assert.equal(h.requests.length, 1);
  }
});

test('concurrent callers merge requests, get fresh URLs and reuse Blobs after URL revocation', async () => {
  const h = harness();
  const [a, b] = await Promise.all([h.api.genTtsPreview(), h.api.genTtsPreview({ voice: 'nova', voiceId: 'nova' })]);
  assert.equal(h.requests.length, 1);
  assert.notEqual(a, b);
  assert.equal(h.urls.get(a), h.urls.get(b));
  h.context.URL.revokeObjectURL(a);
  const c = await h.api.genTtsPreview();
  assert.notEqual(b, c);
  assert.equal(h.requests.length, 1);
  assert.equal(h.api.pending.size, 0);
});

test('every synthesis configuration field isolates MiniMax preview cache', async () => {
  const h = harness();
  h.respond(async () => ({ ok: true, json: async () => ({ data: { audio: 'abcd' } }), headers: { get: () => 'audio/mpeg' }, blob: async () => new Blob(['audio']) }));
  const base = { key: 'mock-only', provider: 'minimax', baseUrl: 'https://mock.invalid', model: 'speech-02-hd', voice: 'a', speed: 1, temperature: 1, groupId: 'g', emotion: '' };
  await h.api.genTtsPreview({}, base);
  for (const [field, value] of Object.entries({ provider: 'openai', baseUrl: 'https://other.invalid', key: 'mock-other', model: 'other', voice: 'b', voiceId: 'c', speed: 1.2, groupId: 'other', emotion: 'happy' })) {
    const before = h.requests.length;
    await h.api.genTtsPreview({}, { ...base, [field]: value });
    assert.equal(h.requests.length, before + 1, field);
  }
  assert.equal(h.api.cache.size, 8);
  const before = h.requests.length;
  await h.api.genTtsPreview({}, base);
  assert.equal(h.requests.length, before + 1, 'oldest entry is evicted');
  assert.equal(h.requests[0].body.text, h.api.text);
});

test('failures release locks, are not cached or retried automatically, and permit manual retry', async () => {
  for (const [code, button] of [[character, '#_cvoicetest'], [group, 'group'], [settings, '#_tatest']]) {
    const h = harness();
    h.node('#_cvoice').value = 'nova';
    h.node('#_takey').value = 'mock-only';
    h.respond(async () => { throw new Error('mock network failure'); });
    vm.runInContext(code, h.context);
    await h.node(button).onclick();
    assert.equal(h.requests.length, 1);
    assert.equal(h.api.cache.size, 0);
    assert.equal(h.api.pending.size, 0);
    assert.equal(h.node(button).textContent, '试听');
    h.respond(async () => ({ ok: true, headers: { get: () => 'audio/mpeg' }, blob: async () => new Blob(['audio']) }));
    await h.node(button).onclick();
    assert.equal(h.requests.length, 2);
    assert.equal(h.api.cache.size, 1);
  }
});

test('settings snapshot leaves global config untouched during concurrent chat and releases replaced URLs', async () => {
  const h = harness();
  h.node('#_takey').value = 'mock-editor';
  h.node('#_tavoice').value = 'echo';
  vm.runInContext(settings, h.context);
  const pending = h.node('#_tatest').onclick();
  assert.equal(h.context.ttsApi, h.config);
  await h.api.genTTS('聊天原文');
  await pending;
  assert.equal(h.requests[0].headers.Authorization, 'Bearer mock-editor');
  assert.equal(h.requests[1].headers.Authorization, 'Bearer mock-only');
  assert.equal(h.requests[1].body.input, '聊天原文');
  assert.equal(h.requests[1].body.voice, 'nova');
  const previous = h.node('#_tatestaudio').src;
  await h.node('#_tatest').onclick();
  assert.ok(h.revoked.includes(previous));
  assert.notEqual(h.node('#_tatestaudio').src, previous);
  assert.equal(h.context.ttsApi, h.config);
  assert.equal(h.config.voice, 'nova');
  assert.equal(h.requests.length, 2);
  await h.api.genTTS('聊天原文');
  assert.equal(h.requests.length, 3, 'chat synthesis remains uncached');
});

test('oversized audio is playable but not retained and unexpected callback errors release busy state', async () => {
  const h = harness();
  h.respond(async () => ({ ok: true, headers: { get: () => 'audio/mpeg' }, blob: async () => new Blob([new Uint8Array(2 * 1024 * 1024 + 1)]) }));
  assert.ok(await h.api.genTtsPreview());
  assert.equal(h.api.cache.size, 0);
  const btn = h.node('throwing');
  let calls = 0;
  h.api.bindTtsPreviewButton(btn, async () => { calls++; throw new Error('mock'); });
  await btn.onclick();
  await btn.onclick();
  assert.equal(calls, 2);
  assert.equal(btn.textContent, '试听');
});

test('HTTP errors, non-audio responses and empty audio remain uncached', async () => {
  for (const response of [
    { ok: false, status: 429, text: async () => 'mock quota error' },
    { ok: true, headers: { get: () => 'application/json' }, text: async () => '{}' },
    { ok: true, headers: { get: () => 'audio/mpeg' }, blob: async () => new Blob([]) },
  ]) {
    const h = harness();
    h.respond(async () => response);
    assert.equal(await h.api.genTtsPreview(), null);
    assert.equal(h.requests.length, 1);
    assert.equal(h.api.cache.size, 0);
    assert.equal(h.api.pending.size, 0);
    assert.equal(await h.api.genTtsPreview(), null);
    assert.equal(h.requests.length, 2);
  }
});

test('editing global config during a preview is preserved and gets a separate cache entry', async () => {
  const h = harness();
  const first = h.api.genTtsPreview();
  h.config.voice = 'echo';
  await first;
  await h.api.genTtsPreview();
  assert.equal(h.requests[0].body.voice, 'nova');
  assert.equal(h.requests[1].body.voice, 'echo');
  assert.equal(h.context.ttsApi, h.config);
  assert.equal(h.config.voice, 'echo');
});
