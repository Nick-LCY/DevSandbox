import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ChevronUp, Delete, Keyboard } from 'lucide-react';
import { useCallback, useEffect, useRef } from 'react';

import { isTouchDevice } from '../lib/device-branch';
import { cn } from '../lib/cn';
import { TERMINAL_KEY_BAR_TEST_ID } from '../lib/terminal-touch-scroll';
import {
  type StickyTerminalModifier,
  type StickyTerminalModifiers,
} from '../lib/terminal-sticky-modifiers';
import type { VirtualTerminalKey } from '../lib/terminal-key-encoding';

const REPEAT_DELAY_MS = 100;
const REPEAT_INTERVAL_MS = 100;
/** pointerdown 之后到达的 click 在这个窗口内视为同一次点击，不重复发送。 */
const POINTER_CLICK_SUPPRESS_MS = 1000;

const KEY_DEFINITIONS: Array<{
  key: VirtualTerminalKey | StickyTerminalModifier;
  label: string;
  kind: 'virtual' | 'modifier';
  icon?: typeof Delete;
}> = [
  { key: 'Escape', label: 'Esc', kind: 'virtual' },
  { key: 'ctrl', label: 'Ctrl', kind: 'modifier' },
  { key: 'shift', label: 'Shift', kind: 'modifier' },
  { key: 'Tab', label: 'Tab', kind: 'virtual' },
  { key: 'Backspace', label: '退格', kind: 'virtual', icon: Delete },
  { key: 'ArrowLeft', label: '左方向键', kind: 'virtual', icon: ArrowLeft },
  { key: 'ArrowDown', label: '下方向键', kind: 'virtual', icon: ArrowDown },
  { key: 'ArrowUp', label: '上方向键', kind: 'virtual', icon: ArrowUp },
  { key: 'ArrowRight', label: '右方向键', kind: 'virtual', icon: ArrowRight },
  { key: 'Enter', label: 'Enter', kind: 'virtual' },
];

const ARROW_KEYS = new Set<VirtualTerminalKey>([
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
]);

interface TerminalKeyBarProps {
  mobile: boolean;
  modifiers: StickyTerminalModifiers;
  onToggleModifier: (modifier: StickyTerminalModifier) => void;
  onVirtualKey: (key: VirtualTerminalKey, modifiers?: StickyTerminalModifiers) => void;
  onVirtualKeySequenceEnd: () => void;
  keyboardOpen: boolean;
  onToggleKeyboard: () => void;
}

interface RepeatState {
  key: VirtualTerminalKey;
  modifiers: StickyTerminalModifiers;
  pointerId: number;
  timeout: number | null;
  interval: number | null;
  target: HTMLElement;
}

