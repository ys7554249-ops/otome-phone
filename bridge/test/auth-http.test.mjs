import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { authorizeRequest, extractBearerToken, resolveTokenScope } from '../src/auth.mjs';
import { loadBridgeConfig } from '../src/config.mjs';
import { createBridgeServer } from '../src/server.mjs';

async function testConfig() {
  return loadBridgeConfig({
    envPath: path.join(process.cwd(), 'missing-test.env'),
    processEnv: {
      BRIDGE_CLIENT_TOKEN: 'client-token',
      BRIDGE_ADMIN_TOKEN: 'admin-token',
      BRIDGE_ROLE_TOKEN: 'role-token',
      WECHAT_KF_CORP_SECRET: 'wechat-secret'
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

test('bearer parsing accepts one token and rejects malformed headers', () => {
  assert.equal(extractBearerToken('Bearer abc123'), 'abc123');
  assert.equal(extractBearerToken('bearer abc123'), 'abc123');
  assert.equal(extractBearerToken('Basic abc123'), '');
  assert.equal(extractBearerToken('Bearer'), '');
  assert.equal(extractBearerToken('Bearer two tokens'), '');
  assert.equal(extractBearerToken(['Bearer first', 'Bearer second']), 'first');
});

test('client, admin, and role tokens resolve to separate scopes', async () => {
  const config = await testConfig();
  assert.equal(resolveTokenScope('client-token', config), 'client');
  assert.equal(resolveTokenScope('admin-token', config), 'admin');
  assert.equal(resolveTokenScope('role-token', config), 'role');
  assert.equal(resolveTokenScope('unknown-token', config), null);

  assert.deepEqual(
    authorizeRequest({ headers: { authorization: 'Bearer client-token' } }, config, 'client'),
    { ok: true, scope: 'client' }
  );
  assert.deepEqual(
    authorizeRequest({ headers: { authorization: 'Bearer role-token' } }, config, 'role'),
    { ok: true, scope: 'role' }
  );

  const crossScope = authorizeRequest(
    { headers: { authorization: 'Bearer client-token' } },
    config,
    'admin'
  );
  assert.equal(crossScope.ok, false);
  assert.equal(crossScope.statusCode, 403);
  assert.equal(crossScope.code, 'forbidden');
});

test('identical configured tokens do not authenticate an ambiguous scope', async () => {
  const config = await loadBridgeConfig({
    envPath: path.join(process.cwd(), 'missing-test.env'),
    processEnv: {
      BRIDGE_CLIENT_TOKEN: 'shared-token',
      BRIDGE_ADMIN_TOKEN: 'shared-token'
    }
  });
  assert.equal(resolveTokenScope('shared-token', config), null);
});

test('unconfigured scopes reject requests even when an empty bearer value is supplied', async () => {
  const config = await loadBridgeConfig({
    envPath: path.join(process.cwd(), 'missing-test.env'),
    processEnv: {}
  });
  const auth = authorizeRequest(
    { headers: { authorization: 'Bearer undefined' } },
    config,
    'admin'
  );
  assert.equal(auth.ok, false);
  assert.equal(auth.statusCode, 401);
});

test('HTTP errors use the fixed envelope with request ids and no secret values', async () => {
  const config = await testConfig();
  await withServer(config, async (baseUrl) => {
    const missing = await fetch(`${baseUrl}/api/status`);
    const missingBody = await missing.json();
    assert.equal(missing.status, 401);
    assert.equal(missingBody.ok, false);
    assert.equal(missingBody.data, null);
    assert.equal(missingBody.error.code, 'unauthorized');
    assert.match(missingBody.requestId, /^req_/);
    assert.doesNotMatch(JSON.stringify(missingBody), /client-token|admin-token|role-token|wechat-secret/);

    const wrongScope = await fetch(`${baseUrl}/api/status`, {
      headers: { authorization: 'Bearer client-token' }
    });
    const wrongScopeBody = await wrongScope.json();
    assert.equal(wrongScope.status, 403);
    assert.equal(wrongScopeBody.error.code, 'forbidden');
    assert.equal(wrongScopeBody.data, null);

    const notFound = await fetch(`${baseUrl}/missing`);
    const notFoundBody = await notFound.json();
    assert.equal(notFound.status, 404);
    assert.equal(notFoundBody.error.code, 'not_found');
    assert.match(notFoundBody.requestId, /^req_/);

    const health = await fetch(`${baseUrl}/health`);
    const healthBody = await health.json();
    assert.equal(health.status, 200);
    assert.equal(healthBody.ok, true);
    assert.equal(healthBody.error, null);
    assert.match(healthBody.requestId, /^req_/);
  });
});

test('admin status returns presence flags without exposing token or WeChat secrets', async () => {
  const config = await testConfig();
  await withServer(config, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/status`, {
      headers: { authorization: 'Bearer admin-token' }
    });
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.ok, true);
    assert.equal(body.data.secrets.clientToken.present, true);
    assert.equal(body.data.secrets.adminToken.present, true);
    assert.equal(body.data.secrets.roleToken.present, true);
    assert.equal(body.data.secrets.wechatKf.corpSecret.present, true);
    assert.equal(body.data.secrets.wechatKf.token.present, false);
    assert.doesNotMatch(
      JSON.stringify(body),
      /client-token|admin-token|role-token|wechat-secret/
    );
  });
});

test('client status is authenticated with client scope and browser preflight is allowed', async () => {
  const config = await testConfig();
  await withServer(config, async (baseUrl) => {
    const preflight = await fetch(`${baseUrl}/api/client/status`, { method: 'OPTIONS' });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), '*');

    const unauthorized = await fetch(`${baseUrl}/api/client/status`, {
      headers: { authorization: 'Bearer admin-token' }
    });
    assert.equal(unauthorized.status, 403);

    const response = await fetch(`${baseUrl}/api/client/status`, {
      headers: { authorization: 'Bearer client-token' }
    });
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.ok, true);
    assert.equal(body.data.protocolVersion, 1);
    assert.equal(body.data.bridge.connected, true);
    assert.equal(body.data.features.wechatKf.ready, false);
    assert.equal(body.data.features.callback.ready, false);
    assert.equal(body.data.features.wechatAccount.ready, false);
    assert.deepEqual(body.data.failedItems, []);
    assert.doesNotMatch(JSON.stringify(body), /client-token|admin-token|role-token|wechat-secret/);
  });
});
