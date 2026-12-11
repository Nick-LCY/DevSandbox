/**
 * 终端按键编码的唯一入口。
 *
 * 这里的输出是送入 PTY 的字节字符串，不构造 KeyboardEvent，也不依赖 DOM。
 * modifier 数值遵循 xterm.js Keyboard.ts：Shift=1、Alt=2、Ctrl=4、Meta=8，
 * CSI 的参数则是 modifier + 1。
 */

const ESC = '\x1b';

export type VirtualTerminalKey =
  | 'Escape'
  | 'Tab'
  | 'Backspace'
  | 'Enter'
  | 'ArrowUp'
  | 'ArrowDown'
  | 'ArrowLeft'
  | 'ArrowRight';

export interface TerminalKeyModifiers {
  ctrl?: boolean;
  shift?: boolean;
}

export interface VirtualKeyEncodingOptions extends TerminalKeyModifiers {
  applicationCursorKeysMode?: boolean;
}

const ARROW_FINALS: Record<Extract<VirtualTerminalKey, `Arrow${string}`>, string> = {
  ArrowUp: 'A',
  ArrowDown: 'B',
  ArrowRight: 'C',
  ArrowLeft: 'D',
};

/** US 键盘布局下 Shift 对可打印字符的映射。未命中的字符保持原样。 */
const US_SHIFT_PRINTABLE_MAP: Record<string, string> = {
  '1': '!',
  '2': '@',
  '3': '#',
  '4': '$',
  '5': '%',
  '6': '^',
  '7': '&',
  '8': '*',
  '9': '(',
  '0': ')',
  '-': '_',
  '=': '+',
  '[': '{',
  ']': '}',
  '\\': '|',
  ';': ':',
  "'": '"',
  ',': '<',
  '.': '>',
  '/': '?',
  '`': '~',
};

function applyShiftToPrintableCharacter(character: string, shift: boolean): string {
  if (!shift) {
    return character;
  }
  return US_SHIFT_PRINTABLE_MAP[character] ?? (/^[a-z]$/.test(character) ? character.toUpperCase() : character);
}

function csiModifier({ ctrl = false, shift = false }: TerminalKeyModifiers): number {
  return 1 + (shift ? 1 : 0) + (ctrl ? 4 : 0);
}

function hasModifier({ ctrl = false, shift = false }: TerminalKeyModifiers): boolean {
  return ctrl || shift;
}

/**
 * 编码 Esc、Tab 和方向键。
 *
 * Esc / Tab 沿用 xterm 的默认键盘编码：Shift+Tab 是 CSI Z，Ctrl+Tab 与
 * 普通 Tab 都是 HT；方向键无修饰时按应用光标键模式选 SS3 / CSI，有修饰时
 * 统一使用 xterm 的 CSI modifier 参数。
 */
export function encodeVirtualKey(
  key: VirtualTerminalKey,
  {
    ctrl = false,
    shift = false,
    applicationCursorKeysMode = false,
  }: VirtualKeyEncodingOptions = {},
): string {
  if (key === 'Escape') {
    if (!hasModifier({ ctrl, shift })) {
      return ESC;
    }
    return `${ESC}[27;${csiModifier({ ctrl, shift })}~`;
  }

  if (key === 'Tab') {
    return shift ? `${ESC}[Z` : '\t';
  }

  // Virtual Enter / Backspace use the same xterm-compatible encoders as the
  // physical-key sticky-modifier path; virtual Backspace is always DEL.
  if (key === 'Enter') {
    return encodeEnter();
  }
  if (key === 'Backspace') {
    return encodeBackspace({ ctrl: false });
  }

  const final = ARROW_FINALS[key];
  if (!hasModifier({ ctrl, shift })) {
    return applicationCursorKeysMode ? `${ESC}O${final}` : `${ESC}[${final}`;
  }
  return `${ESC}[1;${csiModifier({ ctrl, shift })}${final}`;
}

/**
 * 编码软键盘字符或真实键盘的可打印字符。
 *
 * Shift 对字母采用大写语义（软键盘已经给出大写时结果不变）；Ctrl 按
 * xterm 的 C0 映射处理字母、空格和 @ / [ / \\ / ] / ^ / _。
 */
export function encodePrintableCharacter(
  text: string,
  { ctrl = false, shift = false }: TerminalKeyModifiers = {},
): string {
  if (!ctrl) {
    return [...text].map((character) => applyShiftToPrintableCharacter(character, shift)).join('');
  }

  return [...text]
    .map((character) => {
      const shifted = applyShiftToPrintableCharacter(character, shift);
      const code = shifted.toUpperCase().charCodeAt(0);
      if (shifted === ' ' || shifted === '@') {
        return '\x00';
      }
      if (code >= 0x41 && code <= 0x5f) {
        return String.fromCharCode(code - 0x40);
      }
      return shifted;
    })
    .join('');
}

/** Shift+Enter 的 kitty CSI-u 编码；不得回退成 ESC+CR。 */
export function encodeShiftEnter(): string {
  return `${ESC}[13;2u`;
}

/** xterm 的普通回车编码，供粘滞修饰键路径复用。 */
export function encodeEnter(): string {
  return '\r';
}

/** xterm 的退格编码；Ctrl+Backspace 是 BS，普通 Backspace 是 DEL。 */
export function encodeBackspace({ ctrl = false }: TerminalKeyModifiers = {}): string {
  return ctrl ? '\b' : '\x7f';
}
