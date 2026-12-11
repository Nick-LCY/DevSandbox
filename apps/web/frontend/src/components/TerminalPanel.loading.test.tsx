// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  listTerminalSessions: vi.fn(),
}));

vi.mock('../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/client')>();
  return {
    ...actual,
    api: {
      ...actual.api,
      listTerminalSessions: mocks.listTerminalSessions,
    },
  };
});

vi.mock('./TerminalView', () => ({
  TerminalView: ({ sessionId }: { sessionId: string }) => (
    <div data-testid="page-sandbox-detail-terminal-surface" data-session-id={sessionId} />
  ),
}));

// 不让异步模块 mock 的永不完成 Promise 阻塞 Vitest 模块收集；直接把 RetryableLazy
// 替成渲染 fallback 的同步替身，测试面板给两个懒加载区域传入的可访问 loading 状态。
vi.mock('./LazyLoadBoundary', () => ({
  RetryableLazy: ({ fallback }: { fallback: ReactNode }) => fallback,
}));

import { TerminalPanel } from './TerminalPanel';
import { ToastProvider } from './Toast';

function renderPanel(
  activeSessionId: string | null,
  mobile = false,
  mobileView: 'terminal' | 'obsidian' | 'tree' | 'files' = 'terminal',
) {
  return render(
    <ToastProvider>
      <TerminalPanel
        sandboxName="demo"
        sandboxRunning
        activeSessionId={activeSessionId}
        onActiveSessionChange={vi.fn()}
        mobile={mobile}
        mobileView={mobileView}
      />
    </ToastProvider>,
  );
}

afterEach(() => {
  cleanup();
  mocks.listTerminalSessions.mockReset();
});

describe('TerminalPanel 懒加载 fallback', () => {
  it('Obsidian fallback 是可访问的加载状态', async () => {
    mocks.listTerminalSessions.mockResolvedValue([]);
    renderPanel(null);

    fireEvent.click(await screen.findByTestId('page-sandbox-detail-obsidian-tab-select'));

    const fallback = await screen.findByTestId('page-sandbox-detail-obsidian-loading');
    expect(fallback.getAttribute('role')).toBe('status');
    expect(fallback.getAttribute('aria-live')).toBe('polite');
    expect(fallback.getAttribute('aria-busy')).toBe('true');
  });

  it('手机 Obsidian fallback 铺满且没有圆角与外边框，桌面形态保持原样', async () => {
    mocks.listTerminalSessions.mockResolvedValue([]);
    renderPanel(null, true, 'obsidian');

    const mobileFallback = await screen.findByTestId('page-sandbox-detail-obsidian-loading');
    expect(mobileFallback.className).toContain('h-full');
    expect(mobileFallback.className).toContain('w-full');
    expect(mobileFallback.className).toContain('rounded-none');
    expect(mobileFallback.className).toContain('border-0');
    expect(mobileFallback.className).not.toContain('rounded-xl');
    expect(mobileFallback.className).not.toContain('border-border');

    cleanup();
    mocks.listTerminalSessions.mockResolvedValue([]);
    renderPanel(null);
    fireEvent.click(await screen.findByTestId('page-sandbox-detail-obsidian-tab-select'));
    const desktopFallback = await screen.findByTestId('page-sandbox-detail-obsidian-loading');
    expect(desktopFallback.className).toContain('rounded-xl');
    expect(desktopFallback.className).toContain('border');
    expect(desktopFallback.className).toContain('border-border');
  });

  it('文件窗格 fallback 是可访问的加载状态', async () => {
    mocks.listTerminalSessions.mockResolvedValue([
      {
        session_id: 'sess-a',
        sandbox_name: 'demo',
        created_at: '2026-10-30T01:00:00+00:00',
        state: 'running',
      },
    ]);
    renderPanel('sess-a');

    const fallback = await screen.findByTestId('page-file-pane-content-loading');
    expect(fallback.getAttribute('role')).toBe('status');
    expect(fallback.getAttribute('aria-live')).toBe('polite');
    expect(fallback.getAttribute('aria-busy')).toBe('true');
  });
});
