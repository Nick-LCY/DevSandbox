// @vitest-environment jsdom

import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { isKeyboardOpen, useKeyboardOpen } from './mobile-keyboard';

describe('isKeyboardOpen', () => {
  it('触屏设备的 visualViewport 高度缩减达到 100px 时判定软键盘已弹起', () => {
    expect(isKeyboardOpen({ innerHeight: 800, viewportHeight: 480, offsetTop: 0 }, true)).toBe(true);
    expect(isKeyboardOpen({ innerHeight: 800, viewportHeight: 480, offsetTop: 20 }, true)).toBe(true);
  });

  it('双阈值滞回：99→100 打开、100→70 保持、70→59 关闭、59→80 保持关闭', () => {
    expect(isKeyboardOpen({ innerHeight: 800, viewportHeight: 701, offsetTop: 0 }, true, false)).toBe(false);
    expect(isKeyboardOpen({ innerHeight: 800, viewportHeight: 700, offsetTop: 0 }, true, false)).toBe(true);
    expect(isKeyboardOpen({ innerHeight: 800, viewportHeight: 730, offsetTop: 0 }, true, true)).toBe(true);
    expect(isKeyboardOpen({ innerHeight: 800, viewportHeight: 741, offsetTop: 0 }, true, true)).toBe(false);
    expect(isKeyboardOpen({ innerHeight: 800, viewportHeight: 720, offsetTop: 0 }, true, false)).toBe(false);
    expect(isKeyboardOpen({ innerHeight: 800, viewportHeight: 700, offsetTop: 0 }, true, false)).toBe(true);
    expect(isKeyboardOpen({ innerHeight: 800, viewportHeight: 741, offsetTop: 0 }, true, true)).toBe(false);
    expect(isKeyboardOpen({ innerHeight: 800, viewportHeight: 730, offsetTop: 0 }, true, false)).toBe(false);
  });

  it('工具栏轻微变化、没有 visualViewport 或非触屏设备保持关闭', () => {
    expect(isKeyboardOpen({ innerHeight: 800, viewportHeight: null, offsetTop: 0 }, true)).toBe(false);
    expect(isKeyboardOpen({ innerHeight: 800, viewportHeight: 480, offsetTop: 0 }, false)).toBe(false);
  });
});

describe('useKeyboardOpen', () => {
  afterEach(() => {
    cleanup();
    document.body.replaceChildren();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('快速重开后遮挡长期停在滞回区，按钮保持按下但 open 为 false', () => {
    vi.useFakeTimers();
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    vi.stubGlobal('innerHeight', 800);
    const viewport = Object.assign(new EventTarget(), { height: 480, offsetTop: 0 });
    vi.stubGlobal('visualViewport', viewport);
    const input = document.createElement('textarea');
    document.body.append(input);
    const getInput = () => input;
    const { result } = renderHook(() => useKeyboardOpen(true, getInput));
    const open = () => {
      result.current.requestOpen();
      result.current.syncInputMode(input);
      input.focus();
    };
    const resize = (height: number) => {
      viewport.height = height;
      viewport.dispatchEvent(new Event('resize'));
    };
    act(open);
    act(() => input.blur());
    expect(result.current).toMatchObject({ open: false, pressed: false });
    // 旧遮挡尚未消失，重新聚焦使新请求直接进入 shown。
    act(open);
    expect(result.current).toMatchObject({ open: true, pressed: true });
    act(() => resize(800));
    act(() => vi.advanceTimersByTime(100));
    act(() => resize(730));
    // 有意的滞回：70px 不足以重新打开，也打断了连续低于 60px 的收起计时。
    // 即使超过打开和收起两个超时，按钮仍保留打开意图，open 仍为 false。
    act(() => vi.advanceTimersByTime(5000));
    expect(result.current).toMatchObject({ open: false, pressed: true });
  });

  it('视口遮挡相同，焦点在不同实例间移动时立即更新各自的状态', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    vi.stubGlobal('innerHeight', 800);
    const viewport = Object.assign(new EventTarget(), { height: 700, offsetTop: 0 });
    vi.stubGlobal('visualViewport', viewport);
    const first = document.createElement('textarea');
    const second = document.createElement('textarea');
    document.body.append(first, second);
    const getFirst = () => first;
    const getSecond = () => second;
    const a = renderHook(() => useKeyboardOpen(true, getFirst));
    const b = renderHook(() => useKeyboardOpen(true, getSecond));
    expect(a.result.current.open).toBe(false);
    expect(b.result.current.open).toBe(false);

    act(() => {
      first.inputMode = 'text';
      first.focus();
    });
    expect(a.result.current.open).toBe(true);
    expect(b.result.current.open).toBe(false);
    act(() => {
      second.inputMode = 'text';
      second.focus();
    });
    expect(a.result.current.open).toBe(false);
    expect(first.inputMode).toBe('none');
    expect(b.result.current.open).toBe(true);

    act(() => {
      viewport.height = 740;
      viewport.dispatchEvent(new Event('scroll'));
    });
    expect(b.result.current.open).toBe(true);
    act(() => {
      viewport.height = 741;
      viewport.dispatchEvent(new Event('resize'));
    });
    expect(b.result.current.open).toBe(false);
    expect(document.activeElement).toBe(second);
    expect(second.inputMode).toBe('text');
  });
});
