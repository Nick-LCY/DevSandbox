// Cloudflare Worker routes for the console's voice endpoints.
//
// Static assets are served directly by the Workers Assets binding.  Only the two
// paths listed in wrangler.toml are sent through this function.  Credentials,
// audio and transcription results are deliberately kept in request scope only.

import { buildUpstreamRequest, DEFAULT_UPSTREAM_BASE } from './helpers.js';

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
  constructor(code, details = {}) {
    super(code);
    this.code = code;
    Object.assign(this, details);
  }
}

class UpstreamFailure extends WorkerError {
  constructor(code, details = {}) {
    super(code, {
      step: details.step,
      status: details.status ?? null,
      cfErrors: details.cfErrors ?? [],
      upstreamMessage: details.upstreamMessage ?? null,
      networkFailure: details.networkFailure === true,
    });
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
    throw new WorkerError(ERROR_CODES.UNCLASSIFIED);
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

function normalizeCredential(value) {
  return value.trim().replace(/\s+/g, '');
}

function parseCredentialInput(body) {
  if (!requiredString(body.accountId) || !requiredString(body.token)) {
    throw new WorkerError(ERROR_CODES.BAD_REQUEST);
  }

  const rawAccountId = body.accountId;
  const rawToken = body.token;
  const accountId = normalizeCredential(rawAccountId).toLowerCase();
  const token = normalizeCredential(rawToken);
  // Normalize for canonical values, but reject original whitespace so malformed
  // callers cannot silently become an upstream request. The browser removes
  // pasted whitespace before sending; this is the independent Worker boundary
  // for direct callers and stale clients.
  if (
    /\s/.test(rawAccountId) ||
    /\s/.test(rawToken) ||
    !/^[0-9a-f]{32}$/.test(accountId) ||
    token.length === 0
  ) {
    throw new WorkerError(ERROR_CODES.BAD_REQUEST);
  }
  return { accountId, token };
}

function parseTranscriptionInput(body) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new WorkerError(ERROR_CODES.BAD_REQUEST);
  }
  if (!requiredString(body.audioBase64)) {
    throw new WorkerError(ERROR_CODES.BAD_REQUEST);
  }
  if (body.language !== undefined && typeof body.language !== 'string') {
    throw new WorkerError(ERROR_CODES.BAD_REQUEST);
  }

  const credentials = parseCredentialInput(body);
  const language = typeof body.language === 'string' ? body.language.trim() : '';
  return {
    ...credentials,
    audioBase64: body.audioBase64,
    ...(language && language.toLowerCase() !== 'auto' ? { language } : {}),
  };
}

function parseVerifyInput(body) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new WorkerError(ERROR_CODES.BAD_REQUEST);
  }
  return parseCredentialInput(body);
}

