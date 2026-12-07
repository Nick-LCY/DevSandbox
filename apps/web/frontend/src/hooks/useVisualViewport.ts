import { useEffect } from 'react';

import {
  CONSOLE_KEYBOARD_TOP,
  CONSOLE_VIEWPORT_HEIGHT,
  hasMeaningfulViewportChange,
  measureConsoleViewport,
  writeConsoleViewportValues,
  type VisualViewportMetrics,
} from '../lib/mobile-viewport';

const SETTLE_DELAY_MS = 120;

let viewportVariableOwnerCount = 0;

type ViewportEventTarget = Pick<EventTarget, 'addEventListener' | 'removeEventListener'>;

function readMetrics(): VisualViewportMetrics {
  const viewport = window.visualViewport;
  return {
    innerHeight: window.innerHeight,
    viewportHeight: viewport?.height ?? null,
    offsetTop: viewport?.offsetTop ?? 0,
  };
}

/**
 * 把可视视口尺寸同步到 documentElement 的 CSS 变量。
 *
 * 事件只负责安排一次 rAF；软键盘动画结束后再安排一次 settle，避免中间帧
 * 把尺寸写得过于频繁。这里不触碰终端实例，终端仍由自己的 ResizeObserver / fit
 * 路径响应外层尺寸变化。
 */
export function useVisualViewport(): void {
  useEffect(() => {
    const rootStyle = document.documentElement.style;
    const viewport = window.visualViewport as (VisualViewport & ViewportEventTarget) | null;
    const eventTargets: ViewportEventTarget[] = [window];
    if (viewport) {
      eventTargets.push(viewport);
    }

    let frame: number | null = null;
    let frameUsesTimeout = false;
    let settleTimer: number | null = null;
    let previousMetrics: VisualViewportMetrics | null = null;
    let disposed = false;
    let didWriteVariables = false;

    const commit = (): void => {
      frame = null;
      if (disposed) {
        return;
      }
      const metrics = readMetrics();
      if (!hasMeaningfulViewportChange(previousMetrics, metrics)) {
        return;
      }
      previousMetrics = metrics;
      writeConsoleViewportValues(rootStyle, measureConsoleViewport(metrics));
      if (!didWriteVariables) {
        didWriteVariables = true;
        viewportVariableOwnerCount += 1;
      }
    };

    const scheduleFrame = (): void => {
      if (frame !== null || disposed) {
        return;
      }
      if (typeof window.requestAnimationFrame === 'function') {
        frameUsesTimeout = false;
        frame = window.requestAnimationFrame(commit);
      } else {
        frameUsesTimeout = true;
        frame = window.setTimeout(commit, 0);
      }
    };

    const schedule = (): void => {
      scheduleFrame();
      if (settleTimer !== null) {
        window.clearTimeout(settleTimer);
      }
      settleTimer = window.setTimeout(() => {
        settleTimer = null;
        scheduleFrame();
      }, SETTLE_DELAY_MS);
    };

    const onViewportChange = (): void => {
      schedule();
    };

    for (const target of eventTargets) {
      target.addEventListener('resize', onViewportChange);
    }
    if (viewport) {
      viewport.addEventListener('scroll', onViewportChange);
    }

    schedule();

    return () => {
      disposed = true;
      for (const target of eventTargets) {
        target.removeEventListener('resize', onViewportChange);
      }
      if (viewport) {
        viewport.removeEventListener('scroll', onViewportChange);
      }
      if (frame !== null) {
        if (frameUsesTimeout) {
          window.clearTimeout(frame);
        } else {
          window.cancelAnimationFrame(frame);
        }
      }
      if (settleTimer !== null) {
        window.clearTimeout(settleTimer);
      }
      if (didWriteVariables) {
        viewportVariableOwnerCount -= 1;
        didWriteVariables = false;
        if (viewportVariableOwnerCount === 0) {
          rootStyle.removeProperty(CONSOLE_VIEWPORT_HEIGHT);
          rootStyle.removeProperty(CONSOLE_KEYBOARD_TOP);
        }
      }
    };
  }, []);
}
