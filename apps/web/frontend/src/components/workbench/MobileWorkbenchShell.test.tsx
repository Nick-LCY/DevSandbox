// @vitest-environment jsdom

import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { MobileWorkbenchShell } from './MobileWorkbenchShell';

describe('MobileWorkbenchShell', () => {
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
    expect(shell.firstElementChild?.getAttribute('data-testid')).toBe('mobile-top-bar');
    expect(shell.querySelector('[data-testid="mobile-shell-content"]')?.textContent).toBe('终端区域');
  });
});
