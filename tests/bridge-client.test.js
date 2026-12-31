const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const clientSource = fs.readFileSync(path.join(root, 'bridge-client.js'), 'utf8');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const prepareSource = fs.readFileSync(path.join(root, 'scripts', 'prepare-www.mjs'), 'utf8');

function loadClient(fetchImpl) {
  const context = {
    URL,
    AbortController,
    setTimeout,
    clearTimeout,
    fetch: fetchImpl || (async () => { throw new Error('unexpected fetch'); })
  };
  vm.createContext(context);
  vm.runInContext(clientSource, context);
  return context.OtomeBridgeClient;
}

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() { return body; }
  };
}

test('settings exposes the bridge connection center and includes its client script in packaging', () => {
  assert.match(html, /id="_bridgeCard"/);
  assert.match(html, /id="_bridge_save"/);
  assert.match(html, /id="_bridge_mcp"/);
  assert.match(html, /id="_bridge_role_mcp"/);
  assert.match(html, /id="_bridge_wechat"/);
  assert.match(html, /<script src="\.\/bridge-client\.js\?v=20261230-bridge-1"><\/script>/);
  assert.match(prepareSource, /'bridge-client\.js'/);
  assert.match(html, /'modelUsageByDay','bridge'/);
});

test('configuration normalizes defaults, trims URLs and masks saved tokens', () => {
  const Bridge = loadClient();
  assert.deepEqual(
    JSON.parse(JSON.stringify(Bridge.normalizeBridgeConfig())),
    JSON.parse(JSON.stringify(Bridge.DEFAULT_BRIDGE))
  );
  assert.equal(Bridge.normalizeBaseUrl(' https://bridge.example.com/api/ '), 'https://bridge.example.com/api');
  assert.throws(() => Bridge.normalizeBaseUrl('ftp://invalid'), /http/);
  assert.equal(Bridge.maskToken(''), '未填写');
  assert.equal(Bridge.maskToken('abcdef123456'), 'abc…456');
});

test('binding methods create, list and revoke via authenticated client endpoints', async () => {
  const requests = [];
  const Bridge = loadClient(async (url, options) => {
    requests.push({ url, options });
    if (options.method === 'POST') {
      return jsonResponse({
        ok: true,
        data: { code: '123456', expiresAt: 1700000000000, roleScope: { characterId: 'c1', personaId: 'p1', greeting: 0 } },
        error: null,
        requestId: 'req_create'
      }, 201);
    }
    if (options.method === 'DELETE') {
      return jsonResponse({ ok: true, data: { binding: { bindingId: 'bind_1', revokedAt: 2 } }, error: null, requestId: 'req_delete' });
    }
    return jsonResponse({
      ok: true,
      data: { bindings: [{ bindingId: 'bind_1', openKfId: 'kf_1', externalUserId: 'user_1' }] },
      error: null,
      requestId: 'req_list'
    });
  });
  const config = { baseUrl: 'https://bridge.example.com', clientToken: 'client-token' };
  const created = await Bridge.createBinding(config, { characterId: 'c1', personaId: 'p1', greeting: 0 });
  const listed = await Bridge.listBindings(config);
  const revoked = await Bridge.revokeBinding(config, 'bind/1');
  assert.equal(created.code, '123456');
  assert.equal(listed.length, 1);
  assert.equal(revoked.bindingId, 'bind_1');
  assert.equal(requests[0].url, 'https://bridge.example.com/api/client/bindings');
  assert.equal(requests[0].options.headers.authorization, 'Bearer client-token');
  assert.equal(JSON.parse(requests[0].options.body).roleScope.characterId, 'c1');
  assert.equal(requests[1].url, 'https://bridge.example.com/api/client/bindings');
  assert.equal(requests[1].options.method, 'GET');
  assert.equal(requests[2].url, 'https://bridge.example.com/api/client/bindings/bind%2F1');
  assert.equal(requests[2].options.method, 'DELETE');
});

test('connection test verifies health protocol first and sends client token only to status', async () => {
  const requests = [];
  const Bridge = loadClient(async (url, options) => {
    requests.push({ url, options });
    if (url.endsWith('/health')) {
      return jsonResponse({ ok: true, data: { status: 'ready', protocolVersion: 1 }, error: null, requestId: 'req_h' });
    }
    return jsonResponse({
      ok: true,
      data: { protocolVersion: 1, bridge: { connected: true }, features: {}, queues: { pendingEvents: 0, failedEvents: 0 } },
      error: null,
      requestId: 'req_s'
    });
  });
  const result = await Bridge.testConnection({
    enabled: true,
    baseUrl: 'https://bridge.example.com/',
    clientToken: 'client-token'
  });
  assert.equal(requests.length, 2);
  assert.equal(requests[0].url, 'https://bridge.example.com/health');
  assert.equal(requests[0].options.headers.authorization, undefined);
  assert.equal(requests[1].url, 'https://bridge.example.com/api/client/status');
  assert.equal(requests[1].options.headers.authorization, 'Bearer client-token');
  assert.equal(result.status.bridge.connected, true);
});

