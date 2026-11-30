import { useEffect, useRef, type ReactElement } from 'react';

interface AppLoadingScreenProps {
  exiting?: boolean;
  onExited?: () => void;
}

/**
 * 首屏加载层：静态外壳与 React 共用一套安静、细线的启动视觉。
 *
 * 退出时同时监听 opacity 的 transitionend 与短时兜底计时器，避免 reduced-motion
 * 或测试环境没有派发 transitionend 时加载层挡住已经挂载的页面。
 */
export function AppLoadingScreen({
  exiting = false,
  onExited,
}: AppLoadingScreenProps): ReactElement {
  const screenRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!exiting) {
      return undefined;
    }

    const screen = screenRef.current;
    if (!screen) {
      onExited?.();
      return undefined;
    }

    let exited = false;
    const finish = (): void => {
      if (exited) {
        return;
      }
      exited = true;
      onExited?.();
    };
    const handleTransitionEnd = (event: TransitionEvent): void => {
      if (event.target === screen) {
        finish();
      }
    };

    const reducedMotion =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reducedMotion) {
      finish();
      return undefined;
    }

    screen.addEventListener('transitionend', handleTransitionEnd);
    const fallback = window.setTimeout(finish, 220);
    return () => {
      screen.removeEventListener('transitionend', handleTransitionEnd);
      window.clearTimeout(fallback);
    };
  }, [exiting, onExited]);

  return (
    <div
      ref={screenRef}
      className="console-loading-screen"
      data-testid="page-loading-screen"
      role="status"
      aria-live="polite"
      aria-busy="true"
      data-loading-state={exiting ? 'exiting' : 'visible'}
    >
      <div className="console-loading-content">
        <svg
          className="console-loading-mark"
          viewBox="0 0 48 48"
          role="img"
          aria-hidden="true"
        >
          <circle className="console-loading-track" cx="24" cy="24" r="17" />
          <circle className="console-loading-arc" cx="24" cy="24" r="17" />
        </svg>
        <h1 data-testid="page-loading-title">沙箱平台控制台</h1>
        <p data-testid="page-loading-status">控制台正在加载…</p>
      </div>
    </div>
  );
}
