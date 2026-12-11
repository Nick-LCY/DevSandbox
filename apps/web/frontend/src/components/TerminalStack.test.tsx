// @vitest-environment jsdom
import { useEffect } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { TerminalStack, type TerminalStackHandle } from './TerminalStack';

const registeredHandle = {
  paste: vi.fn(),
  isAlive: () => true,
};

vi.mock('./TerminalView', () => ({
  TerminalView: ({
    sessionId,
    active,
    onPasteHandle,
  }: {
    sessionId: string;
    active?: boolean;
    onPasteHandle?: (sessionId: string, handle: typeof registeredHandle | null) => void;
  }) => {
    useEffect(() => {
      onPasteHandle?.(sessionId, registeredHandle);
      return () => onPasteHandle?.(sessionId, null);
    }, [onPasteHandle, sessionId]);
    return <div data-testid="mock-terminal-view" data-session-id={sessionId} data-active={String(active)} />;
  },
}));

function renderStack(options: {
  activeId?: string | null;
  visible?: boolean;
  workspaceVisible?: boolean;
} = {}) {
  const ref = { current: null } as { current: TerminalStackHandle | null };
  render(
    <TerminalStack
      ref={ref}
      sessionIds={['session-a', 'session-b']}
      activeId={options.activeId === undefined ? 'session-a' : options.activeId}
      retryTokens={{}}
      focusRequests={{}}
      visible={options.visible ?? true}
      workspaceVisible={options.workspaceVisible}
      onStateChange={() => {}}
    />,
  );
  return ref;
}

describe('TerminalStack 粘贴句柄与钉住生命周期', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('active 同时受桌面 visible 与工作区可见性约束', () => {
    const ref = renderStack({ visible: false, workspaceVisible: true });
    act(() => {
      ref.current?.pin('session-a');
    });
    expect(screen.getByTestId('mock-terminal-view').getAttribute('data-active')).toBe('false');

    cleanup();
    renderStack({ visible: true, workspaceVisible: false });
    expect(screen.getByTestId('mock-terminal-view').getAttribute('data-active')).toBe('false');
  });

  it('注册后可取得句柄，卸载后句柄注销', () => {
    const ref = renderStack();
    expect(ref.current?.getPasteHandle('session-a')).toBe(registeredHandle);

    const getPasteHandle = ref.current!.getPasteHandle;
    cleanup();
    expect(getPasteHandle('session-a')).toBeNull();
  });

  it('按下即 pin：隐藏普通 visited 后，pinned 会话仍保持实例', () => {
    const ref = renderStack();
    act(() => {
      ref.current?.pin('session-a');
    });
    expect(screen.getByTestId('mock-terminal-view').getAttribute('data-session-id')).toBe('session-a');

    // 同一 Stack 进入 Obsidian：普通实例会隐藏，但 pin 的实例仍存在。
    cleanup();
    const hiddenRef = renderStack({ activeId: 'session-a', visible: false });
    act(() => {
      hiddenRef.current?.pin('session-a');
    });
    expect(screen.getByTestId('mock-terminal-view').getAttribute('data-session-id')).toBe('session-a');
  });

  it('unpin 后不再无限保留未访问实例', () => {
    const ref = renderStack({ activeId: null });
    act(() => {
      ref.current?.pin('session-b');
    });
    expect(screen.getByTestId('mock-terminal-view').getAttribute('data-session-id')).toBe('session-b');
    act(() => {
      ref.current?.unpin('session-b');
    });
    expect(screen.queryByTestId('mock-terminal-view')).toBeNull();
  });
});
