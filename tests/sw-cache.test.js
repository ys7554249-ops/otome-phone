const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');
const path = require('node:path');

test('service worker revalidates navigation, preserves POST and returns real offline failure', async () => {
  const listeners = {}, calls = [];
  const cached = new Map();
  const ctx = {
    self: { location: { origin: 'https://app.test', href: 'https://app.test/sw.js' }, registration: { scope: 'https://app.test/' }, addEventListener: (type, fn) => { listeners[type] = fn; } }, Response, URL,
    caches: {
      open: async () => ({ put: async (key, value) => cached.set(typeof key === 'string' ? key : key.url, value) }),
      match: async key => cached.get(typeof key === 'string' ? new URL(key, 'https://app.test/').href : key.url)?.clone(),
    },
    fetch: async (...args) => { calls.push(args); return new Response('current'); },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../sw.js'), 'utf8'), ctx);
  let response;
  listeners.fetch({ request: { method: 'GET', mode: 'navigate' }, respondWith: p => { response = p; } });
  assert.equal(await (await response).text(), 'current');
  assert.equal(calls[0][1].cache, 'no-cache');
  listeners.fetch({ request: { method: 'POST' }, respondWith: () => assert.fail('POST must pass through') });
  assert.equal(calls.length, 1);
  for (const file of ['desktop-studio.js', 'desktop-widgets.js', 'desktop-css.js', 'desktop-widgets.css', 'builtin-ui.css', 'builtin-ui.js', 'builtin-art.js', 'sticker-art.js', 'sticker-import.js', 'sticker-library.js', 'sticker-panel.js', 'sticker-panel.css']) {
    listeners.fetch({ request: { method: 'GET', mode: 'cors', url: 'https://app.test/'+file+'?v=20261206-remove-1' }, respondWith: p => { response = p; } });
    await response;
    assert.equal(calls.at(-1)[0].url, 'https://app.test/'+file+'?v=20261206-remove-1');
    const count = calls.length;
    listeners.fetch({ request: { method: 'GET', mode: 'cors', url: 'https://app.test/'+file+'?v=20261206-remove-1' }, respondWith: p => { response = p; } });
    assert.equal(await (await response).text(), 'current');
    assert.equal(calls.length, count, 'static assets use the cached response');
  }
  listeners.fetch({ request: { method: 'GET', mode: 'cors', url: 'https://external.test/image.png' }, respondWith: () => assert.fail('external requests must pass through') });
  ctx.fetch = async () => { throw new Error('offline'); };
  listeners.fetch({ request: { method: 'GET', mode: 'navigate' }, respondWith: p => { response = p; } });
  assert.equal(await (await response).text(), 'current', 'offline navigation restores the cached document');
  cached.clear();
  listeners.fetch({ request: { method: 'GET', mode: 'navigate' }, respondWith: p => { response = p; } });
  assert.equal((await response).status, 503);
});
