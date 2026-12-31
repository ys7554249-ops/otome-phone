import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { BindingService } from '../src/bindings.mjs';
import { loadBridgeConfig } from '../src/config.mjs';
import { EventStreamService } from '../src/events.mjs';
import { createBridgeServer } from '../src/server.mjs';
import { BridgeStateStore } from '../src/state-store.mjs';

async function setup(nowRef = { now: 1_700_000_000_000 }) {
  const stateDir = await mkdtemp(path.join(os.tmpdir(), 'bridge-events-'));
  const config = await loadBridgeConfig({
    envPath: path.join(process.cwd(), 'missing-test.env'),
    processEnv: {
      BRIDGE_STATE_DIR: stateDir,
      BRIDGE_CLIENT_TOKEN: 'client-token'
    }
  });
  const store = new BridgeStateStore({ stateDir, now: () => nowRef.now });
  const bindings = new BindingService({ store, config, now: () => nowRef.now });
  const events = new EventStreamService({
    store,
    now: () => nowRef.now,
    pollIntervalMs: 20,
    heartbeatIntervalMs: 500
  });
  return { stateDir, config, store, bindings, events };
}

async function readFrame(reader, timeoutMs = 2000) {
  const decoder = new TextDecoder();
  const startedAt = Date.now();
  let buffer = '';
  while (Date.now() - startedAt < timeoutMs) {
    const result = await Promise.race([
      reader.read(),
      new Promise((resolve) => setTimeout(() => resolve({ timeout: true }), timeoutMs))
    ]);
    if (result.timeout) break;
    if (result.done) break;
    buffer += decoder.decode(result.value, { stream: true });
    const boundary = buffer.indexOf('\n\n');
    if (boundary >= 0) return buffer.slice(0, boundary);
  }
  throw new Error(`Timed out waiting for SSE frame: ${buffer}`);
}

async function readEvent(reader, timeoutMs = 2000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    const frame = await readFrame(reader, Math.max(10, timeoutMs - (Date.now() - startedAt)));
    if (/^id:/m.test(frame)) return frame;
  }
  throw new Error('Timed out waiting for SSE event');
}

test('event stream requires client auth, resumes after Last-Event-ID and replays queued events', async () => {
  const { config, store, bindings, events } = await setup();
  const server = createBridgeServer({ ...config, store, bindings, events });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  let firstReader;
  try {
    const unauthorized = await fetch(`${baseUrl}/api/client/events`);
    assert.equal(unauthorized.status, 401);

    for (let index = 0; index < 3; index += 1) {
      await bindings.appendInboxEvent({
        kind: 'wechat-inbound',
        idempotencyKey: `in-${index}`,
        expiresAt: 1_700_000_100_000,
        payload: { providerMessageId: `msg-${index}`, text: `text-${index}` }
      });
    }
    const allEvents = (await store.read('inbox')).events;
    assert.equal(allEvents.length, 3);
    await bindings.acknowledgeEvent({
      eventId: allEvents[0].eventId,
      idempotencyKey: allEvents[0].idempotencyKey,
      result: { accepted: true }
    });

    const response = await fetch(`${baseUrl}/api/client/events?kinds=wechat-inbound`, {
      headers: {
        authorization: 'Bearer client-token',
        'last-event-id': allEvents[2].eventId
      }
    });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /text\/event-stream/);
    firstReader = response.body.getReader();
    const first = await readEvent(firstReader);
    assert.match(first, new RegExp(`id: ${allEvents[1].eventId}`));
    assert.match(first, /event: wechat\.inbound/);
    assert.match(first, /msg-1/);

    await bindings.appendInboxEvent({
      kind: 'mcp.request',
      idempotencyKey: 'ignored-by-filter',
      expiresAt: 1_700_000_100_000,
      payload: { operation: 'list_roles' }
    });
    await bindings.appendInboxEvent({
      kind: 'wechat-inbound',
      idempotencyKey: 'in-live',
      expiresAt: 1_700_000_100_000,
      payload: { providerMessageId: 'msg-live', text: 'live' }
    });
    const second = await readEvent(firstReader);
    assert.match(second, /msg-live/);
  } finally {
    await firstReader?.cancel().catch(() => {});
    events.closeAll();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('expired queued events are not delivered to a new stream', async () => {
  const clock = { now: 1_700_000_000_000 };
  const { config, store, bindings, events } = await setup(clock);
  await bindings.appendInboxEvent({
    kind: 'wechat-inbound',
    idempotencyKey: 'expired-inbound',
    expiresAt: clock.now + 1,
    payload: { providerMessageId: 'expired' }
  });
  clock.now += 10;
  const server = createBridgeServer({ ...config, store, bindings, events });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  let reader;
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/client/events`, {
      headers: { authorization: 'Bearer client-token' }
    });
    reader = response.body.getReader();
    await assert.rejects(readEvent(reader, 150), /Timed out/);
    const event = (await store.read('inbox')).events[0];
    assert.equal(event.state, 'expired');
  } finally {
    await reader?.cancel().catch(() => {});
    events.closeAll();
    await new Promise((resolve) => server.close(resolve));
  }
});
