import http from 'node:http';

const port = Number(process.argv[2] ?? process.env.VOICE_TEST_PORT ?? '8300');
const allowedOrigin = `http://127.0.0.1:${process.env.CONSOLE_STATIC_PORT ?? '8200'}`;

const state = {
  verifyCode: null,
  sttCode: null,
  text: '语音假上游文本',
  delayMs: 0,
  networkFailure: false,
  requests: [],
};

const errorCodes = new Set([
  'TOKEN_INVALID',
  'ACCOUNT_MISMATCH',
  'QUOTA_EXCEEDED',
  'PAYLOAD_TOO_LARGE',
  'NETWORK_ERROR',
  'UNCLASSIFIED',
  'BAD_REQUEST',
]);

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': allowedOrigin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    Vary: 'Origin',
  };
}

function sendJson(response, status, body) {
  response.writeHead(status, {
    ...corsHeaders(),
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  response.end(JSON.stringify(body));
}

function readJson(request) {
  return new Promise((resolve, reject) => {
    let body = '';
    request.setEncoding('utf8');
    request.on('data', (chunk) => {
      body += chunk;
      if (body.length > 20 * 1024 * 1024) {
        reject(new Error('request too large'));
        request.destroy();
      }
    });
    request.on('end', () => {
      try {
        resolve(JSON.parse(body));
      } catch {
        reject(new Error('invalid json'));
      }
    });
    request.on('error', reject);
  });
}

function isWavBase64(value) {
  if (typeof value !== 'string' || value.length === 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    return false;
  }
  try {
    const bytes = Buffer.from(value, 'base64');
    if (bytes.length < 44 || bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE') {
      return false;
    }
    const fmt = bytes.toString('ascii', 12, 16) === 'fmt ';
    const pcm = bytes.readUInt16LE(20) === 1;
    const mono = bytes.readUInt16LE(22) === 1;
    const sampleRate = bytes.readUInt32LE(24) === 16000;
    const bits = bytes.readUInt16LE(34) === 16;
    return fmt && pcm && mono && sampleRate && bits;
  } catch {
    return false;
  }
}

function record(pathname, body, status, code) {
  const languagePresent = Object.prototype.hasOwnProperty.call(body, 'language');
  state.requests.push({
    path: pathname,
    languagePresent,
    language: languagePresent && typeof body.language === 'string' ? body.language : null,
    validWav: pathname === '/edge/stt' ? isWavBase64(body.audioBase64) : null,
    status,
    code: code ?? null,
  });
}

function configuredCode(kind) {
  const code = kind === 'verify' ? state.verifyCode : state.sttCode;
  return errorCodes.has(code) ? code : null;
}

function handleControl(request, response, pathname) {
  if (request.method === 'GET' && pathname === '/__voice__/state') {
    return sendJson(response, 200, {
      requests: state.requests,
      verifyCode: state.verifyCode,
      sttCode: state.sttCode,
      text: state.text,
      delayMs: state.delayMs,
      networkFailure: state.networkFailure,
    });
  }
  if (request.method === 'POST' && pathname === '/__voice__/reset') {
    state.requests.length = 0;
    state.verifyCode = null;
    state.sttCode = null;
    state.text = '语音假上游文本';
    state.delayMs = 0;
    state.networkFailure = false;
    return sendJson(response, 200, { ok: true });
  }
  if (request.method === 'POST' && pathname === '/__voice__/configure') {
    return readJson(request)
      .then((body) => {
        state.verifyCode = typeof body.verifyCode === 'string' ? body.verifyCode : null;
        state.sttCode = typeof body.sttCode === 'string' ? body.sttCode : null;
        state.text = typeof body.text === 'string' ? body.text : '语音假上游文本';
        state.delayMs = Number.isFinite(body.delayMs) ? Math.max(0, Number(body.delayMs)) : 0;
        state.networkFailure = body.networkFailure === true;
        state.requests.length = 0;
        sendJson(response, 200, { ok: true });
      })
      .catch(() => sendJson(response, 400, { ok: false, code: 'BAD_REQUEST' }));
  }
  sendJson(response, 404, { ok: false, code: 'BAD_REQUEST' });
}

async function handleVoice(request, response, pathname) {
  try {
    const body = await readJson(request);
    const kind = pathname === '/edge/verify' ? 'verify' : 'stt';
    const configured = configuredCode(kind);
    if (kind === 'stt' && state.networkFailure) {
      record(pathname, body, 0, 'NETWORK_ERROR');
      request.socket.destroy();
      return;
    }
    if (state.delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, state.delayMs));
    }
    if (configured === 'PAYLOAD_TOO_LARGE') {
        record(pathname, body, 413, configured);
      return sendJson(response, 413, { ok: false, code: configured });
    }
    if (configured) {
      record(pathname, body, 200, configured);
      return sendJson(response, 200, { ok: false, code: configured });
    }
    if (kind === 'stt') {
      record(pathname, body, 200, null);
      return sendJson(response, 200, { ok: true, text: state.text });
    }
    record(pathname, body, 200, null);
    return sendJson(response, 200, { ok: true });
  } catch {
    return sendJson(response, 400, { ok: false, code: 'BAD_REQUEST' });
  }
}

const server = http.createServer((request, response) => {
  const url = new URL(request.url ?? '/', `http://${request.headers.host ?? '127.0.0.1'}`);
  if (request.method === 'OPTIONS') {
    response.writeHead(204, corsHeaders());
    response.end();
    return;
  }
  if (url.pathname.startsWith('/__voice__/')) {
    handleControl(request, response, url.pathname);
    return;
  }
  if (request.method === 'POST' && (url.pathname === '/edge/stt' || url.pathname === '/edge/verify')) {
    handleVoice(request, response, url.pathname);
    return;
  }
  sendJson(response, 404, { ok: false, code: 'BAD_REQUEST' });
});

server.listen(port, '127.0.0.1');
process.on('SIGTERM', () => server.close(() => process.exit(0)));
process.on('SIGINT', () => server.close(() => process.exit(0)));
