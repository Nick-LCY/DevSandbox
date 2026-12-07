// @vitest-environment jsdom

import { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TerminalKeyBar } from './TerminalKeyBar';
import {
  resetStickyTerminalModifiers,
  toggleStickyTerminalModifier,
  type StickyTerminalModifiers,
} from '../lib/terminal-sticky-modifiers';
import type { VirtualTerminalKey } from '../lib/terminal-key-encoding';

describe('TerminalKeyBar', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 });
    Object.defineProperty(window, 'visualViewport', {
      configurable: true,
      value: {
        height: 480,
        offsetTop: 0,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(pointer: coarse)',
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(() => false),
    }));
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  function renderBar(
    overrides: Partial<{
      mobile: boolean;
      modifiers: StickyTerminalModifiers;
      onToggleModifier: (modifier: 'ctrl' | 'shift') => void;
      onVirtualKey: (key: VirtualTerminalKey, modifiers?: StickyTerminalModifiers) => void;
      onVirtualKeySequenceEnd: () => void;
    }> = {},
  ) {
    const onToggleModifier = overrides.onToggleModifier ?? vi.fn();
    const onVirtualKey = overrides.onVirtualKey ?? vi.fn();
    const onVirtualKeySequenceEnd = overrides.onVirtualKeySequenceEnd ?? vi.fn();
    render(
      <TerminalKeyBar
        mobile={overrides.mobile ?? true}
        modifiers={overrides.modifiers ?? resetStickyTerminalModifiers()}
        onToggleModifier={onToggleModifier}
        onVirtualKey={onVirtualKey}
        onVirtualKeySequenceEnd={onVirtualKeySequenceEnd}
      />,
    );
    return { onToggleModifier, onVirtualKey, onVirtualKeySequenceEnd };
  }

  it('移动触屏键盘弹起时只渲染八键，375px 采用四列两行估算', () => {
    renderBar();

    const bar = screen.getByTestId('terminal-key-bar');
    expect(bar.className).toContain('grid-cols-4');
    expect(bar.className).toContain('min-[480px]:grid-cols-8');
    expect(
      screen.getAllByRole('button').map((button) => button.getAttribute('aria-label')),
    ).toEqual(['Esc', 'Ctrl', 'Shift', 'Tab', '↑', '↓', '←', '→']);
    expect(screen.getAllByRole('button').every((button) => button.className.includes('min-h-8'))).toBe(
      true,
    );
    expect(bar.className).toContain('fixed');
    expect(bar.className).toContain('top-[var(--console-keyboard-top)]');
    expect(bar.className).toContain('-translate-y-full');
  });

  it('pointer: fine 但存在触点时仍显示键条', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(() => false),
    }));
    Object.defineProperty(navigator, 'maxTouchPoints', { configurable: true, value: 5 });

    renderBar();
    expect(screen.getByTestId('terminal-key-bar')).toBeTruthy();
  });

  it('mobile=false 时不渲染键条，即使触屏软键盘已弹起', () => {
    renderBar({ mobile: false });
    expect(screen.queryByTestId('terminal-key-bar')).toBeNull();
  });

  it('Ctrl / Shift 点击交给粘滞状态机，并通过 aria-pressed 表达激活态', () => {
    function Harness() {
      const [modifiers, setModifiers] = useState(resetStickyTerminalModifiers());
      return (
        <TerminalKeyBar
          mobile
          modifiers={modifiers}
          onToggleModifier={(modifier) =>
            setModifiers((previous) => toggleStickyTerminalModifier(previous, modifier))
          }
          onVirtualKey={vi.fn()}
          onVirtualKeySequenceEnd={vi.fn()}
        />
      );
    }

    render(<Harness />);
    const ctrl = screen.getByTestId('terminal-key-ctrl');
    fireEvent.click(ctrl);
    expect(ctrl.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(ctrl);
    expect(ctrl.getAttribute('aria-pressed')).toBe('false');
  });

  it('方向键 pointerdown 立即发送，约 100ms 后连发，pointerup 停止', () => {
    const { onVirtualKey } = renderBar();
    const up = screen.getByTestId('terminal-key-ArrowUp');

    expect(fireEvent.pointerDown(up, { pointerId: 1 })).toBe(false);
    expect(onVirtualKey).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(99);
    expect(onVirtualKey).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(onVirtualKey).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(200);
    expect(onVirtualKey).toHaveBeenCalledTimes(4);

    fireEvent.pointerUp(up, { pointerId: 1 });
    vi.advanceTimersByTime(500);
    expect(onVirtualKey).toHaveBeenCalledTimes(4);
  });

  it('一次长按快照粘滞修饰键，连续 5 次方向输入全部带 Ctrl，松开后才复位', () => {
    const encoded: string[] = [];
    const onVirtualKey = vi.fn((_key: VirtualTerminalKey, modifiers?: StickyTerminalModifiers) => {
      encoded.push(modifiers?.ctrl ? '\x1b[1;5A' : '\x1b[A');
    });
    const onVirtualKeySequenceEnd = vi.fn();
    renderBar({
      modifiers: { ctrl: true, shift: false },
      onVirtualKey,
      onVirtualKeySequenceEnd,
    });
    const up = screen.getByTestId('terminal-key-ArrowUp');

    fireEvent.pointerDown(up, { pointerId: 9 });
    vi.advanceTimersByTime(400);
    expect(onVirtualKey).toHaveBeenCalledTimes(5);
    expect(encoded).toEqual(Array.from({ length: 5 }, () => '\x1b[1;5A'));
    expect(onVirtualKeySequenceEnd).not.toHaveBeenCalled();

    fireEvent.pointerUp(up, { pointerId: 9 });
    expect(onVirtualKeySequenceEnd).toHaveBeenCalledTimes(1);
  });

  it('pointerdown 后的 click 不重复发送；别的按键的 click 不被误吞', () => {
    const { onVirtualKey, onToggleModifier } = renderBar();
    const up = screen.getByTestId('terminal-key-ArrowUp');

    fireEvent.pointerDown(up, { pointerId: 1 });
    fireEvent.click(up);
    expect(onVirtualKey).toHaveBeenCalledTimes(1);

    // 先按方向键、再点 Ctrl：Ctrl 的 click 不能被方向键的 pointerdown 吞掉。
    fireEvent.click(screen.getByTestId('terminal-key-ctrl'));
    expect(onToggleModifier).toHaveBeenCalledWith('ctrl');
  });

  it('pointercancel / lostpointercapture 与卸载都会清理连发定时器', () => {
    const { onVirtualKey } = renderBar();
    const down = screen.getByTestId('terminal-key-ArrowDown');
    fireEvent.pointerDown(down, { pointerId: 2 });
    fireEvent.pointerCancel(down, { pointerId: 2 });
    vi.advanceTimersByTime(500);
    expect(onVirtualKey).toHaveBeenCalledTimes(1);

    fireEvent.pointerDown(down, { pointerId: 3 });
    fireEvent.lostPointerCapture(down, { pointerId: 3 });
    vi.advanceTimersByTime(500);
    expect(onVirtualKey).toHaveBeenCalledTimes(2);

    cleanup();
    fireEvent.pointerDown(down, { pointerId: 4 });
    vi.advanceTimersByTime(500);
    expect(onVirtualKey).toHaveBeenCalledTimes(2);
  });
});
