export interface StickyTerminalModifiers {
  ctrl: boolean;
  shift: boolean;
}

export type StickyTerminalModifier = keyof StickyTerminalModifiers;

export const NO_STICKY_TERMINAL_MODIFIERS: StickyTerminalModifiers = {
  ctrl: false,
  shift: false,
};

export function toggleStickyTerminalModifier(
  modifiers: StickyTerminalModifiers,
  modifier: StickyTerminalModifier,
): StickyTerminalModifiers {
  return { ...modifiers, [modifier]: !modifiers[modifier] };
}

export function resetStickyTerminalModifiers(): StickyTerminalModifiers {
  return { ...NO_STICKY_TERMINAL_MODIFIERS };
}

export function hasStickyTerminalModifiers(modifiers: StickyTerminalModifiers): boolean {
  return modifiers.ctrl || modifiers.shift;
}
