// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';

import { MobileWorkspaceTabs } from './MobileWorkspaceTabs';

const session = { id: 'sess-1', title: '终端 1', state: 'running' as const };

function renderTabs(overrides: Partial<ComponentProps<typeof MobileWorkspaceTabs>> = {}) {
  const props = {
    view: 'terminal' as const,
    activeSession: session,
    vaultRootSet: true,
    onMainView: vi.fn(),
    onSecondaryView: vi.fn(),
    onOpenPicker: vi.fn(),
    ...overrides,
  };
  const view = render(<MobileWorkspaceTabs {...props} />);
  return { ...props, rerender: view.rerender };
}

afterEach(() => cleanup());

describe('MobileWorkspaceTabs', () => {
  it('按左、中、右、最右顺序表达当前标签与三个动作区', () => {
    renderTabs();
    const bar = screen.getByTestId('page-mobile-workspace-tabs');
    expect(bar.getAttribute('role')).toBe('toolbar');
    expect(Array.from(bar.children).map((node) => node.getAttribute('data-testid'))).toEqual([
      'page-mobile-workspace-tabs-current',
      'page-mobile-workspace-tabs-main',
      'page-mobile-workspace-tabs-secondary',
      'page-mobile-workspace-tabs-picker',
    ]);
    expect(screen.getByTestId('page-mobile-workspace-tabs-current').textContent).toContain('终端 1');
    expect(screen.getByTestId('page-mobile-workspace-tabs-main').getAttribute('aria-label')).toBe('终端');
    expect(screen.getByTestId('page-mobile-workspace-tabs-main').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('page-mobile-workspace-tabs-secondary').getAttribute('aria-pressed')).toBe('false');
  });

  it('切到 Obsidian 显示本地 logo，不显示终端生命周期圆点', () => {
    renderTabs({ view: 'obsidian' });
    expect(screen.getByTestId('page-mobile-workspace-tabs-obsidian-logo')).toBeTruthy();
    expect(screen.queryByTestId('page-mobile-workspace-tabs-lifecycle')).toBeNull();
    expect(screen.getByTestId('page-mobile-workspace-tabs-current').textContent).toContain('Obsidian');
  });

  it('终端会话仍显示生命周期圆点', () => {
    renderTabs();
    expect(screen.getByTestId('page-mobile-workspace-tabs-lifecycle')).toBeTruthy();
    expect(screen.queryByTestId('page-mobile-workspace-tabs-obsidian-logo')).toBeNull();
  });

  it('标记当前视图并回调主视图、次视图、标签切换', () => {
    const props = renderTabs({ view: 'files' });
    expect(screen.getByTestId('page-mobile-workspace-tabs-secondary').getAttribute('data-active')).toBe('true');
    fireEvent.click(screen.getByTestId('page-mobile-workspace-tabs-main'));
    fireEvent.click(screen.getByTestId('page-mobile-workspace-tabs-secondary'));
    fireEvent.click(screen.getByTestId('page-mobile-workspace-tabs-picker'));
    expect(props.onMainView).toHaveBeenCalledTimes(1);
    expect(props.onSecondaryView).toHaveBeenCalledTimes(1);
    expect(props.onOpenPicker).toHaveBeenCalledTimes(1);
  });

  it('无激活会话时禁用终端文件视图，Obsidian 无 vault 根时禁用树视图', () => {
    const view = renderTabs({ activeSession: null });
    expect(screen.getByTestId('page-mobile-workspace-tabs-secondary').getAttribute('disabled')).not.toBeNull();
    view.rerender(
      <MobileWorkspaceTabs
        view="obsidian"
        activeSession={null}
        vaultRootSet={false}
        onMainView={vi.fn()}
        onSecondaryView={vi.fn()}
        onOpenPicker={vi.fn()}
      />,
    );
    expect(screen.getByTestId('page-mobile-workspace-tabs-secondary').getAttribute('disabled')).not.toBeNull();
  });
});
