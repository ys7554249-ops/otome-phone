import { timingSafeEqual } from 'node:crypto';

export const AUTH_SCOPES = Object.freeze(['client', 'admin', 'role']);

function scopeToken(config, scope) {
  if (scope === 'client') return config?.secrets?.clientToken || '';
  if (scope === 'admin') return config?.secrets?.adminToken || '';
  if (scope === 'role') return config?.secrets?.roleToken || '';
  return '';
}

function tokensEqual(actual, expected) {
  if (!actual || !expected) return false;
  const actualBuffer = Buffer.from(actual, 'utf8');
  const expectedBuffer = Buffer.from(expected, 'utf8');
  if (actualBuffer.length !== expectedBuffer.length) return false;
  return timingSafeEqual(actualBuffer, expectedBuffer);
}

export function extractBearerToken(header) {
  const value = Array.isArray(header) ? header[0] : header;
  if (typeof value !== 'string') return '';
  const match = value.match(/^Bearer ([^\s]+)$/i);
  return match ? match[1] : '';
}

export function resolveTokenScope(token, config) {
  if (!token) return null;
  const matches = AUTH_SCOPES.filter((scope) => tokensEqual(token, scopeToken(config, scope)));
  return matches.length === 1 ? matches[0] : null;
}

export function authorizeRequest(request, config, requiredScope) {
  if (!AUTH_SCOPES.includes(requiredScope)) {
    throw new TypeError(`Unknown auth scope: ${requiredScope}`);
  }

  const token = extractBearerToken(request?.headers?.authorization);
  if (!token) {
    return {
      ok: false,
      statusCode: 401,
      code: 'unauthorized',
      message: 'Authentication is required',
      retryable: false
    };
  }

  const actualScope = resolveTokenScope(token, config);
  if (!actualScope) {
    return {
      ok: false,
      statusCode: 401,
      code: 'unauthorized',
      message: 'Authentication failed',
      retryable: false
    };
  }

  if (actualScope !== requiredScope) {
    return {
      ok: false,
      statusCode: 403,
      code: 'forbidden',
      message: 'This token does not grant the required scope',
      retryable: false
    };
  }

  return { ok: true, scope: actualScope };
}
