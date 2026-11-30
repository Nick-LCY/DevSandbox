// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AppLoadingScreen } from './AppLoadingScreen';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('AppLoadingScreen', () => {
  it('renders the loading structure, copy, and inline SVG', () => {
    render(<AppLoadingScreen />);

    expect(screen.getByTestId('page-loading-screen')).toBeTruthy();
    expect(screen.getByTestId('page-loading-title').textContent).toBe('沙箱平台控制台');
    expect(screen.getByTestId('page-loading-status').textContent).toBe('控制台正在加载…');
    expect(screen.getByTestId('page-loading-screen').getAttribute('role')).toBe('status');
    expect(screen.getByTestId('page-loading-screen').getAttribute('aria-live')).toBe('polite');
    expect(screen.getByTestId('page-loading-screen').getAttribute('aria-busy')).toBe('true');
    expect(screen.getByTestId('page-loading-screen').querySelector('svg')).toBeTruthy();
    expect(screen.getByTestId('page-loading-screen').getAttribute('data-loading-state')).toBe(
      'visible',
    );
  });

  it('marks the screen as exiting and closes on transitionend', () => {
    const onExited = vi.fn();
    render(<AppLoadingScreen exiting onExited={onExited} />);

    const screenElement = screen.getByTestId('page-loading-screen');
    expect(screenElement.getAttribute('data-loading-state')).toBe('exiting');
    fireEvent.transitionEnd(screenElement, { propertyName: 'opacity' });
    expect(onExited).toHaveBeenCalledTimes(1);
  });

  it('reduced motion 直接退出，不等待 220ms fallback timer', () => {
    vi.useFakeTimers();
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    const onExited = vi.fn();
    render(<AppLoadingScreen exiting onExited={onExited} />);

    expect(onExited).toHaveBeenCalledTimes(1);
    act(() => {
      vi.advanceTimersByTime(220);
    });
    expect(onExited).toHaveBeenCalledTimes(1);
  });

  it('uses a timer fallback when transitionend is unavailable', () => {
    vi.useFakeTimers();
    const onExited = vi.fn();
    render(<AppLoadingScreen exiting onExited={onExited} />);

    act(() => {
      vi.advanceTimersByTime(220);
    });
    expect(onExited).toHaveBeenCalledTimes(1);
  });

  it('cleans the fallback timer when unmounted', () => {
    vi.useFakeTimers();
    const onExited = vi.fn();
    const { unmount } = render(<AppLoadingScreen exiting onExited={onExited} />);

    unmount();
    act(() => {
      vi.advanceTimersByTime(220);
    });
    expect(onExited).not.toHaveBeenCalled();
  });
});
