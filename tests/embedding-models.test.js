const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const section = (start, end) => html.slice(html.indexOf(start), html.indexOf(end, html.indexOf(start)));

function harness(reply = { data: [{ id: 'embed-b' }, { id: 'embed-a' }] }) {
  const nodes = new Map(), requests = [], stored = [];
  const element = () => ({ value: '', textContent: '', disabled: false, children: [],
    appendChild(child) { this.children.push(child); }, setAttribute() {} });
  const markup = section('<div class="card-t">向量记忆 (Embedding)</div>', '<div class="card-t">记忆总结 API</div>');
  for (const match of markup.matchAll(/id="(_emb_[^"]+)"/g)) nodes.set('#' + match[1], element());
  const context = {
    $: id => nodes.get(id), ce: element,
    embApi: { baseUrl: 'https://saved.invalid/v1', key: 'saved-mock', model: 'legacy-custom', extra: true },
    saveEmbApi() { stored.push({ ...context.embApi }); }, showToast() {},
    fetch: async (url, options) => {
      requests.push({ url, ...options });
      if (reply instanceof Error) throw reply;
      return { ok: true, json: async () => reply };
    },
  };
  vm.createContext(context);
  vm.runInContext(section('function embeddingBaseUrl(', 'function _embeddingSpace(') + section('async function fetchModels(', 'const _avCache=') +
    section("  if($('#_emb_fetch'))", "  if($('#_mem_fetch'))"), context);
  nodes.get('#_emb_base').value = ' https://mock.invalid/v1/// ';
  nodes.get('#_emb_key').value = ' mock-key ';
  nodes.get('#_emb_model').value = 'legacy-custom';
  return { context, requests, stored, node: id => nodes.get('#_emb_' + id) };
}

test('embedding settings exposes a working fetch button and saves only on explicit save', async () => {
  const h = harness();
  assert.equal(typeof h.node('fetch')?.onclick, 'function');
  await h.node('fetch').onclick();
  assert.equal(h.requests[0].url, 'https://mock.invalid/v1/models');
  assert.equal(h.requests[0].headers.Authorization, 'Bearer mock-key');
  assert.equal(h.requests[0].body, undefined);
  assert.equal(h.node('model').value, 'legacy-custom');
  assert.equal(h.context.embApi.model, 'legacy-custom');
  assert.equal(h.stored.length, 0);
  const select = h.node('models').children.at(-1);
  assert.deepEqual(select.children.map(option => option.value), ['', 'embed-a', 'embed-b']);
  select.value = 'embed-b'; select.onchange();
  assert.equal(h.node('model').value, 'embed-b');
  h.node('save').onclick();
  assert.equal(h.stored[0].model, 'embed-b');
  assert.equal(h.stored[0].extra, true);
  h.node('model').value = ' custom-next ';
  h.node('save').onclick();
  assert.equal(h.stored[1].model, 'custom-next');
  assert.equal(h.node('fetch').disabled, false);
});

test('model fetch normalizes default, root, v1 and trailing slash paths', async () => {
  for (const [base, expected] of [
    ['', 'https://api.openai.com/v1/models'],
    ['   ', 'https://api.openai.com/v1/models'],
    ['https://mock.invalid', 'https://mock.invalid/v1/models'],
    ['https://mock.invalid/', 'https://mock.invalid/v1/models'],
    ['https://mock.invalid/v1', 'https://mock.invalid/v1/models'],
    [' https://mock.invalid/prefix/v1/// ', 'https://mock.invalid/prefix/v1/models'],
    ['https://mock.invalid/v2', 'https://mock.invalid/v2/models'],
    ['https://mock.invalid/custom/base', 'https://mock.invalid/custom/base/models'],
    ['https://mock.invalid/custom/embeddings/', 'https://mock.invalid/custom/models'],
  ]) {
    const h = harness(); h.node('base').value = base;
    await h.node('fetch').onclick();
    assert.equal(h.requests[0].url, expected);
  }
});