function buildAiModelsSearchRequest(accountId, token) {
  return new Request(
    `${DEFAULT_UPSTREAM_BASE}/accounts/${encodeURIComponent(accountId)}/ai/models/search`,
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
    lower.includes('invalid credential') ||
    lower.includes('invalid request')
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

  if (stage === 'token_verify' && (status === 401 || status === 403)) {
    return ERROR_CODES.TOKEN_INVALID;
  }
  if (stage === 'ai_models_search' && status === 401) {
    return ERROR_CODES.TOKEN_INVALID;
  }
  if (stage === 'ai_models_search' && (status === 403 || status === 404)) {
    return ERROR_CODES.ACCOUNT_MISMATCH;
  }

  if (stage === 'token_verify' && responseTextSuggestsTokenFailure(bodyText)) {
    return ERROR_CODES.TOKEN_INVALID;
  }

  if (status === 401 || (status === 403 && responseTextSuggestsTokenFailure(bodyText))) {
    return ERROR_CODES.TOKEN_INVALID;
  }
  if (status === 403 || (stage === 'ai_run' && status === 404)) {
    return ERROR_CODES.ACCOUNT_MISMATCH;
  }
  return ERROR_CODES.UNCLASSIFIED;
}

function upstreamErrors(value) {
  return value !== null && typeof value === 'object' && Array.isArray(value.errors) ? value.errors : [];
}

function upstreamErrorCodes(value) {
  return upstreamErrors(value)
    .map(error => error?.code)
    .filter(code => typeof code === 'number' || typeof code === 'string');
}

function upstreamErrorMessage(value) {
  const message = upstreamErrors(value).find(error => typeof error?.message === 'string')?.message;
  return message ?? null;
}

async function readUpstreamBody(response, step) {
  let text;
  try {
    text = await response.text();
  } catch {
    throw new UpstreamFailure(ERROR_CODES.UNCLASSIFIED, { step, status: response.status });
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

async function fetchCloudflare(request, step) {
  let response;
  try {
    response = await fetch(request);
  } catch {
    throw new UpstreamFailure(ERROR_CODES.NETWORK_ERROR, {
      step,
      networkFailure: true,
    });
  }
  const body = await readUpstreamBody(response, step);
  if (!response.ok || apiEnvelopeFailed(body.value)) {
    throw new UpstreamFailure(classifyCloudflareFailure(response.status, body.text, step), {
      step,
      status: response.status,
      cfErrors: upstreamErrorCodes(body.value),
      upstreamMessage: upstreamErrorMessage(body.value),
    });
  }
  return body.value;
}

function redactDiagnostic(value, input) {
  if (typeof value !== 'string') {
    return null;
  }
  return [input?.accountId, input?.token]
    .filter(valueToRedact => typeof valueToRedact === 'string' && valueToRedact.length > 0)
    .sort((left, right) => right.length - left.length)
    .reduce((message, valueToRedact) => message.split(valueToRedact).join('[redacted]'), value);
}

function warnUpstreamFailure(endpoint, error, input, fallbackStep) {
  if (!(error instanceof UpstreamFailure)) {
    return;
  }
  console.warn(JSON.stringify({
    endpoint,
    step: error.step ?? fallbackStep,
    status: error.status,
    cfErrors: error.cfErrors,
    message: redactDiagnostic(error.upstreamMessage, input),
  }));
}

function errorHttpStatus(error) {
  if (error instanceof UpstreamFailure && error.networkFailure) {
    return 502;
  }
  switch (error?.code) {
    case ERROR_CODES.TOKEN_INVALID:
      return 401;
    case ERROR_CODES.ACCOUNT_MISMATCH:
      return 403;
    case ERROR_CODES.QUOTA_EXCEEDED:
      return 429;
    case ERROR_CODES.PAYLOAD_TOO_LARGE:
      return 413;
    case ERROR_CODES.BAD_REQUEST:
      return 400;
    default:
      return 500;
  }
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
    const upstream = await fetchCloudflare(buildUpstreamRequest(input), 'ai_run');
    const text = upstream?.result?.text ?? upstream?.text;
    if (typeof text !== 'string') {
      throw new WorkerError(ERROR_CODES.UNCLASSIFIED);
    }
    return jsonResponse(request, { ok: true, text });
  } catch (error) {
    const code = error instanceof WorkerError ? error.code : ERROR_CODES.UNCLASSIFIED;
    warnUpstreamFailure('stt', error, input, 'ai_run');
    return errorResponse(request, code, errorHttpStatus(error));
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
    // First validate the token itself, then validate Workers AI access to the
    // target account. Credentials are passed only to these in-flight requests.
    await fetchCloudflare(buildTokenVerifyRequest(input.token), 'token_verify');
    await fetchCloudflare(buildAiModelsSearchRequest(input.accountId, input.token), 'ai_models_search');
    return jsonResponse(request, { ok: true });
  } catch (error) {
    const code = error instanceof WorkerError ? error.code : ERROR_CODES.UNCLASSIFIED;
    warnUpstreamFailure('verify', error, input, 'token_verify');
    return errorResponse(request, code, errorHttpStatus(error));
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
