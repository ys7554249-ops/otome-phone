import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { BindingService } from '../src/bindings.mjs';
import { loadBridgeConfig } from '../src/config.mjs';
import { OutboundDeliveryService } from '../src/outbound.mjs';
import { createBridgeServer } from '../src/server.mjs';
import { BridgeStateStore } from '../src/state-store.mjs';
import { WeChatKfService } from '../src/wechat-kf.mjs';

const ROLE = { characterId: 'char-1', personaId: 'persona-1', greeting: 1 };

async function setup({ nowRef = { now: 1_700_000_000_000 }, sendHandler = null } = {}) {
  const stateDir = await mkdtemp(path.join(os.tmpdir(), 'bridge-outbound-'));
  const config = await loadBridgeConfig({
    envPath: path.join(process.cwd(), 'missing-test.env'),
    processEnv: {
      BRIDGE_STATE_DIR: stateDir,
      BRIDGE_CLIENT_TOKEN: 'client-token',
      WECHAT_KF_CORP_ID: 'ww-corp',
      WECHAT_KF_CORP_SECRET: 'corp-secret',
      WECHAT_KF_TOKEN: 'callback-token',
      WECHAT_KF_ENCODING_AES_KEY: 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG',
      WECHAT_KF_OPEN_KF_ID: 'wk-test',
      WECHAT_KF_API_BASE_URL: 'https://wechat.test'
    }
  });
  const store = new BridgeStateStore({ stateDir, now: () => nowRef.now });
  const bindings = new BindingService({ store, config, now: () => nowRef.now });
  const requests = [];
  const fetchImpl = async (url, options) => {
    requests.push({ url: String(url), body: options?.body ? JSON.parse(options.body) : null });
    if (String(url).includes('/gettoken')) {
      return new Response(JSON.stringify({ access_token: 'access-token', expires_in: 7200 }), { status: 200 });
    }
    if (sendHandler) return sendHandler(requests, options);
    return new Response(JSON.stringify({ errcode: 0, errmsg: 'ok', msgid: 'provider-msg-1' }), { status: 200 });
  };
  const wechatKf = new WeChatKfService({ store, config, fetchImpl, now: () => nowRef.now, logger: { error() {} } });
  const service = new OutboundDeliveryService({
    store,
    config,
    bindings,
    wechatKf,
    now: () => nowRef.now,
    logger: { error() {} }
  });
  const code = await bindings.createBindingCode({ roleScope: ROLE });
  const bound = await bindings.consumeBindingCode({
    code: code.code,
    openKfId: 'wk-test',
    externalUserId: 'wx-user'
  });
  await bindings.routeInbound({
    provider: 'wechat-kf',
    openKfId: 'wk-test',
    externalUserId: 'wx-user',
    providerMessageId: 'in-1',
    receivedAt: nowRef.now,
    type: 'text',
    text: 'hello',
    rawType: 'text'
  });
  return { service, bindings, store, config, wechatKf, bound: bound.binding, requests };
}

test('reply requires idempotency key, active binding, non-empty text and returns prior result', async () => {
  const { service, bound, requests } = await setup();
  await assert.rejects(
    service.enqueueReply({ bindingId: bound.bindingId, parts: [{ text: 'hi' }] }),
    (error) => error.code === 'idempotency_key_required'
  );
  await assert.rejects(
    service.enqueueReply({ idempotencyKey: 'x', bindingId: bound.bindingId, parts: [] }),
    (error) => error.code === 'invalid_reply'
  );
  await assert.rejects(
    service.enqueueReply({ idempotencyKey: 'x', bindingId: 'missing', parts: [{ text: 'hi' }] }),
    (error) => error.code === 'binding_not_found'
  );
  const input = {
    idempotencyKey: 'reply-1',
    bindingId: bound.bindingId,
    inboundMessageId: 'in-1',
    parts: [{ text: '你好' }]
  };
  const first = await service.enqueueReply(input);
  const second = await service.enqueueReply(input);
  assert.equal(first.outboundId, second.outboundId);
  await service.processQueued();
  assert.equal(requests.filter((request) => request.url.includes('/send_msg')).length, 1);
});

test('outbound transitions queued to sent and stores provider id and sent text', async () => {
  const { service, bound, store } = await setup();
  const saved = await service.enqueueReply({
    idempotencyKey: 'reply-2',
    bindingId: bound.bindingId,
    inboundMessageId: 'in-1',
    localMessageIds: ['local-1'],
    parts: [{ text: '第一条' }, { text: '第二条' }]
  });
  assert.equal(saved.state, 'queued');
  await service.processQueued();
  const outbound = (await store.read('wechat')).outbound.find((item) => item.outboundId === saved.outboundId);
  assert.equal(outbound.state, 'sent');
  assert.equal(outbound.providerMessageId, 'provider-msg-1');
  assert.equal(outbound.sentText, '第二条');
  assert.deepEqual(outbound.localMessageIds, ['local-1']);
});

