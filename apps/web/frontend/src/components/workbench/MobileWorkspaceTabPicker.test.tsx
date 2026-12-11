// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MobileWorkspaceTabPicker } from './MobileWorkspaceTabPicker';

const tabs = [
  { id: 'sess-a', title: '终端 1', state: 'running' as const },
  { id: 'sess-b', title: '终端 2', state: 'exited' as const },
];

function renderPicker(overrides: Partial<ComponentProps<typeof MobileWorkspaceTabPicker>> = {}) {
  const props = {
    open: true,
    view: 'terminal' as const,
    activeSessionId: 'sess-a',
    tabs,
    busy: false,
    sandboxRunning: true,
    onOpenChange: vi.fn(),
    onSelectSession: vi.fn(),
    onSelectObsidian: vi.fn(),
    onCloseSession: vi.fn(),
    onNewSession: vi.fn(),
    ...overrides,
  };
  render(<MobileWorkspaceTabPicker {...props} />);
  return props;
}

afterEach(() => cleanup());

describe('MobileWorkspaceTabPicker', () => {
  it('渲染当前沙箱全部会话与 Obsidian，且 Obsidian 没有关闭按钮', () => {
    renderPicker();
    const list = screen.getByTestId('page-mobile-workspace-tab-picker-list');
    const obsidian = within(list).getByTestId('page-mobile-workspace-tab-picker-obsidian');
    expect(within(obsidian).getByTestId('page-mobile-workspace-tab-picker-obsidian-logo')).toBeTruthy();
    expect(within(obsidian).queryByTestId('page-mobile-workspace-tab-picker-session-lifecycle')).toBeNull();
    expect(within(list).getAllByTestId('page-mobile-workspace-tab-picker-session')).toHaveLength(2);
    expect(within(list).getAllByTestId('page-mobile-workspace-tab-picker-close')).toHaveLength(2);
    for (const session of within(list).getAllByTestId('page-mobile-workspace-tab-picker-session')) {
      expect(within(session).getByTestId('page-mobile-workspace-tab-picker-session-lifecycle')).toBeTruthy();
      expect(within(session).getByTestId('page-mobile-workspace-tab-picker-close')).toBeTruthy();
    }
    expect(within(list).getByText('终端 1')).toBeTruthy();
    expect(within(list).getByText('终端 2')).toBeTruthy();
  });

  it('点击会话行切换并关闭，点击关闭按钮不触发行选中', () => {
    const props = renderPicker();
    const session = screen
      .getAllByTestId('page-mobile-workspace-tab-picker-session')
      .find((node) => node.getAttribute('data-session-id') === 'sess-a')!;
    fireEvent.click(within(session).getByTestId('page-mobile-workspace-tab-picker-close'));
    expect(props.onCloseSession).toHaveBeenCalledWith('sess-a');
    expect(props.onSelectSession).not.toHaveBeenCalled();

    fireEvent.click(within(screen.getAllByTestId('page-mobile-workspace-tab-picker-session')[0]).getByTestId('page-mobile-workspace-tab-picker-select'));
    expect(props.onSelectSession).toHaveBeenCalledWith('sess-a');
    expect(props.onOpenChange).toHaveBeenCalledWith(false);
  });

  it('会话选择按钮支持 Enter / Space 键盘操作，关闭按钮保持独立', () => {
    const props = renderPicker();
    const row = screen.getAllByTestId('page-mobile-workspace-tab-picker-session')[1];
    const select = within(row).getByTestId('page-mobile-workspace-tab-picker-select');
    fireEvent.keyDown(select, { key: 'Enter' });
    expect(props.onSelectSession).toHaveBeenCalledWith('sess-b');
    expect(props.onOpenChange).toHaveBeenCalledWith(false);
    fireEvent.keyDown(select, { key: ' ' });
    expect(props.onSelectSession).toHaveBeenCalledTimes(2);
    expect(props.onOpenChange).toHaveBeenCalledTimes(2);
    expect(within(row).getByRole('button', { name: '关闭 终端 2' })).toBeTruthy();
  });

  it('点击 Obsidian 切换并关闭，新建会话沿用 busy 与沙箱状态禁用条件', () => {
    const props = renderPicker({ sandboxRunning: false });
    fireEvent.click(screen.getByTestId('page-mobile-workspace-tab-picker-obsidian'));
    expect(props.onSelectObsidian).toHaveBeenCalledTimes(1);
    expect(props.onOpenChange).toHaveBeenCalledWith(false);
    expect(screen.getByTestId('page-mobile-workspace-tab-picker-new-session').getAttribute('disabled')).not.toBeNull();
  });

  it('新建按钮启用时调用回调', () => {
    const props = renderPicker();
    fireEvent.click(screen.getByTestId('page-mobile-workspace-tab-picker-new-session'));
    expect(props.onNewSession).toHaveBeenCalledTimes(1);
  });
});
