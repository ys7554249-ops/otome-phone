const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
function extract(start, end) {
  const from = html.indexOf(start);
  const to = html.indexOf(end, from);
  assert.ok(from >= 0 && to > from, 'source boundaries exist');
  return html.slice(from, to);
}
const source = extract('function imageResultUrl(', 'async function downloadImage(')
  + extract('function refListOf(', '// Chat photos use identity references');

function setup({ model = 'portrait-model-alias', load, respond, config = {} } = {}) {
  const calls = [], alerts = [], loaded = [], blobs = [];
  const ctx = vm.createContext({
    Blob, FormData, AbortController, setTimeout, clearTimeout,
    URL: { createObjectURL: blob => { blobs.push(blob); return 'blob:test-image'; } },
    console: { log() {}, error() {} },
    imgApi: { provider: 'openai', key: 'test-only-placeholder', baseUrl: 'https://images.invalid/v1/', model, size: '1024x1024', ...config },
    P: () => ({}),
    alert: message => alerts.push(message),
    _refToPayload: async id => {
      loaded.push(id);
      return load ? load(id) : { blob: new Blob([id], { type: 'image/png' }), mime: 'image/png', base64: 'mock' };
    },
    fetch: async (url, options) => {
      calls.push({ url, ...options });
      return respond ? respond() : Response.json({ data: [{ b64_json: 'result' }] });
    },
  });
  vm.runInContext(source, ctx);
  return { run: opts => ctx.genImage('test prompt', opts), calls, alerts, loaded, blobs };
}

test('model aliases send a single reference as multipart edits', async () => {
  for (const model of ['portrait-model-alias', 'dall-e-2', 'gpt-image-1']) {
    const h = setup({ model });
    assert.equal(await h.run({ ref: 'first' }), 'data:image/png;base64,result');
    assert.equal(h.calls.length, 1);
    const call = h.calls[0];
    assert.equal(call.url, 'https://images.invalid/v1/images/edits');
    assert.equal(call.method, 'POST');
    assert.deepEqual(Object.keys(call.headers), ['Authorization']);
    assert.equal(call.headers.Authorization, 'Bearer test-only-placeholder');
    assert.ok(call.body instanceof FormData);
    assert.equal(call.body.get('model'), model);
    assert.equal(call.body.get('prompt'), 'test prompt');
    assert.equal(call.body.get('n'), '1');
    assert.equal(call.body.get('size'), '1024x1024');
    const image = call.body.get('image');
    assert.ok(image instanceof Blob);
    assert.equal(image.type, 'image/png');
    assert.equal(await image.text(), 'first');
    assert.equal(call.body.has('image[]'), false);
    assert.deepEqual(h.alerts, []);
  }
});

test('dall-e-3 rejects references before loading or sending a generation request', async () => {
  for (const model of ['dall-e-3', 'dall-e-3:latest', 'dall-e-3-hd']) {
    const h = setup({ model });
    assert.equal(await h.run({ ref: 'first' }), null);
    assert.equal(h.loaded.length, 0);
    assert.equal(h.calls.length, 0);
    assert.equal(h.alerts.length, 1);
    assert.match(h.alerts[0], /dall-e-3.*不支持参考图.*gpt-image-1/);
  }
});

test('multiple references all reach edits in order as image[]', async () => {
  const h = setup();
  assert.equal(await h.run({ refs: ['first', 'second', 'third'] }), 'data:image/png;base64,result');
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].url, 'https://images.invalid/v1/images/edits');
  const body = h.calls[0].body;
  assert.ok(body instanceof FormData);
  assert.equal(body.has('image'), false);
  assert.deepEqual(await Promise.all(body.getAll('image[]').map(file => file.text())), ['first', 'second', 'third']);
});

test('any missing or throwing reference aborts before requesting generation', async () => {
  for (const provider of ['openai', 'novelai']) {
    for (const failing of ['first', 'second']) {
      for (const throws of [false, true]) {
        const h = setup({ config: { provider }, load: id => {
          if (id === failing) {
            if (throws) throw new Error('reference unavailable');
            return null;
          }
          return { blob: new Blob([id]), mime: 'image/png', base64: 'mock' };
        } });
        assert.equal(await h.run({ refs: ['first', 'second'] }), null);
        assert.equal(h.calls.length, 0);
        assert.equal(h.alerts.length, 1);
        assert.match(h.alerts[0], /参考图.*失败/);
      }
    }
  }
});

