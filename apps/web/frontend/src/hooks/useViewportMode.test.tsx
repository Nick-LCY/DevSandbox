// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MOBILE_VIEWPORT_QUERY } from '../lib/device-branch';
import { useViewportMode } from './useViewportMode';

type Listener = (event: MediaQueryListEvent) => void;

function installMediaQuery(matches: boolean) {
  const listeners = new Set<Listener>();
  const media = {
    media: MOBILE_VIEWPORT_QUERY,
    matches,
    onchange: null,
    addEventListener: (_type: string, listener: Listener) => listeners.add(listener),
    removeEventListener: (_type: string, listener: Listener) => listeners.delete(listener),
    addListener: (listener: Listener) => listeners.add(listener),
    removeListener: (listener: Listener) => listeners.delete(listener),
    dispatchEvent: () => true,
  } as MediaQueryList;
  vi.stubGlobal('matchMedia', () => media);
  return {
    emit(next: boolean) {
      Object.defineProperty(media, 'matches', { configurable: true, value: next });
      const event = { matches: next, media: MOBILE_VIEWPORT_QUERY } as MediaQueryListEvent;
      listeners.forEach((listener) => listener(event));
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('useViewportMode', () => {
  it('读取初始断点并响应 matchMedia change', () => {
    const media = installMediaQuery(true);
    const { result } = renderHook(() => useViewportMode());
    expect(result.current).toBe('mobile');

    act(() => media.emit(false));
    expect(result.current).toBe('desktop');
  });
});
