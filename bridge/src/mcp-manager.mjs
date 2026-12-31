import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/client/stdio';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/client/validators/ajv';
import { BindingError, normalizeRoleScope } from './bindings.mjs';

const MAX_TOOL_BYTES = 64 * 1024;

function timeoutSignal(timeoutMs, externalSignal) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(new Error('timeout')), timeoutMs);
  timeout.unref?.();
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort(externalSignal.reason);
    else externalSignal.addEventListener('abort', () => controller.abort(externalSignal.reason), { once: true });
  }
  return { signal: controller.signal, clear: () => clearTimeout(timeout) };
}

function resultText(result) {
  const blocks = Array.isArray(result?.content) ? result.content : [];
  const content = blocks.map((block) => {
    if (block?.type === 'text' && typeof block.text === 'string') return block.text;
    if (block?.type === 'resource' && typeof block.resource?.text === 'string') return block.resource.text;
    if (block?.type === 'resource_link') {
      return JSON.stringify({ uri: block.uri, name: block.name || '' });
    }
    return JSON.stringify(block);
  });
  const payload = { content, isError: Boolean(result?.isError) };
  if (result?.structuredContent !== undefined) payload.structuredContent = result.structuredContent;
  const text = JSON.stringify(payload);
  if (Buffer.byteLength(text, 'utf8') > MAX_TOOL_BYTES) {
    throw new BindingError('mcp_result_too_large', 'MCP tool result exceeds the size limit', 502);
  }
  return text;
}

function normalizeTool(serverId, tool) {
  const title = String(tool?.title || tool?.name || '').trim();
  return {
    serverId,
    qualifiedName: `${serverId}/${String(tool?.name || '')}`,
    title,
    description: String(tool?.description || ''),
    inputSchema: tool?.inputSchema && typeof tool.inputSchema === 'object'
      ? tool.inputSchema
      : { type: 'object', properties: {} },
    enabled: serverId !== '',
    approvalMode: ['always', 'read-only', 'never'].includes(tool?.annotations?.approvalMode)
      ? tool.annotations.approvalMode
      : 'always',
    riskHints: Array.isArray(tool?.annotations?.riskHints)
      ? tool.annotations.riskHints.map(String).slice(0, 20)
      : []
  };
}

export class ExternalMcpManager {
  constructor({ config, createClient = (options) => new Client(options), validator = new AjvJsonSchemaValidator() } = {}) {
    this.config = config || {};
    this.createClient = createClient;
    this.validator = validator;
    this.connections = new Map();
    this.catalog = [];
    this.toolIndex = new Map();
    this.started = false;
    this.lastError = null;
    this.refreshPromise = null;
  }

  async start() {
    if (this.started) return this.snapshot();
    this.started = true;
    const entries = Object.entries(this.config.mcpServers || {});
    await Promise.all(entries.map(([serverId, server]) => this.connectServer(serverId, server)));
    return this.snapshot();
  }

