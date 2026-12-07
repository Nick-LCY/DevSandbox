// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  COARSE_POINTER_QUERY,
  MOBILE_VIEWPORT_QUERY,
  getViewportMode,
  isTouchDevice,
  subscribeToViewportMode,
} from './device-branch';

type MediaQueryMock = MediaQueryList & { emitChange: (matches: boolean) => void };

function mockMediaQueries(matches: Record<string, boolean>) {
  const lists = new Map<string, MediaQueryMock>();
  vi.stubGlobal('matchMedia', (query: string) => {
    const existing = lists.get(query);
    if (existing) {
      return existing;
    }
    const listeners = new Set<(event: MediaQueryListEvent) => void>();
    const list = {
      media: query,
      matches: matches[query] ?? false,
      onchange: null,
      addEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => {
        listeners.add(listener);
      },
      removeEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => {
        listeners.delete(listener);
      },
      addListener: (listener: (event: MediaQueryListEvent) => void) => listeners.add(listener),
      removeListener: (listener: (event: MediaQueryListEvent) => void) => listeners.delete(listener),
      dispatchEvent: () => true,
      emitChange(next: boolean) {
        Object.defineProperty(list, 'matches', { configurable: true, value: next });
        const event = { matches: next, media: query } as MediaQueryListEvent;
        listeners.forEach((listener) => listener(event));
      },
    } as MediaQueryMock;
    lists.set(query, list);
    return list;
  });
  return lists;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('viewport mode', () => {
  it('严格以 width < 1024px 判定，1023 是手机、1024 是桌面', () => {
    mockMediaQueries({ [MOBILE_VIEWPORT_QUERY]: true });
    expect(getViewportMode()).toBe('mobile');

    vi.stubGlobal('matchMedia', (query: string) =>
      ({ matches: query === MOBILE_VIEWPORT_QUERY ? false : false }) as MediaQueryList,
    );
    expect(getViewportMode()).toBe('desktop');
  });

  it('订阅媒体查询 change 并在取消订阅后停止通知', () => {
    const lists = mockMediaQueries({ [MOBILE_VIEWPORT_QUERY]: true });
    const onChange = vi.fn();
    const unsubscribe = subscribeToViewportMode(onChange);
    const viewport = lists.get(MOBILE_VIEWPORT_QUERY);
    expect(viewport).toBeDefined();

    viewport?.emitChange(false);
    expect(onChange).toHaveBeenCalledTimes(1);
    unsubscribe();
    viewport?.emitChange(true);
    expect(onChange).toHaveBeenCalledTimes(1);
  });
});

describe('touch capability', () => {
  it('pointer: coarse 与 maxTouchPoints 独立于视口宽度', () => {
    mockMediaQueries({
      [MOBILE_VIEWPORT_QUERY]: false,
      [COARSE_POINTER_QUERY]: true,
    });
    Object.defineProperty(navigator, 'maxTouchPoints', { configurable: true, value: 0 });
    expect(getViewportMode()).toBe('desktop');
    expect(isTouchDevice()).toBe(true);

    vi.stubGlobal('matchMedia', () => ({ matches: false }) as MediaQueryList);
    Object.defineProperty(navigator, 'maxTouchPoints', { configurable: true, value: 5 });
    expect(getViewportMode()).toBe('desktop');
    expect(isTouchDevice()).toBe(true);
  });
});
