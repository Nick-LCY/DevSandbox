// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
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

// 让两个真实的动态 import 都停在加载中，直接观察 Suspense fallback。
vi.mock('./workbench/ObsidianWorkspace', () => new Promise<never>(() => undefined));
vi.mock('./workbench/FileBrowserPanel', () => new Promise<never>(() => undefined));

import { TerminalPanel } from './TerminalPanel';
import { ToastProvider } from './Toast';

function renderPanel(activeSessionId: string | null) {
  return render(
    <ToastProvider>
      <TerminalPanel
        sandboxName="demo"
        sandboxRunning
        activeSessionId={activeSessionId}
        onActiveSessionChange={vi.fn()}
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
