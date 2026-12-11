import { describe, expect, it } from 'vitest';

import {
  encodeBackspace,
  encodeEnter,
  encodePrintableCharacter,
  encodeShiftEnter,
  encodeVirtualKey,
  type VirtualTerminalKey,
} from './terminal-key-encoding';

const ESC = '\x1b';
const ARROWS: Array<[VirtualTerminalKey, string]> = [
  ['ArrowUp', 'A'],
  ['ArrowDown', 'B'],
  ['ArrowLeft', 'D'],
  ['ArrowRight', 'C'],
];

const MODIFIERS = [
  { name: 'none', ctrl: false, shift: false, suffix: '' },
  { name: 'shift', ctrl: false, shift: true, suffix: '2' },
  { name: 'ctrl', ctrl: true, shift: false, suffix: '5' },
  { name: 'ctrl+shift', ctrl: true, shift: true, suffix: '6' },
] as const;

describe('encodeVirtualKey：方向键矩阵', () => {
  for (const applicationCursorKeysMode of [false, true]) {
    for (const modifier of MODIFIERS) {
      it(`${applicationCursorKeysMode ? '应用' : '普通'}模式 + ${modifier.name}`, () => {
        for (const [key, final] of ARROWS) {
          const actual = encodeVirtualKey(key, {
            ctrl: modifier.ctrl,
            shift: modifier.shift,
            applicationCursorKeysMode,
          });
          const expected = modifier.suffix
            ? `${ESC}[1;${modifier.suffix}${final}`
            : applicationCursorKeysMode
              ? `${ESC}O${final}`
              : `${ESC}[${final}`;
          expect(actual).toBe(expected);
        }
      });
    }
  }
});

describe('encodeVirtualKey：Esc / Tab', () => {
  it('Esc 的无修饰和 CSI modifier 编码', () => {
    expect(encodeVirtualKey('Escape')).toBe(ESC);
    expect(encodeVirtualKey('Escape', { shift: true })).toBe(`${ESC}[27;2~`);
    expect(encodeVirtualKey('Escape', { ctrl: true })).toBe(`${ESC}[27;5~`);
    expect(encodeVirtualKey('Escape', { ctrl: true, shift: true })).toBe(`${ESC}[27;6~`);
  });

  it('Tab 沿用 xterm 的 HT / Shift+Tab 编码', () => {
    expect(encodeVirtualKey('Tab')).toBe('\t');
    expect(encodeVirtualKey('Tab', { ctrl: true })).toBe('\t');
    expect(encodeVirtualKey('Tab', { shift: true })).toBe(`${ESC}[Z`);
    expect(encodeVirtualKey('Tab', { ctrl: true, shift: true })).toBe(`${ESC}[Z`);
  });
});

describe('encodeVirtualKey：Enter / Backspace', () => {
  it('复用普通回车与 DEL 编码，并不受粘滞 Ctrl 污染', () => {
    expect(encodeEnter()).toBe('\r');
    expect(encodeBackspace({ ctrl: false })).toBe('\x7f');
    expect(encodeVirtualKey('Enter', { ctrl: true, shift: true })).toBe('\r');
    expect(encodeVirtualKey('Backspace', { ctrl: true, shift: true })).toBe('\x7f');
  });
});

describe('encodePrintableCharacter：粘滞修饰键', () => {
  it('Shift 按 US 布局映射符号键，未命中字符原样发送', () => {
    const cases = [
      ['1', '!'], ['2', '@'], ['3', '#'], ['4', '$'], ['5', '%'], ['6', '^'], ['7', '&'],
      ['8', '*'], ['9', '('], ['0', ')'], ['-', '_'], ['=', '+'], ['[', '{'], [']', '}'],
      ['\\', '|'], [';', ':'], ["'", '"'], [',', '<'], ['.', '>'], ['/', '?'], ['`', '~'],
      ['a', 'A'], ['Z', 'Z'], ['中', '中'],
    ] as const;
    for (const [input, expected] of cases) {
      expect(encodePrintableCharacter(input, { shift: true }), input).toBe(expected);
    }
  });



  it('Ctrl / Ctrl+Shift 走 xterm C0 映射并支持多字符软键盘输入', () => {
    expect(encodePrintableCharacter('c', { ctrl: true })).toBe('\x03');
    expect(encodePrintableCharacter('a', { ctrl: true, shift: true })).toBe('\x01');
    expect(encodePrintableCharacter(' @[]^_', { ctrl: true })).toBe('\x00\x00\x1b\x1d\x1e\x1f');
    expect(encodePrintableCharacter('ab', { ctrl: true })).toBe('\x01\x02');
  });

  it('Shift+Enter 永远使用 kitty CSI-u，不是 ESC+CR', () => {
    expect(encodeShiftEnter()).toBe('\x1b[13;2u');
    expect(encodeShiftEnter()).not.toBe('\x1b\r');
  });
});
