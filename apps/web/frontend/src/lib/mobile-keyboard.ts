import { useCallback, useEffect, useRef, useState } from 'react';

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

function belowCloseThreshold(metrics: KeyboardViewportMetrics): boolean {
  return metrics.viewportHeight !== null &&
    metrics.innerHeight - metrics.viewportHeight < KEYBOARD_CLOSE_THRESHOLD_PX;
}

const OPEN_TIMEOUT_MS = 600;
const CLOSE_STABLE_MS = 250;

/** 不传 getInput 时仅观察全局遮挡，传入时只跟踪本实例的焦点和开关意图。 */
export function useKeyboardOpen(enabled: boolean, getInput?: () => HTMLTextAreaElement | undefined) {
  // 语音浮层在挂载首帧就要避开已弹起的键盘，终端则等 textarea 就绪再判断。
  const [open, setOpen] = useState(() =>
    enabled && !getInput && isKeyboardOpen(readKeyboardMetrics(), isTouchDevice()),
  );
  const [requested, setRequested] = useState(false);
  const visible = useRef(open);
  // 用户允许输入法与按钮的乐观状态分开，视口变化和超时都不撤销输入权限。
  const inputAllowed = useRef(false);
  const syncInputMode = useCallback((input: HTMLTextAreaElement) => {
    if (inputAllowed.current) input.removeAttribute('inputmode');
    else input.inputMode = 'none';
  }, []);
  const intent = useRef<'pending' | 'shown' | null>(null);
  // pending 等待弹出，shown 等待稳定收起，两段计时互斥。
  const timer = useRef<number | null>(null);
  const cancelTimer = useCallback(() => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
  }, []);
  const clearIntent = useCallback(() => {
    cancelTimer();
    intent.current = null;
    setRequested(false);
  }, [cancelTimer]);
  const reset = useCallback(() => {
    clearIntent();
    inputAllowed.current = false;
    visible.current = false;
    setOpen(false);
  }, [clearIntent]);
  const requestOpen = useCallback(() => {
    cancelTimer();
    inputAllowed.current = true;
    intent.current = 'pending';
    setRequested(true);
    timer.current = window.setTimeout(clearIntent, OPEN_TIMEOUT_MS);
  }, [cancelTimer, clearIntent]);

  const sync = useCallback((): boolean => {
    const focused = enabled && (!getInput || getInput() === document.activeElement);
    const metrics = readKeyboardMetrics();
    const next = focused && isKeyboardOpen(metrics, isTouchDevice(), visible.current);
    visible.current = next;
    setOpen(next);
    if (next && inputAllowed.current) {
      cancelTimer();
      intent.current = 'shown';
      setRequested(true);
    } else if (intent.current === 'shown') {
      // 旧键盘的恢复事件可能早于新键盘弹出。连续低于关闭阈值才撤销按钮按下态。
      if (!belowCloseThreshold(metrics)) {
        cancelTimer();
      } else if (timer.current === null) {
        timer.current = window.setTimeout(() => {
          timer.current = null;
          if (belowCloseThreshold(readKeyboardMetrics())) clearIntent();
        }, CLOSE_STABLE_MS);
      }
    }
    return next;
  }, [enabled, getInput, cancelTimer, clearIntent]);

  useEffect(() => {
    if (!enabled) {
      reset();
      return undefined;
    }
    const viewport = window.visualViewport;
    const onFocusOut = (event: FocusEvent): void => {
      const input = getInput?.();
      if (!input || event.target !== input) return;
      reset();
      syncInputMode(input);
    };
    if (getInput) {
      document.addEventListener('focusin', sync);
      document.addEventListener('focusout', onFocusOut);
    }
    window.addEventListener('resize', sync);
    viewport?.addEventListener('resize', sync);
    viewport?.addEventListener('scroll', sync);
    sync();
    return () => {
      cancelTimer();
      document.removeEventListener('focusin', sync);
      document.removeEventListener('focusout', onFocusOut);
      window.removeEventListener('resize', sync);
      viewport?.removeEventListener('resize', sync);
      viewport?.removeEventListener('scroll', sync);
    };
  }, [enabled, getInput, sync, reset, cancelTimer, syncInputMode]);

  return { open, pressed: open || requested, requestOpen, reset, sync, syncInputMode };
}
