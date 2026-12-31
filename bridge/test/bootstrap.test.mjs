import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadBridgeConfig, parseEnvFile } from '../src/config.mjs';
import { createBridgeServer } from '../src/server.mjs';

const bridgeDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('bridge package pins the official MCP v2 dependencies and Node 22 runtime', async () => {
  const pkg = JSON.parse(await readFile(path.join(bridgeDir, 'package.json'), 'utf8'));
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.engines.node, '>=22.0.0');
  assert.equal(pkg.scripts.start, 'node src/server.mjs');
  assert.equal(pkg.scripts.test, 'node --test');
  assert.equal(pkg.dependencies['@modelcontextprotocol/client'], '2.6.0');
  assert.equal(pkg.dependencies['@modelcontextprotocol/server'], '2.6.0');
  assert.equal(pkg.dependencies['@modelcontextprotocol/node'], '2.1.3');
  assert.equal(pkg.dependencies['@modelcontextprotocol/express'], '2.0.3');
  assert.equal(pkg.dependencies.express, '5.3.0');
});

test('environment file parsing accepts placeholders and rejects malformed keys', () => {
  const values = parseEnvFile(`
# comment
BRIDGE_PORT=9000
BRIDGE_CLIENT_TOKEN="replace-with-client-token"
`);
  assert.deepEqual(values, {
    BRIDGE_PORT: '9000',
    BRIDGE_CLIENT_TOKEN: 'replace-with-client-token'
  });
  assert.throws(() => parseEnvFile('invalid line'), /Invalid bridge environment line/);
  assert.throws(() => parseEnvFile('bad-key=value'), /Invalid bridge environment key/);
});

test('process environment overrides the local environment file', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'bridge-config-'));
  const envPath = path.join(dir, '.env');
  await writeFile(envPath, 'BRIDGE_PORT=9000\nBRIDGE_CLIENT_TOKEN=file-token\n');
  const config = await loadBridgeConfig({
    envPath,
    processEnv: { BRIDGE_PORT: '9100', BRIDGE_CLIENT_TOKEN: 'process-token' }
  });
  assert.equal(config.port, 9100);
  assert.equal(config.secrets.clientToken, 'process-token');
});

test('committed environment example contains placeholders only', async () => {
  const source = await readFile(path.join(bridgeDir, '.env.example'), 'utf8');
  assert.match(source, /^WECHAT_KF_CORP_SECRET=$/m);
  assert.match(source, /^BRIDGE_CLIENT_TOKEN=replace-with-client-token$/m);
  assert.doesNotMatch(source, /glpat-|Bearer\s+\S{20,}/);
});

test('status response exposes presence flags without secret values', async (context) => {
  const config = await loadBridgeConfig({
    envPath: path.join(bridgeDir, 'missing.env'),
    processEnv: {
      BRIDGE_CLIENT_TOKEN: 'client-secret-value',
      BRIDGE_ADMIN_TOKEN: 'admin-secret-value',
      WECHAT_KF_CORP_SECRET: 'wechat-secret-value'
    }
  });
  const server = createBridgeServer(config);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  context.after(() => new Promise((resolve) => server.close(resolve)));
  const { port } = server.address();
  const response = await fetch(`http://127.0.0.1:${port}/api/status`, {
    headers: { authorization: 'Bearer admin-secret-value' }
  });
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.data.secrets.clientToken.present, true);
  assert.equal(body.data.secrets.wechatKf.corpSecret.present, true);
  assert.equal(body.data.secrets.wechatKf.token.present, false);
  const serialized = JSON.stringify(body);
  assert.doesNotMatch(serialized, /client-secret-value|admin-secret-value|wechat-secret-value/);
});

test('service starts from a copied deployment without checked-in state', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'bridge-deploy-'));
  await cp(path.join(bridgeDir, 'src'), path.join(dir, 'src'), { recursive: true });
  const config = await loadBridgeConfig({
    envPath: path.join(dir, '.env'),
    processEnv: { BRIDGE_STATE_DIR: path.join(dir, 'state') }
  });
  const server = createBridgeServer(config);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const response = await fetch(`http://127.0.0.1:${port}/health`);
  assert.equal(response.status, 200);
  await new Promise((resolve) => server.close(resolve));
});