/** 手机终端内常驻的十键功能键条。 */
export function TerminalKeyBar({
  mobile,
  modifiers,
  onToggleModifier,
  onVirtualKey,
  onVirtualKeySequenceEnd,
  keyboardOpen,
  onToggleKeyboard,
}: TerminalKeyBarProps) {
  const repeatRef = useRef<RepeatState | null>(null);
  /**
   * 已经由 pointerdown 处理过的按键（按键 → 处理时刻）。
   *
   * pointerdown 里已经发过字节 / 切过修饰键，随后到达的 click 不能再做一遍
   * （否则一次点击会发两份）。**按键级记录**：先点方向键再点 Ctrl 时，两个
   * click 各自抑制自己的那一次，不会互相吞掉。
   *
   * 记录带时刻：键盘 / 辅助技术触发的 click（没有对应的 pointerdown）不受影响。
   */
  const pointerHandledRef = useRef(new Map<string, number>());

  const stopRepeat = useCallback(() => {
    const repeat = repeatRef.current;
    if (!repeat) {
      return;
    }
    repeatRef.current = null;
    if (repeat.timeout !== null) {
      window.clearTimeout(repeat.timeout);
    }
    if (repeat.interval !== null) {
      window.clearInterval(repeat.interval);
    }
    if (
      typeof repeat.target.hasPointerCapture === 'function' &&
      repeat.target.hasPointerCapture(repeat.pointerId)
    ) {
      repeat.target.releasePointerCapture(repeat.pointerId);
    }
    onVirtualKeySequenceEnd();
  }, [onVirtualKeySequenceEnd]);

  useEffect(() => stopRepeat, [stopRepeat]);

  useEffect(() => {
    if (!mobile || !isTouchDevice()) {
      stopRepeat();
    }
  }, [mobile, stopRepeat]);

  const handlePointerDown = useCallback(
    (
      key: VirtualTerminalKey | StickyTerminalModifier,
      kind: 'virtual' | 'modifier',
      event: React.PointerEvent<HTMLButtonElement>,
    ) => {
      event.preventDefault();
      pointerHandledRef.current.set(String(key), Date.now());
      if (kind === 'modifier') {
        onToggleModifier(key as StickyTerminalModifier);
        return;
      }

      const virtualKey = key as VirtualTerminalKey;
      const modifiersSnapshot = { ...modifiers };
      if (ARROW_KEYS.has(virtualKey)) {
        stopRepeat();
      }
      onVirtualKey(virtualKey, modifiersSnapshot);
      if (!ARROW_KEYS.has(virtualKey)) {
        return;
      }
      const target = event.currentTarget;
      target.setPointerCapture?.(event.pointerId);
      const repeat: RepeatState = {
        key: virtualKey,
        modifiers: modifiersSnapshot,
        pointerId: event.pointerId,
        timeout: null,
        interval: null,
        target,
      };
      repeat.timeout = window.setTimeout(() => {
        repeat.timeout = null;
        onVirtualKey(repeat.key, repeat.modifiers);
        repeat.interval = window.setInterval(() => {
          onVirtualKey(repeat.key, repeat.modifiers);
        }, REPEAT_INTERVAL_MS);
      }, REPEAT_DELAY_MS);
      repeatRef.current = repeat;
    },
    [onToggleModifier, onVirtualKey, stopRepeat],
  );

  const handleClick = useCallback(
    (
      key: VirtualTerminalKey | StickyTerminalModifier,
      kind: 'virtual' | 'modifier',
    ) => {
      // Pointer activation already happened in pointerdown. Keep click as a keyboard /
      // assistive-technology fallback without sending a second byte sequence.
      const handledAt = pointerHandledRef.current.get(String(key));
      pointerHandledRef.current.delete(String(key));
      if (handledAt !== undefined && Date.now() - handledAt < POINTER_CLICK_SUPPRESS_MS) {
        return;
      }
      if (kind === 'modifier') {
        onToggleModifier(key as StickyTerminalModifier);
      } else {
        onVirtualKey(key as VirtualTerminalKey, { ...modifiers });
      }
    },
    [modifiers, onToggleModifier, onVirtualKey],
  );

  if (!mobile || !isTouchDevice()) {
    return null;
  }

  return (
    <div
      className="grid w-full shrink-0 grid-cols-5 gap-1 border-t border-border bg-card/95 p-1 shadow-lg backdrop-blur select-none [-webkit-user-select:none] [-webkit-touch-callout:none]"
      data-testid={TERMINAL_KEY_BAR_TEST_ID}
      role="toolbar"
      aria-label="终端功能键"
    >
      <button
        type="button"
        className="col-span-full inline-flex min-h-7 w-full touch-manipulation items-center justify-center gap-1.5 rounded-md border border-primary bg-card py-0 text-foreground active:bg-muted"
        data-testid="page-terminal-keyboard-toggle"
        aria-label="软键盘"
        aria-pressed={keyboardOpen}
        // 保留终端焦点，避免 click 读取到按钮按下时触发的失焦状态。
        onMouseDown={(event) => event.preventDefault()}
        onClick={onToggleKeyboard}
      >
        <Keyboard className="size-4" aria-hidden="true" />
        <ChevronUp
          aria-hidden="true"
          className={cn(
            'size-4 transition-transform duration-200 motion-reduce:transition-none',
            keyboardOpen && 'rotate-180',
          )}
        />
      </button>
      {KEY_DEFINITIONS.map((definition) => {
        const { key, label, kind, icon: Icon } = definition;
        const repeatable = kind === 'virtual' && ARROW_KEYS.has(key as VirtualTerminalKey);
        const modifier =
          kind === 'modifier' ? modifiers[key as StickyTerminalModifier] : false;
        return (
          <button
            key={key}
            type="button"
            className={cn(
              'min-h-10 min-w-8 touch-manipulation rounded-md border px-1 text-[13px] font-medium',
              Icon && 'inline-flex items-center justify-center',
              modifier
                ? 'border-primary bg-primary text-primary-foreground shadow-sm active:bg-primary/90'
                : 'border-border bg-background text-foreground active:bg-muted',
            )}
            data-testid={`terminal-key-${key}`}
            aria-label={label}
            aria-pressed={kind === 'modifier' ? modifier : undefined}
            data-active={kind === 'modifier' && modifier ? 'true' : undefined}
            onPointerDown={(event) => handlePointerDown(key, kind, event)}
            onPointerUp={repeatable ? stopRepeat : undefined}
            onPointerCancel={repeatable ? stopRepeat : undefined}
            onLostPointerCapture={repeatable ? stopRepeat : undefined}
            onClick={() => handleClick(key, kind)}
          >
            {Icon ? <Icon className="pointer-events-none size-4" aria-hidden="true" /> : label}
          </button>
        );
      })}
    </div>
  );
}

export type { TerminalKeyBarProps };
