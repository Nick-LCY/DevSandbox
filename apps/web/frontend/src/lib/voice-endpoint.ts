const OFFICIAL_VOICE_ENDPOINT = 'https://dev.sankabox.com/edge/stt';
const DEFAULT_VOICE_ENDPOINT = '/edge/stt';

function currentOrigin(): string | null {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    const origin = window.location.origin;
    return origin && origin !== 'null' ? origin : null;
  } catch {
    return null;
  }
}

function normalizeVoiceEndpoint(candidate: string, origin: string | null): string | null {
  const scheme = candidate.match(/^([a-z][a-z\d+.-]*):/i)?.[1].toLowerCase();
  if (scheme && (scheme !== 'https' && scheme !== 'http' || !/^https?:\/\//i.test(candidate))) {
    return null;
  }
  if (/^https?:\/\//i.test(candidate) && !/^https?:\/\/[^/?#]+/i.test(candidate)) {
    return null;
  }
  try {
    const url = new URL(candidate, origin ?? undefined);
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || !url.hostname) {
      return null;
    }
    // The edge route is fixed; query/hash input is deliberately discarded.
    url.pathname = '/edge/stt';
    url.search = '';
    url.hash = '';
    return url.toString().replace(/\/$/, '');
  } catch {
    return null;
  }
}

/** Resolve an injected endpoint or same-origin default. Exported for endpoint tests. */
export function resolveVoiceEndpoint(
  configured: string | undefined,
  origin: string | null = currentOrigin(),
): string {
  const candidate = configured?.trim() || DEFAULT_VOICE_ENDPOINT;
  const normalized = normalizeVoiceEndpoint(candidate, origin);
  if (normalized) {
    return normalized;
  }
  // A relative default cannot be resolved during SSR / tests without a window;
  // retain the old official absolute fallback in that environment.
  return normalizeVoiceEndpoint(DEFAULT_VOICE_ENDPOINT, origin) ?? OFFICIAL_VOICE_ENDPOINT;
}

/** Resolved URL used by the batch transcription request. */
export const VOICE_INPUT_EDGE_STT_URL = resolveVoiceEndpoint(import.meta.env.VITE_VOICE_ENDPOINT);

/** The credential-test endpoint on the same resolved Worker origin. */
export const VOICE_INPUT_EDGE_VERIFY_URL = new URL(
  '/edge/verify',
  VOICE_INPUT_EDGE_STT_URL,
).toString();
