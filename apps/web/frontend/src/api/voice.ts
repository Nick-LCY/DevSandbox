import { normalizeVoiceAccountId, normalizeVoiceCredential } from '../lib/voice-preferences';
import { currentVoiceTarget, type VoiceTarget } from '../lib/voice-target';

/** Error codes shared by both Worker voice endpoints. */
export type VoiceErrorCode =
  | 'TOKEN_INVALID'
  | 'ACCOUNT_MISMATCH'
  | 'QUOTA_EXCEEDED'
  | 'PAYLOAD_TOO_LARGE'
  | 'NETWORK_ERROR'
  | 'UNCLASSIFIED'
  | 'BAD_REQUEST';

/**
 * Fixed user-facing messages from PRD §5.  The request/response envelope and
 * error-code contract also come from `docs/prds/voice-input.md` §5.  Keep this
 * mapping in the frontend only; the Worker returns codes and never Chinese
 * error text.
 */
export const VOICE_ERROR_MESSAGES: Readonly<Record<VoiceErrorCode, string>> = {
  TOKEN_INVALID: 'Token 无效，请检查你的 Cloudflare 账户中的 API Token。',
  ACCOUNT_MISMATCH: 'Account ID 与 Token 不匹配，请确认它们属于你的同一个 Cloudflare 账户。',
  QUOTA_EXCEEDED: '你的 Cloudflare 账户的 Workers AI 配额或限流已用尽，请稍后再试或检查账户用量。',
  PAYLOAD_TOO_LARGE: '录音过长，超过了请求体限制（413），请缩短录音后重试。',
  NETWORK_ERROR: '语音转写网络请求失败，请检查网络连接后重试。',
  UNCLASSIFIED: '语音转写失败，请稍后重试；如问题持续，请检查你的 Cloudflare 账户。',
  // BAD_REQUEST is a local input-format failure; never present it as a
  // Cloudflare account or upstream authentication failure.
  BAD_REQUEST: '凭据格式不正确，请检查 Account ID 与 API Token。',
};

/**
 * 语音能力被**明确停用**（不是上游报错）。
 *
 * 触发情形（见 `src/lib/voice-target.ts`）：自托管形态下页面与后端实例不匹配
 * （用户手动切到了别的后端），或页面不是安全上下文（浏览器不提供麦克风能力，
 * 语音密钥还会明文过网）。这类情形**一个请求都不发**，只把中文原因交给界面。
 */
export class VoiceUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VoiceUnavailableError';
  }
}

export interface VoiceTranscriptionRequest {
  accountId: string;
  token: string;
  audioBase64: string;
  language?: string;
}

export interface VoiceCredentialRequest {
  accountId: string;
  token: string;
}

interface VoiceSuccessResponse {
  ok: true;
  text?: unknown;
}

interface VoiceFailureResponse {
  ok: false;
  code: unknown;
}

export class VoiceApiError extends Error {
  readonly code: VoiceErrorCode;

  constructor(code: VoiceErrorCode) {
    super(VOICE_ERROR_MESSAGES[code]);
    this.name = 'VoiceApiError';
    this.code = code;
  }
}

function isVoiceErrorCode(value: unknown): value is VoiceErrorCode {
  return (
    value === 'TOKEN_INVALID' ||
    value === 'ACCOUNT_MISMATCH' ||
    value === 'QUOTA_EXCEEDED' ||
    value === 'PAYLOAD_TOO_LARGE' ||
    value === 'NETWORK_ERROR' ||
    value === 'UNCLASSIFIED' ||
    value === 'BAD_REQUEST'
  );
}

function voiceError(value: unknown): VoiceApiError {
  return new VoiceApiError(isVoiceErrorCode(value) ? value : 'UNCLASSIFIED');
}

/**
 * 语音请求的传输细节。
 *
 * - **官方 Worker**（`official`）：与既有实现完全一致 —— 不带 Authorization，
 *   `credentials: 'omit'`，请求体就是 PRD §5 的那份 JSON。
 * - **自托管实例**（`self-hosted`）：请求发给**当前页面所属的实例**（同源），
 *   带**平台 Bearer**（该实例的访问令牌），请求体仍是同一份 JSON；**不跟随
 *   重定向**（重定向会把令牌带到别的地址去）。
 */
function requestOptionsFor(target: VoiceTarget): RequestInit {
  if (target.kind !== 'self-hosted') {
    return {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'omit',
    };
  }
  return {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${target.platformToken}`,
    },
    credentials: 'omit',
    // 同源接口不跟随重定向：重定向会把平台令牌带去别的地址。
    redirect: 'error',
  };
}

async function postVoice<T extends VoiceSuccessResponse>(
  target: VoiceTarget,
  url: string,
  body: object,
): Promise<T> {
  let response: Response;
  try {
    // This helper intentionally bypasses api/client.ts: the resolved Worker
    // endpoint is unrelated to the configurable backend base.
    response = await fetch(url, {
      ...requestOptionsFor(target),
      body: JSON.stringify(body),
    });
  } catch {
    throw new VoiceApiError('NETWORK_ERROR');
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    // A network failure or a non-JSON response has no usable Worker code.
    throw new VoiceApiError('NETWORK_ERROR');
  }

  if (payload !== null && typeof payload === 'object' && 'ok' in payload) {
    const envelope = payload as VoiceSuccessResponse | VoiceFailureResponse;
    if (envelope.ok === false) {
      throw voiceError(envelope.code);
    }
    if (envelope.ok === true) {
      return envelope as T;
    }
  }
  throw new VoiceApiError('UNCLASSIFIED');
}

/** Submit one batch transcription request to the resolved voice endpoint. */
export async function transcribeVoice(input: VoiceTranscriptionRequest): Promise<string> {
  const target = currentVoiceTarget();
  if (target.kind === 'disabled') {
    throw new VoiceUnavailableError(target.reason);
  }
  const language = input.language?.trim();
  const body = {
    accountId: normalizeVoiceAccountId(input.accountId),
    token: normalizeVoiceCredential(input.token),
    audioBase64: input.audioBase64,
    ...(language && language.toLowerCase() !== 'auto' ? { language } : {}),
  };
  const response = await postVoice<VoiceSuccessResponse>(target, target.sttUrl, body);
  if (typeof response.text !== 'string') {
    throw new VoiceApiError('UNCLASSIFIED');
  }
  return response.text;
}

/** Verify the Token itself and its access to the requested Account. */
export async function verifyVoiceCredentials(input: VoiceCredentialRequest): Promise<void> {
  const target = currentVoiceTarget();
  if (target.kind === 'disabled') {
    throw new VoiceUnavailableError(target.reason);
  }
  await postVoice<VoiceSuccessResponse>(target, target.verifyUrl, {
    accountId: normalizeVoiceAccountId(input.accountId),
    token: normalizeVoiceCredential(input.token),
  });
}