test('connection failures identify authentication and protocol mismatch without losing configuration', async () => {
  const networkBridge = loadClient(async () => { throw new TypeError('fetch failed'); });
  await assert.rejects(networkBridge.testConnection({
    baseUrl: 'https://bridge.example.com',
    clientToken: 'client-token'
  }), (error) => error.layer === 'network');

  const authBridge = loadClient(async (url) => url.endsWith('/health')
    ? jsonResponse({ ok: true, data: { protocolVersion: 1 }, error: null, requestId: 'h' })
    : jsonResponse({ ok: false, data: null, error: { code: 'unauthorized', message: 'Authentication failed', retryable: false }, requestId: 's' }, 401));
  await assert.rejects(authBridge.testConnection({
    baseUrl: 'https://bridge.example.com',
    clientToken: 'bad-token'
  }), (error) => error.statusCode === 401 && error.code === 'unauthorized' && error.layer === 'authentication');

  const versionBridge = loadClient(async () => jsonResponse({
    ok: true, data: { protocolVersion: 2 }, error: null, requestId: 'h'
  }));
  await assert.rejects(versionBridge.testConnection({
    baseUrl: 'https://bridge.example.com',
    clientToken: 'client-token'
  }), (error) => error.code === 'protocol_mismatch' && error.layer === 'protocol');
  const Bridge = loadClient();
  assert.equal(Bridge.describeBridgeError({ layer: 'network', message: 'fetch failed' }), '网络层：fetch failed');
  assert.equal(Bridge.describeBridgeError({ layer: 'authentication', message: 'denied', statusCode: 403 }), '客户端鉴权层：denied（HTTP 403）');
});

test('WeChat failure retry selects its own endpoint and keeps the bridge event identity', async () => {
  const requests = [];
  const Bridge = loadClient(async (url, options) => {
    requests.push({ url, options });
    return jsonResponse({ ok: true, data: { queued: true }, error: null, requestId: 'retry-1' });
  });
  await Bridge.retryWechatFailure({ baseUrl: 'https://bridge.example.com', clientToken: 'client-token' }, {
    id: 'evt/retrieval', kind: 'wechat-retrieval', retryable: true, idempotencyKey: 'keep-me'
  });
  await Bridge.retryWechatFailure({ baseUrl: 'https://bridge.example.com', clientToken: 'client-token' }, {
    id: 'outbound-1', kind: 'wechat-reply', retryable: true, idempotencyKey: 'keep-me'
  });
  await assert.rejects(Bridge.retryWechatFailure({ baseUrl: 'https://bridge.example.com', clientToken: 'client-token' }, {
    id: 'reply-1', kind: 'wechat-reply', retryable: false
  }), /不可重试/);
  assert.equal(requests[0].url, 'https://bridge.example.com/api/client/wechat/retrievals/evt%2Fretrieval/retry');
  assert.equal(requests[0].options.method, 'POST');
  assert.equal(requests[0].options.headers.authorization, 'Bearer client-token');
  assert.equal(requests[1].url, 'https://bridge.example.com/api/client/wechat/replies/outbound-1/retry');
});

test('normal export omits the bridge token while explicit credential selection keeps it', () => {
  const Bridge = loadClient();
  const config = { baseUrl: 'https://bridge.example.com', clientToken: 'secret-token', enabled: true };
  const normal = Bridge.exportBridgeConfig(config);
  assert.equal(normal.clientToken, undefined);
  const withCredentials = Bridge.exportBridgeConfig(config, { categories: ['credentials'] });
  assert.equal(withCredentials.clientToken, 'secret-token');
  assert.match(html, /if\(k === 'bridge'\) return;/);
  assert.match(html, /id="_ex_include_credentials"/);
  assert.match(html, /mergeImportedBridgeConfig\(currentBridge,val\)/);
  const merged = Bridge.mergeImportedBridgeConfig(
    { baseUrl: 'https://local.example.com', clientToken: 'local-token', enabled: true },
    { baseUrl: 'https://imported.example.com', clientToken: 'imported-token', enabled: false, mcpEnabled: true }
  );
  assert.equal(merged.baseUrl, 'https://imported.example.com');
  assert.equal(merged.clientToken, 'local-token');
  assert.equal(merged.enabled, false);
  assert.equal(merged.mcpEnabled, true);
});

