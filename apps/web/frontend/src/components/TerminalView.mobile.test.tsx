// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TerminalView } from './TerminalView';
import { ToastProvider } from './Toast';

vi.mock('../api/client', () => ({
  fetchAuthTicket: async () => 'ticket-mobile',
}));

class MobileFakeWebSocket {
  static readonly OPEN = 1;
  static readonly CLOSED = 3;
  static instances: MobileFakeWebSocket[] = [];
  readonly sent: string[] = [];
  readyState = MobileFakeWebSocket.OPEN;
  binaryType = 'arraybuffer';
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;

  constructor(readonly url: string) {
    MobileFakeWebSocket.instances.push(this);
  }

  send(data: unknown): void {
    this.sent.push(String(data));
  }

  close(): void {
    this.readyState = MobileFakeWebSocket.CLOSED;
  }

  emitOpen(): void {
    this.onopen?.(new Event('open'));
  }

  emitText(text: string): void {
    this.onmessage?.({ data: text } as MessageEvent);
  }

  emitBytes(bytes: Uint8Array): void {
    this.onmessage?.({ data: bytes.buffer } as MessageEvent);
  }
}

const HELLO_FRAME = JSON.stringify({
  type: 'hello',
  session_id: 'sess-mobile',
  sandbox: 'demo',
  cols: 80,
  rows: 24,
});

function binaryFrames(socket: MobileFakeWebSocket): Uint8Array[] {
  return socket.sent
    .filter((frame) => /^\d+(?:,\d+)*$/.test(frame))
    .map((frame) => Uint8Array.from(frame.split(',').map(Number)));
}

function touch(identifier: number, clientX: number, clientY: number): {
  identifier: number;
  clientX: number;
  clientY: number;
} {
  return { identifier, clientX, clientY };
}

function setVisualViewportHeight(height: number): void {
  const viewport = window.visualViewport;
  if (!viewport) {
    throw new Error('缺少 visualViewport');
  }
  Object.defineProperty(viewport, 'height', { configurable: true, value: height });
  if (typeof viewport.dispatchEvent === 'function') {
    viewport.dispatchEvent(new Event('resize'));
  }
  window.dispatchEvent(new Event('resize'));
}

