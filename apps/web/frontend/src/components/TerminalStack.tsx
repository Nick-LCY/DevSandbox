import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';

import { cn } from '../lib/cn';
import {
  DEFAULT_TERMINAL_PREFERENCES,
  type TerminalPreferences,
} from '../lib/terminal-preferences';
import { markVisited, resolveMountedSessions } from '../lib/terminal-residency';
import { TerminalView, type TerminalPasteHandle, type TerminalState } from './TerminalView';

export interface TerminalStackHandle {
  getPasteHandle: (sessionId: string | null) => TerminalPasteHandle | null;
  pin: (sessionId: string) => void;
  unpin: (sessionId: string) => void;
}

/**
 * 终端栈：终端标签之间的实例常驻，以及语音输入的会话绑定。
 *
 * 语音按钮按下时通过这个控制器同时拿到 xterm 的 paste 句柄并钉住会话。
 * 句柄是实例级能力，不在转写完成后按 sessionId 做延迟查找。
 */
interface TerminalStackProps {
  /** 会话表里的会话标识（顺序 = 标签顺序）。 */
  sessionIds: string[];
  /** 当前激活的会话标识。 */
  activeId: string | null;
  /** 每个会话的重试令牌：值变化时该会话重建连接。 */
  retryTokens: Record<string, number>;
  /** 每个会话的焦点回填请求序号：>0 时该会话回填一次焦点。 */
  focusRequests: Record<string, number>;
  /** 终端是否处于手机工作台；功能键条只在当前可见实例显示。 */
  mobile?: boolean;
  /** 是否处于桌面全屏终端。 */
  fullscreen?: boolean;
  /** 文件窗格折叠时让桌面终端表面右缘收成直角。 */
  flushRight?: boolean;
  /** 终端视图上报状态（按会话区分——后台会话也报）。 */
  onStateChange: (sessionId: string, state: TerminalState) => void;
  /** 终端交互偏好；未传时使用默认关闭值。 */
  terminalPreferences?: TerminalPreferences;
  /** 切到 Obsidian 时保留 pinned 实例，但清空普通 visited 实例。 */
  visible?: boolean;
  /** 工作台当前是否显示终端内容；false 时保留实例、仅隐藏槽位。 */
  workspaceVisible?: boolean;
}

export const TerminalStack = forwardRef<TerminalStackHandle, TerminalStackProps>(function TerminalStack(
  {
    sessionIds,
    activeId,
    retryTokens,
    focusRequests,
    onStateChange,
    terminalPreferences = DEFAULT_TERMINAL_PREFERENCES,
    visible = true,
    workspaceVisible = visible,
    mobile = false,
    fullscreen = false,
    flushRight = false,
  },
  ref,
) {
  /** 已访问过的会话；进入 Obsidian 时清空，模拟原有整块往返卸载口径。 */
  const [visited, setVisited] = useState<string[]>([]);
  /** 按下语音按钮瞬间钉住的会话，直到该请求所有分支收口。 */
  const [pinned, setPinned] = useState<string[]>([]);
  /** 会话 → 当前 xterm 粘贴句柄；用 ref 避免注册表更新触发额外渲染。 */
  const pasteHandlesRef = useRef(new Map<string, TerminalPasteHandle>());

  const registerPasteHandle = useCallback(
    (sessionId: string, handle: TerminalPasteHandle | null) => {
      const handles = pasteHandlesRef.current;
      if (handle === null) {
        handles.delete(sessionId);
      } else {
        handles.set(sessionId, handle);
      }
    },
    [],
  );

  const getPasteHandle = useCallback((sessionId: string | null): TerminalPasteHandle | null => {
    if (!sessionId) {
      return null;
    }
    const handle = pasteHandlesRef.current.get(sessionId);
    return handle && handle.isAlive() ? handle : null;
  }, []);

  const pin = useCallback((sessionId: string) => {
    if (sessionId === '') {
      return;
    }
    setPinned((previous) => (previous.includes(sessionId) ? previous : [...previous, sessionId]));
  }, []);

  const unpin = useCallback((sessionId: string) => {
    setPinned((previous) => previous.filter((item) => item !== sessionId));
  }, []);

  useImperativeHandle(ref, () => ({ getPasteHandle, pin, unpin }), [getPasteHandle, pin, unpin]);

  useEffect(() => {
    setPinned((previous) => {
      const next = previous.filter((sessionId) => sessionIds.includes(sessionId));
      return next.length === previous.length ? previous : next;
    });
  }, [sessionIds]);

  useEffect(() => {
    if (!visible) {
      setVisited([]);
      return;
    }
    if (!activeId) {
      return;
    }
    setVisited((previous) => markVisited(previous, activeId));
  }, [activeId, visible]);

  const mounted = resolveMountedSessions({
    sessionIds,
    visited,
    pinned,
    activeId,
    visible,
  });

  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col"
      data-testid={visible ? 'page-terminal-stack' : undefined}
    >
      {mounted.map((sessionId) => (
        <div
          key={sessionId}
          className={cn('flex min-h-0 min-w-0 flex-1 flex-col', !workspaceVisible || sessionId !== activeId ? 'hidden' : '')}
          data-testid="page-terminal-stack-item"
          data-session-id={sessionId}
          data-hidden={!workspaceVisible || sessionId !== activeId ? 'true' : 'false'}
        >
          <TerminalView
            sessionId={sessionId}
            active={visible && workspaceVisible && sessionId === activeId}
            retryToken={retryTokens[sessionId] ?? 0}
            focusRequestId={focusRequests[sessionId] ?? 0}
            terminalPreferences={terminalPreferences}
            mobile={mobile}
            fullscreen={fullscreen}
            flushRight={flushRight}
            onPasteHandle={registerPasteHandle}
            onStateChange={(state) => {
              onStateChange(sessionId, state);
            }}
          />
        </div>
      ))}
    </div>
  );
});
