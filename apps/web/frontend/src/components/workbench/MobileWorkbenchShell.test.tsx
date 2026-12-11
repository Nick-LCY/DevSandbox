// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MobileWorkbenchShell } from './MobileWorkbenchShell';
import { TerminalTabs } from './TerminalTabs';

describe('MobileWorkbenchShell', () => {
  afterEach(cleanup);

  it('按顶栏 → 子内容的顺序占满可视视口，并提供 100dvh 回退', () => {
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      callback(0);
      return 1;
    });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());

    render(
      <MobileWorkbenchShell onMenuClick={vi.fn()}>
        <div data-testid="mobile-shell-content">终端区域</div>
      </MobileWorkbenchShell>,
    );

    const shell = screen.getByTestId('mobile-workbench-shell');
    expect(shell.getAttribute('data-console-shell')).toBe('');
    expect(shell.style.height).toBe('var(--console-viewport-height, 100dvh)');
    expect(shell.className).toContain('max-desktop:min-h-0');
    expect(shell.className).toContain('max-desktop:overscroll-none');
    expect(shell.firstElementChild?.getAttribute('data-testid')).toBe('mobile-top-bar');
    expect(screen.getByTestId('mobile-shell-content')?.textContent).toBe('终端区域');
  });

  it('键盘态仍常驻渲染手机顶栏与终端标签栏', () => {
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 });
    Object.defineProperty(window, 'visualViewport', {
      configurable: true,
      value: {
        height: 480,
        offsetTop: 0,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      callback(0);
      return 1;
    });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());

    render(
      <MobileWorkbenchShell onMenuClick={vi.fn()}>
        <TerminalTabs
          tabs={[{ id: 'session-1', title: '终端 1', state: 'running' }]}
          activeId="session-1"
          statusLabel="已连接"
          busy={false}
          sandboxRunning
          fullscreen={false}
          activeTabKind="terminal"
          mobile
          onSelect={vi.fn()}
          onClose={vi.fn()}
          onNew={vi.fn()}
          onSelectTabKind={vi.fn()}
          onToggleFullscreen={vi.fn()}
        />
      </MobileWorkbenchShell>,
    );

    expect(screen.getByTestId('mobile-top-bar')).toBeTruthy();
    expect(screen.getByTestId('page-sandbox-detail-terminal-tabs')).toBeTruthy();
    expect(screen.getByTestId('page-sandbox-detail-terminal-tab')).toBeTruthy();
  });

  it('把当前沙箱名传给手机顶栏，未选中时回退控制台标题', () => {
    render(
      <MobileWorkbenchShell onMenuClick={vi.fn()} sandboxName="selected-sandbox">
        <div />
      </MobileWorkbenchShell>,
    );
    expect(screen.getByRole('heading', { name: 'selected-sandbox' })).toBeTruthy();

    cleanup();
    render(
      <MobileWorkbenchShell onMenuClick={vi.fn()} sandboxName={null}>
        <div />
      </MobileWorkbenchShell>,
    );
    expect(screen.getByRole('heading', { name: '沙箱控制台' })).toBeTruthy();
  });
});
