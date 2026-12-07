// JS 结构分叉与 CSS `--breakpoint-desktop` 必须同步：两处都以 1024px 为断点。
export const MOBILE_VIEWPORT_QUERY = '(width < 1024px)';
export const COARSE_POINTER_QUERY = '(pointer: coarse)';

export type ViewportMode = 'mobile' | 'desktop';

function mediaQuery(query: string): MediaQueryList | null {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return null;
  }
  return window.matchMedia(query);
}

/** 只按视口宽度分叉：不读取 UA、设备型号或横竖屏状态。 */
export function getViewportMode(): ViewportMode {
  return mediaQuery(MOBILE_VIEWPORT_QUERY)?.matches === true ? 'mobile' : 'desktop';
}

export function isMobileViewport(): boolean {
  return getViewportMode() === 'mobile';
}

/**
 * 触屏能力与视口宽度解耦：粗指针或浏览器报告的触点数量都可判定为触屏。
 * 这里不参与 `getViewportMode()`，避免触屏桌面和窄窗口鼠标设备被混为一类。
 */
export function isTouchDevice(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  const coarsePointer = mediaQuery(COARSE_POINTER_QUERY)?.matches === true;
  const maxTouchPoints =
    typeof navigator === 'undefined' || typeof navigator.maxTouchPoints !== 'number'
      ? 0
      : navigator.maxTouchPoints;
  return coarsePointer || maxTouchPoints > 0;
}

/** 订阅断点变化，浏览器不支持 addEventListener 时兼容旧 MediaQueryList API。 */
export function subscribeToViewportMode(onChange: () => void): () => void {
  const query = mediaQuery(MOBILE_VIEWPORT_QUERY);
  if (!query) {
    return () => {};
  }
  const listener = () => onChange();
  if (typeof query.addEventListener === 'function') {
    query.addEventListener('change', listener);
    return () => query.removeEventListener('change', listener);
  }
  query.addListener(listener);
  return () => query.removeListener(listener);
}
