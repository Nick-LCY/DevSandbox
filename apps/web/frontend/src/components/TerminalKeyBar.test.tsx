// @vitest-environment jsdom

import { useState } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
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

  it('终端功能键工具栏先提供软键盘开关，随后按固定顺序提供十个功能键', () => {
    renderBar();
    const bar = screen.getByRole('toolbar', { name: '终端功能键' });
    const buttons = within(bar).getAllByRole<HTMLButtonElement>('button');
    expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual([
      '软键盘', 'Esc', 'Ctrl', 'Shift', 'Tab', '退格',
      '左方向键', '下方向键', '上方向键', '右方向键', 'Enter',
    ]);
    expect(buttons.every((button) => !button.disabled)).toBe(true);
  });

  it('软键盘开关独占 28px 的紧凑行，十个功能键保留 40px 最小高度', () => {
    renderBar();
    const bar = screen.getByRole('toolbar', { name: '终端功能键' });
    const [toggle, ...keys] = within(bar).getAllByRole('button');
    expect(Array.from(toggle.classList)).toEqual(
      expect.arrayContaining(['col-span-full', 'min-h-7', 'py-0']),
    );
    expect(keys.every((key) => key.classList.contains('min-h-10'))).toBe(true);
  });

  it('整个功能键条禁止选择文字和弹出长按菜单', () => {
    renderBar();
    const bar = screen.getByRole('toolbar', { name: '终端功能键' });
    expect(Array.from(bar.classList)).toEqual(
      expect.arrayContaining(['select-none', '[-webkit-user-select:none]', '[-webkit-touch-callout:none]']),
    );
  });

  it('文字键的可见文字与可访问名称一致，退格图标不重复发声', () => {
    renderBar();
    for (const name of ['Esc', 'Ctrl', 'Shift', 'Tab', 'Enter']) {
      expect(screen.getByRole('button', { name }).textContent).toBe(name);
    }
    const backspace = screen.getByRole('button', { name: '退格' });
    expect(backspace.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
  });

  it.each([false, true])('软键盘状态 %s 同步按下态和箭头，点击保留焦点且只触发一次', (keyboardOpen) => {
    const { onToggleKeyboard } = renderBar({ keyboardOpen });
    const toggle = screen.getByRole('button', { name: '软键盘', pressed: keyboardOpen });
    expect(toggle.hasAttribute('aria-expanded')).toBe(false);
    const icons = toggle.querySelectorAll('svg');
    expect(icons).toHaveLength(2);
    expect(Array.from(icons).every((icon) => icon.getAttribute('aria-hidden') === 'true')).toBe(true);
    expect(icons[1].classList.contains('rotate-180')).toBe(keyboardOpen);
    expect(icons[1].classList.contains('duration-200')).toBe(true);
    expect(fireEvent.mouseDown(toggle)).toBe(false);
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
    const up = screen.getByRole('button', { name: '上方向键' });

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
      const up = screen.getByRole('button', { name: '上方向键' });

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
    const up = screen.getByRole('button', { name: '上方向键' });
    const down = screen.getByRole('button', { name: '下方向键' });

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

  const arrowKeys = [
    ['左方向键', 'ArrowLeft'],
    ['下方向键', 'ArrowDown'],
    ['上方向键', 'ArrowUp'],
    ['右方向键', 'ArrowRight'],
  ] as const;

  it.each(arrowKeys)('%s 只显示图标，点击发送一次 %s', (name, key) => {
    const { onVirtualKey } = renderBar();
    const button = screen.getByRole('button', { name });
    expect(button.textContent).toBe('');
    expect(button.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');

    fireEvent.click(button);
    expect(onVirtualKey).toHaveBeenCalledTimes(1);
    expect(onVirtualKey).toHaveBeenCalledWith(key, { ctrl: false, shift: false });
  });

  it.each(arrowKeys)('%s 按下立即发送 %s，每 100ms 连发，松开停止', (name, key) => {
    const { onVirtualKey } = renderBar();
    const button = screen.getByRole('button', { name });

    expect(fireEvent.pointerDown(button, { pointerId: 1 })).toBe(false);
    vi.advanceTimersByTime(99);
    expect(onVirtualKey).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(onVirtualKey).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(200);
    expect(onVirtualKey).toHaveBeenCalledTimes(4);
    expect(onVirtualKey).toHaveBeenLastCalledWith(key, { ctrl: false, shift: false });

    fireEvent.pointerUp(button, { pointerId: 1 });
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
    const up = screen.getByRole('button', { name: '上方向键' });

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
    const up = screen.getByRole('button', { name: '上方向键' });

    fireEvent.pointerDown(up, { pointerId: 1 });
    fireEvent.click(up);
    expect(onVirtualKey).toHaveBeenCalledTimes(1);

    // 先按方向键、再点 Ctrl：Ctrl 的 click 不能被方向键的 pointerdown 吞掉。
    fireEvent.click(screen.getByTestId('terminal-key-ctrl'));
    expect(onToggleModifier).toHaveBeenCalledWith('ctrl');
  });

  it('pointercancel / lostpointercapture 与卸载都会清理连发定时器', () => {
    const { onVirtualKey } = renderBar();
    const down = screen.getByRole('button', { name: '下方向键' });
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
