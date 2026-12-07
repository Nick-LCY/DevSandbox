export const CONSOLE_VIEWPORT_HEIGHT = '--console-viewport-height';
export const CONSOLE_KEYBOARD_TOP = '--console-keyboard-top';

export interface VisualViewportMetrics {
  innerHeight: number;
  viewportHeight: number | null;
  offsetTop: number;
}

export interface ConsoleViewportValues {
  height: number;
  keyboardTop: number;
}

/** 将浏览器尺寸转成 CSS 可用的非负整数像素值。 */
export function pixelValue(value: number): number {
  return Math.max(0, Math.round(Number.isFinite(value) ? value : 0));
}

/**
 * 计算根容器高度和键盘上沿。
 *
 * visualViewport 的底边就是当前可视区域的下沿；键盘存在时，它也是键盘
 * 的上沿。没有 visualViewport 时退回 window.innerHeight，配合 CSS 的 100dvh
 * 兜底即可继续工作。
 */
export function measureConsoleViewport(metrics: VisualViewportMetrics): ConsoleViewportValues {
  const height = metrics.viewportHeight ?? metrics.innerHeight;
  return {
    height: pixelValue(height),
    keyboardTop: pixelValue(metrics.offsetTop + height),
  };
}

/** 比较未取整的原始尺寸，避免亚像素抖动触发 CSS 变量写入。 */
export function hasMeaningfulViewportChange(
  previous: VisualViewportMetrics | null,
  next: VisualViewportMetrics,
): boolean {
  if (previous === null) {
    return true;
  }
  return (
    Math.abs(previous.innerHeight - next.innerHeight) >= 1 ||
    Math.abs((previous.viewportHeight ?? previous.innerHeight) - (next.viewportHeight ?? next.innerHeight)) >=
      1 ||
    Math.abs(previous.offsetTop - next.offsetTop) >= 1
  );
}

export function writeConsoleViewportValues(
  style: Pick<CSSStyleDeclaration, 'setProperty'>,
  values: ConsoleViewportValues,
): void {
  style.setProperty(CONSOLE_VIEWPORT_HEIGHT, `${values.height}px`);
  style.setProperty(CONSOLE_KEYBOARD_TOP, `${values.keyboardTop}px`);
}
