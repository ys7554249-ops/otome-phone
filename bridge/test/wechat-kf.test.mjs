import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { loadBridgeConfig } from '../src/config.mjs';
import { createBridgeServer } from '../src/server.mjs';
import { BridgeStateStore } from '../src/state-store.mjs';
import {
  decryptCallbackPayload,
  encryptCallbackPayload,
  hashSorted,
  parseCallbackXml,
  verifyCallbackSignature,
  WeChatKfService
} from '../src/wechat-kf.mjs';

const ENCODING_AES_KEY = 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG';
const WECHAT = {
  corpId: 'ww-test-corp',
  corpSecret: 'test-corp-secret',
  token: 'callback-token',
  encodingAesKey: ENCODING_AES_KEY,
  openKfId: 'wk-test'
};

function callbackXml(overrides = {}) {
  const fields = {
    ToUserName: WECHAT.corpId,
    CreateTime: '1700000000',
    MsgType: 'event',
    Event: 'kf_msg_or_event',
    Token: 'sync-token',
    OpenKfId: WECHAT.openKfId,
    ...overrides
  };
  return `<xml>${Object.entries(fields)
    .map(([key, value]) => `<${key}><![CDATA[${value}]]></${key}>`)
    .join('')}</xml>`;
}

async function makeConfig(overrides = {}) {
  return loadBridgeConfig({
    envPath: path.join(process.cwd(), 'missing-test.env'),
    processEnv: {
      BRIDGE_CLIENT_TOKEN: 'client-token',
      BRIDGE_ADMIN_TOKEN: 'admin-token',
      BRIDGE_ROLE_TOKEN: 'role-token',
      WECHAT_KF_CORP_ID: WECHAT.corpId,
      WECHAT_KF_CORP_SECRET: WECHAT.corpSecret,
      WECHAT_KF_TOKEN: WECHAT.token,
      WECHAT_KF_ENCODING_AES_KEY: WECHAT.encodingAesKey,
      WECHAT_KF_OPEN_KF_ID: WECHAT.openKfId,
      WECHAT_KF_API_BASE_URL: 'https://wechat.test',
      ...overrides
    }
  });
}

async function withServer(config, callback) {
  const server = createBridgeServer(config);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const { port } = server.address();
    await callback(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

function signedQuery(value) {
  const timestamp = '1700000000';
  const nonce = 'nonce-1';
  return new URLSearchParams({
    timestamp,
    nonce,
    msg_signature: verifySignatureFor(WECHAT.token, timestamp, nonce, value)
  });
}

function verifySignatureFor(token, timestamp, nonce, encrypted) {
  return hashSorted(token, timestamp, nonce, encrypted);
}

test('callback cryptography follows WeCom sorted SHA1 and AES payload layout', () => {
  const xml = callbackXml();
  const encrypted = encryptCallbackPayload(ENCODING_AES_KEY, xml, WECHAT.corpId);
  const decrypted = decryptCallbackPayload(ENCODING_AES_KEY, encrypted);
  assert.equal(decrypted.xml, xml);
  assert.equal(decrypted.receiveId, WECHAT.corpId);
  assert.equal(parseCallbackXml(xml).event, 'kf_msg_or_event');
  assert.equal(parseCallbackXml(xml).openKfId, WECHAT.openKfId);

  const timestamp = '1700000000';
  const nonce = 'nonce';
  const signature = hashSorted(WECHAT.token, timestamp, nonce, encrypted);
  assert.equal(verifyCallbackSignature({
    token: WECHAT.token,
    timestamp,
    nonce,
    encrypted,
    signature
  }), true);
  assert.equal(verifyCallbackSignature({
    token: WECHAT.token,
    timestamp,
    nonce,
    encrypted,
    signature: 'bad'
  }), false);
});

test('GET callback verifies and returns decrypted echostr, while bad signature is rejected', async () => {
  const config = await makeConfig();
  await withServer(config, async (baseUrl) => {
    const encrypted = encryptCallbackPayload(ENCODING_AES_KEY, 'verification-echo', WECHAT.corpId);
    const query = signedQuery(encrypted);
    const response = await fetch(`${baseUrl}/wechat/kf/callback?${query}&echostr=${encodeURIComponent(encrypted)}`);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), 'verification-echo');

    const rejected = await fetch(`${baseUrl}/wechat/kf/callback?timestamp=1&nonce=1&msg_signature=bad&echostr=${encodeURIComponent(encrypted)}`);
    assert.equal(rejected.status, 403);
    const body = await rejected.json();
    assert.equal(body.error.code, 'callback_signature_invalid');
  });
});

test('POST callback acknowledges after durable retrieval event enqueue', async () => {
  const stateDir = await mkdtemp(path.join(os.tmpdir(), 'bridge-wechat-'));
  const config = await makeConfig();
  config.stateDir = stateDir;
  const store = new BridgeStateStore({ stateDir });
  let syncCalls = 0;
  const wechatKf = new WeChatKfService({
    store,
    config,
    fetchImpl: async (url) => {
      syncCalls += 1;
      if (String(url).includes('/gettoken')) {
        return new Response(JSON.stringify({ access_token: 'token-1', expires_in: 7200 }), { status: 200 });
      }
      return new Response(JSON.stringify({
        errcode: 0,
        next_cursor: 'cursor-1',
        has_more: 0,
        msg_list: []
      }), { status: 200 });
    },
    logger: { error() {} }
  });

  await withServer({ ...config, store, wechatKf }, async (baseUrl) => {
    const encrypted = encryptCallbackPayload(ENCODING_AES_KEY, callbackXml(), WECHAT.corpId);
    const query = signedQuery(encrypted);
    const response = await fetch(`${baseUrl}/wechat/kf/callback?${query}`, {
      method: 'POST',
      headers: { 'content-type': 'text/xml' },
      body: `<xml><Encrypt><![CDATA[${encrypted}]]></Encrypt></xml>`
    });
    assert.equal(response.status, 200);
    assert.equal(await response.text(), 'success');
    const inbox = await store.read('inbox');
    assert.equal(inbox.events.length, 1);
    assert.equal(inbox.events[0].kind, 'wechat-retrieval');
    assert.equal(inbox.events[0].state, 'queued');
    await wechatKf.close();
    assert.equal(syncCalls, 2);
  });
});

