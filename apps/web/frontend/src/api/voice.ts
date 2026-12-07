import {
  VOICE_INPUT_EDGE_STT_URL,
  VOICE_INPUT_EDGE_VERIFY_URL,
} from '../lib/voice-endpoint';
import { normalizeVoiceAccountId, normalizeVoiceCredential } from '../lib/voice-preferences';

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

async function postVoice<T extends VoiceSuccessResponse>(url: string, body: object): Promise<T> {
  let response: Response;
  try {
    // This helper intentionally bypasses api/client.ts: the Worker URL is an
    // absolute build-time endpoint unrelated to the configurable backend base.
    response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'omit',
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

/** Submit one batch transcription request to the absolute Worker endpoint. */
export async function transcribeVoice(input: VoiceTranscriptionRequest): Promise<string> {
  const language = input.language?.trim();
  const body = {
    accountId: normalizeVoiceAccountId(input.accountId),
    token: normalizeVoiceCredential(input.token),
    audioBase64: input.audioBase64,
    ...(language && language.toLowerCase() !== 'auto' ? { language } : {}),
  };
  const response = await postVoice<VoiceSuccessResponse>(VOICE_INPUT_EDGE_STT_URL, body);
  if (typeof response.text !== 'string') {
    throw new VoiceApiError('UNCLASSIFIED');
  }
  return response.text;
}

/** Verify the Token itself and its access to the requested Account via Worker. */
export async function verifyVoiceCredentials(input: VoiceCredentialRequest): Promise<void> {
  await postVoice<VoiceSuccessResponse>(VOICE_INPUT_EDGE_VERIFY_URL, {
    accountId: normalizeVoiceAccountId(input.accountId),
    token: normalizeVoiceCredential(input.token),
  });
}
