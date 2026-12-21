const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

function extractFunction(name) {
  const marker = `function ${name}(`;
  const markerStart = html.indexOf(marker);
  assert.notEqual(markerStart, -1, `${name} exists`);
  const start = html.slice(Math.max(0, markerStart - 10), markerStart).includes('async ')
    ? html.lastIndexOf('async ', markerStart)
    : markerStart;
  const open = html.indexOf('{', start + marker.length);
  let depth = 0;
  for (let i = open; i < html.length; i++) {
    if (html[i] === '{') depth++;
    if (html[i] === '}' && --depth === 0) return html.slice(start, i + 1);
  }
  throw new Error(`Could not extract ${name}`);
}

const source = [
  html.slice(html.indexOf('function _usageDay('), html.indexOf('// ===== 前缀缓存命中统计 =====')),
  extractFunction('_reportCache'),
  extractFunction('_apiTemperature'),
  extractFunction('_toClaudeMessages'),
  extractFunction('_geminiNativeBase'),
  extractFunction('_geminiModelName'),
  extractFunction('_geminiFinishReason'),
  extractFunction('_geminiUsage'),
  extractFunction('_geminiMimeType'),
  extractFunction('_geminiInlineData'),
  extractFunction('_toGeminiContents'),
  extractFunction('_geminiVisionFetch'),
  extractFunction('callLLM'),
  html.slice(html.indexOf('async function fetchModels('), html.indexOf('const _avCache=')),
  extractFunction('openChatApiEditor'),
  'window._cacheLog = window._cacheLog || [];',
  'window.cacheStats = function(){' + html.split('window.cacheStats = function(){')[1].split('\n\nasync function callLLM')[0]
].join('\n');

function makeContext(extra = {}) {
  const saved = new Map();
  const context = {
    AbortController,
    DOMException,
    Event,
    clearTimeout,
    console: { log() {}, table() {}, warn() {}, error() {} },
    fetch: async () => { throw new Error('fetch stub was not configured'); },
    setTimeout,
    TextDecoder,
    store: { get: (key, fallback) => saved.get(key) ?? fallback, set: (key, value) => saved.set(key, jsonClone(value)) },
    window: {},
    ...extra
  };
  vm.createContext(context);
  vm.runInContext(source, context);
  return context;
}

function jsonClone(value) {
  return JSON.parse(JSON.stringify(value));
}

test('usage totals distinguish an explicit miss, missing metadata and Claude cache writes', () => {
  const context = makeContext();
  const day = new Date(2026, 10, 24);
  context._recordModelUsage({ prompt_tokens: 100, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 0 } }, 'openai', 'chat', day);
  context._recordModelUsage({ prompt_tokens: 50, completion_tokens: 6, prompt_cache_hit_tokens: 20 }, 'deepseek', 'chat', day);
  context._recordModelUsage({ input_tokens: 10, cache_read_input_tokens: 25, cache_creation_input_tokens: 15, output_tokens: 7 }, 'claude', 'chat', day);
  context._recordModelUsage({ prompt_tokens: 90, completion_tokens: 2 }, 'no-cache-data', 'chat', day);
  context._recordModelUsage(null, 'no-usage-data', 'chat', day);
  context._recordModelUsage({ total_tokens: 30 }, 'embedding', 'embedding', new Date(2026, 10, 18));
  context._recordModelUsage({ total_tokens: 40 }, 'embedding', 'embedding', new Date(2026, 10, 17));
  const data = context.store.get('modelUsageByDay');
  const today = jsonClone(context._modelUsageSummary(data, 1, day));
  assert.deepEqual(today.totals, { requests: 5, reported: 4, input: 290, output: 20, total: 310, inputMissing: 0, outputMissing: 0, cacheReported: 3, cacheInput: 200, cacheHit: 45 });
  assert.equal(today.models.find(m => m.model === 'openai').cacheReported, 1);
  assert.equal(today.models.find(m => m.model === 'no-usage-data').reported, 0);
  assert.equal(context._modelUsageSummary(data, 7, day).totals.total, 340);
  assert.equal(context._modelUsageSummary(data, 0, day).totals.total, 380);
});

