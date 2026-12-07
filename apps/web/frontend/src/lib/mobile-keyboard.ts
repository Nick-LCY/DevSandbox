import { useEffect, useState } from 'react';

/** 低于此遮挡高度按软键盘处理，过滤地址栏 / 工具栏的轻微视口变化。 */
export const KEYBOARD_OCCLUSION_THRESHOLD_PX = 100;

export interface KeyboardViewportMetrics {
  innerHeight: number;
  viewportHeight: number | null;
  offsetTop: number;
}

/** 由任务 02 的 visualViewport 指标派生「软键盘是否弹起」。 */
export function isKeyboardOpen(metrics: KeyboardViewportMetrics): boolean {
  if (metrics.viewportHeight === null) {
    return false;
  }
  const obscuredHeight = metrics.innerHeight - (metrics.offsetTop + metrics.viewportHeight);
  return obscuredHeight >= KEYBOARD_OCCLUSION_THRESHOLD_PX;
}

function readKeyboardMetrics(): KeyboardViewportMetrics {
  if (typeof window === 'undefined') {
    return { innerHeight: 0, viewportHeight: null, offsetTop: 0 };
  }
  const viewport = window.visualViewport;
  return {
    innerHeight: window.innerHeight,
    viewportHeight: viewport?.height ?? null,
    offsetTop: viewport?.offsetTop ?? 0,
  };
}

/** 监听 visualViewport，给浮层提供实时的键盘开合状态。 */
export function useKeyboardOpen(): boolean {
  const [open, setOpen] = useState(() => isKeyboardOpen(readKeyboardMetrics()));

  useEffect(() => {
    const viewport = window.visualViewport;
    const update = (): void => {
      setOpen(isKeyboardOpen(readKeyboardMetrics()));
    };
    window.addEventListener('resize', update);
    viewport?.addEventListener('resize', update);
    viewport?.addEventListener('scroll', update);
    update();
    return () => {
      window.removeEventListener('resize', update);
      viewport?.removeEventListener('resize', update);
      viewport?.removeEventListener('scroll', update);
    };
  }, []);

  return open;
}
