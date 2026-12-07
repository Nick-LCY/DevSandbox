const OFFICIAL_VOICE_ENDPOINT = 'https://dev.sankabox.com/edge/stt';

/**
 * Voice endpoint is a build-time absolute URL. 自托管/换域名构建需自行注入该变量，否则语音不可用。
 * The browser must not infer an endpoint from window.location.
 */
function buildVoiceEndpoint(): string {
  const configured = import.meta.env.VITE_VOICE_ENDPOINT?.trim();
  const candidate = configured || OFFICIAL_VOICE_ENDPOINT;
  try {
    const url = new URL(candidate);
    const localHttp =
      url.protocol === 'http:' &&
      (url.hostname === '127.0.0.1' || url.hostname === 'localhost');
    if ((url.protocol !== 'https:' && !localHttp) || !url.hostname) {
      return OFFICIAL_VOICE_ENDPOINT;
    }
    url.pathname = '/edge/stt';
    url.search = '';
    url.hash = '';
    return url.toString().replace(/\/$/, '');
  } catch {
    return OFFICIAL_VOICE_ENDPOINT;
  }
}

/** Absolute Worker endpoint used by the batch transcription request. */
export const VOICE_INPUT_EDGE_STT_URL = buildVoiceEndpoint();

/** The credential-test endpoint on the same build-time Worker origin. */
export const VOICE_INPUT_EDGE_VERIFY_URL = new URL(
  '/edge/verify',
  VOICE_INPUT_EDGE_STT_URL,
).toString();
