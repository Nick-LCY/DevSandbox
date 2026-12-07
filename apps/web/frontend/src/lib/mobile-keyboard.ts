import { useEffect, useState } from 'react';

import { isTouchDevice } from './device-branch';
import type { VisualViewportMetrics } from './mobile-viewport';

/** 低于此遮挡高度按软键盘处理，过滤地址栏 / 工具栏的轻微视口变化。 */
export const KEYBOARD_OCCLUSION_THRESHOLD_PX = 100;

export type KeyboardViewportMetrics = VisualViewportMetrics;

/**
 * 由 visualViewport 指标派生「软键盘是否弹起」。
 *
 * 这是项目唯一的键盘态判定：键条和语音浮层都通过 useKeyboardOpen 使用它。
 * 视口高度按布局视口相对缩减计算；offsetTop 只服务于视口底边定位，不参与键盘猜测。
 */
export function isKeyboardOpen(
  metrics: KeyboardViewportMetrics,
  touchDevice: boolean,
): boolean {
  if (!touchDevice || metrics.viewportHeight === null) {
    return false;
  }
  return metrics.innerHeight - metrics.viewportHeight >= KEYBOARD_OCCLUSION_THRESHOLD_PX;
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
  const [open, setOpen] = useState(() =>
    isKeyboardOpen(readKeyboardMetrics(), isTouchDevice()),
  );

  useEffect(() => {
    const viewport = window.visualViewport;
    const update = (): void => {
      setOpen(isKeyboardOpen(readKeyboardMetrics(), isTouchDevice()));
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
