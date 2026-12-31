import { randomUUID } from 'node:crypto';

export function createRequestId() {
  return `req_${randomUUID()}`;
}

export function sendJson(response, statusCode, payload) {
  if (response.writableEnded || response.destroyed) return;
  response.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'access-control-allow-origin': '*',
    'access-control-allow-headers': 'authorization, content-type',
    'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS'
  });
  response.end(JSON.stringify(payload));
}

export function sendSuccess(response, data, requestId, statusCode = 200) {
  sendJson(response, statusCode, {
    ok: true,
    data,
    error: null,
    requestId
  });
}

export function sendError(
  response,
  { statusCode, code, message, retryable = false, requestId }
) {
  sendJson(response, statusCode, {
    ok: false,
    data: null,
    error: { code, message, retryable },
    requestId
  });
}

export function publicError(error) {
  if (error?.code === 'unauthorized' || error?.code === 'forbidden') {
    return {
      statusCode: error.statusCode,
      code: error.code,
      message: error.message,
      retryable: false
    };
  }
  if (error?.code === 'storage_failure') {
    return {
      statusCode: 503,
      code: 'storage_failure',
      message: 'Bridge storage is unavailable',
      retryable: true
    };
  }
  if (error?.expose === true && Number.isInteger(error.statusCode)) {
    return {
      statusCode: error.statusCode,
      code: error.code || 'request_error',
      message: error.message,
      retryable: Boolean(error.retryable)
    };
  }
  return {
    statusCode: 500,
    code: 'internal_error',
    message: 'Bridge request failed',
    retryable: false
  };
}
