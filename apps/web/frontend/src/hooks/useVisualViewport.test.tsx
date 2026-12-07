// @vitest-environment jsdom

import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CONSOLE_KEYBOARD_TOP, CONSOLE_VIEWPORT_HEIGHT } from '../lib/mobile-viewport';
import { useVisualViewport } from './useVisualViewport';

type Listener = (event: Event) => void;

function makeViewport() {
  const listeners = new Map<string, Set<Listener>>();
  const viewport = {
    height: 600,
    offsetTop: 0,
    addEventListener(type: string, listener: Listener) {
      const entries = listeners.get(type) ?? new Set<Listener>();
      entries.add(listener);
      listeners.set(type, entries);
    },
    removeEventListener(type: string, listener: Listener) {
      listeners.get(type)?.delete(listener);
    },
    emit(type: string) {
      listeners.get(type)?.forEach((listener) => listener(new Event(type)));
    },
    listenerCount(type: string) {
      return listeners.get(type)?.size ?? 0;
    },
  };
  return viewport;
}

describe('useVisualViewport', () => {
  let viewport: ReturnType<typeof makeViewport>;
  let frames: FrameRequestCallback[];
  let requestFrame: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    viewport = makeViewport();
    frames = [];
    requestFrame = vi.fn((callback: FrameRequestCallback) => {
      frames.push(callback);
      return frames.length;
    });
    vi.stubGlobal('requestAnimationFrame', requestFrame);
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    Object.defineProperty(window, 'visualViewport', {
      configurable: true,
      value: viewport,
    });
    Object.defineProperty(window, 'innerHeight', {
      configurable: true,
      value: 800,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('监听 resize / scroll，并用单个 rAF 合并更新两个 CSS 变量', () => {
    const { unmount } = renderHook(() => useVisualViewport());
    expect(requestFrame).toHaveBeenCalledTimes(1);
    act(() => {
      frames.shift()?.(0);
    });
    expect(document.documentElement.style.getPropertyValue(CONSOLE_VIEWPORT_HEIGHT)).toBe('600px');
    expect(document.documentElement.style.getPropertyValue(CONSOLE_KEYBOARD_TOP)).toBe('600px');

    viewport.height = 480;
    act(() => {
      viewport.emit('resize');
      viewport.emit('scroll');
      window.dispatchEvent(new Event('resize'));
    });
    expect(requestFrame).toHaveBeenCalledTimes(2);
    act(() => {
      frames.shift()?.(0);
    });
    expect(document.documentElement.style.getPropertyValue(CONSOLE_VIEWPORT_HEIGHT)).toBe('480px');
    unmount();
  });

  it('忽略小于 1px 的变化，并在 settle 时补一次尾随测量', () => {
    const setProperty = vi.spyOn(document.documentElement.style, 'setProperty');
    const { unmount } = renderHook(() => useVisualViewport());
    act(() => {
      frames.shift()?.(0);
    });
    expect(setProperty).toHaveBeenCalledTimes(2);

    viewport.height = 600.5;
    act(() => {
      viewport.emit('resize');
      frames.shift()?.(0);
    });
    expect(setProperty).toHaveBeenCalledTimes(2);

    viewport.height = 540;
    act(() => {
      vi.advanceTimersByTime(120);
    });
    expect(requestFrame).toHaveBeenCalledTimes(3);
    act(() => {
      frames.shift()?.(0);
    });
    expect(document.documentElement.style.getPropertyValue(CONSOLE_VIEWPORT_HEIGHT)).toBe('540px');
    unmount();
  });

  it('卸载时移除监听并取消待处理更新', () => {
    const { unmount } = renderHook(() => useVisualViewport());
    expect(viewport.listenerCount('resize')).toBe(1);
    expect(viewport.listenerCount('scroll')).toBe(1);
    unmount();
    expect(viewport.listenerCount('resize')).toBe(0);
    expect(viewport.listenerCount('scroll')).toBe(0);
    act(() => {
      vi.advanceTimersByTime(120);
    });
    expect(requestFrame).toHaveBeenCalledTimes(1);
  });
});