test('usage preserves partial splits and derives missing counts from compatible totals', () => {
  const context = makeContext();
  context._recordModelUsage({ total_tokens: 100 }, 'total-only');
  context._recordModelUsage({ prompt_tokens: 40, total_tokens: 47 }, 'input-and-total');
  context._recordModelUsage({ output_tokens: 9, total_tokens: 79 }, 'output-and-total');
  context._recordModelUsage({ prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 30, completion_tokens: 5 }, 'cache-split');
  context._recordModelUsage({ prompt_tokens: 12, total_tokens: 10 }, 'inconsistent');
  context._recordModelUsage({ prompt_tokens: 0, completion_tokens: 1, prompt_cache_hit_tokens: 0 }, 'empty-input');
  const { totals, models } = context._modelUsageSummary(context.store.get('modelUsageByDay'), 0);
  const byName = Object.fromEntries(models.map(row => [row.model, row]));
  assert.equal(totals.inputMissing, 1);
  assert.equal(totals.outputMissing, 2);
  assert.equal(byName['total-only'].total, 100);
  assert.equal(byName['input-and-total'].output, 7);
  assert.equal(byName['output-and-total'].input, 70);
  assert.equal(byName['inconsistent'].outputMissing, 1);
  assert.equal(totals.cacheReported, 1);
  assert.equal(totals.cacheInput, 30);
  assert.equal(totals.cacheHit, 0);
});

test('streaming usage arriving after finish_reason is counted once', async () => {
  const encoder = new TextEncoder();
  const chunks = [
    'data: {"choices":[{"delta":{"content":"hello"},"finish_reason":null}]}\n\n',
    'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":null}\n\n',
    'data: {"choices":[],"usage":{"prompt_tokens":80,"completion_tokens":5,"total_tokens":85,"prompt_tokens_details":{"cached_tokens":40}}}\n\n',
    'data: [DONE]\n\n',
  ];
  const context = makeContext({ fetch: async () => new Response(new ReadableStream({ start(controller) {
    chunks.forEach(chunk => controller.enqueue(encoder.encode(chunk)));
    controller.close();
  } }), { headers: { 'Content-Type': 'text/event-stream' } }) });
  const reply = await context.callLLM({ api: { provider: 'openai', baseUrl: 'https://api.example/v1', key: 'test-key', model: 'test-model' }, messages: [], stream: true });
  assert.equal(reply.text, 'hello');
  assert.equal(reply.inTokens, 80);
  const { totals } = context._modelUsageSummary(context.store.get('modelUsageByDay'), 0);
  assert.equal(totals.requests, 1);
  assert.equal(totals.total, 85);
  assert.equal(totals.cacheHit, 40);
});

function apiResponse(provider) {
  const body = provider === 'claude'
    ? { content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 2, output_tokens: 1 } }
    : { choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 2, completion_tokens: 1 } };
  return {
    ok: true,
    status: 200,
    headers: { get: () => 'application/json' },
    text: async () => JSON.stringify(body)
  };
}

