// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';

import { RetryableLazy } from './LazyLoadBoundary';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('RetryableLazy', () => {
  it('动态 import reject 后可通过重试恢复', async () => {
    let reject = true;
    const load = vi.fn(async () => {
      if (reject) {
        throw new Error('chunk failed');
      }
      return { default: () => <span data-testid="lazy-ready">已恢复</span> };
    });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    render(
      <RetryableLazy
        load={load}
        props={{}}
        fallback={<div data-testid="lazy-loading">正在加载…</div>}
      />,
    );

    await screen.findByTestId('page-lazy-load-error');
    reject = false;
    fireEvent.click(screen.getByTestId('page-lazy-load-retry-button'));
    await waitFor(() => expect(screen.getByTestId('lazy-ready')).toBeTruthy());
    expect(load).toHaveBeenCalledTimes(2);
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
