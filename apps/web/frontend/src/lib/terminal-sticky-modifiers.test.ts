import { describe, expect, it } from 'vitest';

import {
  hasStickyTerminalModifiers,
  resetStickyTerminalModifiers,
  toggleStickyTerminalModifier,
} from './terminal-sticky-modifiers';

describe('terminal sticky modifier state machine', () => {
  it('初始为空，单击 Ctrl / Shift 激活，再点同键取消', () => {
    const initial = resetStickyTerminalModifiers();
    expect(initial).toEqual({ ctrl: false, shift: false });
    const ctrl = toggleStickyTerminalModifier(initial, 'ctrl');
    expect(ctrl).toEqual({ ctrl: true, shift: false });
    expect(hasStickyTerminalModifiers(ctrl)).toBe(true);
    expect(toggleStickyTerminalModifier(ctrl, 'ctrl')).toEqual(initial);
  });

  it('支持 Ctrl+Shift 组合，并且一次输入后可回到空态', () => {
    const combined = toggleStickyTerminalModifier(
      toggleStickyTerminalModifier(resetStickyTerminalModifiers(), 'ctrl'),
      'shift',
    );
    expect(combined).toEqual({ ctrl: true, shift: true });
    expect(hasStickyTerminalModifiers(combined)).toBe(true);
    expect(resetStickyTerminalModifiers()).toEqual({ ctrl: false, shift: false });
  });
});