test('API temperature preserves zero through editor save and both request formats', async () => {
  const api = {
    id: 'api-1', name: 'Main', provider: 'openai', baseUrl: 'https://api.example/v1',
    key: 'test-key', model: 'test-model', temperature: 0
  };
  let savedApi;
  let modalHtml = '';
  const fields = {};
  const context = makeContext({
    apiList: [api],
    showModal(_title, renderModal) {
      renderModal({
        set innerHTML(value) { modalHtml = value; },
        querySelector(selector) {
          if (!fields[selector]) {
            const initialValue = selector === '#_catemp'
              ? modalHtml.match(/id="_catemp" value="([^"]*)"/)?.[1]
              : '';
            fields[selector] = { value: initialValue };
          }
          return fields[selector];
        }
      }, () => {});
    },
    saveApiList() { savedApi = context.apiList[0]; },
    render() {},
    escHtml: value => String(value),
    uid: () => 'new-api-id',
    testChatApi: async () => true
  });

  context.openChatApiEditor(api.id);
  assert.match(modalHtml, /id="_catemp" value="0"/);
  fields['#_casave'].onclick();
  assert.equal(savedApi.temperature, 0);

  assert.equal(context._apiTemperature(api.temperature), 0);
  assert.equal(context._apiTemperature('invalid'), 1);
  assert.equal(context._apiTemperature('0'), 0);

  for (const provider of ['openai', 'claude']) {
    let request;
    const requestApi = {
      ...api,
      provider,
      baseUrl: provider === 'claude' ? 'https://api.anthropic.com' : api.baseUrl,
      temperature: 0
    };
    context.fetch = async (url, options) => {
      request = { url, body: JSON.parse(options.body) };
      return apiResponse(provider);
    };
    const result = await context.callLLM({
      api: requestApi,
      messages: [{ role: 'user', content: 'hello' }],
      stream: false
    });
    assert.equal(result.ok, true);
    assert.equal(request.body.temperature, 0);
    assert.match(request.url, provider === 'claude' ? /\/v1\/messages$/ : /\/chat\/completions$/);
  }
});

