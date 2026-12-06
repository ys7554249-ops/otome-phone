const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const synthesis = html.slice(html.indexOf('function normalizeTtsText('), html.indexOf('// Keep words,')) + html.slice(html.indexOf('async function genTTS('), html.indexOf('// 生图', html.indexOf('async function genTTS(')));
const editor = html.slice(html.indexOf('function openTtsApiEditor(){'), html.indexOf('// ===== 直播立绘图床编辑器'));
const save = html.slice(html.indexOf('function saveTtsApi(){'), html.indexOf('let embApi='));
const models = ['speech-2.8-hd', 'speech-2.8-turbo', 'speech-2.6-hd', 'speech-2.6-turbo', 'speech-02-hd', 'speech-02-turbo', 'speech-01-hd', 'speech-01-turbo'];

function harness(config = {}) {
  const nodes = new Map(), shortcuts = [], requests = [], stored = new Map();
  const element = () => ({
    value: '', checked: false, style: {}, dataset: {}, src: '',
    parentNode: { appendChild() {} }, appendChild() {},
    setAttribute() {}, removeAttribute() {}, pause() {}, async play() {},
  });
  const root = {
    isConnected: true,
    set innerHTML(markup) {
      nodes.clear(); shortcuts.length = 0;
      for (const match of markup.matchAll(/<(input|select|div|span|audio)\b([^>]*\bid="([^"]+)"[^>]*)>/g)) {
        const node = element();
        node.value = match[2].match(/\bvalue="([^"]*)"/)?.[1] || '';
        node.checked = /\bchecked\b/.test(match[2]);
        if (match[1] === 'select') {
          const options = markup.slice(match.index + match[0].length).split('</select>')[0];
          node.value = options.match(/<option value="([^"]*)"\s+selected/)?.[1] || options.match(/<option value="([^"]*)"/)?.[1] || '';
        }
        nodes.set('#' + match[3], node);
      }
      for (const match of markup.matchAll(/class="_mmmodel" data-v="([^"]+)"/g)) {
        shortcuts.push({ ...element(), dataset: { v: match[1] } });
      }
    },
    querySelector: selector => nodes.get(selector),
    querySelectorAll: selector => selector === '._mmmodel' ? shortcuts : [],
  };
  const context = {
    ttsApi: { provider: 'minimax', model: 'speech-02-hd', key: 'mock-only', baseUrl: 'https://mock.invalid', ...config },
    window: {}, Blob, URL: { createObjectURL: () => 'blob:mock', revokeObjectURL() {} },
    store: { set: (key, value) => stored.set(key, { ...value }), get: (key, fallback) => fallback },
    stopChatAutoAudio() {}, isN: () => false, escHtml: value => value,
    ce: element, showModal: (title, callback) => callback(root, () => {}), render() {},
    showToast: message => assert.fail(message), alert: message => assert.fail(message),
    _ttsErrMsg: message => assert.fail(message),
    fetch: async (url, options) => {
      requests.push({ url, body: JSON.parse(options.body) });
      return { ok: true, json: async () => ({ data: { audio: 'abcd' } }) };
    },
  };
  vm.createContext(context);
  vm.runInContext(synthesis + save + editor + '\nopenTtsApiEditor()', context);
  return { context, root, shortcuts, requests, stored, node: selector => nodes.get(selector) };
}

test('MiniMax shortcuts match official IDs with 2.8 first', () => {
  const h = harness();
  assert.deepEqual(h.shortcuts.map(node => node.dataset.v), models);
  assert.equal(h.requests.length, 0);
});

test('each shortcut passes through real preview, save and production synthesis', async () => {
  const h = harness({ autoVoice: true, autoPlay: false, liveAutoVoice: true });
  for (const shortcut of h.shortcuts) {
    const previous = h.context.ttsApi;
    shortcut.onclick();
    assert.equal(h.node('#_tmmodel').value, shortcut.dataset.v);
    await h.node('#_tatest').onclick();
    assert.equal(h.context.ttsApi, previous, 'preview must not change saved preferences');
    assert.equal(h.requests.at(-1).body.model, shortcut.dataset.v);
    assert.equal(h.requests.at(-1).body.text, '你好，很高兴见到你。');
    h.node('#_tasave').onclick();
    assert.equal(h.stored.get('ttsApi').model, shortcut.dataset.v);
    assert.equal(h.context.ttsApi.autoVoice, true);
    assert.equal(h.context.ttsApi.autoPlay, false);
    assert.equal(h.context.ttsApi.liveAutoVoice, true);
    await vm.runInContext("genTTS('production text')", h.context);
    assert.equal(h.requests.at(-1).body.model, shortcut.dataset.v);
    assert.equal(h.requests.at(-1).body.text, 'production text');
  }
  assert.equal(h.requests.length, models.length * 2);
  assert.ok(h.requests.every(request => request.url === 'https://mock.invalid/v1/t2a_v2'));
});

test('saved legacy and custom models remain intact and manual input passes through', async () => {
  for (const model of ['speech-02', 'speech-01', 'tts-1', 'custom-model']) {
    const h = harness({ model, autoPlay: true });
    assert.equal(h.node('#_tmmodel').value, model);
    h.node('#_tasave').onclick();
    assert.equal(h.stored.get('ttsApi').model, model);
    h.node('#_tmmodel').value = '  custom-next  ';
    await h.node('#_tatest').onclick();
    assert.equal(h.requests.at(-1).body.model, 'custom-next');
    assert.equal(h.context.ttsApi.model, model);
    h.node('#_tasave').onclick();
    await vm.runInContext("genTTS('production text')", h.context);
    assert.equal(h.stored.get('ttsApi').model, 'custom-next');
    assert.equal(h.requests.at(-1).body.model, 'custom-next');
    assert.equal(h.context.ttsApi.autoPlay, true);
  }
});

test('switching from OpenAI does not seed MiniMax with tts-1 or discard draft edits', async () => {
  const h = harness({ provider: 'openai', model: 'tts-1' });
  const provider = h.node('#_taprov');
  assert.equal(h.node('#_tamodel').value, 'tts-1');
  provider.value = 'minimax'; provider.onchange();
  assert.equal(h.node('#_tmmodel').value, 'speech-02-hd');
  assert.equal(h.context.ttsApi.model, 'tts-1');
  h.node('#_tmmodel').value = 'speech-2.8-turbo';
  provider.value = 'openai'; provider.onchange();
  provider.value = 'minimax'; provider.onchange();
  assert.equal(h.node('#_tmmodel').value, 'speech-2.8-turbo');
  await h.node('#_tatest').onclick();
  assert.equal(h.requests[0].body.model, 'speech-2.8-turbo');
  h.node('#_tasave').onclick();
  await vm.runInContext("genTTS('production text')", h.context);
  assert.equal(h.stored.get('ttsApi').provider, 'minimax');
  assert.equal(h.requests[1].body.model, 'speech-2.8-turbo');
});
