const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');
const path = require('node:path');

test('service worker revalidates navigation, preserves POST and returns real offline failure', async () => {
  const listeners = {}, calls = [];
  const ctx = {
    self: { addEventListener: (type, fn) => { listeners[type] = fn; } }, Response,
    fetch: async (...args) => { calls.push(args); return new Response('current'); },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../sw.js'), 'utf8'), ctx);
  let response;
  listeners.fetch({ request: { method: 'GET', mode: 'navigate' }, respondWith: p => { response = p; } });
  assert.equal(await (await response).text(), 'current');
  assert.equal(calls[0][1].cache, 'no-cache');
  listeners.fetch({ request: { method: 'POST' }, respondWith: () => assert.fail('POST must pass through') });
  assert.equal(calls.length, 1);
  ctx.fetch = async () => { throw new Error('offline'); };
  listeners.fetch({ request: { method: 'GET', mode: 'navigate' }, respondWith: p => { response = p; } });
  assert.equal((await response).status, 503);
});
