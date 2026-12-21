/**
 * 浏览器能力探测：**按能力提示**，不做猜测式报错，也不做降级绕行。
 *
 * 非安全上下文（明文 HTTP 且不是回环地址）下，浏览器**不提供**剪贴板与麦克风
 * 能力：`navigator.clipboard` 与 `navigator.mediaDevices.getUserMedia` 都不存在。
 * 这里只做能力探测与固定文案，调用方据此提示用户，不尝试绕行。
 */

/** 剪贴板能力缺失时的提示（追加在失败文案后）。 */
export const CLIPBOARD_UNAVAILABLE_HINT = '当前环境不提供剪贴板能力（需 HTTPS 或 localhost）';

/** 麦克风能力缺失时的提示。 */
export const MICROPHONE_UNAVAILABLE_HINT = '当前环境不提供麦克风能力（需 HTTPS 或 localhost）';

/** 剪贴板对象是否存在（不区分读 / 写）。 */
export function hasClipboardApi(): boolean {
  return typeof navigator !== 'undefined' && Boolean(navigator.clipboard);
}

/** 剪贴板写入能力是否存在。 */
export function hasClipboardWriteApi(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.clipboard?.writeText === 'function'
  );
}

/** 剪贴板读取能力是否存在。 */
export function hasClipboardReadApi(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.clipboard?.readText === 'function'
  );
}

/** 回环地址（`localhost` / `127.0.0.1` / `::1`）。 */
export function isLoopbackHostname(hostname: string): boolean {
  const host = hostname.trim().toLowerCase();
  return (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host === '[::1]'
  );
}

/**
 * 页面是否处于**安全上下文**（HTTPS 或回环地址）。
 *
 * 非安全上下文下浏览器不提供剪贴板与麦克风能力，明文链路还会把请求体里的
 * 凭据暴露给同网段的人 —— 自托管形态据此**停用语音**；官方与桌面形态的既有
 * 语音行为不受影响。
 *
 * 判定优先用 `window.isSecureContext`；老浏览器没有这个属性时按地址兜底
 * （HTTPS 或回环地址算安全上下文）。
 */
export function isSecureContextAvailable(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  if (typeof window.isSecureContext === 'boolean') {
    return window.isSecureContext;
  }
  const protocol = window.location?.protocol;
  if (protocol === 'https:') {
    return true;
  }
  return protocol === 'http:' && isLoopbackHostname(window.location?.hostname ?? '');
}

/**
 * 剪贴板失败文案：能力缺失时补一句"为什么不行"，其余情况沿用既有文案。
 *
 * `action` 决定动词（复制 / 读取），其余部分与既有失败提示完全一致。
 */
export function describeClipboardFailure(action: 'copy' | 'read'): string {
  const base = action === 'copy' ? '复制到系统剪贴板失败' : '读取系统剪贴板失败';
  const available = action === 'copy' ? hasClipboardWriteApi() : hasClipboardReadApi();
  return available ? base : `${base}：${CLIPBOARD_UNAVAILABLE_HINT}`;
}
