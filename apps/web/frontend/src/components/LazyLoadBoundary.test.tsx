// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';

import { RetryableLazy } from './LazyLoadBoundary';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('RetryableLazy', () => {
  it('固定 chunk URL 持续失败时，重试路径刷新页面而不是重建 loader', async () => {
    const chunkUrl = '/assets/workbench-dialog.js';
    const load = vi.fn(() =>
      Promise.reject(new Error(`Failed to fetch dynamically imported module: ${chunkUrl}`)),
    );
    const reload = vi.fn();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    render(
      <RetryableLazy
        load={load}
        props={{}}
        fallback={<div data-testid="lazy-loading">正在加载…</div>}
        errorTestId="page-test-lazy-load-error"
        reload={reload}
      />,
    );

    await screen.findByTestId('page-test-lazy-load-error');
    expect(load).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('page-lazy-load-retry-button').textContent).toBe('刷新页面');

    fireEvent.click(screen.getByTestId('page-lazy-load-retry-button'));

    expect(reload).toHaveBeenCalledTimes(1);
    // 同一固定 URL 的失败不能靠重建 React.lazy 再试一次；真实页面会在此处离开。
    expect(load).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('page-test-lazy-load-error')).toBeTruthy();
  });

  it('加载中的 fallback 是可访问状态', () => {
    const load = () => new Promise<{ default: () => ReactElement }>(() => undefined);
    render(
      <RetryableLazy
        load={load}
        props={{}}
        fallback={<div data-testid="lazy-loading">正在加载…</div>}
      />,
    );
    expect(screen.getByTestId('lazy-loading')).toBeTruthy();
  });
});