test('Claude image conversion builds request blocks without mutating caller messages', async () => {
  const messages = [{
    role: 'user',
    content: [
      { type: 'text', text: 'Describe these' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,aGVsbG8=' } },
      { type: 'image_url', image_url: { url: 'https://images.example/photo.jpg' } },
      { type: 'image_url', image_url: { url: 'blob:local-image' } }
    ]
  }];
  const original = jsonClone(messages);
  let requestBody;
  const context = makeContext({
    fetch: async (_url, options) => {
      requestBody = JSON.parse(options.body);
      return apiResponse('claude');
    }
  });

  const result = await context.callLLM({
    api: {
      provider: 'claude', baseUrl: 'https://api.anthropic.com', key: 'test-key',
      model: 'claude-3-test', temperature: 0.4
    },
    messages,
    stream: false
  });

  assert.equal(result.ok, true);
  assert.deepEqual(jsonClone(requestBody.messages[0].content), [
    { type: 'text', text: 'Describe these' },
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aGVsbG8=' } },
    { type: 'image', source: { type: 'url', url: 'https://images.example/photo.jpg' } },
    { type: 'image_url', image_url: { url: 'blob:local-image' } }
  ]);
  assert.deepEqual(messages, original);
});

test('stream bursts immediately deliver every parsed prefix for both providers', async () => {
  for (const provider of ['openai', 'claude']) {
    const chunks = [];
    const events = Array.from({ length: 500 }, () => 'data: ' + JSON.stringify(provider === 'claude'
      ? { type: 'content_block_delta', delta: { text: '字' } }
      : { choices: [{ delta: { content: '字' } }] })).join('\n') + '\ndata: [DONE]\n';
    let read = false;
    const context = makeContext({
      Date: class extends Date { static now() { return 1000; } },
      fetch: async () => ({
        ok: true,
        headers: { get: () => 'text/event-stream' },
        body: { getReader: () => ({
          read: async () => read ? { done: true } : (read = true, { done: false, value: new TextEncoder().encode(events) }),
          cancel: async () => {},
        }) },
      }),
    });
    const result = await context.callLLM({
      api: { provider, key: 'test', model: 'test' }, messages: [], stream: true,
      onChunk: text => chunks.push(text),
    });
    assert.equal(result.ok, true);
    assert.equal(result.text, '字'.repeat(500));
    assert.deepEqual(chunks, Array.from({ length: 500 }, (_, i) => '字'.repeat(i + 1)));
  }
});

test('text and JSON wrappers default to five minutes and preserve explicit task timeouts', async () => {
  const timeouts = [];
  const context = makeContext();
  vm.runInContext([extractFunction('askAI'), extractFunction('_parseJsonResponse'), extractFunction('askAIJson')].join('\n'), context);
  context.callLLM = async options => { timeouts.push(options.timeout); return { ok: true, text: '{}' }; };
  for (const fn of [context.askAI, context.askAIJson]) {
    for (const tokens of [100, 12000]) await fn('system', 'user', tokens);
    await fn('system', 'user', 100, null, 45000);
  }
  assert.deepEqual(timeouts, [300000, 300000, 45000, 300000, 300000, 45000]);
});

test('default stream idle is five minutes; only content renews it, hard limit stays fixed', async () => {
  const timers = new Map();
  let id = 0, reads = 0;
  const encoder = new TextEncoder();
  const context = makeContext({
    setTimeout(fn, ms) { timers.set(++id, { fn, ms }); return id; },
    clearTimeout(key) { timers.delete(key); },
    fetch: async () => ({
      ok: true, headers: { get: () => 'text/event-stream' },
      body: { getReader: () => ({
        read: async () => {
          reads++;
          if (reads === 1) {
            assert.deepEqual([...timers.values()].map(t => t.ms), [300000, 1800000]);
            return { value: encoder.encode('data: {"choices":[{"delta":{}}]}\n\n') };
          }
          if (reads === 2) {
            assert.equal(id, 2, 'empty chunks do not renew idle');
            return { value: encoder.encode('data: {"choices":[{"delta":{"content":"hello"}}]}\n\n') };
          }
          assert.equal(timers.has(1), false);
          assert.equal(timers.get(2).ms, 1800000, 'hard timer never renews');
          assert.equal(timers.get(3).ms, 300000);
          return { value: encoder.encode('data: [DONE]\n\n') };
        },
        cancel: async () => {},
      }) },
    }),
  });
  const result = await context.callLLM({ api: { key: 'test', model: 'test' }, messages: [], stream: true });
  assert.equal(result.ok, true);
  assert.equal(result.text, 'hello');
  assert.equal(timers.size, 0);
});

test('API timeout covers stalled response bodies and does not accept aborted partial replies', async () => {
  for (const stream of [false, true]) {
    let expire, signal, timerCleared = false, reading;
    const started = new Promise(resolve => { reading = resolve; });
    const context = makeContext({
      setTimeout(fn) { expire = fn; return 1; },
      clearTimeout() { timerCleared = true; },
      fetch: async (_url, options) => {
        signal = options.signal;
        const stall = () => new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
          reading();
        });
        let first = true;
        return {
          ok: true, headers: { get: () => stream ? 'text/event-stream' : 'application/json' },
          text: stall,
          body: { getReader: () => ({
            read: () => {
              if (!first) return stall();
              first = false;
              return Promise.resolve({ done: false, value: new TextEncoder().encode('data: ' + JSON.stringify({ choices: [{ delta: { content: '未完成的回复'.repeat(10) } }] }) + '\n') });
            },
            cancel: async () => {},
          }) },
        };
      },
    });
    const pending = context.callLLM({ api: { key: 'test', model: 'test' }, messages: [], stream, timeout: 1000 });
    await started;
    assert.equal(signal.aborted, false, 'body remains readable before the deadline');
    expire();
    const result = await pending;
    assert.equal(result.ok, false);
    assert.match(result.err, /请求超时/);
    assert.equal(signal.aborted, true);
    assert.equal(timerCleared, true);
  }
});

test('mislabeled SSE emits text before the connection closes, even with fragmented prefixes and UTF-8', async () => {
  for (const type of ['text/plain', 'application/json', 'application/octet-stream', '']) {
    let finish;
    const tail = new Promise(resolve => { finish = resolve; });
    let delivered;
    const firstText = new Promise(resolve => { delivered = resolve; });
    const bytes = new TextEncoder().encode('data: ' + JSON.stringify({ choices: [{ delta: { content: '你好，流式' } }] }) + '\r\n\r\n');
    const parts = [bytes.slice(0, 2), bytes.slice(2, 5), ...Array.from(bytes.slice(5), byte => new Uint8Array([byte]))];
    const chunks = [];
    const context = makeContext({
      fetch: async () => ({
        ok: true, headers: { get: () => type },
        text: () => assert.fail('must not wait for the complete response body'),
        body: { getReader: () => ({
          read: async () => parts.length ? { done: false, value: parts.shift() } : tail,
          cancel: async () => {},
        }) },
      }),
    });
    const pending = context.callLLM({ api: { key: 'test', model: 'test' }, messages: [], stream: true,
      onChunk(text) { chunks.push(text); delivered(text); },
    });
    assert.equal(await firstText, '你好，流式');
    finish({ done: true });
    const result = await pending;
    assert.equal(result.ok, true, 'normal EOF with content is accepted');
    assert.equal(result.text, '你好，流式');
    assert.ok(chunks.every(text => text === '你好，流式'));
  }
});

