// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';

import {
  createTerminalPointerState,
  createTerminalWheelEventInit,
  DEFAULT_TERMINAL_LINE_HEIGHT_PX,
  pixelsToTerminalRows,
  terminalPointerPathIsEligible,
  TERMINAL_KEY_BAR_TEST_ID,
  TERMINAL_POINTER_ACTIVE_LISTENER_OPTIONS,
  TERMINAL_POINTER_END_LISTENER_OPTIONS,
  TERMINAL_VOICE_OVERLAY_TEST_ID,
  transitionTerminalPointer,
  type TerminalPointerPoint,
} from './terminal-touch-scroll';

const point = (pointerId: number, clientX: number, clientY: number): TerminalPointerPoint => ({
  pointerId,
  clientX,
  clientY,
});

describe('terminal-pointer-scroll', () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it('keeps short moves pass-through and confirms exactly at the 8px vertical threshold', () => {
    let state = createTerminalPointerState();
    state = transitionTerminalPointer(state, {
      type: 'start',
      point: point(1, 100, 100),
    }).state;

    const short = transitionTerminalPointer(state, {
      type: 'move',
      point: point(1, 100, 93),
    });
    expect(short.action).toBe('pass');
    expect(short.state.phase).toBe('pending');

    const confirmed = transitionTerminalPointer(short.state, {
      type: 'move',
      point: point(1, 100, 92),
    }, 16);
    expect(confirmed.action).toBe('scroll');
    expect(confirmed.state.phase).toBe('scrolling');
    expect(confirmed.deltaYRows).toBe(0);
  });

  it('passes horizontal gestures, including the |dy| === |dx| boundary', () => {
    let state = transitionTerminalPointer(createTerminalPointerState(), {
      type: 'start',
      point: point(1, 50, 50),
    }).state;

    const horizontal = transitionTerminalPointer(state, {
      type: 'move',
      point: point(1, 59, 58),
    });
    expect(horizontal.action).toBe('pass');
    expect(horizontal.state.phase).toBe('ignored');

    state = transitionTerminalPointer(createTerminalPointerState(), {
      type: 'start',
      point: point(1, 50, 50),
    }).state;
    const equal = transitionTerminalPointer(state, {
      type: 'move',
      point: point(1, 58, 58),
    });
    expect(equal.action).toBe('pass');
    expect(equal.state.phase).toBe('ignored');
  });

  it('uses positive rows for upward movement and negative rows for downward movement', () => {
    let state = transitionTerminalPointer(createTerminalPointerState(), {
      type: 'start',
      point: point(1, 0, 100),
    }).state;
    const up = transitionTerminalPointer(state, {
      type: 'move',
      point: point(1, 0, 84),
    }, 16);
    expect(up.deltaYRows).toBe(1);

    state = transitionTerminalPointer(createTerminalPointerState(), {
      type: 'start',
      point: point(2, 0, 100),
    }).state;
    const down = transitionTerminalPointer(state, {
      type: 'move',
      point: point(2, 0, 116),
    }, 16);
    expect(down.deltaYRows).toBe(-1);
  });

  it('accumulates fractional pixels across adjacent moves', () => {
    expect(pixelsToTerminalRows(7, 0, 10)).toEqual({ deltaYRows: 0, remainderPx: 7 });
    expect(pixelsToTerminalRows(4, 7, 10)).toEqual({ deltaYRows: 1, remainderPx: 1 });
    expect(pixelsToTerminalRows(-4, -7, 10)).toEqual({ deltaYRows: -1, remainderPx: -1 });
    expect(DEFAULT_TERMINAL_LINE_HEIGHT_PX).toBeGreaterThan(0);
  });

  it('ignores another pointer and resets on the tracked pointer end', () => {
    let state = transitionTerminalPointer(createTerminalPointerState(), {
      type: 'start',
      point: point(1, 10, 100),
    }).state;
    const otherPointer = transitionTerminalPointer(state, {
      type: 'move',
      point: point(2, 20, 90),
    });
    expect(otherPointer.action).toBe('pass');
    expect(otherPointer.state).toEqual(state);

    const ended = transitionTerminalPointer(otherPointer.state, { type: 'end', pointerId: 1 });
    expect(ended.action).toBe('reset');
    expect(ended.state).toEqual(createTerminalPointerState());
  });

  it('builds the complete line-mode wheel init with pointer coordinates', () => {
    expect(createTerminalWheelEventInit({ clientX: 12, clientY: 34 }, 2)).toEqual({
      deltaMode: WheelEvent.DOM_DELTA_LINE,
      deltaX: 0,
      deltaY: 2,
      clientX: 12,
      clientY: 34,
      bubbles: true,
      cancelable: true,
    });
  });

  it('excludes overlay paths and any path outside the xterm root', () => {
    const surface = document.createElement('div');
    const xterm = document.createElement('div');
    xterm.className = 'xterm';
    const child = document.createElement('span');
    const keybar = document.createElement('div');
    keybar.dataset.testid = TERMINAL_KEY_BAR_TEST_ID;
    const keyButton = document.createElement('button');
    keybar.append(keyButton);
    const voice = document.createElement('div');
    voice.dataset.testid = TERMINAL_VOICE_OVERLAY_TEST_ID;
    const voiceButton = document.createElement('button');
    voice.append(voiceButton);
    surface.append(xterm, keybar, voice);
    document.body.append(surface);

    expect(terminalPointerPathIsEligible([child, xterm, surface], xterm)).toBe(true);
    expect(terminalPointerPathIsEligible([keyButton, keybar, surface], xterm)).toBe(false);
    expect(terminalPointerPathIsEligible([voiceButton, voice, surface], xterm)).toBe(false);
    expect(terminalPointerPathIsEligible([surface], xterm)).toBe(false);
  });

  it('pointercancel/end reset the state so the next pointerdown starts immediately', () => {
    let state = transitionTerminalPointer(createTerminalPointerState(), {
      type: 'start',
      point: point(1, 10, 100),
    }).state;
    state = transitionTerminalPointer(state, {
      type: 'move',
      point: point(1, 10, 80),
    }, 10).state;
    expect(state.phase).toBe('scrolling');

    const canceled = transitionTerminalPointer(state, { type: 'end', pointerId: 1 });
    expect(canceled.state).toEqual(createTerminalPointerState());
    const restarted = transitionTerminalPointer(canceled.state, {
      type: 'start',
      point: point(2, 10, 100),
    });
    const moved = transitionTerminalPointer(restarted.state, {
      type: 'move',
      point: point(2, 10, 80),
    }, 10);
    expect(moved.action).toBe('scroll');
    expect(moved.state.phase).toBe('scrolling');
  });

  it('long-scroll zero-row moves retain remainder and convert on the next move', () => {
    let state = transitionTerminalPointer(createTerminalPointerState(), {
      type: 'start',
      point: point(1, 10, 100),
    }).state;
    const first = transitionTerminalPointer(state, {
      type: 'move',
      point: point(1, 10, 92),
    }, 16);
    expect(first.action).toBe('scroll');
    expect(first.deltaYRows).toBe(0);
    expect(first.state.remainderPx).toBe(8);

    state = first.state;
    const second = transitionTerminalPointer(state, {
      type: 'move',
      point: point(1, 10, 84),
    }, 16);
    expect(second.deltaYRows).toBe(1);
    expect(second.state.phase).toBe('scrolling');
    expect(second.state.remainderPx).toBe(0);
  });

  it('pins capture and passive options required by the pointer path', () => {
    expect(TERMINAL_POINTER_ACTIVE_LISTENER_OPTIONS).toEqual({ capture: true, passive: false });
    expect(TERMINAL_POINTER_END_LISTENER_OPTIONS).toEqual({ capture: true });
  });
});
