export const DEFAULT_UPSTREAM_BASE = 'https://api.cloudflare.com/client/v4';
const WHISPER_MODEL = '@cf/openai/whisper-large-v3-turbo';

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
