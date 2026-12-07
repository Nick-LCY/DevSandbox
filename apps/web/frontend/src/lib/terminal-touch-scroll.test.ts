// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';

import {
  createTerminalTouchState,
  createTerminalWheelEventInit,
  DEFAULT_TERMINAL_LINE_HEIGHT_PX,
  pixelsToTerminalRows,
  terminalTouchPathIsEligible,
  TERMINAL_KEY_BAR_TEST_ID,
  TERMINAL_TOUCH_ACTIVE_LISTENER_OPTIONS,
  TERMINAL_TOUCH_END_LISTENER_OPTIONS,
  TERMINAL_VOICE_OVERLAY_TEST_ID,
  transitionTerminalTouch,
  type TerminalTouchPoint,
} from './terminal-touch-scroll';

const point = (identifier: number, clientX: number, clientY: number): TerminalTouchPoint => ({
  identifier,
  clientX,
  clientY,
});

describe('terminal-touch-scroll', () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it('keeps short moves pass-through and confirms exactly at the 8px vertical threshold', () => {
    let state = createTerminalTouchState();
    state = transitionTerminalTouch(state, {
      type: 'start',
      touches: [point(1, 100, 100)],
    }).state;

    const short = transitionTerminalTouch(state, {
      type: 'move',
      touches: [point(1, 100, 93)],
    });
    expect(short.action).toBe('pass');
    expect(short.state.phase).toBe('pending');

    const confirmed = transitionTerminalTouch(short.state, {
      type: 'move',
      touches: [point(1, 100, 92)],
    }, 16);
    expect(confirmed.action).toBe('scroll');
    expect(confirmed.state.phase).toBe('scrolling');
    expect(confirmed.deltaYRows).toBe(0);
  });

  it('passes horizontal gestures, including the |dy| === |dx| boundary', () => {
    let state = transitionTerminalTouch(createTerminalTouchState(), {
      type: 'start',
      touches: [point(1, 50, 50)],
    }).state;

    const horizontal = transitionTerminalTouch(state, {
      type: 'move',
      touches: [point(1, 59, 58)],
    });
    expect(horizontal.action).toBe('pass');
    expect(horizontal.state.phase).toBe('ignored');

    state = transitionTerminalTouch(createTerminalTouchState(), {
      type: 'start',
      touches: [point(1, 50, 50)],
    }).state;
    const equal = transitionTerminalTouch(state, {
      type: 'move',
      touches: [point(1, 58, 58)],
    });
    expect(equal.action).toBe('pass');
    expect(equal.state.phase).toBe('ignored');
  });

  it('uses positive rows for upward movement and negative rows for downward movement', () => {
    let state = transitionTerminalTouch(createTerminalTouchState(), {
      type: 'start',
      touches: [point(1, 0, 100)],
    }).state;
    const up = transitionTerminalTouch(state, {
      type: 'move',
      touches: [point(1, 0, 84)],
    }, 16);
    expect(up.deltaYRows).toBe(1);

    state = transitionTerminalTouch(createTerminalTouchState(), {
      type: 'start',
      touches: [point(2, 0, 100)],
    }).state;
    const down = transitionTerminalTouch(state, {
      type: 'move',
      touches: [point(2, 0, 116)],
    }, 16);
    expect(down.deltaYRows).toBe(-1);
  });

  it('accumulates fractional pixels across adjacent moves', () => {
    expect(pixelsToTerminalRows(7, 0, 10)).toEqual({ deltaYRows: 0, remainderPx: 7 });
    expect(pixelsToTerminalRows(4, 7, 10)).toEqual({ deltaYRows: 1, remainderPx: 1 });
    expect(pixelsToTerminalRows(-4, -7, 10)).toEqual({ deltaYRows: -1, remainderPx: -1 });
    expect(DEFAULT_TERMINAL_LINE_HEIGHT_PX).toBeGreaterThan(0);
  });

  it('cancels a gesture when a second finger appears and resets on end', () => {
    let state = transitionTerminalTouch(createTerminalTouchState(), {
      type: 'start',
      touches: [point(1, 10, 100)],
    }).state;
    const multiTouch = transitionTerminalTouch(state, {
      type: 'move',
      touches: [point(1, 10, 90), point(2, 20, 90)],
    });
    expect(multiTouch.action).toBe('pass');
    expect(multiTouch.state.phase).toBe('ignored');

    const ended = transitionTerminalTouch(multiTouch.state, { type: 'end' });
    expect(ended.action).toBe('reset');
    expect(ended.state).toEqual(createTerminalTouchState());
  });

  it('builds the complete line-mode wheel init with touch coordinates', () => {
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

    expect(terminalTouchPathIsEligible([child, xterm, surface], xterm)).toBe(true);
    expect(terminalTouchPathIsEligible([keyButton, keybar, surface], xterm)).toBe(false);
    expect(terminalTouchPathIsEligible([voiceButton, voice, surface], xterm)).toBe(false);
    expect(terminalTouchPathIsEligible([surface], xterm)).toBe(false);
  });

  it('pins capture and passive options required by the browser touch path', () => {
    expect(TERMINAL_TOUCH_ACTIVE_LISTENER_OPTIONS).toEqual({ capture: true, passive: false });
    expect(TERMINAL_TOUCH_END_LISTENER_OPTIONS).toEqual({ capture: true });
  });
});
