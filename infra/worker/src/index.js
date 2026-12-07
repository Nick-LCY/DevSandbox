// Cloudflare Worker routes for the console's voice endpoints.
//
// Static assets are served directly by the Workers Assets binding.  Only the two
// paths listed in wrangler.toml are sent through this function.  Credentials,
// audio and transcription results are deliberately kept in request scope only.

const DEFAULT_UPSTREAM_BASE = 'https://api.cloudflare.com/client/v4';
const WHISPER_MODEL = '@cf/openai/whisper-large-v3-turbo';
const MAX_REQUEST_BODY_BYTES = 100 * 1024 * 1024;

const ALLOWED_ORIGINS = new Set([
  'https://dev.sankabox.com',
  'tauri://localhost',
  'http://tauri.localhost',
]);

const ERROR_CODES = Object.freeze({
  TOKEN_INVALID: 'TOKEN_INVALID',
  ACCOUNT_MISMATCH: 'ACCOUNT_MISMATCH',
  QUOTA_EXCEEDED: 'QUOTA_EXCEEDED',
  PAYLOAD_TOO_LARGE: 'PAYLOAD_TOO_LARGE',
  NETWORK_ERROR: 'NETWORK_ERROR',
  UNCLASSIFIED: 'UNCLASSIFIED',
  BAD_REQUEST: 'BAD_REQUEST',
});

class WorkerError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function corsHeaders(request) {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    Vary: 'Origin',
  });
  const origin = request.headers.get('Origin');
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    headers.set('Access-Control-Allow-Origin', origin);
  }
  return headers;
}

function jsonResponse(request, body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: corsHeaders(request),
  });
}

function errorResponse(request, code, status = 400) {
  return jsonResponse(request, { ok: false, code }, status);
}

function notFound() {
  return new Response('Not Found', { status: 404 });
}

function isAllowedOrigin(request) {
  const origin = request.headers.get('Origin');
  return typeof origin === 'string' && ALLOWED_ORIGINS.has(origin);
}

function handleOptions(request) {
  if (!isAllowedOrigin(request)) {
    // A preflight from an unknown origin must fail and must not receive a
    // misleading successful CORS response.
    return new Response(null, { status: 403 });
  }
  const headers = corsHeaders(request);
  headers.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
  headers.set('Access-Control-Allow-Headers', 'content-type');
  return new Response(null, { status: 204, headers });
}

async function readJsonBody(request) {
  const contentLength = Number(request.headers.get('Content-Length'));
  if (Number.isFinite(contentLength) && contentLength > MAX_REQUEST_BODY_BYTES) {
    throw new WorkerError(ERROR_CODES.PAYLOAD_TOO_LARGE);
  }

  let bytes;
  try {
    bytes = await request.arrayBuffer();
  } catch {
    throw new WorkerError(ERROR_CODES.NETWORK_ERROR);
  }
  if (bytes.byteLength > MAX_REQUEST_BODY_BYTES) {
    throw new WorkerError(ERROR_CODES.PAYLOAD_TOO_LARGE);
  }

  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new WorkerError(ERROR_CODES.BAD_REQUEST);
  }
}

function requiredString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function parseTranscriptionInput(body) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new WorkerError(ERROR_CODES.BAD_REQUEST);
  }
  if (!requiredString(body.accountId) || !requiredString(body.token) || !requiredString(body.audioBase64)) {
    throw new WorkerError(ERROR_CODES.BAD_REQUEST);
  }
  if (body.language !== undefined && typeof body.language !== 'string') {
    throw new WorkerError(ERROR_CODES.BAD_REQUEST);
  }

  const language = typeof body.language === 'string' ? body.language.trim() : '';
  return {
    accountId: body.accountId.trim(),
    token: body.token.trim(),
    audioBase64: body.audioBase64,
    ...(language && language.toLowerCase() !== 'auto' ? { language } : {}),
  };
}

function parseVerifyInput(body) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new WorkerError(ERROR_CODES.BAD_REQUEST);
  }
  if (!requiredString(body.accountId) || !requiredString(body.token)) {
    throw new WorkerError(ERROR_CODES.BAD_REQUEST);
  }
  return { accountId: body.accountId.trim(), token: body.token.trim() };
}

/**
 * Build the fixed Workers AI request.
 *
 * The current default is JSON + base64 (`{"audio": ...}`), and this shape is
 * explicitly pending confirmation from the prototype task.  If the upstream
 * only accepts multipart or a raw binary body, change this one function only;
 * callers and the browser request contract must remain unchanged.
 */
