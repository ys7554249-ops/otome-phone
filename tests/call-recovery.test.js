const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');
const html = fs.readFileSync(require('node:path').join(__dirname, '../index.html'), 'utf8');
function setup(callLLM) {
  const nodes = {};
  const controls = { style: {}, querySelector: key => nodes[key] ||= {} };
  let timeout;
  const ctx = { ce: () => controls, callLLM, AbortController, window: { _openModelSelector() {} },
    setTimeout: fn => { timeout = fn; return 1; }, clearTimeout() {} };
  vm.createContext(ctx);
  vm.runInContext(html.slice(html.indexOf('function createCallRequest('), html.indexOf('function showModal(')), ctx);
  const request = ctx.createCallRequest({ querySelector: () => null, firstElementChild: { prepend() {} } }, { style: {} });
  return { request, nodes, expire: () => timeout() };
}
test('JSON result completes and failed partial output remains retryable', async () => {
  let count = 0;
  const chunks = [];
  const { request, nodes } = setup(async options => {
    assert.equal(options.timeout, 90000);
    if (!count++) { options.onChunk('partial'); return { ok: false, err: 'failed', text: 'partial' }; }
    return { ok: true, text: 'JSON reply' };
  });
  const result = request.request({ messages: [], onChunk: t => chunks.push(t) });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(request.busy, true);
  assert.match(nodes['[data-call-state]'].textContent, /failed/);
  await nodes['[data-call-retry]'].onclick();
  assert.equal((await result).text, 'JSON reply');
  assert.equal(request.busy, false);
  assert.deepEqual(chunks, ['partial', 'JSON reply']);
});
test('cancel, timeout and close abort requests and ignore late chunks', async () => {
  const attempts = [], chunks = [];
  const { request, nodes, expire } = setup(options => { attempts.push(options); return new Promise(() => {}); });
  const result = request.request({ messages: [], onChunk: t => chunks.push(t) });
  nodes['[data-call-cancel]'].onclick();
  assert.equal(attempts[0].signal.aborted, true);
  attempts[0].onChunk('late');
  nodes['[data-call-retry]'].onclick();
  expire();
  assert.equal(attempts[1].signal.aborted, true);
  assert.equal(nodes['[data-call-retry]'].disabled, false);
  nodes['[data-call-retry]'].onclick();
  request.close(); request.close();
  assert.equal(attempts[2].signal.aborted, true);
  assert.equal((await result).ok, false);
  assert.deepEqual(chunks, []);
});
test('incoming hangup binds before the first await and all calls protect the backdrop', () => {
  const incoming = html.slice(html.indexOf('showModal(`${c.name}打来'), html.indexOf('},2000)', html.indexOf('showModal(`${c.name}打来')));
  assert.ok(incoming.indexOf("querySelector('#_incallhang').onclick") < incoming.indexOf('await genCallTTS'));
  assert.equal((html.match(/closest\('\.modal-mask'\)\.onclick=\(\)=>\{\};/g) || []).length, 3);
  assert.equal((html.match(/await callRequest.request\(/g) || []).length, 6);
});
