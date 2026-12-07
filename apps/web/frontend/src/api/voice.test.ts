import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  VOICE_ERROR_MESSAGES,
  VoiceApiError,
  transcribeVoice,
  verifyVoiceCredentials,
} from './voice';
import {
  VOICE_INPUT_EDGE_STT_URL,
  VOICE_INPUT_EDGE_VERIFY_URL,
} from '../lib/voice-endpoint';

const fetchMock = vi.fn();

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('voice endpoint constants', () => {
  it('uses an absolute official HTTPS endpoint by default', () => {
    expect(VOICE_INPUT_EDGE_STT_URL).toBe('https://dev.sankabox.com/edge/stt');
    expect(VOICE_INPUT_EDGE_VERIFY_URL).toBe('https://dev.sankabox.com/edge/verify');
  });
});

describe('transcribeVoice', () => {
  it('posts the voice contract directly and omits auto language', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ ok: true, text: '你好' }));

    await expect(
      transcribeVoice({
        accountId: 'account',
        token: 'token',
        audioBase64: 'base64-audio',
        language: 'auto',
      }),
    ).resolves.toBe('你好');

    expect(fetchMock).toHaveBeenCalledWith(
      VOICE_INPUT_EDGE_STT_URL,
      expect.objectContaining({
        method: 'POST',
        credentials: 'omit',
        body: JSON.stringify({
          accountId: 'account',
          token: 'token',
          audioBase64: 'base64-audio',
        }),
      }),
    );
  });

  it('preserves an explicit language', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ ok: true, text: 'hello' }));

    await transcribeVoice({
      accountId: 'account',
      token: 'token',
      audioBase64: 'base64-audio',
      language: 'en',
    });

    expect(JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string)).toEqual({
      accountId: 'account',
      token: 'token',
      audioBase64: 'base64-audio',
      language: 'en',
    });
  });

  it('maps Worker error codes to the fixed PRD message', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ ok: false, code: 'TOKEN_INVALID' }, 401));

    await expect(
      transcribeVoice({ accountId: 'account', token: 'token', audioBase64: 'audio' }),
    ).rejects.toMatchObject({
      name: 'VoiceApiError',
      code: 'TOKEN_INVALID',
      message: VOICE_ERROR_MESSAGES.TOKEN_INVALID,
    });
  });

  it('maps every fixed error code to its fixed Chinese message', async () => {
    const cases = Object.entries(VOICE_ERROR_MESSAGES) as [keyof typeof VOICE_ERROR_MESSAGES, string][];
    for (const [code, message] of cases) {
      fetchMock.mockResolvedValueOnce(jsonResponse({ ok: false, code }, 400));
      await expect(
        transcribeVoice({ accountId: 'account', token: 'token', audioBase64: 'audio' }),
      ).rejects.toMatchObject({ code, message });
    }
  });
  it('maps network and non-JSON responses to NETWORK_ERROR', async () => {
    fetchMock.mockRejectedValueOnce(new Error('offline'));
    await expect(
      transcribeVoice({ accountId: 'account', token: 'token', audioBase64: 'audio' }),
    ).rejects.toMatchObject({ code: 'NETWORK_ERROR' });

    fetchMock.mockResolvedValueOnce({ json: async () => { throw new Error('not json'); } });
    await expect(
      transcribeVoice({ accountId: 'account', token: 'token', audioBase64: 'audio' }),
    ).rejects.toBeInstanceOf(VoiceApiError);
    await expect(
      transcribeVoice({ accountId: 'account', token: 'token', audioBase64: 'audio' }),
    ).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
  });
});

describe('verifyVoiceCredentials', () => {
  it('uses the independent verify endpoint and the same JSON envelope', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ ok: true }));

    await expect(verifyVoiceCredentials({ accountId: 'account', token: 'token' })).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledWith(
      VOICE_INPUT_EDGE_VERIFY_URL,
      expect.objectContaining({ body: JSON.stringify({ accountId: 'account', token: 'token' }) }),
    );
  });
});
