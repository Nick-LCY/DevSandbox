// @vitest-environment jsdom

import { render, screen, cleanup } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { TerminalTabs, type TerminalTabItem } from './TerminalTabs';

const tabs: TerminalTabItem[] = [
  { id: 'session-1', title: '终端 1', state: 'running' },
];

afterEach(cleanup);

function renderTabs(mobile: boolean) {
  return render(
    <TerminalTabs
      tabs={tabs}
      activeId="session-1"
      statusLabel="已连接"
      busy={false}
      sandboxRunning
      fullscreen={false}
      activeTabKind="terminal"
      mobile={mobile}
      onSelect={vi.fn()}
      onClose={vi.fn()}
      onNew={vi.fn()}
      onSelectTabKind={vi.fn()}
      onToggleFullscreen={vi.fn()}
    />,
  );
}

describe('TerminalTabs', () => {
  it('手机标签隐藏全屏入口，其他关键操作保持 32px 触控目标', () => {
    renderTabs(true);

    const tab = screen.getByTestId('page-sandbox-detail-terminal-tab');
    expect(tab.className).toContain('max-desktop:h-9');
    expect(screen.getByTestId('page-sandbox-detail-terminal-tab-select').className).toContain(
      'max-desktop:min-h-8',
    );
    expect(screen.getByTestId('page-sandbox-detail-terminal-tab-close').className).toContain(
      'max-desktop:size-8',
    );
    expect(screen.getByTestId('page-sandbox-detail-terminal-new-button').className).toContain(
      'max-desktop:size-8',
    );
    const tabSelect = screen.getByTestId('page-sandbox-detail-terminal-tab-select');
    expect(tabSelect.className).toContain('max-desktop:border-b-2');
    expect(tabSelect.className).toContain('max-desktop:border-primary');
    expect(screen.getByTestId('page-sandbox-detail-terminal-status').previousElementSibling?.className).toContain(
      'size-1.5',
    );
    expect(screen.getByTestId('page-sandbox-detail-terminal-status').parentElement?.className).toContain(
      'text-[11px]',
    );
    expect(screen.queryByTestId('page-sandbox-detail-terminal-fullscreen-button')).toBeNull();
  });

  it('手机标签与操作按钮不包含 hover 类，使用按下反馈', () => {
    const { container } = renderTabs(true);

    const offenders = Array.from(container.querySelectorAll<HTMLElement>('*')).flatMap((element) =>
      Array.from(element.classList).filter((token) => token.startsWith('hover:')),
    );
    expect(offenders).toEqual([]);
    expect(screen.getByTestId('page-sandbox-detail-terminal-tab-select').className).toContain(
      'max-desktop:active:bg-accent',
    );
  });

  it('桌面标签尺寸仍使用原有尺寸，不带手机覆盖类', () => {
    renderTabs(false);

    expect(screen.getByTestId('page-sandbox-detail-terminal-status').parentElement?.className).toContain(
      'text-[11.5px]',
    );
    expect(screen.getByTestId('page-sandbox-detail-terminal-status').previousElementSibling).toBeNull();
    expect(screen.getByTestId('page-sandbox-detail-terminal-tab').className).toContain('h-8');
    expect(screen.getByTestId('page-sandbox-detail-terminal-tab').className).toContain('border-b-2');
    expect(screen.getByTestId('page-sandbox-detail-terminal-tab').className).toContain('border-primary');
    expect(screen.getByTestId('page-sandbox-detail-terminal-tab-select').className).not.toContain(
      'max-desktop:border-b-2',
    );
    expect(screen.getByTestId('page-sandbox-detail-terminal-tab-close').className).toContain(
      'size-[18px]',
    );
    expect(screen.getByTestId('page-sandbox-detail-terminal-new-button').className).toContain(
      'size-7',
    );
    expect(screen.getByTestId('page-sandbox-detail-terminal-fullscreen-button').className).toContain(
      'size-6',
    );
  });
});