test('every parsed chunk reaches the draft before cancellation; errors and length keep partial text', async () => {
  for (const ending of ['abort', 'error', 'length', 'eof']) {
    const caller = new AbortController();
    const chunks = [];
    let reads = 0, calls = 0;
    const context = makeContext({
      fetch: async () => {
        calls++;
        return { ok: true, headers: { get: () => 'text/event-stream' }, body: { getReader: () => ({
          read: async () => {
            if (++reads <= 2) return { value: new TextEncoder().encode('data: ' + JSON.stringify({ choices: [{ delta: { content: reads === 1 ? 'first' : 'last' } }] }) + '\n\n') };
            assert.equal(chunks.at(-1), 'firstlast');
            if (ending === 'abort') { caller.abort(); return { done: true }; }
            if (ending === 'error') throw new TypeError('disconnected');
            if (ending === 'length' && reads === 3) return { value: new TextEncoder().encode('data: {"choices":[{"delta":{},"finish_reason":"length"}]}\n\n') };
            return { done: true };
          }, cancel: async () => {},
        }) } };
      },
    });
    const result = await context.callLLM({ api: { key: 'fixture', model: 'fixture' }, messages: [], stream: true, signal: caller.signal, onChunk: text => chunks.push(text) });
    assert.equal(calls, 1);
    assert.equal(result.ok, ending === 'eof');
    assert.equal(ending === 'eof' ? result.text : result.partialText, 'firstlast');
    if (ending !== 'eof') assert.equal(result.incomplete, true);
  }
});

test('reasoning renews activity without entering visible text and errors are recognized', async () => {
  for (const provider of ['openai', 'claude']) {
    const caller = new AbortController();
    let progress = 0;
    caller.signal.addEventListener('llm-progress', () => progress++);
    const events = provider === 'claude'
      ? [{ delta: { thinking: 'secret' } }, { delta: { signature: 'signature' } }, { delta: { text: 'visible' } }]
      : [{ choices: [{ delta: { reasoning_content: 'secret' } }] }, { choices: [{ delta: { reasoning: 'secret' } }] }, { choices: [{ delta: { content: 'visible' } }] }];
    const context = makeContext({ fetch: async () => new Response(events.map(e => 'data: ' + JSON.stringify(e) + '\n\n').join(''), { headers: { 'Content-Type': 'text/event-stream' } }) });
    const chunks = [];
    const result = await context.callLLM({ api: { provider, key: 'fixture', model: 'fixture' }, messages: [], stream: true, signal: caller.signal, onChunk: text => chunks.push(text) });
    assert.equal(result.ok, true);
    assert.equal(result.text, 'visible');
    assert.deepEqual(chunks, ['visible']);
    assert.equal(progress, 4);
    vm.runInContext(extractFunction('isLLMError'), context);
    assert.equal(context.isLLMError('（请求未完成：\n网络中断）'), true);
    assert.equal(context.isLLMError('正常正文'), false);
  }
});

test('a JSON response to a streaming request still parses correctly after prefix inspection', async () => {
  const bytes = new TextEncoder().encode(JSON.stringify({ choices: [{ message: { content: '完整回复' } }] }));
  const parts = [bytes.slice(0, 3), bytes.slice(3)];
  const context = makeContext({ fetch: async () => ({
    ok: true, headers: { get: () => 'application/json' },
    body: { getReader: () => ({ read: async () => parts.length ? { done: false, value: parts.shift() } : { done: true } }) },
  }) });
  const result = await context.callLLM({ api: { key: 'test', model: 'test' }, messages: [], stream: true });
  assert.equal(result.ok, true);
  assert.equal(result.text, '完整回复');
});