function dispatchTouch(
  target: EventTarget,
  type: 'touchstart' | 'touchmove' | 'touchend' | 'touchcancel',
  touches: Array<{ identifier: number; clientX: number; clientY: number }>,
  beforeDispatch?: (event: Event) => void,
): Event {
  const pointerType = {
    touchstart: 'pointerdown',
    touchmove: 'pointermove',
    touchend: 'pointerup',
    touchcancel: 'pointercancel',
  }[type] as 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel';
  const source = touches[0] ?? { identifier: 1, clientX: 0, clientY: 0 };
  const event = new Event(pointerType, { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'pointerId', { configurable: true, value: source.identifier });
  Object.defineProperty(event, 'pointerType', { configurable: true, value: 'touch' });
  Object.defineProperty(event, 'clientX', { configurable: true, value: source.clientX });
  Object.defineProperty(event, 'clientY', { configurable: true, value: source.clientY });
  Object.defineProperty(event, 'isPrimary', { configurable: true, value: true });
  Object.defineProperty(event, 'button', {
    configurable: true,
    value: type === 'touchmove' ? -1 : 0,
  });
  Object.defineProperty(event, 'buttons', {
    configurable: true,
    value: type === 'touchend' || type === 'touchcancel' ? 0 : 1,
  });
  Object.defineProperty(event, 'pressure', {
    configurable: true,
    value: type === 'touchend' || type === 'touchcancel' ? 0 : 0.5,
  });
  // The production listener is installed on surface, while eligibility still
  // requires the originating terminal element to appear in the event path.
  const terminal = target instanceof Element ? target.querySelector('.xterm') : null;
  Object.defineProperty(event, 'composedPath', {
    configurable: true,
    value: () => (terminal ? [terminal, target] : [target]),
  });
  beforeDispatch?.(event);
  target.dispatchEvent(event);
  return event;
}

describe('TerminalView：手机虚拟键与软键盘输入', () => {
  beforeEach(() => {
    MobileFakeWebSocket.instances = [];
    vi.stubGlobal('ResizeObserver', class {
      observe(): void {}
      disconnect(): void {}
    });
    vi.stubGlobal('WebSocket', MobileFakeWebSocket);
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(pointer: coarse)',
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(() => false),
    }));
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 });
    Object.defineProperty(window, 'visualViewport', {
      configurable: true,
      value: {
        height: 480,
        offsetTop: 0,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  async function connectedSocket(
    mobile = true,
    shiftEnterEscape = false,
  ): Promise<MobileFakeWebSocket> {
    render(
      <ToastProvider>
        <TerminalView
          sessionId="sess-mobile"
          mobile={mobile}
          terminalPreferences={{ shiftEnterEscape, rightClickClipboard: false }}
          onStateChange={() => {}}
        />
      </ToastProvider>,
    );
    await waitFor(() => expect(MobileFakeWebSocket.instances).toHaveLength(1));
    const socket = MobileFakeWebSocket.instances[0];
    socket.emitOpen();
    socket.emitText(HELLO_FRAME);
    return socket;
  }

  it('当前可见手机实例渲染一个键条，虚拟方向键不构造 KeyboardEvent', async () => {
    const socket = await connectedSocket();
    expect(screen.getAllByTestId('terminal-key-bar')).toHaveLength(1);

    const up = screen.getByTestId('terminal-key-ArrowUp');
    expect(fireEvent.pointerDown(up, { pointerId: 1 })).toBe(false);
    expect(binaryFrames(socket)).toContainEqual(new Uint8Array([0x1b, 0x5b, 0x41]));
    expect(screen.queryByTestId('terminal-keyboard-event-created')).toBeNull();
  });

  it('虚拟退格发送 DEL、回车发送 CR，二者长按都不重复', async () => {
    const socket = await connectedSocket();
    vi.useFakeTimers();
    const backspace = screen.getByTestId('terminal-key-Backspace');
    const enter = screen.getByTestId('terminal-key-Enter');

    fireEvent.pointerDown(backspace, { pointerId: 20 });
    vi.advanceTimersByTime(500);
    fireEvent.pointerUp(backspace, { pointerId: 20 });
    fireEvent.pointerDown(enter, { pointerId: 21 });
    vi.advanceTimersByTime(500);
    fireEvent.pointerUp(enter, { pointerId: 21 });

    const frames = binaryFrames(socket);
    expect(frames.filter((frame) => frame.length === 1 && frame[0] === 0x7f)).toHaveLength(1);
    expect(frames.filter((frame) => frame.length === 1 && frame[0] === 0x0d)).toHaveLength(1);
  });

  it('键盘开关调用终端聚焦/失焦，visualViewport 与系统收起手势双向同步', async () => {
    setVisualViewportHeight(800);
    await connectedSocket();
    const toggle = screen.getByTestId('page-terminal-keyboard-toggle');
    await waitFor(() => expect(toggle.getAttribute('aria-pressed')).toBe('false'));

    fireEvent.click(toggle);
    setVisualViewportHeight(480);
    await waitFor(() => expect(toggle.getAttribute('aria-pressed')).toBe('true'));

    // 开关自身收起键盘；状态由 visualViewport 的变化确认，而非本地乐观值。
    fireEvent.click(toggle);
    setVisualViewportHeight(800);
    await waitFor(() => expect(toggle.getAttribute('aria-pressed')).toBe('false'));

    // 系统手势收起同样复位按钮状态。
    fireEvent.click(toggle);
    setVisualViewportHeight(480);
    await waitFor(() => expect(toggle.getAttribute('aria-pressed')).toBe('true'));
    setVisualViewportHeight(800);
    await waitFor(() => expect(toggle.getAttribute('aria-pressed')).toBe('false'));
  });


  it('实时读取 applicationCursorKeysMode，粘滞 Ctrl 只发送一次并复位', async () => {
    const socket = await connectedSocket();
    const ctrl = screen.getByTestId('terminal-key-ctrl');
    fireEvent.click(ctrl);
    expect(ctrl.getAttribute('aria-pressed')).toBe('true');

    const up = screen.getByTestId('terminal-key-ArrowUp');
    fireEvent.pointerDown(up, { pointerId: 2 });
    expect(binaryFrames(socket)).toContainEqual(new Uint8Array([0x1b, 0x5b, 0x31, 0x3b, 0x35, 0x41]));
    expect(ctrl.getAttribute('aria-pressed')).toBe('true');
    fireEvent.pointerUp(up, { pointerId: 2 });
    expect(ctrl.getAttribute('aria-pressed')).toBe('false');

    // xterm 的实时模式切换后，下一次点击走 SS3，而不是缓存的 CSI。
    socket.emitBytes(Uint8Array.from('\x1b[?1h', (character) => character.charCodeAt(0)));
    await new Promise((resolve) => setTimeout(resolve, 50));
    fireEvent.pointerDown(up, { pointerId: 3 });
    expect(binaryFrames(socket)).toContainEqual(new Uint8Array([0x1b, 0x4f, 0x41]));
    fireEvent.pointerUp(up, { pointerId: 3 });
  });

  it('连接重建时复位粘滞修饰键，下一次输入不带旧 Ctrl', async () => {
    const view = render(
      <ToastProvider>
        <TerminalView
          sessionId="sess-mobile"
          mobile
          terminalPreferences={{ shiftEnterEscape: false, rightClickClipboard: false }}
          onStateChange={() => {}}
        />
      </ToastProvider>,
    );
    await waitFor(() => expect(MobileFakeWebSocket.instances).toHaveLength(1));
    const first = MobileFakeWebSocket.instances[0];
    first.emitOpen();
    first.emitText(HELLO_FRAME);
    fireEvent.click(screen.getByTestId('terminal-key-ctrl'));
    expect(screen.getByTestId('terminal-key-ctrl').getAttribute('aria-pressed')).toBe('true');

    view.rerender(
      <ToastProvider>
        <TerminalView
          sessionId="sess-mobile"
          retryToken={1}
          mobile
          terminalPreferences={{ shiftEnterEscape: false, rightClickClipboard: false }}
          onStateChange={() => {}}
        />
      </ToastProvider>,
    );
    await waitFor(() => expect(MobileFakeWebSocket.instances).toHaveLength(2));
    expect(screen.getByTestId('terminal-key-ctrl').getAttribute('aria-pressed')).toBe('false');

    const second = MobileFakeWebSocket.instances[1];
    second.emitOpen();
    second.emitText(HELLO_FRAME);
    const up = screen.getByTestId('terminal-key-ArrowUp');
    fireEvent.pointerDown(up, { pointerId: 4 });
    fireEvent.pointerUp(up, { pointerId: 4 });
    expect(binaryFrames(second)).toContainEqual(new Uint8Array([0x1b, 0x5b, 0x41]));
    expect(binaryFrames(second)).not.toContainEqual(
      new Uint8Array([0x1b, 0x5b, 0x31, 0x3b, 0x35, 0x41]),
    );
  });

  it('term.onData 在粘滞态只发一次并自动复位，之后字符恢复原样', async () => {
    const socket = await connectedSocket();
    fireEvent.click(screen.getByTestId('terminal-key-ctrl'));

    const textarea = document.querySelector('.xterm-helper-textarea') as HTMLElement;
    expect(textarea).toBeTruthy();
    fireEvent.input(textarea, { data: 'c', inputType: 'insertText' });
    fireEvent.input(textarea, { data: 'a', inputType: 'insertText' });

    const frames = binaryFrames(socket);
    expect(frames).toContainEqual(new Uint8Array([0x03]));
    expect(frames).toContainEqual(new Uint8Array([0x61]));
    expect(frames.filter((frame) => frame.length === 1 && frame[0] === 0x03)).toHaveLength(1);
    expect(screen.getByTestId('terminal-key-ctrl').getAttribute('aria-pressed')).toBe('false');
  });

  it('Shift+Enter 的真实键盘路径仍发送 kitty CSI-u', async () => {
    const socket = await connectedSocket(false, true);
    // The mobile test's controlled onData spy is not involved in the physical key path.
    const textarea = document.querySelector('.xterm-helper-textarea') as HTMLElement;
    expect(textarea).toBeTruthy();
    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: true });
    expect(binaryFrames(socket)).toContainEqual(
      new Uint8Array([0x1b, 0x5b, 0x31, 0x33, 0x3b, 0x32, 0x75]),
    );
  });

  it('手机端 pointerdown 点击终端表面不聚焦，也不改变已打开的键盘状态', async () => {
    await connectedSocket();
    const surface = screen.getByTestId('page-sandbox-detail-terminal-surface');
    const outside = document.createElement('button');
    document.body.appendChild(outside);
    outside.focus();
    expect(document.activeElement).toBe(outside);

    const event = dispatchTouch(surface, 'touchstart', [touch(3, 100, 100)]);
    expect(event.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(outside);
    expect(screen.getByTestId('page-terminal-keyboard-toggle').getAttribute('aria-pressed')).toBe('true');
    outside.remove();
  });

  it('手机终端 surface 禁止浏览器接管触摸与 overscroll', async () => {
    await connectedSocket();
    const surface = screen.getByTestId('page-sandbox-detail-terminal-surface');
    expect(surface.className).toContain('max-desktop:touch-none');
    expect(surface.className).toContain('max-desktop:overscroll-none');
  });

  it('手机纵向手势在确认后阻断 xterm 并派发逐行 wheel，卸载后清理监听', async () => {
    await connectedSocket();
    const surface = screen.getByTestId('page-sandbox-detail-terminal-surface');
    const xterm = surface.querySelector('.xterm');
    expect(xterm).toBeTruthy();
    if (!xterm) {
      return;
    }
    const wheelEvents: WheelEvent[] = [];
    xterm.addEventListener('wheel', (event) => wheelEvents.push(event as WheelEvent));
    const originalDispatchEvent = xterm.dispatchEvent.bind(xterm);
    const dispatchSpy = vi.spyOn(xterm, 'dispatchEvent').mockImplementation((event) =>
      originalDispatchEvent(event),
    );

    dispatchTouch(surface, 'touchstart', [touch(1, 100, 100)]);
    const shortMove = dispatchTouch(surface, 'touchmove', [touch(1, 100, 95)]);
    expect(shortMove.defaultPrevented).toBe(false);

    let thresholdStop: ReturnType<typeof vi.spyOn> | undefined;
    const thresholdMove = dispatchTouch(
      surface,
      'touchmove',
      [touch(1, 100, 91)],
      (event) => {
        thresholdStop = vi.spyOn(event, 'stopPropagation');
      },
    );
    expect(thresholdMove.defaultPrevented).toBe(true);
    expect(thresholdStop).toHaveBeenCalledTimes(1);

    const scrollingMove = dispatchTouch(surface, 'touchmove', [touch(1, 101, 76)]);
    expect(scrollingMove.defaultPrevented).toBe(true);
    expect(dispatchSpy.mock.calls.map(([event]) => event.type)).toContain('wheel');
    expect(wheelEvents).toHaveLength(1);
    expect(wheelEvents[0]).toMatchObject({
      deltaMode: WheelEvent.DOM_DELTA_LINE,
      deltaX: 0,
      deltaY: 1,
      clientX: 101,
      clientY: 76,
      bubbles: true,
      cancelable: true,
    });

    dispatchTouch(surface, 'touchcancel', []);
    const restartedMove = dispatchTouch(surface, 'touchstart', [touch(2, 100, 100)]);
    expect(restartedMove.defaultPrevented).toBe(true);
    const restartedScroll = dispatchTouch(surface, 'touchmove', [touch(2, 100, 84)]);
    expect(restartedScroll.defaultPrevented).toBe(true);
    expect(wheelEvents).toHaveLength(2);
  });

  it('持续长滑 200 次 touchmove 仍持续派发 wheel 并保持 scrolling', async () => {
    await connectedSocket();
    const surface = screen.getByTestId('page-sandbox-detail-terminal-surface');
    const xterm = surface.querySelector('.xterm');
    expect(xterm).toBeTruthy();
    if (!xterm) {
      return;
    }
    const wheelEvents: WheelEvent[] = [];
    xterm.addEventListener('wheel', (event) => wheelEvents.push(event as WheelEvent));

    dispatchTouch(surface, 'touchstart', [touch(1, 100, 100)]);
    dispatchTouch(surface, 'touchmove', [touch(1, 100, 76)]);
    let lastMove: Event | null = null;
    for (let index = 0; index < 200; index += 1) {
      lastMove = dispatchTouch(surface, 'touchmove', [touch(1, 100, 60 - index * 16)]);
    }

    expect(lastMove?.defaultPrevented).toBe(true);
    expect(wheelEvents).toHaveLength(201);
  });

  it('0 行的触摸移动仍阻断默认行为，并把像素余量带到下一次 wheel', async () => {
    await connectedSocket();
    const surface = screen.getByTestId('page-sandbox-detail-terminal-surface');
    const xterm = surface.querySelector('.xterm');
    expect(xterm).toBeTruthy();
    if (!xterm) {
      return;
    }
    const wheelEvents: WheelEvent[] = [];
    xterm.addEventListener('wheel', (event) => wheelEvents.push(event as WheelEvent));

    dispatchTouch(surface, 'touchstart', [touch(1, 100, 100)]);
    const first = dispatchTouch(surface, 'touchmove', [touch(1, 100, 91)]);
    expect(first.defaultPrevented).toBe(true);
    expect(wheelEvents).toHaveLength(0);
    const second = dispatchTouch(surface, 'touchmove', [touch(1, 100, 84)]);
    expect(second.defaultPrevented).toBe(true);
    expect(wheelEvents).toHaveLength(1);
    expect(wheelEvents[0].deltaY).toBe(1);
  });

  it('mobile=false 时不渲染功能键条', async () => {
    await connectedSocket(false);
    expect(screen.queryByTestId('terminal-key-bar')).toBeNull();
  });
});
