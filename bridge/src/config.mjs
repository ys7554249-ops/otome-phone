import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BRIDGE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function parseEnvFile(source) {
  const values = {};

  for (const rawLine of source.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    const separator = line.indexOf('=');
    if (separator < 1) {
      throw new Error('Invalid bridge environment line');
    }

    const key = line.slice(0, separator).trim();
    if (!/^[A-Z][A-Z0-9_]*$/.test(key)) {
      throw new Error(`Invalid bridge environment key: ${key}`);
    }

    let value = line.slice(separator + 1).trim();
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    }
    values[key] = value;
  }

  return values;
}

export async function loadBridgeEnv({
  envPath = path.join(BRIDGE_DIR, '.env'),
  processEnv = process.env
} = {}) {
  let fileValues = {};

  try {
    fileValues = parseEnvFile(await readFile(envPath, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  const values = { ...fileValues, ...processEnv };
  return {
    values,
    get(name) {
      return values[name] ?? '';
    }
  };
}

function parsePort(value) {
  const port = Number(value || 8787);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('BRIDGE_PORT must be an integer from 1 to 65535');
  }
  return port;
}

function parseMcpServers(value) {
  if (!value) return {};
  let parsed;
  try {
    parsed = JSON.parse(value);
  } catch (error) {
    throw new Error('BRIDGE_MCP_SERVERS must contain valid JSON', { cause: error });
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('BRIDGE_MCP_SERVERS must be a JSON object');
  }
  return parsed;
}

function presence(name, value) {
  return { present: Boolean(value), name };
}

export async function loadBridgeConfig(options = {}) {
  const env = await loadBridgeEnv(options);
  const value = (name) => env.get(name).trim();
  const stateDir = path.resolve(BRIDGE_DIR, value('BRIDGE_STATE_DIR') || './state');
  const secrets = {
    clientToken: value('BRIDGE_CLIENT_TOKEN'),
    adminToken: value('BRIDGE_ADMIN_TOKEN'),
    roleToken: value('BRIDGE_ROLE_TOKEN'),
    wechatKf: {
      corpId: value('WECHAT_KF_CORP_ID'),
      corpSecret: value('WECHAT_KF_CORP_SECRET'),
      token: value('WECHAT_KF_TOKEN'),
      encodingAesKey: value('WECHAT_KF_ENCODING_AES_KEY'),
      openKfId: value('WECHAT_KF_OPEN_KF_ID')
    }
  };

  return {
    host: value('BRIDGE_HOST') || '127.0.0.1',
    port: parsePort(value('BRIDGE_PORT')),
    publicBaseUrl: value('BRIDGE_PUBLIC_BASE_URL'),
    wechatApiBaseUrl: value('WECHAT_KF_API_BASE_URL') || 'https://qyapi.weixin.qq.com',
    bindingSecret: value('BRIDGE_BINDING_SECRET') || value('BRIDGE_CLIENT_TOKEN'),
    bindingCodeTtlMs: Number(value('BRIDGE_BINDING_CODE_TTL_MS') || 5 * 60 * 1000),
    roleTurnTimeoutMs: Number(value('BRIDGE_ROLE_TURN_TIMEOUT_MS') || 5 * 60 * 1000),
    wechatUnboundPolicy: value('WECHAT_KF_UNBOUND_POLICY') || 'ignore',
    wechatUnboundText: value('WECHAT_KF_UNBOUND_TEXT') || '',
    wechatUnsupportedText: value('WECHAT_KF_UNSUPPORTED_TEXT') || '',
    stateDir,
    mcpServers: parseMcpServers(value('BRIDGE_MCP_SERVERS')),
    mcpToolTimeoutMs: Number(value('BRIDGE_MCP_TOOL_TIMEOUT_MS') || 30_000),
    roleMcpTimeoutMs: Number(value('BRIDGE_ROLE_MCP_TIMEOUT_MS') || 30_000),
    roleMcpQueueTtlMs: Number(value('BRIDGE_ROLE_MCP_QUEUE_TTL_MS') || 5 * 60 * 1000),
    secrets,
    secretStatus: {
      clientToken: presence('BRIDGE_CLIENT_TOKEN', secrets.clientToken),
      adminToken: presence('BRIDGE_ADMIN_TOKEN', secrets.adminToken),
      roleToken: presence('BRIDGE_ROLE_TOKEN', secrets.roleToken),
      wechatKf: {
        corpId: presence('WECHAT_KF_CORP_ID', secrets.wechatKf.corpId),
        corpSecret: presence('WECHAT_KF_CORP_SECRET', secrets.wechatKf.corpSecret),
        token: presence('WECHAT_KF_TOKEN', secrets.wechatKf.token),
        encodingAesKey: presence('WECHAT_KF_ENCODING_AES_KEY', secrets.wechatKf.encodingAesKey),
        openKfId: presence('WECHAT_KF_OPEN_KF_ID', secrets.wechatKf.openKfId)
      }
    }
  };
}
