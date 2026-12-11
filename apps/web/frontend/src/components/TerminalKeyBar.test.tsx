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
      keyboardOpen: boolean;
      onToggleKeyboard: () => void;
    }> = {},
  ) {
    const onToggleModifier = overrides.onToggleModifier ?? vi.fn();
    const onVirtualKey = overrides.onVirtualKey ?? vi.fn();
    const onVirtualKeySequenceEnd = overrides.onVirtualKeySequenceEnd ?? vi.fn();
    const onToggleKeyboard = overrides.onToggleKeyboard ?? vi.fn();
    render(
      <TerminalKeyBar
        mobile={overrides.mobile ?? true}
        modifiers={overrides.modifiers ?? resetStickyTerminalModifiers()}
        onToggleModifier={onToggleModifier}
        onVirtualKey={onVirtualKey}
        onVirtualKeySequenceEnd={onVirtualKeySequenceEnd}
        keyboardOpen={overrides.keyboardOpen ?? false}
        onToggleKeyboard={onToggleKeyboard}
      />,
    );
    return { onToggleModifier, onVirtualKey, onVirtualKeySequenceEnd, onToggleKeyboard };
  }

  it('移动触屏键盘弹起时渲染十键，固定五列两行且顺序稳定', () => {
    renderBar();

    const bar = screen.getByTestId('terminal-key-bar');
    expect(bar.className).toContain('grid-cols-5');
    expect(bar.className).not.toContain('min-[480px]:grid-cols-8');
    expect(
      screen.getAllByRole('button').map((button) => button.getAttribute('aria-label')),
    ).toEqual(['显示键盘', 'Esc', 'Ctrl', 'Shift', 'Tab', '退格', '←', '↓', '↑', '→', 'Enter']);
    const keyButtons = screen.getAllByRole('button').filter((button) =>
      button.getAttribute('data-testid')?.startsWith('terminal-key-'),
    );
    expect(keyButtons).toHaveLength(10);
    expect(keyButtons.every((button) =>
      button.className.includes('min-h-8') && button.className.includes('min-w-8'),
    )).toBe(true);
    expect(bar.className).toContain('grid');
    expect(bar.className).not.toContain('fixed');
    expect(bar.className).toContain('shrink-0');
    const backspace = screen.getByTestId('terminal-key-Backspace');
    expect(backspace.className).toContain('inline-flex');
    expect(backspace.className).toContain('items-center');
    expect(backspace.className).toContain('justify-center');
    expect(backspace.querySelector('svg')).toBeTruthy();
    const keyboardToggle = screen.getByTestId('page-terminal-keyboard-toggle');
    expect(keyboardToggle.className).toContain('grid');
    expect(keyboardToggle.className).toContain('place-items-center');
  });

  it('文字功能键保留原有结构与尺寸类，不因图标居中修复改变文字基线', () => {
    renderBar();
    for (const key of ['Escape', 'ctrl', 'shift', 'Tab', 'Enter']) {
      const button = screen.getByTestId(`terminal-key-${key}`);
      expect(button.className).not.toContain('inline-flex');
      expect(button.className).toContain('min-h-8');
      expect(button.className).toContain('min-w-8');
      expect(button.className).toContain('px-1');
      expect(button.className).toContain('text-[13px]');
      expect(button.className).toContain('font-medium');
      expect(button.querySelector('svg')).toBeNull();
    }
  });

  it('键盘开关表达状态、点击回调且触控目标至少 32px', () => {
    const { onToggleKeyboard } = renderBar({ keyboardOpen: true });
    const toggle = screen.getByTestId('page-terminal-keyboard-toggle');
    expect(toggle.getAttribute('aria-label')).toBe('隐藏键盘');
    expect(toggle.className).toContain('min-h-8');
    expect(toggle.className).toContain('min-w-8');
    fireEvent.click(toggle);
    expect(onToggleKeyboard).toHaveBeenCalledTimes(1);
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
          keyboardOpen={false}
          onToggleKeyboard={vi.fn()}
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

  it('真实 pointerdown / pointerup 点击 Ctrl 后方向键携带 Ctrl，且覆盖 Shift 与 Ctrl+Shift', () => {
    const onVirtualKey = vi.fn();
    function Harness() {
      const [modifiers, setModifiers] = useState(resetStickyTerminalModifiers());
      return (
        <TerminalKeyBar
          mobile
          modifiers={modifiers}
          onToggleModifier={(modifier) =>
            setModifiers((previous) => toggleStickyTerminalModifier(previous, modifier))
          }
          onVirtualKey={onVirtualKey}
          onVirtualKeySequenceEnd={vi.fn()}
          keyboardOpen={false}
          onToggleKeyboard={vi.fn()}
        />
      );
    }

    render(<Harness />);
    const ctrl = screen.getByTestId('terminal-key-ctrl');
    const shift = screen.getByTestId('terminal-key-shift');
    const up = screen.getByTestId('terminal-key-ArrowUp');

    fireEvent.pointerDown(ctrl, { pointerId: 20 });
    fireEvent.pointerUp(ctrl, { pointerId: 20 });
    fireEvent.pointerDown(up, { pointerId: 21 });
    fireEvent.pointerUp(up, { pointerId: 21 });
    expect(onVirtualKey).toHaveBeenLastCalledWith('ArrowUp', { ctrl: true, shift: false });

    fireEvent.pointerDown(shift, { pointerId: 22 });
    fireEvent.pointerUp(shift, { pointerId: 22 });
    fireEvent.pointerDown(up, { pointerId: 23 });
    fireEvent.pointerUp(up, { pointerId: 23 });
    expect(onVirtualKey).toHaveBeenLastCalledWith('ArrowUp', { ctrl: true, shift: true });

    fireEvent.pointerDown(ctrl, { pointerId: 24 });
    fireEvent.pointerUp(ctrl, { pointerId: 24 });
    fireEvent.pointerDown(up, { pointerId: 25 });
    fireEvent.pointerUp(up, { pointerId: 25 });
    expect(onVirtualKey).toHaveBeenLastCalledWith('ArrowUp', { ctrl: false, shift: true });
  });

  const interleavedCases: Array<readonly [string, readonly string[]]> = [
    ['Ctrl', ['ctrl']],
    ['Shift', ['shift']],
    ['Ctrl+Shift', ['ctrl', 'shift']],
    ['Esc', ['Escape']],
    ['Tab', ['Tab']],
    ['Enter', ['Enter']],
    ['Backspace', ['Backspace']],
  ];

  it.each(interleavedCases)(
    '方向键连发期间点击 %s 不结束旧序列', (_name, keys) => {
      const onVirtualKey = vi.fn();
      const onVirtualKeySequenceEnd = vi.fn();
      renderBar({ onVirtualKey, onVirtualKeySequenceEnd });
      const up = screen.getByTestId('terminal-key-ArrowUp');

      fireEvent.pointerDown(up, { pointerId: 30 });
      vi.advanceTimersByTime(200);
      const callsBeforeInterleaving = onVirtualKey.mock.calls.length;
      expect(callsBeforeInterleaving).toBeGreaterThan(1);

      keys.forEach((key, index) => {
        const button = screen.getByTestId(`terminal-key-${key}`);
        fireEvent.pointerDown(button, { pointerId: 31 + index });
        fireEvent.pointerUp(button, { pointerId: 31 + index });
      });

      expect(onVirtualKeySequenceEnd).not.toHaveBeenCalled();
      vi.advanceTimersByTime(200);
      expect(onVirtualKey.mock.calls.length).toBeGreaterThan(callsBeforeInterleaving);
      expect(onVirtualKeySequenceEnd).not.toHaveBeenCalled();

      fireEvent.pointerUp(up, { pointerId: 30 });
      expect(onVirtualKeySequenceEnd).toHaveBeenCalledTimes(1);
    },
  );

  it('方向键之间切换时结束旧序列并建立新序列', () => {
    const onVirtualKey = vi.fn();
    const onVirtualKeySequenceEnd = vi.fn();
    renderBar({ onVirtualKey, onVirtualKeySequenceEnd });
    const up = screen.getByTestId('terminal-key-ArrowUp');
    const down = screen.getByTestId('terminal-key-ArrowDown');

    fireEvent.pointerDown(up, { pointerId: 40 });
    vi.advanceTimersByTime(200);
    const callsBeforeSwitch = onVirtualKey.mock.calls.length;

    fireEvent.pointerDown(down, { pointerId: 41 });
    expect(onVirtualKeySequenceEnd).toHaveBeenCalledTimes(1);
    expect(onVirtualKey).toHaveBeenLastCalledWith('ArrowDown', {
      ctrl: false,
      shift: false,
    });

    vi.advanceTimersByTime(100);
    expect(onVirtualKey.mock.calls.length).toBeGreaterThan(callsBeforeSwitch);
    expect(onVirtualKey).toHaveBeenLastCalledWith('ArrowDown', {
      ctrl: false,
      shift: false,
    });

    fireEvent.pointerUp(down, { pointerId: 41 });
    expect(onVirtualKeySequenceEnd).toHaveBeenCalledTimes(2);
  });

  it('方向键 pointerdown 立即发送，约 100ms 后连发，pointerup 停止', () => {
    const { onVirtualKey } = renderBar();
    const up = screen.getByTestId('terminal-key-ArrowUp');

    expect(fireEvent.pointerDown(up, { pointerId: 1 })).toBe(false);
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

  it('退格与回车 pointerdown 各发送一次，长按不连发', () => {
    const { onVirtualKey } = renderBar();
    const backspace = screen.getByTestId('terminal-key-Backspace');
    const enter = screen.getByTestId('terminal-key-Enter');

    fireEvent.pointerDown(backspace, { pointerId: 10 });
    vi.advanceTimersByTime(500);
    fireEvent.pointerUp(backspace, { pointerId: 10 });
    fireEvent.pointerDown(enter, { pointerId: 11 });
    vi.advanceTimersByTime(500);
    fireEvent.pointerUp(enter, { pointerId: 11 });

    expect(onVirtualKey).toHaveBeenCalledTimes(2);
    expect(onVirtualKey).toHaveBeenNthCalledWith(1, 'Backspace', {
      ctrl: false,
      shift: false,
    });
    expect(onVirtualKey).toHaveBeenNthCalledWith(2, 'Enter', {
      ctrl: false,
      shift: false,
    });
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