test('event stream uses authenticated resume, filters feature switches and reports retries', async () => {
  const requests = [];
  let firstStream = true;
  const events = [];
  const reconnects = [];
  const encoder = new TextEncoder();
  const Bridge = loadClient(async (url, options) => {
    requests.push({ url, options });
    if (firstStream) {
      firstStream = false;
      return {
        ok: false,
        status: 503,
        async json() {
          return { ok: false, error: { code: 'bridge_unavailable', message: 'temporary outage' } };
        }
      };
    }
    return {
      ok: true,
      status: 200,
      body: {
        getReader() {
          let sent = false;
          return {
            async read() {
              if (sent) return { done: true, value: undefined };
              sent = true;
              return {
                done: false,
                value: encoder.encode(
                  'event: wechat.inbound\nid: evt_a\ndata: {"eventId":"evt_a","kind":"wechat-inbound"}\n\n' +
                  'event: mcp.request\nid: req_b\ndata: {"eventId":"req_b","kind":"mcp.request"}\n\n'
                )
              };
            },
            async cancel() {}
          };
        }
      }
    };
  });
  const stream = Bridge.createEventStream({
    baseUrl: 'https://bridge.example.com',
    clientToken: 'client-token',
    wechatEnabled: true,
    roleMcpEnabled: false,
    lastEventId: 'evt_prev'
  }, {
    onEvent(event) { events.push(event); },
    onReconnect(info) { reconnects.push(info); },
    onError() {}
  });
  await stream.feed('event: binding.changed\nid: bind_1\ndata: {"kind":"binding.changed"}\n\n');
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'binding.changed');
  assert.equal(stream.lastEventId, 'bind_1');
  stream.start();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(requests[0].url, 'https://bridge.example.com/api/client/events?kinds=wechat-inbound%2Cwechat-static-reply%2Cwechat.delivery%2Cbinding.changed');
  assert.equal(requests[0].options.headers.authorization, 'Bearer client-token');
  assert.equal(requests[0].options.headers['last-event-id'], 'bind_1');
  assert.equal(reconnects.length, 1);
  assert.equal(reconnects[0].attempt, 1);
  stream.stop();

  assert.throws(
    () => Bridge.createEventStream({ baseUrl: 'https://bridge.example.com', clientToken: '' }, {}),
    /令牌不能为空/
  );
});

test('acknowledgement and outbound reply posts use client auth and encoded event ids', async () => {
  const requests = [];
  const Bridge = loadClient(async (url, options) => {
    requests.push({ url, options });
    return jsonResponse({ ok: true, data: {}, error: null, requestId: 'req_1' }, 201);
  });
  await Bridge.acknowledgeEvent({ baseUrl: 'https://bridge.example.com', clientToken: 'client-token' }, 'evt/1', {
    result: { accepted: true, localMessageIds: ['m1'] }
  });
  await Bridge.postWechatReply({ baseUrl: 'https://bridge.example.com', clientToken: 'client-token' }, {
    idempotencyKey: 'reply-1',
    bindingId: 'bind_1',
    parts: [{ text: 'hello' }]
  });
  assert.equal(requests[0].url, 'https://bridge.example.com/api/client/events/evt%2F1/ack');
  assert.equal(requests[0].options.method, 'POST');
  assert.equal(requests[0].options.headers.authorization, 'Bearer client-token');
  assert.equal(requests[1].url, 'https://bridge.example.com/api/client/wechat/replies');
  assert.equal(requests[1].options.headers.authorization, 'Bearer client-token');
});

test('runtime refresh exposes queue and readiness snapshot fields', async () => {
  const Bridge = loadClient(async (url) => {
    if (url.endsWith('/health')) {
      return jsonResponse({ ok: true, data: { status: 'ready', protocolVersion: 1 }, error: null, requestId: 'h' });
    }
    return jsonResponse({
      ok: true,
      data: {
        protocolVersion: 1,
        bridge: { connected: true },
        features: {
          externalMcp: { ready: true, toolCount: 3 },
          roleMcp: { ready: true },
          wechatKf: { ready: true }
        },
        queues: { pendingEvents: 4, failedEvents: 2 }
      },
      error: null,
      requestId: 's'
    });
  });
  const snapshots = [];
  const runtime = Bridge.createClientRuntime({
    enabled: true,
    baseUrl: 'https://bridge.example.com',
    clientToken: 'client-token'
  }, { onState(snapshot) { snapshots.push(snapshot); } });
  const snapshot = await runtime.refresh();
  assert.equal(snapshot.connection, 'ready');
  assert.equal(snapshot.pendingEvents, 4);
  assert.equal(snapshot.failedEvents, 2);
  assert.equal(snapshot.toolCount, 3);
  assert.equal(snapshot.externalMcpReady, true);
  assert.equal(snapshot.roleMcpReady, true);
  assert.equal(snapshot.wechatReady, true);
  assert.ok(snapshots.length >= 1);
});

