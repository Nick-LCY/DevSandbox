import assert from 'node:assert/strict';
import test from 'node:test';

import worker from './index.js';
import { buildUpstreamRequest } from './helpers.js';

const originalFetch = globalThis.fetch;
const VALID_ACCOUNT_ID = '0123456789abcdef0123456789abcdef';
const VALID_TOKEN = 'voice-test-token-123456';

test.afterEach(() => {
  globalThis.fetch = originalFetch;
});

function request(path, init = {}) {
  return new Request(`https://dev.sankabox.com${path}`, init);
}

async function json(response) {
  return response.json();
}

test('only allows listed origins for OPTIONS preflight', async () => {
  const allowed = await worker.fetch(
    request('/edge/stt', {
      method: 'OPTIONS',
      headers: { Origin: 'https://dev.sankabox.com' },
    }),
  );
  assert.equal(allowed.status, 204);
  assert.equal(allowed.headers.get('Access-Control-Allow-Origin'), 'https://dev.sankabox.com');
  assert.match(allowed.headers.get('Access-Control-Allow-Methods'), /POST/);

  const denied = await worker.fetch(
    request('/edge/stt', {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.example' },
    }),
  );
  assert.equal(denied.status, 403);
  assert.equal(denied.headers.get('Access-Control-Allow-Origin'), null);
});

test('routes verify through token validation then account access', async () => {
  const calls = [];
  globalThis.fetch = async upstreamRequest => {
    calls.push(upstreamRequest);
    return new Response(JSON.stringify({ success: true }), { status: 200 });
  };

  const response = await worker.fetch(
    request('/edge/verify', {
      method: 'POST',
      headers: {
        Origin: 'tauri://localhost',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ accountId: VALID_ACCOUNT_ID, token: VALID_TOKEN }),
    }),
  );

  assert.equal(response.status, 200);
  assert.deepEqual(await json(response), { ok: true });
  assert.deepEqual(calls.map(call => [call.method, new URL(call.url).pathname]), [
    ['GET', '/client/v4/user/tokens/verify'],
    ['GET', `/client/v4/accounts/${VALID_ACCOUNT_ID}/ai/models/search`],
  ]);
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), 'tauri://localhost');
});

test('maps account access 403 to ACCOUNT_MISMATCH without exposing credentials', async () => {
  let callCount = 0;
  globalThis.fetch = async () => {
    callCount += 1;
    return new Response(
      JSON.stringify(callCount === 1 ? { success: true } : { success: false, errors: [{ message: 'forbidden' }] }),
      { status: callCount === 1 ? 200 : 403 },
    );
  };

  const response = await worker.fetch(
    request('/edge/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountId: VALID_ACCOUNT_ID, token: VALID_TOKEN }),
    }),
  );

  assert.equal(response.status, 403);
  assert.deepEqual(await json(response), { ok: false, code: 'ACCOUNT_MISMATCH' });
});

test('builds the replaceable JSON + base64 upstream seam', async () => {
  const upstreamRequest = buildUpstreamRequest({
    accountId: 'account',
    token: 'secret-token',
    audioBase64: 'audio',
    language: 'zh',
  });
  assert.equal(upstreamRequest.method, 'POST');
  assert.equal(upstreamRequest.headers.get('Authorization'), 'Bearer secret-token');
  assert.deepEqual(await upstreamRequest.json(), { audio: 'audio', language: 'zh' });
});

test('rejects invalid credential format before any upstream call', async () => {
  let callCount = 0;
  globalThis.fetch = async () => {
    callCount += 1;
    return new Response('{}', { status: 200 });
  };

  for (const credentials of [
    { accountId: 'not-an-account-id', token: VALID_TOKEN },
    { accountId: VALID_ACCOUNT_ID, token: 'short-token' },
  ]) {
    const response = await worker.fetch(
      request('/edge/stt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...credentials, audioBase64: 'audio' }),
      }),
    );
    assert.equal(response.status, 400);
    assert.deepEqual(await json(response), { ok: false, code: 'BAD_REQUEST' });
  }
  assert.equal(callCount, 0);
});

test('returns transcription text and maps upstream 401', async () => {
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ success: true, result: { text: 'transcribed' } }), { status: 200 });
  const success = await worker.fetch(
    request('/edge/stt', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountId: VALID_ACCOUNT_ID, token: VALID_TOKEN, audioBase64: 'audio' }),
    }),
  );
  assert.deepEqual(await json(success), { ok: true, text: 'transcribed' });

  globalThis.fetch = async () => new Response('{}', { status: 401 });
  const failed = await worker.fetch(
    request('/edge/stt', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountId: VALID_ACCOUNT_ID, token: VALID_TOKEN, audioBase64: 'audio' }),
    }),
  );
  assert.deepEqual(await json(failed), { ok: false, code: 'TOKEN_INVALID' });
});

test('keeps unrelated non-asset paths as 404', async () => {
  const response = await worker.fetch(request('/some-hash-route'));
  assert.equal(response.status, 404);
});
