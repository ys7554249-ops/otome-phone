import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/client';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { BindingService } from '../src/bindings.mjs';
import { loadBridgeConfig } from '../src/config.mjs';
import { createBridgeServer } from '../src/server.mjs';
import { BridgeStateStore } from '../src/state-store.mjs';
import { RoleMcpService, validateArguments } from '../src/role-mcp.mjs';

function roleScope() {
  return { characterId: 'char-1', personaId: 'persona-1', greeting: 0 };
}

async function setup() {
  const stateDir = await mkdtemp(path.join(os.tmpdir(), 'bridge-role-mcp-'));
  const config = await loadBridgeConfig({
    envPath: path.join(process.cwd(), 'missing-test.env'),
    processEnv: {
      BRIDGE_STATE_DIR: stateDir,
      BRIDGE_CLIENT_TOKEN: 'client-token',
      BRIDGE_ADMIN_TOKEN: 'admin-token',
      BRIDGE_ROLE_TOKEN: 'role-token',
      BRIDGE_ROLE_MCP_TIMEOUT_MS: '100',
      BRIDGE_ROLE_MCP_QUEUE_TTL_MS: '1000'
    }
  });
  const store = new BridgeStateStore({ stateDir });
  const bindings = new BindingService({ store, config });
  const roleMcp = new RoleMcpService({ store, bindings, config });
  const server = createBridgeServer({ ...config, store, bindings, roleMcp });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const client = new Client({ name: 'role-test-client', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
    authProvider: { token: async () => 'role-token' }
  });
  await client.connect(transport);
  return {
    config,
    store,
    bindings,
    server,
    client,
    transport,
    roleMcp,
    close: async () => {
      await client.close().catch(() => {});
      await new Promise((resolve) => server.close(resolve));
    }
  };
}

test('role MCP exposes fixed tools and enforces role token scope', async () => {
  const stateDir = await mkdtemp(path.join(os.tmpdir(), 'bridge-role-auth-'));
  const config = await loadBridgeConfig({
    envPath: path.join(process.cwd(), 'missing-test.env'),
    processEnv: {
      BRIDGE_STATE_DIR: stateDir,
      BRIDGE_CLIENT_TOKEN: 'client-token',
      BRIDGE_ROLE_TOKEN: 'role-token'
    }
  });
  const store = new BridgeStateStore({ stateDir });
  const bindings = new BindingService({ store, config });
  const roleMcp = new RoleMcpService({ store, bindings, config });
  const server = createBridgeServer({ ...config, store, bindings, roleMcp });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    const body = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'test', version: '1' }
      }
    });
    const accept = 'application/json, text/event-stream';
    const missing = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      body,
      headers: { 'content-type': 'application/json', accept }
    });
    assert.equal(missing.status, 401);
    const wrong = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      body,
      headers: { 'content-type': 'application/json', accept, authorization: 'Bearer client-token' }
    });
    assert.equal(wrong.status, 403);
    const allowed = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      body,
      headers: { 'content-type': 'application/json', accept, authorization: 'Bearer role-token' }
    });
    assert.equal(allowed.status, 200);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('role MCP tools queue mcp.request events and return local acknowledgements', async () => {
  const context = await setup();
  try {
    const listed = await context.client.listTools();
    assert.deepEqual(
      listed.tools.map((tool) => tool.name).sort(),
      [
        'append_user_message',
        'generate_role_reply',
        'get_role',
        'get_role_history',
        'get_role_memory',
        'list_roles',
        'send_role_message'
      ]
    );

    const pending = context.client.callTool({
      name: 'list_roles',
      arguments: {}
    });
    let event;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const inbox = await context.store.read('inbox');
      event = inbox.events.find((item) => item.kind === 'mcp.request');
      if (event) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(event.payload.operation, 'list_roles');
    const acknowledgement = await context.bindings.acknowledgeEvent({
      eventId: event.eventId,
      idempotencyKey: event.idempotencyKey,
      result: { accepted: true, result: { roles: [{ characterId: 'char-1' }] } }
    });
    context.roleMcp.resolveEvent(event.eventId, acknowledgement.event);
    const result = await pending;
    assert.match(result.content[0].text, /char-1/);
  } finally {
    await context.close();
  }
});

test('role MCP rejects invalid scope and reports offline local client', async () => {
  const scope = roleScope();
  assert.deepEqual(validateArguments('list_roles', { roleScope: scope }).roleScope, scope);
  assert.equal(validateArguments('generate_role_reply', { roleScope: scope, text: 'hello' }).text, 'hello');
  assert.throws(
    () => validateArguments('append_user_message', { roleScope: { greeting: 0 }, text: 'hello' }),
    (error) => error.code === 'invalid_role_scope'
  );
  assert.throws(
    () => validateArguments('get_role_history', { roleScope: scope, limit: 500 }),
    (error) => error.code === 'invalid_mcp_arguments'
  );

  const stateDir = await mkdtemp(path.join(os.tmpdir(), 'bridge-role-offline-'));
  const config = await loadBridgeConfig({
    envPath: path.join(process.cwd(), 'missing-test.env'),
    processEnv: {
      BRIDGE_STATE_DIR: stateDir,
      BRIDGE_CLIENT_TOKEN: 'client-token',
      BRIDGE_ROLE_TOKEN: 'role-token',
      BRIDGE_ROLE_MCP_TIMEOUT_MS: '20'
    }
  });
  const store = new BridgeStateStore({ stateDir });
  const bindings = new BindingService({ store, config });
  const roleMcp = new RoleMcpService({ store, bindings, config });
  const result = await roleMcp.enqueueOperation(
    { name: 'list_roles', mode: 'read' },
    { roleScope: scope }
  );
  assert.equal(result.error.code, 'client_offline');
  await roleMcp.close();
});
