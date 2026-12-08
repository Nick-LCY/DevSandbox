/** Minimum vertical displacement required before a pointer is classified as scrolling. */
export const TERMINAL_POINTER_THRESHOLD_PX = 8;

/** Fallback row height used when xterm has not laid out its element yet. */
export const DEFAULT_TERMINAL_LINE_HEIGHT_PX = 16;

/** Test IDs of overlays which may visually overlap the terminal surface. */
export const TERMINAL_KEY_BAR_TEST_ID = 'terminal-key-bar';
export const TERMINAL_VOICE_OVERLAY_TEST_ID = 'page-terminal-voice-overlay';

export const TERMINAL_POINTER_ACTIVE_LISTENER_OPTIONS = {
  capture: true,
  passive: false,
} as const;

export const TERMINAL_POINTER_END_LISTENER_OPTIONS = {
  capture: true,
} as const;

export interface TerminalPointerPoint {
  pointerId: number;
  clientX: number;
  clientY: number;
}

export type TerminalPointerPhase = 'idle' | 'pending' | 'scrolling' | 'ignored';

export interface TerminalPointerState {
  phase: TerminalPointerPhase;
  pointerId: number | null;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  remainderPx: number;
}

export type TerminalPointerInput =
  | { type: 'start'; point: TerminalPointerPoint }
  | { type: 'move'; point: TerminalPointerPoint }
  | { type: 'end'; pointerId: number };

export type TerminalPointerAction = 'pass' | 'scroll' | 'reset';

export interface TerminalPointerTransition {
  state: TerminalPointerState;
  action: TerminalPointerAction;
  /** Whole lines to send to xterm. Positive means the pointer moved upward. */
  deltaYRows: number;
  point: TerminalPointerPoint | null;
}

export interface TerminalWheelEventPoint {
  clientX: number;
  clientY: number;
}

export function createTerminalPointerState(): TerminalPointerState {
  return {
    phase: 'idle',
    pointerId: null,
    startX: 0,
    startY: 0,
    lastX: 0,
    lastY: 0,
    remainderPx: 0,
  };
}

function ignoredState(): TerminalPointerState {
  return {
    ...createTerminalPointerState(),
    phase: 'ignored',
  };
}

function resetTransition(): TerminalPointerTransition {
  return {
    state: createTerminalPointerState(),
    action: 'reset',
    deltaYRows: 0,
    point: null,
  };
}

function lineHeightOrDefault(lineHeightPx: number): number {
  return Number.isFinite(lineHeightPx) && lineHeightPx > 0
    ? lineHeightPx
    : DEFAULT_TERMINAL_LINE_HEIGHT_PX;
}

/** Convert a pixel delta into whole rows while retaining the signed remainder. */
export function pixelsToTerminalRows(
  pixelDelta: number,
  remainderPx: number,
  lineHeightPx: number,
): { deltaYRows: number; remainderPx: number } {
  const lineHeight = lineHeightOrDefault(lineHeightPx);
  const totalPixels = remainderPx + pixelDelta;
  const deltaYRows = totalPixels >= 0
    ? Math.floor(totalPixels / lineHeight)
    : Math.ceil(totalPixels / lineHeight);
  return {
    deltaYRows,
    remainderPx: totalPixels - deltaYRows * lineHeight,
  };
}

function transitionMove(
  state: TerminalPointerState,
  point: TerminalPointerPoint,
  lineHeightPx: number,
): TerminalPointerTransition {
  if (state.phase !== 'pending' && state.phase !== 'scrolling') {
    return { state, action: 'pass', deltaYRows: 0, point: null };
  }
  // A second pointer must not interfere with the pointer currently being tracked.
  if (point.pointerId !== state.pointerId) {
    return { state, action: 'pass', deltaYRows: 0, point: null };
  }

  const dx = point.clientX - state.startX;
  const dy = point.clientY - state.startY;
  const nextState: TerminalPointerState = {
    ...state,
    lastX: point.clientX,
    lastY: point.clientY,
  };

  if (state.phase === 'pending') {
    if (Math.abs(dy) < TERMINAL_POINTER_THRESHOLD_PX) {
      return { state: nextState, action: 'pass', deltaYRows: 0, point };
    }
    // Equality deliberately stays on the pass-through path.
    if (Math.abs(dy) <= Math.abs(dx)) {
      return { state: ignoredState(), action: 'pass', deltaYRows: 0, point };
    }
    nextState.phase = 'scrolling';
  }

  const converted = pixelsToTerminalRows(
    state.lastY - point.clientY,
    state.remainderPx,
    lineHeightPx,
  );
  nextState.remainderPx = converted.remainderPx;
  return {
    state: nextState,
    action: 'scroll',
    deltaYRows: converted.deltaYRows,
    point,
  };
}

/** Pure pointer state machine. The caller owns DOM default-action suppression. */
export function transitionTerminalPointer(
  state: TerminalPointerState,
  input: TerminalPointerInput,
  lineHeightPx = DEFAULT_TERMINAL_LINE_HEIGHT_PX,
): TerminalPointerTransition {
  if (input.type === 'end') {
    if (state.pointerId === null || state.pointerId === input.pointerId || state.phase === 'ignored') {
      return resetTransition();
    }
    return { state, action: 'pass', deltaYRows: 0, point: null };
  }
  if (input.type === 'start') {
    // Keep the first pointer until its up/cancel; multi-touch cannot hijack a scroll.
    if (state.phase === 'pending' || state.phase === 'scrolling') {
      return { state, action: 'pass', deltaYRows: 0, point: null };
    }
    const point = input.point;
    return {
      state: {
        phase: 'pending',
        pointerId: point.pointerId,
        startX: point.clientX,
        startY: point.clientY,
        lastX: point.clientX,
        lastY: point.clientY,
        remainderPx: 0,
      },
      action: 'pass',
      deltaYRows: 0,
      point,
    };
  }
  return transitionMove(state, input.point, lineHeightPx);
}

/** Parameters for the synthetic wheel event dispatched to xterm. */
export function createTerminalWheelEventInit(
  point: TerminalWheelEventPoint,
  deltaYRows: number,
): WheelEventInit {
  return {
    deltaMode: typeof WheelEvent === 'undefined' ? 1 : WheelEvent.DOM_DELTA_LINE,
    deltaX: 0,
    deltaY: deltaYRows,
    clientX: point.clientX,
    clientY: point.clientY,
    bubbles: true,
    cancelable: true,
  };
}

export function terminalPointerPathIsEligible(
  path: readonly EventTarget[],
  terminalElement: EventTarget | null,
): boolean {
  if (!terminalElement || !path.includes(terminalElement)) {
    return false;
  }
  return !path.some((target) => {
    if (typeof Element === 'undefined' || !(target instanceof Element)) {
      return false;
    }
    return Boolean(
      target.closest(`[data-testid="${TERMINAL_KEY_BAR_TEST_ID}"]`) ||
        target.closest(`[data-testid="${TERMINAL_VOICE_OVERLAY_TEST_ID}"]`),
    );
  });
}

export function terminalLineHeightPx(
  terminalElement: Pick<HTMLElement, 'clientHeight'> | null,
  rows: number,
): number {
  if (!terminalElement || !Number.isFinite(rows) || rows <= 0 || terminalElement.clientHeight <= 0) {
    return DEFAULT_TERMINAL_LINE_HEIGHT_PX;
  }
  return terminalElement.clientHeight / rows;
}