  async connectServer(serverId, server) {
    if (!server || typeof server !== 'object' || !serverId || server.enabled === false) {
      this.connections.set(serverId, { serverId, state: 'disabled', client: null, transport: null, error: null });
      return;
    }
    let transport;
    try {
      if (server.transport === 'http') {
        if (typeof server.url !== 'string' || !server.url) throw new Error('url is required');
        const headers = { ...(server.headers || {}) };
        if (server.authorization) headers.authorization = server.authorization;
        const authProvider = server.authorization
          ? { token: async () => server.authorization.replace(/^Bearer\s+/i, '') }
          : server.token ? { token: async () => server.token } : undefined;
        transport = new StreamableHTTPClientTransport(new URL(server.url), {
          requestInit: { headers },
          authProvider
        });
      } else if (server.transport === 'stdio') {
        if (typeof server.command !== 'string' || !server.command) throw new Error('command is required');
        transport = new StdioClientTransport({
          command: server.command,
          args: Array.isArray(server.args) ? server.args.map(String) : [],
          env: { ...getDefaultEnvironment(), ...Object.fromEntries(Object.entries(server.env || {}).map(([key, value]) => [key, String(value)])) },
          cwd: server.cwd,
          stderr: 'pipe'
        });
      } else {
        throw new Error('transport must be http or stdio');
      }

      const client = this.createClient({
        name: 'otome-phone-bridge',
        version: '0.1.0'
      });
      await client.connect(transport);
      transport.onclose = () => {
        const current = this.connections.get(serverId);
        if (current?.client === client) {
          current.state = 'unavailable';
          current.error = { code: 'mcp_connection_closed', message: 'MCP server connection closed', retryable: true };
        }
      };
      transport.onerror = () => {
        const current = this.connections.get(serverId);
        if (current?.client === client) {
          current.state = 'unavailable';
          current.error = { code: 'mcp_connection_error', message: 'MCP server connection failed', retryable: true };
        }
      };
      const connection = { serverId, state: 'ready', client, transport, error: null };
      this.connections.set(serverId, connection);
    } catch (error) {
      try { await transport?.close?.(); } catch {}
      this.connections.set(serverId, {
        serverId,
        state: 'unavailable',
        client: null,
        transport: null,
        error: publicMcpError(error)
      });
      this.lastError = publicMcpError(error);
    }
  }

  async refresh() {
    if (this.refreshPromise) return this.refreshPromise;
    this.refreshPromise = (async () => {
      this.catalog = [];
      this.toolIndex.clear();
      const entries = Object.entries(this.config.mcpServers || {});
      if (!entries.length) {
        this.catalog = [];
        this.toolIndex.clear();
        return this.snapshot();
      }
      if (!this.connections.size) await this.start();
      for (const [serverId] of entries) {
        let connection = this.connections.get(serverId);
        if (!connection || connection.state === 'disabled') continue;
        if (connection.state !== 'ready' || !connection.client) {
          try { await connection?.client?.close?.(); } catch {}
          try { await connection?.transport?.close?.(); } catch {}
          await this.connectServer(serverId, this.config.mcpServers[serverId]);
          connection = this.connections.get(serverId);
        }
        if (!connection?.client) continue;
        try {
          const result = await connection.client.listTools(undefined, {
            timeout: Number(this.config.mcpToolTimeoutMs || 30_000)
          });
          const tools = Array.isArray(result?.tools) ? result.tools : [];
          this.catalog.push(...tools.map((tool) => normalizeTool(serverId, tool)));
          connection.state = 'ready';
          connection.error = null;
        } catch (error) {
          connection.state = 'unavailable';
          connection.error = publicMcpError(error);
          this.lastError = connection.error;
        }
      }
      this.rebuildIndex();
      return this.snapshot();
    })().finally(() => { this.refreshPromise = null; });
    return this.refreshPromise;
  }

  rebuildIndex() {
    this.toolIndex = new Map(this.catalog.map((tool) => [tool.qualifiedName, tool]));
  }

  snapshot() {
    const servers = [...this.connections.values()].map((connection) => ({
      serverId: connection.serverId,
      state: connection.state,
      error: connection.error
    }));
    return {
      ready: servers.some((server) => server.state === 'ready'),
      tools: this.catalog,
      servers,
      lastError: this.lastError
    };
  }

  isReady() {
    return [...this.connections.values()].some((connection) => connection.state === 'ready');
  }

