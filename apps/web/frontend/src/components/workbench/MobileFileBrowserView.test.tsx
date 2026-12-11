// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../LazyLoadBoundary', () => ({
  RetryableLazy: ({ fallback }: { fallback: ReactNode }) => fallback,
}));

import { MobileFileBrowserView } from './MobileFileBrowserView';

afterEach(() => {
  cleanup();
});

describe('MobileFileBrowserView 懒加载 fallback', () => {
  it('加载瞬间无边框、无圆角，与最终手机文件面板一致', () => {
    render(
      <MobileFileBrowserView
        sandbox="demo"
        sessionId="sess-1"
        workdir="/work"
        desktop={false}
      />,
    );

    const fallback = screen.getByRole('status');
    expect(fallback.className).not.toContain('border');
    expect(fallback.className).not.toContain('rounded');
  });
});