test('model responses accept data, models, arrays and safe custom IDs', async () => {
  for (const reply of [
    { data: [{ id: 'b' }, { id: 'a' }, { id: 'a' }, null, { id: 123 }] },
    { models: [{ name: 'b' }, { model: 'a' }] }, ['b', 'a'],
  ]) {
    const h = harness(reply); await h.node('fetch').onclick();
    assert.deepEqual(h.node('models').children.at(-1).children.map(option => option.value), ['', 'a', 'b']);
  }
  const h = harness(['<custom>']); await h.node('fetch').onclick();
  assert.equal(h.node('models').children.at(-1).children[1].textContent, '<custom>');
});

test('missing key, empty list, HTTP, network and malformed response show actionable errors', async () => {
  const missing = harness(); missing.node('key').value = ' ';
  await missing.node('fetch').onclick();
  assert.match(missing.node('models').textContent, /API Key/);
  assert.equal(missing.requests.length, 0);
  for (const [reply, message] of [[{ data: [] }, /未获取到模型/], [{ data: {} }, /格式/],
    [null, /格式/], [{ error: { message: 'mock' } }, /错误/], [new Error('offline'), /网络|跨域/]]) {
    const h = harness(reply); await h.node('fetch').onclick();
    assert.match(h.node('models').textContent, message);
    assert.match(h.node('models').textContent, /手动输入/);
    assert.equal(h.node('fetch').disabled, false);
    assert.equal(h.node('model').value, 'legacy-custom');
  }
  for (const status of [401, 403, 404, 429, 500]) {
    const h = harness(); let calls = 0;
    h.context.fetch = async () => { calls++; return { ok: false, status }; };
    await h.node('fetch').onclick();
    assert.match(h.node('models').textContent, new RegExp(`HTTP ${status}`));
    assert.equal(calls, 1, 'v1 path must not retry the identical URL');
    assert.equal(h.node('fetch').disabled, false);
  }
  const h = harness();
  h.context.fetch = async () => ({ ok: true, json: async () => { throw new SyntaxError('bad JSON'); } });
  await h.node('fetch').onclick();
  assert.match(h.node('models').textContent, /JSON/);
});

test('custom embedding bases make one deterministic request and existing callers retain their contract', async () => {
  const h = harness(); h.node('base').value = 'https://mock.invalid/custom/';
  h.context.fetch = async url => {
    h.requests.push(url);
    return url.endsWith('/v1/models') ? { ok: false, status: 404 } : { ok: true, json: async () => ['custom'] };
  };
  await h.node('fetch').onclick();
  assert.deepEqual(h.requests, ['https://mock.invalid/custom/models']);
  h.context.fetch = async () => { throw new Error('offline'); };
  assert.equal((await h.context.fetchModels({ key: 'mock' })).length, 0);
});

test('embedding requests normalize legacy saved slash paths consistently with model listing', async () => {
  const h = harness();
  h.context.AbortSignal = AbortSignal;
  h.context.AbortController = AbortController;
  h.context.setTimeout = setTimeout;
  h.context.clearTimeout = clearTimeout;
  h.context._recordModelUsage = () => {};
  vm.runInContext(section('function boundedMemoryText(', '// 智能清洗记忆片段'), h.context);
  vm.runInContext(section('async function getEmbedding(', '// 向量库也按'), h.context);
  for (const [base, expected] of [[' https://mock.invalid/v1/// ', 'https://mock.invalid/v1/embeddings'],
    [' ', 'https://api.openai.com/v1/embeddings'], ['https://mock.invalid/', 'https://mock.invalid/v1/embeddings'],
    ['https://mock.invalid/v2','https://mock.invalid/v2/embeddings'],
    ['https://mock.invalid/custom/base','https://mock.invalid/custom/base/embeddings'],
    ['https://mock.invalid/custom/embeddings/','https://mock.invalid/custom/embeddings']]) {
    h.context.embApi.baseUrl = base;
    h.context.fetch = async (url, options) => {
      assert.equal(url, expected);
      assert.equal(JSON.parse(options.body).model, 'legacy-custom');
      return { ok: true, json: async () => ({ data: [{ embedding: [0.1] }] }) };
    };
    assert.deepEqual(await h.context.getEmbedding('mock input'), [0.1]);
  }
});