test('runtime reuses cached acknowledgements before handlers and stream ack state', async () => {
  let sends = 0;
  let inboundCalls = 0;
  const cache = {
    'bridgeEventAck:wechat-kf:kf:user:msg': { accepted: true, localMessageIds: ['m1'] }
  };
  const Bridge = loadClient(async () => { sends += 1; throw new Error('unexpected fetch'); });
  const runtime = Bridge.createClientRuntime({
    enabled: false,
    baseUrl: 'https://bridge.example.com',
    clientToken: 'client-token'
  }, {
    getAck(key) { return cache[key]; },
    setAck(key, value) { cache[key] = value; },
    onWechatInbound() { inboundCalls += 1; return { accepted: true }; }
  });
  const result = await runtime.dispatchEvent({
    type: 'wechat.inbound',
    eventId: 'evt_cached',
    data: { idempotencyKey: 'wechat-kf:kf:user:msg' }
  });
  assert.equal(result.accepted, true);
  assert.equal(inboundCalls, 0);
  assert.equal(sends, 0);
  assert.equal(runtime.lastEventId, 'evt_cached');
});

test('runtime leaves unaccepted events for replay and separates event errors from stream errors', async () => {
  let sends = 0;
  const Bridge = loadClient(async () => { sends += 1; throw new Error('unexpected fetch'); });
  const response = { accepted: false, acceptToBridge: false, reason: 'deferred' };
  const runtime = Bridge.createClientRuntime({
    enabled: false,
    baseUrl: 'https://bridge.example.com',
    clientToken: 'client-token'
  }, {
    onRoleMcpRequest() { return response; }
  });
  assert.equal(await runtime.dispatchEvent({
    type: 'mcp.request',
    eventId: 'req_deferred',
    data: { idempotencyKey: 'role-mcp:req_deferred' }
  }), response);
  assert.equal(sends, 0);
  assert.equal(runtime.lastEventId, '');

  const errors = [];
  const stream = Bridge.createEventStream({
    baseUrl: 'https://bridge.example.com',
    clientToken: 'client-token',
    wechatEnabled: true
  }, {
    onEvent() {},
    onError(error) { errors.push(error); }
  });
  await stream.feed('event: wechat.inbound\nid: evt_bad\ndata: not-json\n\n');
  assert.equal(errors[0].phase, 'event');
  assert.equal(errors[0].code, 'invalid_event');
});

test('role MCP parser fixes operation mode and preserves request identity and structured rejection', () => {
  const Bridge = loadClient(async () => { throw new Error('unexpected fetch'); });
  const parsed = Bridge.parseRoleMcpRequest({
    type: 'mcp.request',
    eventId: 'event-7',
    idempotencyKey: 'role-mcp:generate_role_reply:event-7',
    data: { payload: {
      operation: 'generate_role_reply',
      mode: 'read',
      roleScope: { characterId: 'c1', personaId: 'p1', greeting: 0 },
      arguments: { text: 'continue' },
      source: { client: 'external', requestId: 'client-request-4' },
      expiresAt: 12345
    } }
  });
  assert.equal(parsed.supported, true);
  assert.equal(parsed.mode, 'write');
  assert.equal(parsed.requestId, 'client-request-4');
  assert.equal(parsed.eventId, 'event-7');
  assert.equal(parsed.text, 'continue');
  assert.equal(parsed.expiresAt, 12345);
  assert.equal(Bridge.parseRoleMcpRequest({ operation: 'unknown' }).supported, false);
  const rejection = Bridge.roleMcpRejection('mcp_write_rejected', 'cancelled');
  assert.equal(rejection.accepted, false);
  assert.equal(rejection.errorCode, 'mcp_write_rejected');
  assert.equal(rejection.retryable, false);
  assert.equal(rejection.acceptToBridge, true);
});

test('runtime applies a WeChat delivery receipt before acknowledging and skips acknowledged duplicates', async () => {
  const calls = [];
  const cache = new Map();
  const Bridge = loadClient(async (url, options) => {
    calls.push([url, JSON.parse(options.body).result]);
    return new Response(JSON.stringify({ ok: true, data: { accepted: true } }));
  });
  const runtime = Bridge.createClientRuntime({ baseUrl: 'https://bridge.example.com', clientToken: 'test-client' }, {
    getAck: key => cache.get(key),
    setAck: (key, value) => cache.set(key, value),
    onWechatDelivery: event => calls.push(event.data.payload.state)
  });
  const event = { type: 'wechat.delivery', eventId: 'receipt-1', data: { payload: { state: 'expired' } } };
  await runtime.dispatchEvent(event);
  await runtime.dispatchEvent(event);
  assert.deepEqual(calls, ['expired', ['https://bridge.example.com/api/client/events/receipt-1/ack', { accepted: true }]]);
});
