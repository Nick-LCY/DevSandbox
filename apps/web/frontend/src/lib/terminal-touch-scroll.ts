/** Minimum vertical displacement required before a touch is classified as scrolling. */
export const TERMINAL_TOUCH_THRESHOLD_PX = 8;

/** Fallback row height used when xterm has not laid out its element yet. */
export const DEFAULT_TERMINAL_LINE_HEIGHT_PX = 16;

/** Test IDs of overlays which may visually overlap the terminal surface. */
export const TERMINAL_KEY_BAR_TEST_ID = 'terminal-key-bar';
export const TERMINAL_VOICE_OVERLAY_TEST_ID = 'page-terminal-voice-overlay';

export const TERMINAL_TOUCH_ACTIVE_LISTENER_OPTIONS = {
  capture: true,
  passive: false,
} as const;

export const TERMINAL_TOUCH_END_LISTENER_OPTIONS = {
  capture: true,
} as const;

export interface TerminalTouchPoint {
  identifier: number;
  clientX: number;
  clientY: number;
}

export type TerminalTouchPhase = 'idle' | 'pending' | 'scrolling' | 'ignored';

export interface TerminalTouchState {
  phase: TerminalTouchPhase;
  identifier: number | null;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  remainderPx: number;
}

export type TerminalTouchInput =
  | { type: 'start'; touches: readonly TerminalTouchPoint[] }
  | { type: 'move'; touches: readonly TerminalTouchPoint[] }
  | { type: 'end' };

export type TerminalTouchAction = 'pass' | 'scroll' | 'reset';

export interface TerminalTouchTransition {
  state: TerminalTouchState;
  action: TerminalTouchAction;
  /** Whole lines to send to xterm. Positive means the finger moved upward. */
  deltaYRows: number;
  point: TerminalTouchPoint | null;
}

export interface TerminalWheelEventPoint {
  clientX: number;
  clientY: number;
}

export function createTerminalTouchState(): TerminalTouchState {
  return {
    phase: 'idle',
    identifier: null,
    startX: 0,
    startY: 0,
    lastX: 0,
    lastY: 0,
    remainderPx: 0,
  };
}

function ignoredState(): TerminalTouchState {
  return {
    ...createTerminalTouchState(),
    phase: 'ignored',
  };
}

function resetTransition(): TerminalTouchTransition {
  return {
    state: createTerminalTouchState(),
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
  state: TerminalTouchState,
  touches: readonly TerminalTouchPoint[],
  lineHeightPx: number,
): TerminalTouchTransition {
  if (state.phase !== 'pending' && state.phase !== 'scrolling') {
    return { state, action: 'pass', deltaYRows: 0, point: null };
  }
  // scrolling 阶段遇到短暂多指时保留当前手势，等单指恢复；只有 end/cancel 才结束。
  if (state.phase === 'scrolling' && touches.length !== 1) {
    return { state, action: 'pass', deltaYRows: 0, point: null };
  }
  // pending 阶段仍按原有口径放行多指，避免尚未确认的横向手势被接管。
  if (touches.length !== 1) {
    return { state: ignoredState(), action: 'pass', deltaYRows: 0, point: null };
  }
  const point = touches[0];
  if (point.identifier !== state.identifier) {
    if (state.phase !== 'scrolling') {
      return { state: ignoredState(), action: 'pass', deltaYRows: 0, point: null };
    }
    // 单指替换后重新绑定追踪指针，并从替换点重新累计，避免位置跳变。
    return {
      state: {
        ...state,
        identifier: point.identifier,
        lastX: point.clientX,
        lastY: point.clientY,
      },
      action: 'pass',
      deltaYRows: 0,
      point,
    };
  }

  const dx = point.clientX - state.startX;
  const dy = point.clientY - state.startY;
  const nextState: TerminalTouchState = {
    ...state,
    lastX: point.clientX,
    lastY: point.clientY,
  };

  if (state.phase === 'pending') {
    if (Math.abs(dy) < TERMINAL_TOUCH_THRESHOLD_PX) {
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

/** Pure touch state machine. The caller owns DOM default-action suppression. */
export function transitionTerminalTouch(
  state: TerminalTouchState,
  input: TerminalTouchInput,
  lineHeightPx = DEFAULT_TERMINAL_LINE_HEIGHT_PX,
): TerminalTouchTransition {
  if (input.type === 'end') {
    return resetTransition();
  }
  if (input.type === 'start') {
    if (state.phase === 'scrolling' && input.touches.length !== 1) {
      return { state, action: 'pass', deltaYRows: 0, point: null };
    }
    if (input.touches.length !== 1) {
      return { state: ignoredState(), action: 'pass', deltaYRows: 0, point: null };
    }
    const point = input.touches[0];
    return {
      state: {
        phase: 'pending',
        identifier: point.identifier,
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
  return transitionMove(state, input.touches, lineHeightPx);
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

export function terminalTouchPathIsEligible(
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