test('cache statistics include Claude cache-read and cache-creation tokens in totals', () => {
  const context = makeContext();

  context._reportCache({
    input_tokens: 100,
    cache_read_input_tokens: 50,
    cache_creation_input_tokens: 25
  }, 100);
  context._reportCache({
    prompt_tokens: 200,
    prompt_tokens_details: { cached_tokens: 80 }
  }, 200);

  assert.deepEqual(jsonClone(context.window._cacheLog.map(({ hit, total, rate }) => ({ hit, total, rate }))), [
    { hit: 50, total: 175, rate: 29 },
    { hit: 80, total: 200, rate: 40 }
  ]);
  assert.deepEqual(jsonClone(context.window.cacheStats()), { hit: 130, total: 375 });
});

test('Gemini native requests map system, vision parts, finish reasons and usage', async () => {
  let request;
  const messages = [
    { role: 'user', content: '第一句' },
    { role: 'assistant', content: '回应' },
    {
      role: 'user',
      content: [
        { type: 'text', text: '看这些图' },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,aGVsbG8=' } },
        { type: 'image_url', image_url: { url: 'https://images.example/cat.webp' } }
      ]
    }
  ];
  const context = makeContext({
    fetch: async (url, options) => {
      request = { url, ...options, body: JSON.parse(options.body) };
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        text: async () => JSON.stringify({
          candidates: [{
            content: { parts: [{ text: '思考', thought: true }, { text: '可见回复' }] },
            finishReason: 'MAX_TOKENS'
          }],
          usageMetadata: {
            promptTokenCount: 120,
            candidatesTokenCount: 18,
            thoughtsTokenCount: 7,
            cachedContentTokenCount: 40,
            totalTokenCount: 145
          }
        })
      };
    }
  });

  const result = await context.callLLM({
    api: {
      provider: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/',
      key: 'AQ.test-key',
      model: 'models/gemini-2.5-flash',
      temperature: 0
    },
    system: '系统设定',
    messages,
    maxTokens: 64,
    stream: false
  });

  assert.equal(request.url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent');
  assert.equal(request.headers['x-goog-api-key'], 'AQ.test-key');
  assert.equal(request.headers.Authorization, undefined);
  assert.deepEqual(jsonClone(request.body.systemInstruction), { parts: [{ text: '系统设定' }] });
  assert.equal(request.body.generationConfig.temperature, 0);
  assert.equal(request.body.generationConfig.maxOutputTokens, 64);
  assert.equal(request.body.stream_options, undefined);
  assert.deepEqual(jsonClone(request.body.contents), [
    { role: 'user', parts: [{ text: '第一句' }] },
    { role: 'model', parts: [{ text: '回应' }] },
    {
      role: 'user',
      parts: [
        { text: '看这些图' },
        { inlineData: { mimeType: 'image/png', data: 'aGVsbG8=' } },
        { fileData: { mimeType: 'image/webp', fileUri: 'https://images.example/cat.webp' } }
      ]
    }
  ]);
  assert.equal(result.ok, true);
  assert.equal(result.text, '可见回复');
  assert.equal(result.inTokens, 120);
  assert.equal(result.outTokens, 25);
  const { totals } = context._modelUsageSummary(context.store.get('modelUsageByDay'), 0);
  assert.equal(totals.input, 120);
  assert.equal(totals.output, 25);
  assert.equal(totals.total, 145);
  assert.equal(totals.cacheHit, 40);
});

