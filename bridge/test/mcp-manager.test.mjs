import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { McpServer, createMcpHandler, fromJsonSchema } from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { ExternalMcpManager } from '../src/mcp-manager.mjs';
import { loadBridgeConfig } from '../src/config.mjs';
import { BindingService } from '../src/bindings.mjs';
import { createBridgeServer } from '../src/server.mjs';
import { BridgeStateStore } from '../src/state-store.mjs';
import { RoleMcpService } from '../src/role-mcp.mjs';

async function startMcpServer() {
  let observedAuthorization = '';
  const server = new McpServer({ name: 'fake-mcp', version: '1.0.0' });
  server.registerTool('echo', {
    description: 'Echo text',
    inputSchema: fromJsonSchema({
      type: 'object',
      properties: { text: { type: 'string' } },
      required: ['text']
    })
  }, async ({ text }) => ({
    content: [{ type: 'text', text: `echo:${text}` }]
  }));
  server.registerTool('slow', {
    description: 'Slow tool',
    inputSchema: fromJsonSchema({ type: 'object', properties: {} })
  }, async () => {
    await new Promise((resolve) => setTimeout(resolve, 200));
    return { content: [{ type: 'text', text: 'late' }] };
  });

  const handler = createMcpHandler(() => {
    const next = new McpServer({ name: 'fake-mcp', version: '1.0.0' });
    next.registerTool('echo', {
      description: 'Echo text',
      inputSchema: fromJsonSchema({
        type: 'object',
        properties: { text: { type: 'string' } },
        required: ['text']
      })
    }, async ({ text }) => ({ content: [{ type: 'text', text: `echo:${text}` }] }));
    next.registerTool('slow', {
      description: 'Slow tool',
      inputSchema: fromJsonSchema({ type: 'object', properties: {} })
    }, async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
      return { content: [{ type: 'text', text: 'late' }] };
    });
    return next;
  });
  const nodeHandler = toNodeHandler(handler, { onerror: () => {} });
  const { createServer } = await import('node:http');
  const httpServer = createServer((request, response) => {
    observedAuthorization = request.headers.authorization || '';
    return nodeHandler(request, response);
  });
  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${httpServer.address().port}/mcp`,
    getAuthorization: () => observedAuthorization,
    close: async () => {
      await handler.close?.();
      await new Promise((resolve) => httpServer.close(resolve));
    }
  };
}

async function configWithServers(servers, env = {}) {
  return loadBridgeConfig({
    envPath: path.join(process.cwd(), 'missing-test.env'),
    processEnv: {
      BRIDGE_CLIENT_TOKEN: 'client-token',
      BRIDGE_ADMIN_TOKEN: 'admin-token',
      BRIDGE_ROLE_TOKEN: 'role-token',
      BRIDGE_MCP_SERVERS: JSON.stringify(servers),
      ...env
    }
  });
}

test('external MCP manager discovers, validates, calls tools and isolates credentials', async () => {
  const fake = await startMcpServer();
  const config = await configWithServers({
    demo: {
      transport: 'http',
      url: fake.url,
      authorization: 'Bearer upstream-secret'
    }
  });
  const manager = new ExternalMcpManager({ config });
  try {
    const snapshot = await manager.refresh();
    assert.equal(snapshot.ready, true);
    assert.equal(snapshot.tools.some((tool) => tool.qualifiedName === 'demo/echo'), true);
    assert.equal(JSON.stringify(snapshot).includes('upstream-secret'), false);
    assert.equal(fake.getAuthorization(), 'Bearer upstream-secret');

    const result = await manager.callTool({
      qualifiedName: 'demo/echo',
      arguments: { text: 'hello' }
    });
    assert.equal(result.text, JSON.stringify({
      content: ['echo:hello'],
      isError: false
    }));

    await assert.rejects(
      manager.callTool({
        qualifiedName: 'demo/echo',
        arguments: { text: 42 }
      }),
      (error) => error.code === 'mcp_invalid_arguments'
    );
  } finally {
    await manager.close();
    await fake.close();
  }
});

test('external MCP tool calls enforce timeout and return bounded structured errors', async () => {
  const fake = await startMcpServer();
  const config = await configWithServers({
    demo: { transport: 'http', url: fake.url }
  }, { BRIDGE_MCP_TOOL_TIMEOUT_MS: '50' });
  const manager = new ExternalMcpManager({ config });
  try {
    await manager.refresh();
    await assert.rejects(
      manager.callTool({ qualifiedName: 'demo/slow', arguments: {} }),
      (error) => error.code === 'mcp_tool_timeout' || error.code === 'mcp_tool_failed'
    );
  } finally {
    await manager.close();
    await fake.close();
  }
});

test('MCP tool routes require client scope and expose the catalog', async () => {
  const fake = await startMcpServer();
  const stateDir = await mkdtemp(path.join(os.tmpdir(), 'bridge-mcp-'));
  const config = await configWithServers({
    demo: { transport: 'http', url: fake.url }
  }, { BRIDGE_STATE_DIR: stateDir });
  const store = new BridgeStateStore({ stateDir });
  const bindings = new BindingService({ store, config });
  const server = createBridgeServer({ ...config, store, bindings });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    const unauthorized = await fetch(`${baseUrl}/api/client/mcp/tools`);
    assert.equal(unauthorized.status, 401);
    const response = await fetch(`${baseUrl}/api/client/mcp/tools`, {
      headers: { authorization: 'Bearer client-token' }
    });
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.data.tools[0].qualifiedName, 'demo/echo');
    const called = await fetch(`${baseUrl}/api/client/mcp/tools/demo%2Fecho/call`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer client-token',
        'content-type': 'application/json'
      },
      body: JSON.stringify({ arguments: { text: 'via-http' } })
    });
    const calledBody = await called.json();
    assert.equal(called.status, 200);
    assert.match(calledBody.data.text, /via-http/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fake.close();
  }
});
