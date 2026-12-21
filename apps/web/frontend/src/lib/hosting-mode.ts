/**
 * 运行形态探测：官方网页 / 桌面壳 vs 自托管（Linux 部署）。
 *
 * 自托管形态由**后端在返回 index 时**给同一份打包产物插入标记：
 *
 * ```html
 * <meta name="sandbox-hosting" content="self">
 * ```
 *
 * 官方部署（Cloudflare Workers 托管）与桌面壳（Tauri 自定义协议）都不插这个
 * 标记 —— **没有标记就是官方网页 / 桌面，全部老行为不变**（构建期绝对语音端点、
 * 默认后端地址、连接配置口径都不受影响）。
 *
 * 探测口径：**只看运行期 DOM**，不看构建期常量 —— 同一份产物两种形态都能跑。
 */

/** 自托管标记的 meta 名称。 */
export const SELF_HOSTING_META_NAME = 'sandbox-hosting';

/** 自托管标记的 meta 内容值。 */
export const SELF_HOSTING_META_VALUE = 'self';

function currentDocument(): Document | null {
  return typeof document === 'undefined' ? null : document;
}

/**
 * 当前页面是不是自托管形态。
 *
 * 标记由后端在返回 index 时插入，因此**页面加载完成后**才判定得了；
 * 判定结果在整个页面生命周期内不变（meta 不会被前端改写）。
 */
export function isSelfHostedPage(): boolean {
  const doc = currentDocument();
  if (!doc) {
    return false;
  }
  const meta = doc.querySelector(`meta[name="${SELF_HOSTING_META_NAME}"]`);
  if (!meta) {
    return false;
  }
  const content = (meta.getAttribute('content') ?? '').trim().toLowerCase();
  return content === SELF_HOSTING_META_VALUE;
}

/**
 * 页面自身的 origin（`http(s)://host:port`）。
 *
 * 自托管形态下它就是**当前页面所属的后端实例地址** —— 语音等"只发给本实例"的
 * 能力按它判定归属。`file:` 等没有 origin 的场景返回 null。
 */
export function pageOrigin(): string | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const origin = window.location?.origin;
  if (!origin || origin === 'null') {
    return null;
  }
  try {
    const url = new URL(origin);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return null;
    }
    return url.origin;
  } catch {
    return null;
  }
}