test('Gemini streaming uses SSE, hides thought parts and records final usage once', async () => {
  const chunks = [];
  let request;
  const encoder = new TextEncoder();
  const events = [
    { candidates: [{ content: { parts: [{ text: '内心', thought: true }, { text: '你' }] } }] },
    { candidates: [{ content: { parts: [{ text: '好' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 30, candidatesTokenCount: 2, cachedContentTokenCount: 10, totalTokenCount: 32 } }
  ];
  const bytes = encoder.encode(events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join(''));
  let sent = false;
  const context = makeContext({
    fetch: async (url, options) => {
      request = { url, ...options };
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'text/event-stream' },
        body: { getReader: () => ({
          read: async () => sent
            ? { done: true }
            : (sent = true, { done: false, value: bytes }),
          cancel: async () => {}
        }) }
      };
    }
  });

  const result = await context.callLLM({
    api: {
      provider: 'gemini',
      baseUrl: 'https://proxy.example/custom',
      key: 'AIza-test-key',
      model: 'gemini-2.5-pro'
    },
    messages: [{ role: 'user', content: '你好' }],
    stream: true,
    onChunk: text => chunks.push(text)
  });

  assert.equal(request.url, 'https://proxy.example/custom/v1beta/models/gemini-2.5-pro:streamGenerateContent?alt=sse');
  assert.equal(request.headers['x-goog-api-key'], 'AIza-test-key');
  assert.equal(result.ok, true);
  assert.equal(result.text, '你好');
  assert.deepEqual(chunks, ['你', '你好']);
  assert.equal(result.inTokens, 30);
  assert.equal(result.outTokens, 2);
  const { totals } = context._modelUsageSummary(context.store.get('modelUsageByDay'), 0);
  assert.equal(totals.requests, 1);
  assert.equal(totals.cacheHit, 10);
});

test('Gemini tool calls use the Google OpenAI-compatible endpoint', async () => {
  let request;
  const tools = [{
    type: 'function',
    function: { name: 'example_tool', description: 'Example', parameters: { type: 'object', properties: {} } }
  }];
  const context = makeContext({
    fetch: async (url, options) => {
      request = { url, ...options, body: JSON.parse(options.body) };
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        text: async () => JSON.stringify({
          choices: [{
            message: {
              content: '',
              tool_calls: [{ id: 'call_1', function: { name: 'example_tool', arguments: '{"value":3}' } }]
            }
          }],
          usage: { prompt_tokens: 12, completion_tokens: 4, total_tokens: 16 }
        })
      };
    }
  });

  const result = await context.callLLM({
    api: {
      provider: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      key: 'AQ.test-key',
      model: 'models/gemini-2.5-flash'
    },
    system: '调用工具',
    messages: [{ role: 'user', content: '执行' }],
    tools,
    stream: true
  });

  assert.equal(request.url, 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions');
  assert.equal(request.headers.Authorization, 'Bearer AQ.test-key');
  assert.equal(request.body.model, 'gemini-2.5-flash');
  assert.equal(request.body.stream, false);
  assert.equal(request.body.stream_options, undefined);
  assert.deepEqual(jsonClone(request.body.messages), [
    { role: 'system', content: '调用工具' },
    { role: 'user', content: '执行' }
  ]);
  assert.deepEqual(jsonClone(request.body.tools), tools);
  assert.deepEqual(jsonClone(result.toolCalls), [{ id: 'call_1', name: 'example_tool', args: { value: 3 } }]);
});

test('Gemini model discovery filters non-generation models and strips models prefix', async () => {
  let request;
  const context = makeContext({
    fetch: async (url, options) => {
      request = { url, ...options };
      return {
        ok: true,
        status: 200,
        json: async () => ({
          models: [
            { name: 'models/gemini-2.5-pro', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent', 'countTokens'] },
            { name: 'models/text-embedding-004', supportedGenerationMethods: ['embedContent'] }
          ]
        })
      };
    }
  });

  const models = await context.fetchModels({ provider: 'gemini', key: 'AQ.test-key', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/' }, { throwOnError: true });
  assert.equal(request.url, 'https://generativelanguage.googleapis.com/v1beta/models');
  assert.equal(request.headers['x-goog-api-key'], 'AQ.test-key');
  assert.equal(request.headers.Authorization, undefined);
  assert.deepEqual(jsonClone(models), ['gemini-2.5-flash', 'gemini-2.5-pro']);
});
