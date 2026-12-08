// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { SandboxSummary } from '../../api/types';
import * as router from '../../lib/router';
import { MobileSandboxesPage } from './MobileSandboxesPage';

const sandboxes: SandboxSummary[] = [
  {
    name: 'current-box',
    state: 'running',
    state_label: '运行中',
    image: 'sandbox/base:latest',
    created_at: '2026-01-01T00:00:00Z',
  },
  {
    name: 'other-box',
    state: 'stopped',
    state_label: '已停止',
    image: 'sandbox/base:latest',
    created_at: '2026-01-01T00:00:00Z',
  },
];

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.location.hash = '';
  window.localStorage.clear();
  router.resetRouteHistory();
});

describe('MobileSandboxesPage', () => {
  it('头部顺序固定为关闭、标题、主题、设置', () => {
    render(<MobileSandboxesPage sandboxes={sandboxes} loading={false} />);

    const header = screen.getByTestId('mobile-sandboxes-page-header');
    expect(Array.from(header.children).map((child) => child.tagName)).toEqual([
      'BUTTON',
      'H1',
      'DIV',
    ]);
    expect(screen.getByRole('heading', { name: '沙箱控制台' })).toBeTruthy();
    expect(screen.getByTestId('mobile-sandboxes-theme-toggle')).toBeTruthy();
    expect(screen.getByTestId('mobile-sandboxes-settings')).toBeTruthy();
  });

  it('点击沙箱直接进入终端地址，即使是此前选中的同名沙箱也不短路', () => {
    window.location.hash = '#/sandboxes';
    router.resetRouteHistory();
    render(<MobileSandboxesPage sandboxes={sandboxes} loading={false} />);

    fireEvent.click(screen.getAllByTestId('page-sandbox-list-item')[0]);

    expect(window.location.hash).toBe('#/sandboxes/current-box');
    expect(screen.queryByTestId('page-sandbox-detail-dialog')).toBeNull();
  });

  it('列表高亮当前沙箱，同名点击保留会话、异名点击清空会话', () => {
    window.location.hash = '#/sandboxes';
    router.resetRouteHistory();
    render(
      <MobileSandboxesPage
        sandboxes={sandboxes}
        loading={false}
        selectedName="current-box"
        sessionId="session-42"
      />,
    );

    const items = screen.getAllByTestId('page-sandbox-list-item');
    expect(items[0].getAttribute('aria-current')).toBe('true');
    expect(items[1].getAttribute('aria-current')).toBeNull();

    fireEvent.click(items[0]);
    expect(window.location.hash).toBe('#/sandboxes/current-box/session-42');

    window.location.hash = '#/sandboxes';
    router.resetRouteHistory();
    fireEvent.click(screen.getAllByTestId('page-sandbox-list-item')[1]);
    expect(window.location.hash).toBe('#/sandboxes/other-box');
  });

  it('手机项使用卡片表面、状态徽标和按下反馈，不挂 hover 类', () => {
    render(
      <MobileSandboxesPage
        sandboxes={sandboxes}
        loading={false}
        selectedName="current-box"
      />,
    );

    const item = screen.getAllByTestId('page-sandbox-list-item')[0];
    expect(item.className).toContain('bg-card');
    expect(item.className).toContain('border-border');
    expect(item.className).toContain('active:bg-accent');
    expect(item.className).not.toContain('sidebar-foreground');
    expect(item.className.split(/\s+/).filter((token) => token.startsWith('hover:'))).toEqual([]);
    expect(within(item).getByTestId('page-sandbox-list-item-name').className).toContain('font-mono');
    expect(within(item).getByTestId('page-sandbox-list-item-state').className).toContain('bg-success-soft');
    expect(within(item).getByTestId('page-sandbox-list-item-state').className).toContain('text-success');
    expect(item.className).toContain('ring-primary');
    expect(item.className).not.toContain('border-l-primary');
  });

  it('关闭按钮调用全屏路由返回', () => {
    const close = vi.spyOn(router, 'closeMobileFullscreenRoute');
    render(<MobileSandboxesPage sandboxes={sandboxes} loading={false} />);

    fireEvent.click(screen.getByTestId('mobile-sandboxes-page-close'));

    expect(close).toHaveBeenCalledTimes(1);
  });

  it('设置按钮导航到设置全屏页', () => {
    window.location.hash = '#/sandboxes';
    router.resetRouteHistory();
    render(<MobileSandboxesPage sandboxes={sandboxes} loading={false} />);

    fireEvent.click(screen.getByTestId('mobile-sandboxes-settings'));

    expect(window.location.hash).toBe('#/settings');
  });
});
