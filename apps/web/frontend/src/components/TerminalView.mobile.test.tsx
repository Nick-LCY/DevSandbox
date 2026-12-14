// @vitest-environment jsdom

import { StrictMode } from 'react';
import { Terminal } from '@xterm/xterm';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { reconnectDelayMs } from '../lib/terminal-connection';
import { TerminalView } from './TerminalView';
import { ToastProvider } from './Toast';

vi.mock('../api/client', () => ({
  fetchAuthTicket: async () => 'ticket-mobile',
}));

class MobileFakeWebSocket {
  static readonly OPEN = 1;
  static readonly CLOSED = 3;
  static instances: MobileFakeWebSocket[] = [];
  readonly sent: (string | Uint8Array)[] = [];
  readyState = MobileFakeWebSocket.OPEN;
  binaryType = 'arraybuffer';
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;

  constructor(readonly url: string) {
    MobileFakeWebSocket.instances.push(this);
  }

  send(data: string | Uint8Array): void {
    this.sent.push(typeof data === 'string' ? data : Uint8Array.from(data));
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
  return socket.sent.filter((frame) => typeof frame !== 'string');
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
      value: Object.assign(new EventTarget(), { height: 480, offsetTop: 0 }),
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

    const up = screen.getByRole('button', { name: '上方向键' });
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

  it('点别处失焦立即收起，即使视口还未恢复也只需一次点击重新打开', async () => {
    setVisualViewportHeight(800);
    await connectedSocket();
    const toggle = screen.getByTestId('page-terminal-keyboard-toggle');
    const input = document.querySelector<HTMLTextAreaElement>('.xterm-helper-textarea')!;
    const blur = vi.spyOn(input, 'blur');
    expect(input.inputMode).toBe('none');
    fireEvent.click(toggle);
    expect(blur).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(input);
    expect(input.hasAttribute('inputmode')).toBe(false);
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    act(() => setVisualViewportHeight(480));
    expect(toggle.getAttribute('aria-pressed')).toBe('true');

    act(() => screen.getByTestId('terminal-key-Enter').focus());
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(input.inputMode).toBe('none');
    fireEvent.click(toggle);
    expect(document.activeElement).toBe(input);
    expect(toggle.getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(toggle);
    expect(input.inputMode).toBe('none');
    expect(document.activeElement).not.toBe(input);
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
  });

  it('系统收键盘后仍持焦，再次打开先失焦再于下一帧聚焦', async () => {
    await connectedSocket();
    const toggle = screen.getByTestId('page-terminal-keyboard-toggle');
    const input = document.querySelector<HTMLTextAreaElement>('.xterm-helper-textarea')!;
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    vi.useFakeTimers();
    act(() => setVisualViewportHeight(800));
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    // 遮挡回到 70px（滞回区）即打断计时，下一次关闭必须重新等满 250ms。
    act(() => vi.advanceTimersByTime(150));
    act(() => setVisualViewportHeight(730));
    act(() => setVisualViewportHeight(800));
    act(() => vi.advanceTimersByTime(249));
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    act(() => vi.advanceTimersByTime(1));
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(input.hasAttribute('inputmode')).toBe(false);
    expect(document.activeElement).toBe(input);
    const focus = vi.spyOn(input, 'focus');
    fireEvent.click(toggle);
    expect(document.activeElement).not.toBe(input);
    expect(focus).not.toHaveBeenCalled();
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    act(() => vi.advanceTimersToNextFrame());
    expect(document.activeElement).toBe(input);
    expect(focus).toHaveBeenCalledTimes(1);
    expect(input.hasAttribute('inputmode')).toBe(false);
    act(() => setVisualViewportHeight(480));
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
  });

  it('视口已恢复但 resize 尚未到达，开关读取实时高度并重新聚焦', async () => {
    await connectedSocket();
    const input = document.querySelector<HTMLTextAreaElement>('.xterm-helper-textarea')!;
    const toggle = screen.getByTestId('page-terminal-keyboard-toggle');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    Object.defineProperty(window.visualViewport, 'height', { configurable: true, value: 800 });
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(document.activeElement).not.toBe(input);
    await waitFor(() => expect(document.activeElement).toBe(input));
    expect(input.hasAttribute('inputmode')).toBe(false);
  });

  it('重新打开时过期的视口恢复事件不会禁用输入或让按钮闪回关闭', async () => {
    await connectedSocket();
    vi.useFakeTimers();
    const input = document.querySelector<HTMLTextAreaElement>('.xterm-helper-textarea')!;
    const toggle = screen.getByTestId('page-terminal-keyboard-toggle');
    fireEvent.click(toggle);
    act(() => input.blur());
    expect(toggle.getAttribute('aria-pressed')).toBe('false');

    // 焦点回到终端时仍读到旧键盘的 480，随后才收到旧的收起和新的弹出事件。
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    act(() => setVisualViewportHeight(800));
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(input.inputMode).not.toBe('none');
    for (let frame = 0; frame < 3; frame += 1) {
      act(() => vi.advanceTimersToNextFrame());
      expect(toggle.getAttribute('aria-pressed')).toBe('true');
    }
    act(() => setVisualViewportHeight(480));
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    act(() => vi.advanceTimersByTime(600));
    expect(document.activeElement).toBe(input);
    expect(input.inputMode).not.toBe('none');
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
  });

  it('下一帧前外部输入框拿到焦点，终端放弃聚焦并恢复禁用输入法', async () => {
    setVisualViewportHeight(800);
    await connectedSocket();
    vi.useFakeTimers();
    render(<input aria-label="搜索" />);
    const outside = screen.getByRole('textbox', { name: '搜索' });
    const input = document.querySelector<HTMLTextAreaElement>('.xterm-helper-textarea')!;
    const toggle = screen.getByTestId('page-terminal-keyboard-toggle');
    act(() => input.focus());
    fireEvent.click(toggle);
    expect(document.activeElement).toBe(document.body);
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    act(() => outside.focus());
    act(() => vi.advanceTimersToNextFrame());
    expect(document.activeElement).toBe(outside);
    expect(input.inputMode).toBe('none');
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
  });

  it('等待系统弹出键盘时可显式关闭', async () => {
    setVisualViewportHeight(800);
    await connectedSocket();
    const input = document.querySelector<HTMLTextAreaElement>('.xterm-helper-textarea')!;
    const toggle = screen.getByTestId('page-terminal-keyboard-toggle');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(input.inputMode).toBe('none');
    expect(document.activeElement).not.toBe(input);
  });

  it.each([true, false])('打开等待 600ms 后允许重试，保留输入权限，visualViewport 存在 %s', async (hasViewport) => {
    if (hasViewport) setVisualViewportHeight(800);
    else vi.stubGlobal('visualViewport', undefined);
    await connectedSocket();
    vi.useFakeTimers();
    const input = document.querySelector<HTMLTextAreaElement>('.xterm-helper-textarea')!;
    const toggle = screen.getByTestId('page-terminal-keyboard-toggle');
    fireEvent.click(toggle);
    act(() => vi.advanceTimersByTime(599));
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    act(() => vi.advanceTimersByTime(1));
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(input.hasAttribute('inputmode')).toBe(false);
    expect(document.activeElement).toBe(input);

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(document.activeElement).not.toBe(input);
    act(() => vi.advanceTimersToNextFrame());
    expect(document.activeElement).toBe(input);
    expect(input.hasAttribute('inputmode')).toBe(false);
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
  });

  function disconnect(socket: MobileFakeWebSocket) {
    socket.close();
    socket.onclose?.(new CloseEvent('close', { code: 1006 }));
  }

  async function openRetry(attempt = 1) {
    await act(async () => { await vi.advanceTimersByTimeAsync(reconnectDelayMs(attempt)); });
    expect(MobileFakeWebSocket.instances).toHaveLength(attempt + 1);
    const socket = MobileFakeWebSocket.instances[attempt];
    socket.emitOpen();
    return socket;
  }

  it('断线后没有操作时复位键盘，DEC 1004 失焦上报排在 attach 和 resize 之后', async () => {
    const open = vi.spyOn(Terminal.prototype, 'open');
    const first = await connectedSocket();
    const term = open.mock.contexts[0] as Terminal;
    await new Promise<void>((resolve) => term.write('\x1b[?1004h', resolve));
    vi.useFakeTimers();
    const input = term.textarea!;
    const toggle = screen.getByTestId('page-terminal-keyboard-toggle');
    fireEvent.click(toggle);
    // 启用 DEC 1004 时立即报告初始失焦，随后是用户打开键盘的聚焦上报。
    expect(binaryFrames(first)).toEqual([
      new Uint8Array([0x1b, 0x5b, 0x4f]),
      new Uint8Array([0x1b, 0x5b, 0x49]),
    ]);
    disconnect(first);
    const second = await openRetry();
    expect(input.hasAttribute('inputmode')).toBe(false);
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    act(() => second.emitText(HELLO_FRAME));
    expect(document.querySelector('.xterm-helper-textarea')).toBe(input);
    expect(input.inputMode).toBe('none');
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(document.activeElement).not.toBe(input);
    expect(second.sent).toEqual([
      expect.stringContaining('"type":"attach"'),
      expect.stringContaining('"type":"resize"'),
      new Uint8Array([0x1b, 0x5b, 0x4f]),
    ]);
  });

  it('重连 OPEN 后用户关闭键盘，hello 前的 DEC 1004 失焦、按键和粘贴均丢弃且不重放', async () => {
    const open = vi.spyOn(Terminal.prototype, 'open');
    const first = await connectedSocket();
    const term = open.mock.contexts[0] as Terminal;
    await new Promise<void>((resolve) => term.write('\x1b[?1004h', resolve));
    const toggle = screen.getByTestId('page-terminal-keyboard-toggle');
    fireEvent.click(toggle);
    expect(document.activeElement).toBe(term.textarea);
    vi.useFakeTimers();
    disconnect(first);
    const second = await openRetry();
    const emitted: string[] = [];
    term.onData((data) => emitted.push(data));
    fireEvent.click(toggle);
    term.input('a');
    term.paste('paste');
    expect(emitted).toEqual(['\x1b[O', 'a', 'paste']);
    expect(second.sent).toEqual([]);

    act(() => second.emitText(HELLO_FRAME));
    fireEvent.click(toggle);
    expect(second.sent).toEqual([
      expect.stringContaining('"type":"attach"'),
      expect.stringContaining('"type":"resize"'),
      new Uint8Array([0x1b, 0x5b, 0x49]),
    ]);
  });

  it('握手时取消断线前尚未执行的聚焦帧', async () => {
    setVisualViewportHeight(800);
    const first = await connectedSocket();
    vi.useFakeTimers();
    const input = document.querySelector<HTMLTextAreaElement>('.xterm-helper-textarea')!;
    act(() => input.focus());
    const cancel = vi.spyOn(window, 'cancelAnimationFrame');
    // 模拟后台标签页暂停 rAF，重连定时器仍在推进。
    vi.spyOn(window, 'requestAnimationFrame').mockReturnValueOnce(-1);
    fireEvent.click(screen.getByTestId('page-terminal-keyboard-toggle'));
    disconnect(first);
    const second = await openRetry();
    act(() => second.emitText(HELLO_FRAME));
    expect(cancel).toHaveBeenCalledWith(-1);
    expect(input.inputMode).toBe('none');
    expect(document.activeElement).not.toBe(input);
  });

  it.each([false, true])('断线期间用户打开键盘，握手保留焦点和输入权限，中途再次断线 %s', async (retryAgain) => {
    setVisualViewportHeight(800);
    const first = await connectedSocket();
    vi.useFakeTimers();
    const input = document.querySelector<HTMLTextAreaElement>('.xterm-helper-textarea')!;
    const toggle = screen.getByTestId('page-terminal-keyboard-toggle');
    disconnect(first);
    fireEvent.click(toggle);
    act(() => setVisualViewportHeight(480));
    expect(document.activeElement).toBe(input);
    const blur = vi.spyOn(input, 'blur');
    let socket = await openRetry();
    if (retryAgain) {
      disconnect(socket);
      socket = await openRetry(2);
    }
    // 模拟握手前输入模式被覆盖，握手只纠正权限，不能靠跳过全部处理通过测试。
    input.inputMode = 'none';
    act(() => socket.emitText(HELLO_FRAME));
    expect(blur).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(input);
    expect(input.hasAttribute('inputmode')).toBe(false);
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
  });

  it('断线期间请求重新聚焦，握手不会取消用户刚安排的帧', async () => {
    setVisualViewportHeight(800);
    const first = await connectedSocket();
    vi.useFakeTimers();
    const input = document.querySelector<HTMLTextAreaElement>('.xterm-helper-textarea')!;
    disconnect(first);
    const second = await openRetry();
    act(() => input.focus());
    fireEvent.click(screen.getByTestId('page-terminal-keyboard-toggle'));
    expect(document.activeElement).toBe(document.body);
    act(() => second.emitText(HELLO_FRAME));
    act(() => vi.advanceTimersToNextFrame());
    expect(document.activeElement).toBe(input);
    expect(input.hasAttribute('inputmode')).toBe(false);
  });

  it('onData 原样透传 SGR、焦点、粘贴、应答和非单字符输入，粘滞 Ctrl 留给下一次 a', async () => {
    const open = vi.spyOn(Terminal.prototype, 'open');
    const socket = await connectedSocket();
    const term = open.mock.contexts[0] as Terminal;
    const ctrl = screen.getByTestId('terminal-key-ctrl');
    fireEvent.click(ctrl);
    const expected: Uint8Array[] = [];
    for (const data of [
      '\x1b[<0;12;8M', '\x1b[<0;12;8m', '\x1b[O', '\x1b[I', '\x1b[200~', '\x1b[201~',
      '\x1b[?1;2c', '\x1b', '\r', '\x7f', '\x9b', 'ab',
    ]) {
      act(() => term.input(data));
      expected.push(Uint8Array.from(new TextEncoder().encode(data)));
      expect(binaryFrames(socket)).toEqual(expected);
      expect(ctrl.getAttribute('aria-pressed')).toBe('true');
    }
    act(() => term.input('a'));
    expect(binaryFrames(socket)).toEqual([...expected, new Uint8Array([0x01])]);
    expect(ctrl.getAttribute('aria-pressed')).toBe('false');
  });

  it('实时读取 applicationCursorKeysMode，粘滞 Ctrl 只发送一次并复位', async () => {
    const socket = await connectedSocket();
    const ctrl = screen.getByTestId('terminal-key-ctrl');
    fireEvent.click(ctrl);
    expect(ctrl.getAttribute('aria-pressed')).toBe('true');

    const up = screen.getByRole('button', { name: '上方向键' });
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

  it('StrictMode 首帧前重跑 effect 时，初始聚焦请求仍只执行一次', async () => {
    const focus = vi.spyOn(Terminal.prototype, 'focus');
    render(
      <StrictMode>
        <ToastProvider>
          <TerminalView sessionId="sess-mobile" mobile focusRequestId={1} onStateChange={() => {}} />
        </ToastProvider>
      </StrictMode>,
    );
    await waitFor(() => expect(focus).toHaveBeenCalledTimes(1));
    expect(document.activeElement).toBe(document.querySelector('.xterm-helper-textarea'));
  });

  it('首帧前隐藏再显示，未变的 focusRequestId 最终只聚焦一次', async () => {
    vi.useFakeTimers();
    const focus = vi.spyOn(Terminal.prototype, 'focus');
    const terminal = (active: boolean) => (
      <ToastProvider>
        <TerminalView sessionId="sess-mobile" mobile active={active} focusRequestId={1} onStateChange={() => {}} />
      </ToastProvider>
    );
    const view = render(terminal(true));
    view.rerender(terminal(false));
    view.rerender(terminal(true));
    expect(focus).not.toHaveBeenCalled();
    await act(async () => { vi.advanceTimersToNextFrame(); });
    expect(focus).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(document.querySelector('.xterm-helper-textarea'));
  });

  it('retryToken 重建时取消旧实例的滚动恢复和焦点回填帧', async () => {
    const terminal = (active: boolean, retryToken: number, focusRequestId = 1) => (
      <ToastProvider>
        <TerminalView
          sessionId="sess-mobile"
          mobile
          active={active}
          retryToken={retryToken}
          focusRequestId={focusRequestId}
          onStateChange={() => {}}
        />
      </ToastProvider>
    );
    const view = render(terminal(true, 0, 0));
    await waitFor(() => expect(MobileFakeWebSocket.instances).toHaveLength(1));
    vi.useFakeTimers();
    view.rerender(terminal(false, 0));
    const focus = vi.spyOn(Terminal.prototype, 'focus');
    const scroll = vi.spyOn(Terminal.prototype, 'scrollToBottom');
    const request = vi.spyOn(window, 'requestAnimationFrame');
    const cancel = vi.spyOn(window, 'cancelAnimationFrame');
    view.rerender(terminal(true, 0));
    const frames = request.mock.results.map((result) => result.value);
    expect(frames).toHaveLength(2);
    view.rerender(terminal(true, 1));
    for (const frame of frames) expect(cancel).toHaveBeenCalledWith(frame);
    await act(async () => { vi.advanceTimersToNextFrame(); });
    expect(MobileFakeWebSocket.instances).toHaveLength(2);
    expect(focus).not.toHaveBeenCalled();
    expect(scroll).not.toHaveBeenCalled();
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
    const oldInput = document.querySelector('.xterm-helper-textarea')!;
    fireEvent.input(oldInput, { data: 'a', inputType: 'insertText' });
    expect(binaryFrames(first)).toEqual([new Uint8Array([0x61])]);
    fireEvent.click(screen.getByTestId('page-terminal-keyboard-toggle'));
    expect(document.activeElement).toBe(oldInput);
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

    const newInput = document.querySelector('.xterm-helper-textarea')!;
    expect(newInput).not.toBe(oldInput);
    expect(newInput.getAttribute('inputmode')).toBe('none');
    expect(screen.getByTestId('page-terminal-keyboard-toggle').getAttribute('aria-pressed')).toBe('false');
    const second = MobileFakeWebSocket.instances[1];
    second.emitOpen();
    second.emitText(HELLO_FRAME);
    const up = screen.getByRole('button', { name: '上方向键' });
    fireEvent.pointerDown(up, { pointerId: 4 });
    fireEvent.pointerUp(up, { pointerId: 4 });
    fireEvent.input(newInput, { data: 'b', inputType: 'insertText' });
    expect(binaryFrames(second)).toEqual([
      new Uint8Array([0x1b, 0x5b, 0x41]),
      new Uint8Array([0x62]),
    ]);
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

  it('手机单击保留兼容鼠标事件，xterm 可聚焦且输入法保持禁用', async () => {
    setVisualViewportHeight(800);
    await connectedSocket();
    const surface = screen.getByTestId('page-sandbox-detail-terminal-surface');
    const input = surface.querySelector<HTMLTextAreaElement>('.xterm-helper-textarea')!;
    const capture = vi.fn();
    const release = vi.fn();
    surface.setPointerCapture = capture;
    surface.hasPointerCapture = () => capture.mock.calls.length > 0;
    surface.releasePointerCapture = release;
    const event = dispatchTouch(surface, 'touchstart', [touch(3, 100, 100)]);
    expect(event.defaultPrevented).toBe(false);
    expect(capture).toHaveBeenCalledWith(3);
    dispatchTouch(surface, 'touchend', [touch(3, 100, 100)]);
    expect(release).toHaveBeenCalledWith(3);
    // jsdom 不会由指针事件生成兼容鼠标事件，单独验证 xterm 的真实 mousedown。
    fireEvent.mouseDown(surface.querySelector('.xterm-screen')!);
    expect(document.activeElement).toBe(input);
    expect(input.inputMode).toBe('none');
    expect(screen.getByTestId('page-terminal-keyboard-toggle').getAttribute('aria-pressed')).toBe('false');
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
    expect(restartedMove.defaultPrevented).toBe(false);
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
    expect(document.querySelector('.xterm-helper-textarea')?.hasAttribute('inputmode')).toBe(false);
    expect(screen.queryByTestId('terminal-key-bar')).toBeNull();
  });
});
