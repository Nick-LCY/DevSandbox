import { useEffect, useState } from 'react';

import { isTouchDevice } from './device-branch';
import type { VisualViewportMetrics } from './mobile-viewport';

/** 视口缩减达到此值时，从关闭态进入软键盘打开态。 */
export const KEYBOARD_OPEN_THRESHOLD_PX = 100;
/** 视口缩减低于此值时，从打开态回到关闭态。 */
export const KEYBOARD_CLOSE_THRESHOLD_PX = 60;

export type KeyboardViewportMetrics = VisualViewportMetrics;

/**
 * 由 visualViewport 指标派生「软键盘是否弹起」。
 *
 * 这是项目唯一的键盘态判定：键条和语音浮层都通过 useKeyboardOpen 使用它。
 * 视口高度按布局视口相对缩减计算；关闭态用 100px 打开，打开态低于 60px 关闭，
 * 中间区间保持上一次状态；offsetTop 只服务于视口底边定位，不参与键盘猜测。
 */
export function isKeyboardOpen(
  metrics: KeyboardViewportMetrics,
  touchDevice: boolean,
  wasOpen = false,
): boolean {
  if (!touchDevice || metrics.viewportHeight === null) {
    return false;
  }
  const occlusion = metrics.innerHeight - metrics.viewportHeight;
  return wasOpen
    ? occlusion >= KEYBOARD_CLOSE_THRESHOLD_PX
    : occlusion >= KEYBOARD_OPEN_THRESHOLD_PX;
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
export function useKeyboardOpen(enabled = true): boolean {
  const [open, setOpen] = useState(() =>
    enabled ? isKeyboardOpen(readKeyboardMetrics(), isTouchDevice()) : false,
  );

  useEffect(() => {
    if (!enabled) {
      setOpen(false);
      return undefined;
    }
    const viewport = window.visualViewport;
    const update = (): void => {
      setOpen((wasOpen) => isKeyboardOpen(readKeyboardMetrics(), isTouchDevice(), wasOpen));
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
  }, [enabled]);

  return open;
}
