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

  it('实时读取 applicationCursorKeysMode，粘滞 Ctrl 只发送一次并复位', async () => {
    const socket = await connectedSocket();
    const ctrl = screen.getByTestId('terminal-key-ctrl');
    fireEvent.click(ctrl);
    expect(ctrl.getAttribute('aria-pressed')).toBe('true');

    const up = screen.getByTestId('terminal-key-ArrowUp');
    fireEvent.pointerDown(up, { pointerId: 2 });
    expect(binaryFrames(socket)).toContainEqual(new Uint8Array([0x1b, 0x5b, 0x31, 0x3b, 0x35, 0x41]));
    expect(ctrl.getAttribute('aria-pressed')).toBe('false');

    // xterm 的实时模式切换后，下一次点击走 SS3，而不是缓存的 CSI。
    socket.emitBytes(Uint8Array.from('\x1b[?1h', (character) => character.charCodeAt(0)));
    await new Promise((resolve) => setTimeout(resolve, 50));
    fireEvent.pointerDown(up, { pointerId: 3 });
    expect(binaryFrames(socket)).toContainEqual(new Uint8Array([0x1b, 0x4f, 0x41]));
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

  it('mobile=false 时不渲染功能键条', async () => {
    await connectedSocket(false);
    expect(screen.queryByTestId('terminal-key-bar')).toBeNull();
  });
});
