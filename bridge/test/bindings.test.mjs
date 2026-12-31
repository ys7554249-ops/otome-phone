import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { BindingService } from '../src/bindings.mjs';
import { loadBridgeConfig } from '../src/config.mjs';
import { BridgeStateStore } from '../src/state-store.mjs';

const ROLE = { characterId: 'char-1', personaId: 'persona-1', greeting: 2 };

async function makeServices(nowRef = { now: 1_700_000_000_000 }, env = {}) {
  const stateDir = await mkdtemp(path.join(os.tmpdir(), 'bridge-bindings-'));
  const config = await loadBridgeConfig({
    envPath: path.join(process.cwd(), 'missing-test.env'),
    processEnv: {
      BRIDGE_STATE_DIR: stateDir,
      BRIDGE_BINDING_SECRET: 'binding-test-secret',
      WECHAT_KF_UNBOUND_POLICY: 'ignore',
      ...env
    }
  });
  const store = new BridgeStateStore({ stateDir, now: () => nowRef.now });
  const bindings = new BindingService({ store, config, now: () => nowRef.now });
  return { store, bindings, stateDir, config };
}

function message(overrides = {}) {
  return {
    provider: 'wechat-kf',
    openKfId: 'wk-test',
    externalUserId: 'wx-user-1',
    providerMessageId: 'msg-1',
    receivedAt: 1_700_000_000_000,
    type: 'text',
    text: 'hello',
    rawType: 'text',
    ...overrides
  };
}

test('binding code is hashed at rest, expires, and is consumed once', async () => {
  const clock = { now: 1_700_000_000_000 };
  const { store, bindings } = await makeServices(clock);
  const created = await bindings.createBindingCode({ roleScope: ROLE });
  assert.match(created.code, /^\d{6}$/);
  assert.equal(created.expiresAt, clock.now + 5 * 60 * 1000);
  const stored = await store.read('bindings');
  assert.equal(stored.usedCodes.length, 1);
  assert.notEqual(stored.usedCodes[0].codeHash, created.code);
  assert.equal(JSON.stringify(stored).includes(created.code), false);

  const bound = await bindings.consumeBindingCode({
    code: created.code,
    openKfId: 'wk-test',
    externalUserId: 'wx-user-1'
  });
  assert.equal(bound.status, 'bound');
  assert.deepEqual(bound.binding.roleScope, ROLE);

  const duplicate = await bindings.consumeBindingCode({
    code: created.code,
    openKfId: 'wk-test',
    externalUserId: 'wx-user-1'
  });
  assert.equal(duplicate.status, 'already_bound');

  const expired = await bindings.createBindingCode({ roleScope: ROLE, expiresInMs: 1000 });
  clock.now += 1001;
  const expiredResult = await bindings.consumeBindingCode({
    code: expired.code,
    openKfId: 'wk-test',
    externalUserId: 'wx-user-2'
  });
  assert.equal(expiredResult.status, 'expired');
  assert.equal(expiredResult.binding, null);
});

test('concurrent code consumption creates at most one binding', async () => {
  const { bindings } = await makeServices();
  const created = await bindings.createBindingCode({ roleScope: ROLE });
  const results = await Promise.all([
    bindings.consumeBindingCode({ code: created.code, openKfId: 'wk-test', externalUserId: 'wx-user-1' }),
    bindings.consumeBindingCode({ code: created.code, openKfId: 'wk-test', externalUserId: 'wx-user-1' })
  ]);
  assert.equal(results.filter((result) => result?.status === 'bound').length, 1);
  assert.equal(results.filter((result) => result?.status === 'already_bound').length, 1);
  assert.equal((await bindings.listBindings()).length, 1);
});

test('scope mismatch preserves previous mapping and creates binding.changed event', async () => {
  const { bindings, store } = await makeServices();
  const first = await bindings.createBindingCode({ roleScope: ROLE });
  const bound = await bindings.consumeBindingCode({
    code: first.code,
    openKfId: 'wk-test',
    externalUserId: 'wx-user-1'
  });
  const second = await bindings.createBindingCode({
    roleScope: { ...ROLE, characterId: 'char-2' }
  });
  const rejected = await bindings.consumeBindingCode({
    code: second.code,
    openKfId: 'wk-test',
    externalUserId: 'wx-user-1'
  });
  assert.equal(rejected.status, 'scope_mismatch');
  assert.equal(rejected.binding.bindingId, bound.binding.bindingId);
  assert.equal((await bindings.listBindings())[0].roleScope.characterId, 'char-1');
  const inbox = await store.read('inbox');
  assert.equal(inbox.events.some((event) => event.kind === 'binding.changed'), true);
});

test('revoked bindings keep history but stop routing new messages', async () => {
  const { bindings } = await makeServices();
  const created = await bindings.createBindingCode({ roleScope: ROLE });
  const bound = await bindings.consumeBindingCode({
    code: created.code,
    openKfId: 'wk-test',
    externalUserId: 'wx-user-1'
  });
  await bindings.revokeBinding(bound.binding.bindingId);
  const routed = await bindings.routeInbound(message());
  assert.equal(routed.action, 'ignored');
  assert.equal((await bindings.listBindings()).length, 1);
});

test('unknown senders follow static policy while bound text events serialize and queue', async () => {
  const { bindings, store } = await makeServices(undefined, {
    WECHAT_KF_UNBOUND_POLICY: 'reply',
    WECHAT_KF_UNBOUND_TEXT: '请先绑定角色'
  });
  const unbound = await bindings.routeInbound(message({ text: 'not-a-code' }));
  assert.equal(unbound.action, 'static_reply');
  assert.equal(unbound.text, '请先绑定角色');

  const created = await bindings.createBindingCode({ roleScope: ROLE });
  const bound = await bindings.consumeBindingCode({
    code: created.code,
    openKfId: 'wk-test',
    externalUserId: 'wx-user-1'
  });
  const routed = await bindings.routeInbound(message({ providerMessageId: 'msg-2', text: '你好' }));
  assert.equal(routed.action, 'queued');
  const next = await bindings.claimNextConversationEvent({
    openKfId: 'wk-test',
    externalUserId: 'wx-user-1'
  });
  assert.equal(next.eventId, routed.eventId);
  await bindings.withConversationTurn({
    bindingId: bound.binding.bindingId,
    run: async () => {
      await assert.rejects(
        bindings.withConversationTurn({
          bindingId: bound.binding.bindingId,
          run: async () => null
        }),
        (error) => error.code === 'role_turn_busy'
      );
      await bindings.acknowledgeNextConversationEvent({
        openKfId: 'wk-test',
        externalUserId: 'wx-user-1'
      });
    }
  });
  const inbox = await store.read('inbox');
  assert.equal(inbox.events.find((event) => event.eventId === routed.eventId).state, 'acknowledged');
});

test('turn locks expire and release for the next conversation turn', async () => {
  const clock = { now: 1_700_000_000_000 };
  const { bindings } = await makeServices(clock);
  const created = await bindings.createBindingCode({ roleScope: ROLE });
  const bound = await bindings.consumeBindingCode({
    code: created.code,
    openKfId: 'wk-test',
    externalUserId: 'wx-user-1'
  });
  await bindings.withConversationTurn({
    bindingId: bound.binding.bindingId,
    run: async () => null
  });
  clock.now += Number(bindings.config.roleTurnTimeoutMs) + 1;
  await bindings.withConversationTurn({
    bindingId: bound.binding.bindingId,
    run: async () => null
  });
});
