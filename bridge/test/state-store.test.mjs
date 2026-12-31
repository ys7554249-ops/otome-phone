import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { BridgeStateStore, BridgeStorageError } from '../src/state-store.mjs';

async function tempStateDir() {
  return mkdtemp(path.join(os.tmpdir(), 'bridge-state-'));
}

test('stored collections are split into files and missing files use defaults', async () => {
  const stateDir = await tempStateDir();
  const store = new BridgeStateStore({ stateDir });

  assert.deepEqual(await store.read('bindings'), { bindings: [], usedCodes: [] });
  assert.deepEqual(await store.read('inbox'), { events: [], providerMessageIndex: {} });
  assert.deepEqual(await store.read('wechat'), {
    cursor: '',
    seenMessageIds: [],
    outbound: []
  });

  await store.update('bindings', (data) => ({
    ...data,
    bindings: [{ bindingId: 'binding-1' }]
  }));
  await store.update('inbox', () => ({
    events: [{ eventId: 'event-1', state: 'queued' }]
  }));
  await store.update('wechat', (data) => ({ ...data, cursor: 'cursor-1' }));

  assert.deepEqual((await readdir(stateDir)).sort(), [
    'bindings.json',
    'inbox.json',
    'wechat.json'
  ]);
});

test('serialized updates preserve concurrent writes to the same collection', async () => {
  const stateDir = await tempStateDir();
  const store = new BridgeStateStore({ stateDir });

  await Promise.all([
    store.update('inbox', (data) => ({
      events: [...data.events, { eventId: 'event-1', state: 'queued' }]
    })),
    store.update('inbox', (data) => ({
      events: [...data.events, { eventId: 'event-2', state: 'queued' }]
    }))
  ]);

  assert.deepEqual(
    (await store.read('inbox')).events.map((event) => event.eventId),
    ['event-1', 'event-2']
  );
});

test('failed atomic rename leaves the previous state intact and remains retryable', async () => {
  const stateDir = await tempStateDir();
  let failRename = false;
  const store = new BridgeStateStore({
    stateDir,
    fs: {
      async rename(source, destination) {
        if (failRename) {
          const error = new Error('simulated atomic replacement failure');
          error.code = 'EIO';
          throw error;
        }
        const { rename } = await import('node:fs/promises');
        return rename(source, destination);
      }
    }
  });

  await store.update('bindings', (data) => ({
    ...data,
    bindings: [{ bindingId: 'original' }]
  }));

  failRename = true;
  await assert.rejects(
    store.update('bindings', (data) => ({
      ...data,
      bindings: [...data.bindings, { bindingId: 'failed-write' }]
    })),
    (error) => {
      assert.ok(error instanceof BridgeStorageError);
      assert.equal(error.code, 'storage_failure');
      assert.equal(error.operation, 'write');
      assert.equal(error.collection, 'bindings');
      assert.equal(error.causeCode, 'EIO');
      assert.equal(error.retryable, true);
      return true;
    }
  );

  const onDisk = JSON.parse(await readFile(path.join(stateDir, 'bindings.json'), 'utf8'));
  assert.deepEqual(onDisk.bindings, [{ bindingId: 'original' }]);

  failRename = false;
  const saved = await store.update('bindings', (data) => ({
    ...data,
    bindings: [...data.bindings, { bindingId: 'retry' }]
  }));
  assert.deepEqual(saved.bindings.map((item) => item.bindingId), ['original', 'retry']);
  const files = await readdir(stateDir);
  assert.equal(files.some((name) => name.endsWith('.tmp')), false);
});

test('malformed state files are reported as storage failures', async () => {
  const stateDir = await tempStateDir();
  await writeFile(path.join(stateDir, 'wechat.json'), '{broken json');
  const store = new BridgeStateStore({ stateDir });

  await assert.rejects(store.read('wechat'), (error) => {
    assert.ok(error instanceof BridgeStorageError);
    assert.equal(error.operation, 'read');
    assert.equal(error.collection, 'wechat');
    assert.equal(error.code, 'storage_failure');
    assert.equal(error.retryable, true);
    return true;
  });
});

test('collection limits retain active items and trim terminal history by age and count', async () => {
  const stateDir = await tempStateDir();
  const now = 1_800_000_000_000;
  const store = new BridgeStateStore({
    stateDir,
    now: () => now,
    limits: {
      usedCodes: { maxCount: 2, maxAgeMs: 1000 },
      inboxTerminal: { maxCount: 2, maxAgeMs: 1000 },
      seenMessageIds: { maxCount: 3 },
      outboundTerminal: { maxCount: 2, maxAgeMs: 1000 }
    }
  });

  const bindings = await store.update('bindings', () => ({
    bindings: [{ bindingId: 'active' }],
    usedCodes: [
      { codeHash: 'expired', usedAt: now - 2000 },
      { codeHash: 'old', usedAt: now - 900 },
      { codeHash: 'middle', usedAt: now - 800 },
      { codeHash: 'new', usedAt: now - 700 }
    ]
  }));
  assert.deepEqual(bindings.bindings, [{ bindingId: 'active' }]);
  assert.deepEqual(bindings.usedCodes.map((item) => item.codeHash), ['middle', 'new']);

  const inbox = await store.update('inbox', () => ({
    events: [
      { eventId: 'active', state: 'queued', createdAt: now - 5000 },
      { eventId: 'expired-terminal', state: 'expired', completedAt: now - 2000 },
      { eventId: 'old-terminal', state: 'acknowledged', completedAt: now - 900 },
      { eventId: 'middle-terminal', state: 'failed', completedAt: now - 800 },
      { eventId: 'new-terminal', state: 'acknowledged', completedAt: now - 700 }
    ]
  }));
  assert.deepEqual(
    inbox.events.map((event) => event.eventId),
    ['active', 'middle-terminal', 'new-terminal']
  );

  const wechat = await store.update('wechat', () => ({
    cursor: 'retained-cursor',
    seenMessageIds: ['m1', 'm2', 'm3', 'm4', 'm5'],
    outbound: [
      { outboundId: 'queued', state: 'queued', createdAt: now - 5000 },
      { outboundId: 'expired', state: 'expired', sentAt: now - 2000 },
      { outboundId: 'old', state: 'sent', sentAt: now - 900 },
      { outboundId: 'middle', state: 'sent', sentAt: now - 800 },
      { outboundId: 'new', state: 'sent', sentAt: now - 700 }
    ]
  }));
  assert.equal(wechat.cursor, 'retained-cursor');
  assert.deepEqual(wechat.seenMessageIds, ['m3', 'm4', 'm5']);
  assert.deepEqual(
    wechat.outbound.map((item) => item.outboundId),
    ['queued', 'middle', 'new']
  );
});
