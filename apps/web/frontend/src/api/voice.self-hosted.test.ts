// @vitest-environment jsdom
/**
 * 自托管形态下的语音请求：走**当前页面所属的实例**，带平台 Bearer。
 *
 * 覆盖四块：
 * - **请求目标**：`<页面 origin>/api/voice/stt` 与 `/api/voice/verify`
 *   （不走官方 Worker，也不发到别的域）；
 * - **鉴权**：带平台 Bearer（该实例的访问令牌），请求体仍是既有那份 JSON；
 * - **重定向**：不跟随（重定向会把令牌带到别的地址去）；
 * - **停用**：连的是别的后端实例 / 明文 HTTP 时**一个请求都不发**。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  VOICE_ERROR_MESSAGES,
  VoiceApiError,
  VoiceUnavailableError,
  transcribeVoice,
  verifyVoiceCredentials,
} from './voice';
import { cacheConnectionConfig, DEFAULT_BACKEND_BASE_URL } from '../lib/connection';

const PAGE_ORIGIN = 'http://192.168.1.20:28642';
const fetchMock = vi.fn();
const originalLocation = Object.getOwnPropertyDescriptor(window, 'location');

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

/** 装成自托管页面（后端在返回 index 时插入的标记）。 */
function markSelfHosted(): void {
  const meta = document.createElement('meta');
  meta.setAttribute('name', 'sandbox-hosting');
  meta.setAttribute('content', 'self');
  document.head.appendChild(meta);
}

function setPageOrigin(origin: string): void {
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { origin, protocol: new URL(origin).protocol, hostname: new URL(origin).hostname },
  });
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  markSelfHosted();
  setPageOrigin(PAGE_ORIGIN);
  Object.defineProperty(window, 'isSecureContext', {
    configurable: true,
    value: true,
  });
  cacheConnectionConfig({ backendBaseUrl: PAGE_ORIGIN, token: 'sbx_test' });
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.head.querySelectorAll('meta[name="sandbox-hosting"]').forEach((node) => {
    node.remove();
  });
  if (originalLocation) {
    Object.defineProperty(window, 'location', originalLocation);
  }
  cacheConnectionConfig({ backendBaseUrl: DEFAULT_BACKEND_BASE_URL, token: '' });
});

describe('自托管形态的语音请求', () => {
  it('转写发到当前页面所在实例的 /api/voice/stt，带平台 Bearer', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ ok: true, text: '你好' }));

    await expect(
      transcribeVoice({ accountId: 'account', token: 'token', audioBase64: 'base64-audio' }),
    ).resolves.toBe('你好');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${PAGE_ORIGIN}/api/voice/stt`);
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer sbx_test');
    expect(JSON.parse(init.body as string)).toEqual({
      accountId: 'account',
      token: 'token',
      audioBase64: 'base64-audio',
    });
  });

  it('测试密钥走同一实例的 /api/voice/verify，请求体不变', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ ok: true }));

    await verifyVoiceCredentials({ accountId: 'account', token: 'token' });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${PAGE_ORIGIN}/api/voice/verify`);
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer sbx_test');
    expect(JSON.parse(init.body as string)).toEqual({ accountId: 'account', token: 'token' });
  });

  it('不跟随重定向（重定向会把平台令牌带到别的地址去）', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ ok: true, text: '你好' }));

    await transcribeVoice({ accountId: 'account', token: 'token', audioBase64: 'audio' });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.redirect).toBe('error');
  });

  it('手动切到别的后端实例：明确停用，一个请求都不发', async () => {
    cacheConnectionConfig({ backendBaseUrl: 'http://10.0.0.5:8000', token: 'sbx_test' });

    await expect(
      transcribeVoice({ accountId: 'account', token: 'token', audioBase64: 'audio' }),
    ).rejects.toBeInstanceOf(VoiceUnavailableError);
    await expect(
      verifyVoiceCredentials({ accountId: 'account', token: 'token' }),
    ).rejects.toBeInstanceOf(VoiceUnavailableError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('明文 HTTP（无麦克风能力）：明确停用，语音密钥不外发', async () => {
    Object.defineProperty(window, 'isSecureContext', {
      configurable: true,
      value: false,
    });

    await expect(
      transcribeVoice({ accountId: 'account', token: 'token', audioBase64: 'audio' }),
    ).rejects.toBeInstanceOf(VoiceUnavailableError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('上游错误码仍映射到固定文案（与官方 Worker 一致）', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ ok: false, code: 'TOKEN_INVALID' }, 401));

    await expect(
      transcribeVoice({ accountId: 'account', token: 'token', audioBase64: 'audio' }),
    ).rejects.toMatchObject({
      name: 'VoiceApiError',
      code: 'TOKEN_INVALID',
      message: VOICE_ERROR_MESSAGES.TOKEN_INVALID,
    });
  });

  it('网络失败仍归类为 NETWORK_ERROR', async () => {
    fetchMock.mockRejectedValueOnce(new Error('offline'));

    await expect(
      transcribeVoice({ accountId: 'account', token: 'token', audioBase64: 'audio' }),
    ).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
  });

  it('停用错误不是 VoiceApiError（不归类成上游转写失败）', async () => {
    cacheConnectionConfig({ backendBaseUrl: 'http://10.0.0.5:8000', token: 'sbx_test' });

    await expect(
      transcribeVoice({ accountId: 'account', token: 'token', audioBase64: 'audio' }),
    ).rejects.not.toBeInstanceOf(VoiceApiError);
  });
});