test('provider quota and window errors mark replies expired without deleting local ids', async () => {
  const { service, bound, store } = await setup({
    sendHandler: async () => new Response(JSON.stringify({ errcode: 95001, errmsg: 'limit' }), { status: 200 })
  });
  const saved = await service.enqueueReply({
    idempotencyKey: 'reply-expired',
    bindingId: bound.bindingId,
    inboundMessageId: 'in-1',
    parts: [{ text: 'reply' }],
    localMessageIds: ['local-kept']
  });
  await service.processQueued();
  const outbound = (await store.read('wechat')).outbound.find((item) => item.outboundId === saved.outboundId);
  assert.equal(outbound.state, 'expired');
  assert.equal(outbound.errorCode, 'wechat_delivery_expired');
  assert.deepEqual(outbound.localMessageIds, ['local-kept']);
  const receipt = (await store.read('inbox')).events.find(event => event.kind === 'wechat.delivery');
  assert.deepEqual(receipt.payload, {
    bindingId: bound.bindingId, inboundMessageId: 'in-1', localMessageIds: ['local-kept'], roleScope: ROLE, state: 'expired'
  });
});

test('manual retry resumes after already accepted parts without duplicating them', async () => {
  const { service, bound, store, requests } = await setup();
  const saved = await service.enqueueReply({
    idempotencyKey: 'multi-part-retry', bindingId: bound.bindingId,
    parts: [{ text: 'accepted once' }, { text: 'retry this part' }]
  });
  await store.update('wechat', (data) => ({
    ...data,
    outbound: data.outbound.map((item) => item.outboundId === saved.outboundId
      ? { ...item, state: 'failed', attempts: 5, sentParts: 1, providerMessageId: 'accepted-part', retryable: true, errorCode: 'wechat_unavailable' }
      : item)
  }));
  await service.retryFailed(saved.outboundId);
  await service.processQueued();
  const outbound = (await store.read('wechat')).outbound.find((item) => item.outboundId === saved.outboundId);
  assert.equal(outbound.state, 'sent');
  assert.equal(requests.filter((request) => request.url.includes('/send_msg')).length, 1);
  assert.equal(outbound.sentParts, 2);
  await service.close();
});

test('an inbound reply uses the provider timestamp and expires without sending', async () => {
  const nowRef = { now: 1_700_000_000_000 };
  const { service, bindings, bound, store, requests } = await setup({ nowRef });
  const receivedAt = nowRef.now - 49 * 60 * 60 * 1000;
  await bindings.routeInbound({ openKfId: 'wk-test', externalUserId: 'wx-user', providerMessageId: 'old', receivedAt, type: 'text', text: 'old' });
  const reply = await service.enqueueReply({ idempotencyKey: 'old-reply', bindingId: bound.bindingId, inboundMessageId: 'old', parts: [{ text: 'reply' }], localMessageIds: ['kept'] });
  assert.equal(reply.deadline, receivedAt + 48 * 60 * 60 * 1000);
  await service.processQueued();
  assert.equal((await store.read('wechat')).outbound[0].errorCode, 'delivery_window_expired');
  assert.equal(requests.length, 0);
});

test('bounded retries stop at failed and retry keeps the original idempotency key', async () => {
  const clock = { now: 1_700_000_000_000 };
  const { service, bound, store } = await setup({
    nowRef: clock,
    sendHandler: async () => new Response(JSON.stringify({ errcode: 45009, errmsg: 'busy' }), { status: 200 })
  });
  const saved = await service.enqueueReply({
    idempotencyKey: 'reply-retry',
    bindingId: bound.bindingId,
    parts: [{ text: 'retry me' }]
  });
  await service.processQueued();
  let outbound = (await store.read('wechat')).outbound.find((item) => item.outboundId === saved.outboundId);
  assert.equal(outbound.state, 'queued');
  assert.equal(service.retryTimer !== null, true);

  for (let attempt = 0; attempt < 4; attempt += 1) {
    clock.now += 60_001;
    await service.processQueued();
  }
  outbound = (await store.read('wechat')).outbound.find((item) => item.outboundId === saved.outboundId);
  assert.equal(outbound.state, 'failed');
  assert.equal(outbound.idempotencyKey, saved.idempotencyKey);
  assert.equal(outbound.retryable, true);
  const queued = await service.retryFailed(saved.outboundId);
  assert.equal(queued.idempotencyKey, saved.idempotencyKey);
  assert.equal(queued.state, 'queued');
  assert.equal(queued.retryBase, queued.attempts);
  assert.equal(queued.retryable, true);
  assert.equal(queued.nextAttemptAt, clock.now);
  await service.close();
});

test('HTTP reply endpoint requires client scope, queues the reply and returns idempotent result', async () => {
  const { store, config, wechatKf, bound } = await setup();
  const outbound = new OutboundDeliveryService({
    store,
    config,
    bindings: new BindingService({ store, config }),
    wechatKf,
    logger: { error() {} }
  });
  const server = createBridgeServer({ ...config, store, wechatKf, outbound });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    const body = JSON.stringify({
      idempotencyKey: 'http-reply-1',
      bindingId: bound.bindingId,
      parts: [{ text: '来自接口的回复' }]
    });
    const unauthorized = await fetch(`${baseUrl}/api/client/wechat/replies`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body
    });
    assert.equal(unauthorized.status, 401);

    const sent = await fetch(`${baseUrl}/api/client/wechat/replies`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer client-token',
        'content-type': 'application/json'
      },
      body
    });
    const payload = await sent.json();
    assert.equal(sent.status, 201);
    assert.equal(payload.ok, true);
    assert.equal(payload.data.reply.state, 'queued');

    const repeated = await fetch(`${baseUrl}/api/client/wechat/replies`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer client-token',
        'content-type': 'application/json'
      },
      body
    });
    const repeatedPayload = await repeated.json();
    assert.equal(repeatedPayload.data.reply.outboundId, payload.data.reply.outboundId);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await outbound.close();
    await wechatKf.close();
  }
});
