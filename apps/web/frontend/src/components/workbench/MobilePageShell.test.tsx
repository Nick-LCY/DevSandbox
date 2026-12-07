// @vitest-environment jsdom

import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { MobilePageShell } from './MobilePageShell';

describe('MobilePageShell', () => {
  it('提供全屏滚动页面和始终可见的关闭入口', () => {
    const onClose = vi.fn();
    render(
      <MobilePageShell title="测试页" onClose={onClose} testId="mobile-test-page">
        <p>内容</p>
      </MobilePageShell>,
    );

    expect(screen.getByRole('heading', { name: '测试页' })).toBeTruthy();
    expect(screen.getByTestId('mobile-test-page').style.height).toBe(
      'var(--console-viewport-height, 100dvh)',
    );
    expect(screen.getByTestId('mobile-test-page-close')).toBeTruthy();
    expect(screen.getByTestId('mobile-test-page').querySelector('main')?.className).toContain(
      'overflow-y-auto',
    );
  });
});