export function buildUpstreamRequest({ accountId, token, audioBase64, language }) {
  const body = { audio: audioBase64 };
  if (language) {
    body.language = language;
  }
  const url = `${DEFAULT_UPSTREAM_BASE}/accounts/${encodeURIComponent(accountId)}/ai/run/${WHISPER_MODEL}`;
  return new Request(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
}

function buildAccountRequest(accountId, token) {
  return new Request(
    `${DEFAULT_UPSTREAM_BASE}/accounts/${encodeURIComponent(accountId)}`,
    {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
    },
  );
}

function buildTokenVerifyRequest(token) {
  return new Request(`${DEFAULT_UPSTREAM_BASE}/user/tokens/verify`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${token}` },
  });
}

function responseTextSuggestsQuota(text) {
  const lower = text.toLowerCase();
  return (
    lower.includes('quota') ||
    lower.includes('rate limit') ||
    lower.includes('ratelimit') ||
    lower.includes('too many requests') ||
    lower.includes('throttl') ||
    lower.includes('limit exceeded') ||
    lower.includes('exceeded quota')
  );
}

function responseTextSuggestsTokenFailure(text) {
  const lower = text.toLowerCase();
  return (
    lower.includes('token') ||
    lower.includes('authentication') ||
    lower.includes('unauthorized') ||
    lower.includes('invalid credential')
  );
}

function classifyCloudflareFailure(status, responseBody, stage) {
  const bodyText = typeof responseBody === 'string' ? responseBody : JSON.stringify(responseBody ?? '');
  if (status === 413 || bodyText.toLowerCase().includes('payload too large')) {
    return ERROR_CODES.PAYLOAD_TOO_LARGE;
  }
  if (status === 429 || status === 402 || responseTextSuggestsQuota(bodyText)) {
    return ERROR_CODES.QUOTA_EXCEEDED;
  }
  if (stage === 'account' && (status === 403 || status === 404)) {
    return ERROR_CODES.ACCOUNT_MISMATCH;
  }
  if (status === 401 || (status === 403 && stage === 'token')) {
    return ERROR_CODES.TOKEN_INVALID;
  }
  if (status === 403 && responseTextSuggestsTokenFailure(bodyText)) {
    return ERROR_CODES.TOKEN_INVALID;
  }
  if (status === 403) {
    // A generic forbidden response from the AI route means the token cannot
    // use this account/model; only explicit token wording is TOKEN_INVALID.
    return ERROR_CODES.ACCOUNT_MISMATCH;
  }
  return ERROR_CODES.UNCLASSIFIED;
}

async function readUpstreamBody(response) {
  let text;
  try {
    text = await response.text();
  } catch {
    throw new WorkerError(ERROR_CODES.NETWORK_ERROR);
  }
  if (!text) {
    return { text, value: null };
  }
  try {
    return { text, value: JSON.parse(text) };
  } catch {
    return { text, value: null };
  }
}

function apiEnvelopeFailed(value) {
  return value !== null && typeof value === 'object' && value.success === false;
}

async function fetchCloudflare(request, stage) {
  let response;
  try {
    response = await fetch(request);
  } catch {
    throw new WorkerError(ERROR_CODES.NETWORK_ERROR);
  }
  const body = await readUpstreamBody(response);
  if (!response.ok || apiEnvelopeFailed(body.value)) {
    throw new WorkerError(classifyCloudflareFailure(response.status, body.text, stage));
  }
  return body.value;
}

async function handleTranscription(request) {
  let input;
  try {
    input = parseTranscriptionInput(await readJsonBody(request));
  } catch (error) {
    if (error instanceof WorkerError) {
      return errorResponse(request, error.code, error.code === ERROR_CODES.PAYLOAD_TOO_LARGE ? 413 : 400);
    }
    return errorResponse(request, ERROR_CODES.UNCLASSIFIED, 500);
  }

  try {
    const upstream = await fetchCloudflare(buildUpstreamRequest(input), 'transcription');
    const text = upstream?.result?.text ?? upstream?.text;
    if (typeof text !== 'string') {
      throw new WorkerError(ERROR_CODES.UNCLASSIFIED);
    }
    return jsonResponse(request, { ok: true, text });
  } catch (error) {
    const code = error instanceof WorkerError ? error.code : ERROR_CODES.NETWORK_ERROR;
    const status = code === ERROR_CODES.PAYLOAD_TOO_LARGE ? 413 : 502;
    return errorResponse(request, code, status);
  }
}

async function handleVerify(request) {
  let input;
  try {
    input = parseVerifyInput(await readJsonBody(request));
  } catch (error) {
    if (error instanceof WorkerError) {
      return errorResponse(request, error.code, error.code === ERROR_CODES.PAYLOAD_TOO_LARGE ? 413 : 400);
    }
    return errorResponse(request, ERROR_CODES.UNCLASSIFIED, 500);
  }

  try {
    // First validate the token itself, then validate that it can read the target
    // account.  Credentials are passed only to these in-flight requests.
    await fetchCloudflare(buildTokenVerifyRequest(input.token), 'token');
    await fetchCloudflare(buildAccountRequest(input.accountId, input.token), 'account');
    return jsonResponse(request, { ok: true });
  } catch (error) {
    const code = error instanceof WorkerError ? error.code : ERROR_CODES.NETWORK_ERROR;
    return errorResponse(request, code, 502);
  }
}

export default {
  async fetch(request) {
    const { pathname } = new URL(request.url);
    const isVoicePath = pathname === '/edge/stt' || pathname === '/edge/verify';

    if (!isVoicePath) {
      return notFound();
    }
    if (request.method === 'OPTIONS') {
      return handleOptions(request);
    }
    if (request.method !== 'POST') {
      return notFound();
    }
    if (pathname === '/edge/stt') {
      return handleTranscription(request);
    }
    return handleVerify(request);
  },
};

export { ERROR_CODES, MAX_REQUEST_BODY_BYTES };