test('duplicate callbacks and repeated sync deduplicate by provider message id', async () => {
  const stateDir = await mkdtemp(path.join(os.tmpdir(), 'bridge-wechat-'));
  const config = await makeConfig();
  config.stateDir = stateDir;
  const store = new BridgeStateStore({ stateDir });
  const message = {
    msgid: 'msg-1',
    open_kfid: WECHAT.openKfId,
    external_userid: 'wx-user-1',
    send_time: 1700000000,
    origin: 3,
    msgtype: 'text',
    text: { content: 'hello' }
  };
  let msgList = [message];
  let cursor = 'cursor-1';
  const wechatKf = new WeChatKfService({
    store,
    config,
    fetchImpl: async (url) => {
      if (String(url).includes('/gettoken')) {
        return new Response(JSON.stringify({ access_token: 'token-1', expires_in: 7200 }), { status: 200 });
      }
      return new Response(JSON.stringify({
        errcode: 0,
        next_cursor: cursor,
        has_more: 0,
        msg_list: msgList
      }), { status: 200 });
    },
    logger: { error() {} }
  });

  await wechatKf.syncMessages();
  msgList = [message];
  cursor = 'cursor-2';
  await wechatKf.syncMessages();
  const inbox = await store.read('inbox');
  assert.equal(inbox.events.length, 1);
  assert.equal(inbox.events[0].payload.text, 'hello');
  assert.equal((await store.read('wechat')).cursor, 'cursor-2');
  assert.deepEqual((await store.read('wechat')).seenMessageIds, ['msg-1']);

  msgList = [{
    msgid: 'msg-2',
    open_kfid: WECHAT.openKfId,
    external_userid: 'wx-user-1',
    send_time: 1700000001,
    msgtype: 'image',
    image: { media_id: 'm-1' }
  }];
  await wechatKf.syncMessages();
  const nextInbox = await store.read('inbox');
  assert.equal(nextInbox.events.length, 2);
  assert.equal(nextInbox.events[1].payload.type, 'unsupported');
  assert.equal(nextInbox.events[1].payload.rawType, 'image');
});

test('failed sync keeps cursor unchanged and leaves retrieval event retryable', async () => {
  const stateDir = await mkdtemp(path.join(os.tmpdir(), 'bridge-wechat-'));
  const config = await makeConfig();
  config.stateDir = stateDir;
  const store = new BridgeStateStore({ stateDir });
  await store.update('wechat', (data) => ({ ...data, cursor: 'old-cursor' }));
  let fail = true;
  const wechatKf = new WeChatKfService({
    store,
    config,
    fetchImpl: async (url) => {
      if (String(url).includes('/gettoken')) {
        return new Response(JSON.stringify({ access_token: 'token-1', expires_in: 7200 }), { status: 200 });
      }
      if (fail) return new Response('unavailable', { status: 503 });
      return new Response(JSON.stringify({ errcode: 0, next_cursor: 'new-cursor', has_more: 0, msg_list: [] }), { status: 200 });
    },
    logger: { error() {} }
  });

  const eventId = await wechatKf.enqueueRetrievalEvent({
    openKfId: WECHAT.openKfId,
    token: 'sync-token',
    createTime: 1700000000
  }, 'req-1');
  wechatKf.scheduleSync(eventId);
  await wechatKf.syncInFlight;
  const inbox = await store.read('inbox');
  assert.equal(inbox.events[0].state, 'queued');
  assert.equal(inbox.events[0].lastErrorCode, 'wechat_unavailable');
  assert.equal(inbox.events[0].attempts, 1);
  assert.equal((await store.read('wechat')).cursor, 'old-cursor');
  await wechatKf.close();
});

test('failed retrieval retry preserves its event id and idempotency key', async () => {
  const config = await makeConfig();
  const store = new BridgeStateStore({ stateDir: await mkdtemp(path.join(os.tmpdir(), 'wechat-retry-')) });
  await store.init();
  const now = Date.now();
  await store.update('inbox', (data) => ({
    ...data,
    events: [...data.events, {
      eventId: 'retrieval-1', kind: 'wechat-retrieval', idempotencyKey: 'original-callback',
      state: 'failed', attempts: 5, retryable: true, expiresAt: now + 60_000,
      payload: {}, createdAt: now, updatedAt: now
    }]
  }));
  const service = new WeChatKfService({ store, config, fetchImpl: async () => new Response(JSON.stringify({ access_token: 'token', expires_in: 7200 })) });
  const queued = await service.retryFailed('retrieval-1');
  assert.equal(queued.eventId, 'retrieval-1');
  assert.equal(queued.idempotencyKey, 'original-callback');
  assert.equal(queued.state, 'queued');
  await service.close();
});