test('edits HTTP errors, empty responses and exceptions never fall back', async () => {
  const responses = [
    () => new Response('unsupported edit', { status: 400 }),
    () => Response.json({ data: [] }),
    () => new Response(''),
    () => new Response('invalid json'),
    () => { throw new Error('network unavailable'); },
    () => ({ ok: true, text: async () => { throw new Error('body unavailable'); } }),
  ];
  for (const respond of responses) {
    const h = setup({ respond });
    assert.equal(await h.run({ ref: 'first' }), null);
    assert.equal(h.calls.length, 1);
    assert.equal(h.calls[0].url, 'https://images.invalid/v1/images/edits');
    assert.equal(h.alerts.length, 1);
    assert.match(h.alerts[0], /参考图.*(失败|异常|图片)/);
  }
});

test('edits reuse the response parser for wrapped JSON, URLs and binary images', async () => {
  for (const [respond, expected] of [
    [() => Response.json({ output: [{ image_url: { url: 'https://images.invalid/output.png' } }] }), 'https://images.invalid/output.png'],
    [() => new Response('https://images.invalid/output.png'), 'https://images.invalid/output.png'],
    [() => new Response(new Blob(['png'], { type: 'image/png' })), 'blob:test-image'],
  ]) {
    const h = setup({ respond });
    assert.equal(await h.run({ ref: 'first' }), expected);
    assert.equal(h.calls.length, 1);
    assert.equal(h.calls[0].url, 'https://images.invalid/v1/images/edits');
    assert.deepEqual(h.alerts, []);
    if (expected.startsWith('blob:')) assert.equal(await h.blobs[0].text(), 'png');
  }
});

test('without references text-to-image keeps the generations JSON contract', async () => {
  for (const model of ['portrait-model-alias', 'gpt-image-1', '']) {
    const h = setup({ model });
    assert.equal(await h.run(), 'data:image/png;base64,result');
    assert.deepEqual(h.loaded, []);
    assert.equal(h.calls.length, 1);
    const call = h.calls[0];
    assert.equal(call.url, 'https://images.invalid/v1/images/generations');
    assert.equal(call.method, 'POST');
    assert.equal(call.headers['Content-Type'], 'application/json');
    assert.deepEqual(JSON.parse(call.body), {
      model: model || 'dall-e-3', prompt: 'test prompt', n: 1, size: '1024x1024',
      ...(model.startsWith('gpt-image') ? {} : { response_format: 'b64_json' }),
    });
    assert.deepEqual(h.alerts, []);
  }
});

test('gpt-image never sends a size outside its four supported values', async () => {
  for (const [size, expected] of [
    ['5:4', '1024x1024'], ['1280x1024', '1024x1024'], ['1536x1024', '1536x1024'],
    ['1024x1536', '1024x1536'], ['auto', 'auto'], ['', '1024x1024'],
  ]) {
    const h = setup({ model: 'gpt-image-2.6-flare', config: { size } });
    assert.equal(await h.run(), 'data:image/png;base64,result');
    assert.equal(JSON.parse(h.calls[0].body).size, expected);
  }
  // dall-e 等非 gpt-image 模型仍按用户填写的尺寸发送
  const h = setup({ model: 'dall-e-3', config: { size: '1024x1792' } });
  await h.run();
  assert.equal(JSON.parse(h.calls[0].body).size, '1024x1792');
});

test('quality is forwarded when configured and omitted when empty', async () => {
  const withQ = setup({ model: 'gpt-image-1', config: { quality: 'high' } });
  await withQ.run();
  assert.equal(JSON.parse(withQ.calls[0].body).quality, 'high');

  const withEditQ = setup({ model: 'gpt-image-1', config: { quality: 'medium' } });
  await withEditQ.run({ ref: 'first' });
  assert.equal(withEditQ.calls[0].body.get('quality'), 'medium');

  for (const config of [{}, { quality: '' }]) {
    const h = setup({ model: 'gpt-image-1', config });
    await h.run();
    assert.equal('quality' in JSON.parse(h.calls[0].body), false);
    const e = setup({ model: 'gpt-image-1', config });
    await e.run({ ref: 'first' });
    assert.equal(e.calls[0].body.has('quality'), false);
  }
});
