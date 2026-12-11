// @vitest-environment jsdom

import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { MobileTopBar } from './MobileTopBar';

describe('MobileTopBar', () => {
  it('无选中沙箱时显示控制台标题并提供至少 32px 的汉堡入口', () => {
    const onMenuClick = vi.fn();
    render(<MobileTopBar onMenuClick={onMenuClick} />);

    expect(screen.getByRole('heading', { name: '沙箱控制台' })).toBeTruthy();
    const menu = screen.getByRole('button', { name: '打开沙箱列表' });
    expect(menu.className).toContain('max-desktop:size-8');
    fireEvent.click(menu);
    expect(onMenuClick).toHaveBeenCalledTimes(1);
  });

  it('选中沙箱时显示名称，长名称保持截断类并保留完整可访问名称', () => {
    const sandboxName = 'sandbox-with-a-very-long-name-that-needs-truncation';
    render(<MobileTopBar onMenuClick={vi.fn()} sandboxName={sandboxName} />);

    const heading = screen.getByRole('heading', { name: sandboxName });
    expect(heading.textContent).toBe(sandboxName);
    expect(heading.className).toContain('truncate');
    expect(heading.getAttribute('title')).toBe(sandboxName);
    expect(heading.getAttribute('aria-label')).toBe(sandboxName);
  });
});
