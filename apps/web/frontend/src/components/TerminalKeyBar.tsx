import { createPortal } from 'react-dom';
import { useCallback, useEffect, useRef, useState } from 'react';

import { COARSE_POINTER_QUERY } from '../lib/device-branch';
import { useKeyboardOpen } from '../lib/mobile-keyboard';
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
}> = [
  { key: 'Escape', label: 'Esc', kind: 'virtual' },
  { key: 'ctrl', label: 'Ctrl', kind: 'modifier' },
  { key: 'shift', label: 'Shift', kind: 'modifier' },
  { key: 'Tab', label: 'Tab', kind: 'virtual' },
  { key: 'ArrowUp', label: '↑', kind: 'virtual' },
  { key: 'ArrowDown', label: '↓', kind: 'virtual' },
  { key: 'ArrowLeft', label: '←', kind: 'virtual' },
  { key: 'ArrowRight', label: '→', kind: 'virtual' },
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
  onVirtualKey: (key: VirtualTerminalKey) => void;
}

interface RepeatState {
  key: VirtualTerminalKey;
  pointerId: number;
  timeout: number | null;
  interval: number | null;
  target: HTMLElement;
}

function useCoarsePointer(): boolean {
  const [coarse, setCoarse] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(COARSE_POINTER_QUERY).matches
      : false,
  );

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') {
      return undefined;
    }
    const query = window.matchMedia(COARSE_POINTER_QUERY);
    const update = (): void => setCoarse(query.matches);
    update();
    if (typeof query.addEventListener === 'function') {
      query.addEventListener('change', update);
      return () => query.removeEventListener?.('change', update);
    }
    query.addListener?.(update);
    return () => query.removeListener?.(update);
  }, []);

  return coarse;
}

/** 固定在软键盘上沿的八键终端功能键条。 */
export function TerminalKeyBar({
  mobile,
  modifiers,
  onToggleModifier,
  onVirtualKey,
}: TerminalKeyBarProps) {
  const keyboardOpen = useKeyboardOpen();
  const coarsePointer = useCoarsePointer();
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
    repeatRef.current = null;
  }, []);

  useEffect(() => stopRepeat, [stopRepeat]);

  useEffect(() => {
    if (!mobile || !keyboardOpen || !coarsePointer) {
      stopRepeat();
    }
  }, [coarsePointer, keyboardOpen, mobile, stopRepeat]);

  const handlePointerDown = useCallback(
    (
      key: VirtualTerminalKey | StickyTerminalModifier,
      kind: 'virtual' | 'modifier',
      event: React.PointerEvent<HTMLButtonElement>,
    ) => {
      event.preventDefault();
      pointerHandledRef.current.set(String(key), Date.now());
      stopRepeat();
      if (kind === 'modifier') {
        onToggleModifier(key as StickyTerminalModifier);
        return;
      }

      const virtualKey = key as VirtualTerminalKey;
      onVirtualKey(virtualKey);
      if (!ARROW_KEYS.has(virtualKey)) {
        return;
      }
      const target = event.currentTarget;
      target.setPointerCapture?.(event.pointerId);
      const repeat: RepeatState = {
        key: virtualKey,
        pointerId: event.pointerId,
        timeout: null,
        interval: null,
        target,
      };
      repeat.timeout = window.setTimeout(() => {
        repeat.timeout = null;
        onVirtualKey(repeat.key);
        repeat.interval = window.setInterval(() => {
          onVirtualKey(repeat.key);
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
        onVirtualKey(key as VirtualTerminalKey);
      }
    },
    [onToggleModifier, onVirtualKey],
  );

  if (!mobile || !keyboardOpen || !coarsePointer || typeof document === 'undefined') {
    return null;
  }

  return createPortal(
    <div
      className="fixed left-0 top-[var(--console-keyboard-top)] z-50 grid w-full -translate-y-full grid-cols-4 gap-1 border-t border-border bg-card/95 p-1 shadow-lg backdrop-blur min-[480px]:grid-cols-8"
      data-testid={TERMINAL_KEY_BAR_TEST_ID}
      role="toolbar"
      aria-label="终端功能键"
    >
      {KEY_DEFINITIONS.map(({ key, label, kind }) => {
        const modifier =
          kind === 'modifier' ? modifiers[key as StickyTerminalModifier] : false;
        return (
          <button
            key={key}
            type="button"
            className="min-h-8 min-w-8 touch-manipulation rounded-md border border-border bg-background px-1 text-[13px] font-medium text-foreground active:bg-muted"
            data-testid={`terminal-key-${key}`}
            aria-label={label}
            aria-pressed={kind === 'modifier' ? modifier : undefined}
            data-active={kind === 'modifier' && modifier ? 'true' : undefined}
            onPointerDown={(event) => handlePointerDown(key, kind, event)}
            onPointerUp={stopRepeat}
            onPointerCancel={stopRepeat}
            onLostPointerCapture={stopRepeat}
            onClick={() => handleClick(key, kind)}
          >
            {label}
          </button>
        );
      })}
    </div>,
    document.body,
  );
}

export type { TerminalKeyBarProps };