  async callTool({ serverId, qualifiedName, toolName, arguments: args } = {}, options = {}) {
    const name = qualifiedName || toolName || '';
    const catalogTool = this.toolIndex.get(name) || this.catalog.find((tool) =>
      tool.serverId === serverId && (tool.qualifiedName === name || tool.qualifiedName === `${serverId}/${toolName}`));
    if (!catalogTool || catalogTool.enabled === false) {
      throw new BindingError('mcp_tool_not_found', 'MCP tool was not found', 404);
    }
    const connection = this.connections.get(catalogTool.serverId);
    if (!connection || connection.state !== 'ready' || !connection.client) {
      throw new BindingError('mcp_server_unavailable', 'The MCP server is unavailable', 503);
    }
    try {
      const validation = this.validator.getValidator(catalogTool.inputSchema)(args || {});
      if (!validation.valid) {
        throw new Error(validation.errorMessage || 'Schema validation failed');
      }
    } catch (error) {
      if (error instanceof BindingError) throw error;
      throw new BindingError('mcp_invalid_arguments', 'Tool arguments do not match the input schema', 400);
    }
    const timeoutMs = Math.max(1, Number(options.timeoutMs || this.config.mcpToolTimeoutMs || 30_000));
    const deadline = timeoutSignal(timeoutMs, options.signal);
    try {
      const result = await connection.client.callTool({
        name: name.startsWith(`${catalogTool.serverId}/`) ? name.slice(catalogTool.serverId.length + 1) : toolName,
        arguments: args || {}
      }, { timeout: timeoutMs, signal: deadline.signal });
      const text = resultText(result);
      return {
        serverId: catalogTool.serverId,
        qualifiedName: catalogTool.qualifiedName,
        isError: Boolean(result?.isError),
        text
      };
    } catch (error) {
      if (error instanceof BindingError) throw error;
      if (error?.name === 'AbortError' || /abort|timeout/i.test(error?.message || '')) {
        throw new BindingError('mcp_tool_timeout', 'MCP tool call timed out', 504);
      }
      throw new BindingError('mcp_tool_failed', 'MCP tool call failed', 502);
    } finally {
      deadline.clear();
    }
  }

  async close() {
    const connections = [...this.connections.values()];
    this.connections.clear();
    this.catalog = [];
    this.toolIndex.clear();
    this.started = false;
    await Promise.all(connections.map(async (connection) => {
      try { await connection.client?.close?.(); } catch {}
      try { await connection.transport?.close?.(); } catch {}
    }));
  }
}

function publicMcpError(error) {
  return { code: error?.code || 'mcp_server_unavailable', message: 'MCP server is unavailable', retryable: true };
}

export function normalizeMcpToolName(value) {
  const raw = String(value || '').trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(raw) || raw.length > 500) {
    throw new BindingError('invalid_mcp_tool_name', 'Invalid MCP tool name');
  }
  return raw;
}

export function parseRoleMcpArguments(toolName, input) {
  const args = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const scope = normalizeRoleScope(args.roleScope);
  const operation = String(toolName || '');
  const allowed = new Set([
    'list_roles', 'get_role', 'get_role_memory', 'get_role_history',
    'append_user_message', 'generate_role_reply', 'send_role_message'
  ]);
  if (!allowed.has(operation)) throw new BindingError('invalid_mcp_operation', 'Unknown role MCP operation');
  if (operation === 'list_roles') return { operation, roleScope: scope, arguments: {} };
  if (operation === 'get_role') return { operation, roleScope: scope, arguments: { include: args.include || 'profile' } };
  if (operation === 'get_role_memory') return { operation, roleScope: scope, arguments: {} };
  if (operation === 'get_role_history') {
    const limit = Number(args.limit || 50);
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new BindingError('invalid_mcp_arguments', 'limit must be between 1 and 200');
    return { operation, roleScope: scope, arguments: { limit } };
  }
  if (operation === 'append_user_message') {
    if (typeof args.text !== 'string' || !args.text.trim()) throw new BindingError('invalid_mcp_arguments', 'text is required');
    return { operation, roleScope: scope, arguments: { text: args.text, source: args.source || {} } };
  }
  if (operation === 'generate_role_reply') {
    return { operation, roleScope: scope, arguments: { requestId: args.requestId || null, waitForResult: args.waitForResult !== false } };
  }
  if (operation === 'send_role_message') {
    if (typeof args.text !== 'string' || !args.text.trim()) throw new BindingError('invalid_mcp_arguments', 'text is required');
    return { operation, roleScope: scope, arguments: { text: args.text, channel: args.channel || 'local' } };
  }
  return { operation, roleScope: scope, arguments: {} };
}

export { MAX_TOOL_BYTES };
