const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const start = html.indexOf('function imageResultUrl(');
const end = html.indexOf('async function downloadImage(', start);
assert.ok(start >= 0 && end > start, 'source boundaries exist');

function setup({ fetch, load, provider = 'openai', key = 'test-placeholder', zip } = {}) {
  const calls = [], alerts = [], revoked = [], cleared = [];
  let expire;
  const ctx = vm.createContext({
    AbortController, Blob, FormData,
    console: { log() {}, error() {} },
    imgApi: { provider, key, baseUrl: 'https://images.invalid', model: '' },
    P: () => ({}),
    refListOf: opts => opts.refs || [],
    _refToPayload: load || (async () => ({ blob: new Blob(['ref']), mime: 'image/png', base64: 'ref' })),
    alert: message => alerts.push(message),
    URL: { createObjectURL: () => 'blob:late', revokeObjectURL: url => revoked.push(url) },
    window: { JSZip: zip }, JSZip: zip,
    setTimeout(callback, delay) {
      assert.equal(delay, 180000);
      expire = callback;
      return 42;
    },
    clearTimeout: timer => cleared.push(timer),
    fetch: async (url, options) => {
      calls.push({ url, ...options });
      return fetch ? fetch(url, options) : Response.json({ data: [{ b64_json: 'ok' }] });
    },
  });
  vm.runInContext(html.slice(start, end), ctx);
  return { run: opts => ctx.genImage('prompt', opts), expire: () => expire(), calls, alerts, revoked, cleared };
}

const pending = () => new Promise(() => {});
const flush = () => new Promise(resolve => setImmediate(resolve));

test('hanging fetch times out, aborts, and supports both error modes', async () => {
  for (const throwOnError of [true, false]) {
    const h = setup({ fetch: pending });
    const result = h.run({ throwOnError });
    assert.equal(h.calls[0].signal.aborted, false);
    h.expire();
    if (throwOnError) await assert.rejects(result, /超时.*3分钟/);
    else assert.equal(await result, null);
    assert.equal(h.calls[0].signal.aborted, true);
    assert.equal(h.alerts.length, throwOnError ? 0 : 1);
    assert.deepEqual(h.cleared, [42]);
  }
});

test('HTTP failures are displayable on all request branches', async () => {
  for (const provider of ['openai', 'novelai']) {
    for (const refs of [[], ['ref']]) {
      for (const throwOnError of [true, false]) {
        const h = setup({ provider, fetch: () => new Response('upstream unavailable', { status: 503 }) });
        const result = h.run({ refs, throwOnError });
        if (throwOnError) await assert.rejects(result, /503\nupstream unavailable/);
        else {
          assert.equal(await result, null);
          assert.match(h.alerts[0], /503\nupstream unavailable/);
        }
        assert.equal(h.alerts.length, throwOnError ? 0 : 1);
        assert.ok(h.calls[0].signal instanceof AbortSignal);
        assert.deepEqual(h.cleared, [42]);
      }
    }
  }
});

test('timeout covers reference loading and prevents a late request', async () => {
  let finish;
  const h = setup({ load: () => new Promise(resolve => { finish = resolve; }) });
  const result = h.run({ refs: ['ref'], throwOnError: true });
  h.expire();
  await assert.rejects(result, /超时/);
  finish({ blob: new Blob(['ref']), mime: 'image/png', base64: 'ref' });
  await flush();
  assert.equal(h.calls.length, 0);
  assert.deepEqual(h.alerts, []);
  assert.deepEqual(h.cleared, [42]);
});

test('timeout covers success and error response body reads', async () => {
  for (const response of [
    { ok: true, text: pending },
    { ok: false, status: 500, text: pending },
    { ok: true, headers: { get: () => 'image/png' }, blob: pending },
  ]) {
    const h = setup({ fetch: () => response });
    const result = h.run({ throwOnError: true });
    await flush();
    h.expire();
    await assert.rejects(result, /超时/);
    assert.equal(h.calls[0].signal.aborted, true);
    assert.deepEqual(h.alerts, []);
  }
});

test('late binary results are revoked after timeout without another alert', async () => {
  let finish;
  const h = setup({ fetch: () => ({ ok: true, headers: { get: () => 'image/png' },
    blob: () => new Promise(resolve => { finish = resolve; }) }) });
  const result = h.run();
  await flush();
  h.expire();
  assert.equal(await result, null);
  finish(new Blob(['image']));
  await flush();
  assert.deepEqual(h.revoked, ['blob:late']);
  assert.equal(h.alerts.length, 1);
});

test('timeout covers NovelAI ZIP extraction and reclaims its late blob', async () => {
  let finish;
  const zip = { loadAsync: async () => ({ forEach: callback => callback('image.png', {
    dir: false, async: () => new Promise(resolve => { finish = resolve; }),
  }) }) };
  const h = setup({ provider: 'novelai', zip, fetch: () => new Response(new Blob(['zip'])) });
  const result = h.run({ throwOnError: true });
  await flush();
  h.expire();
  await assert.rejects(result, /超时/);
  finish(new Blob(['image']));
  await flush();
  assert.deepEqual(h.revoked, ['blob:late']);
  assert.deepEqual(h.alerts, []);
});

test('missing key, reference, network and unrecognized image errors are explicit', async () => {
  for (const [config, opts, message] of [
    [{ key: '' }, {}, /API Key/],
    [{ load: async () => null }, { refs: ['ref'] }, /参考图.*失败/],
    [{ load: async () => { throw new Error('read failed'); } }, { refs: ['ref'] }, /参考图.*失败/],
    [{ fetch: async () => { throw new Error('network unavailable'); } }, {}, /network unavailable/],
    [{ fetch: () => Response.json({ data: [] }) }, {}, /没有返回可识别的图片/],
    [{ fetch: () => Response.json({ data: [] }) }, { refs: ['ref'] }, /没有返回可识别的图片/],
    [{ provider: 'novelai', zip: { loadAsync: async () => ({ forEach() {} }) },
      fetch: () => new Response('invalid image') }, {}, /无法解析为图片/],
  ]) {
    for (const throwOnError of [true, false]) {
      const h = setup(config);
      const result = h.run({ ...opts, throwOnError });
      if (throwOnError) await assert.rejects(result, message);
      else {
        assert.equal(await result, null);
        assert.match(h.alerts[0], message);
      }
      assert.equal(h.alerts.length, throwOnError ? 0 : 1);
      assert.deepEqual(h.cleared, [42]);
    }
  }
});

test('successful generation returns the image and clears the deadline', async () => {
  const h = setup();
  assert.equal(await h.run({ throwOnError: true }), 'data:image/png;base64,ok');
  assert.deepEqual(h.cleared, [42]);
  assert.deepEqual(h.alerts, []);
  assert.equal(h.calls[0].signal.aborted, false);
});
