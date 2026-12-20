const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.join(__dirname, '..');

test('Android packaging includes all referenced local web assets', () => {
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const references = [...html.matchAll(/(?:src|href)="\.\/([A-Za-z0-9_.-]+\.(?:js|css|svg|json))(?:\?[^"]*)?"/g)]
    .map(match => match[1]);
  const prepare = fs.readFileSync(path.join(root, 'scripts', 'prepare-www.mjs'), 'utf8');
  const fileList = prepare.match(/const files = \[([\s\S]*?)\];/)?.[1] ?? '';
  for (const reference of references) {
    assert.ok(fileList.includes(`'${reference}'`), `missing ${reference}`);
  }
});

test('native file bridge is syntax valid and only runs inside Capacitor', () => {
  const source = fs.readFileSync(path.join(root, 'native-capabilities.js'), 'utf8');
  assert.doesNotThrow(() => new Function(source));
  assert.match(source, /isNativePlatform/);
  assert.match(source, /otomeNativeShareFile/);
  assert.match(source, /otomeNativePickFile/);
});
