// @vitest-environment jsdom

import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { MobileTopBar } from './MobileTopBar';

describe('MobileTopBar', () => {
  it('保留固定标题并提供至少 32px 的汉堡入口', () => {
    const onMenuClick = vi.fn();
    render(<MobileTopBar onMenuClick={onMenuClick} />);

    expect(screen.getByRole('heading', { name: '沙箱控制台' })).toBeTruthy();
    const menu = screen.getByRole('button', { name: '打开沙箱列表' });
    expect(menu.className).toContain('max-desktop:size-8');
    fireEvent.click(menu);
    expect(onMenuClick).toHaveBeenCalledTimes(1);
  });
});
