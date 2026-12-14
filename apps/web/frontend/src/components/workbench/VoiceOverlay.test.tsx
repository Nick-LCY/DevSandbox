// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  VOICE_DRAG_THRESHOLD_PX,
  VoiceOverlay,
  clampVoiceOverlayPosition,
} from './VoiceOverlay';

const voiceMock = vi.hoisted(() => ({
  status: 'idle' as 'idle' | 'recording' | 'transcribing' | 'error',
  start: vi.fn().mockResolvedValue(undefined),
  stop: vi.fn().mockResolvedValue(undefined),
  discardRecording: vi.fn().mockResolvedValue(undefined),
  options: null as {
    onResult?: (text: string, meta: { sessionId: string | null; sandboxName: string | null }) => void;
    onError?: (message: string) => void;
    onFinish?: () => void;
  } | null,
}));

vi.mock('../../hooks/useVoiceInput', () => ({
  useVoiceInput: (options: typeof voiceMock.options) => {
    voiceMock.options = options;
    return {
      status: voiceMock.status,
      start: voiceMock.start,
      stop: voiceMock.stop,
      discardRecording: voiceMock.discardRecording,
    };
  },
}));

const preferences = {
  accountId: 'account',
  token: 'token',
  language: 'zh' as const,
  enabled: true,
  lastTestPassed: true,
};

function renderOverlay(
  overrides: Partial<typeof preferences> = {},
  mobile = false,
  workspaceVisible = true,
) {
  const paste = vi.fn();
  const pin = vi.fn();
  const unpin = vi.fn();
  const alive = { value: true };
  const stackRef = {
    current: {
      getPasteHandle: vi.fn(() => ({ paste, isAlive: () => alive.value })),
      pin,
      unpin,
    },
  };
  const onPreferencesChange = vi.fn();
  const view = render(
    <VoiceOverlay
      preferences={{ ...preferences, ...overrides }}
      mobile={mobile}
      workspaceVisible={workspaceVisible}
      sessionId="session-a"
      sandboxName="sandbox-a"
      terminalStackRef={stackRef}
      onPreferencesChange={onPreferencesChange}
    />,
  );
  return { ...view, paste, pin, unpin, stackRef, alive, onPreferencesChange };
}

function installKeyboardViewport(height = 480, coarsePointer = true, maxTouchPoints = 0) {
  const listeners = new Map<string, Set<() => void>>();
  const viewport = {
    height,
    offsetTop: 0,
    addEventListener(type: string, listener: () => void) {
      const current = listeners.get(type) ?? new Set<() => void>();
      current.add(listener);
      listeners.set(type, current);
    },
    removeEventListener(type: string, listener: () => void) {
      listeners.get(type)?.delete(listener);
    },
    emit(type: string) {
      listeners.get(type)?.forEach((listener) => listener());
    },
  };
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 });
  Object.defineProperty(window, 'visualViewport', { configurable: true, value: viewport });
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: coarsePointer && query === '(pointer: coarse)',
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(() => false),
  }));
  Object.defineProperty(navigator, 'maxTouchPoints', { configurable: true, value: maxTouchPoints });
  return viewport;
}

function dispatchPointer(
  target: HTMLElement,
  type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel',
  init: { pointerId: number; clientX: number; clientY: number },
): void {
  const event = new Event(type, { bubbles: true });
  Object.defineProperties(event, {
    pointerId: { value: init.pointerId },
    clientX: { value: init.clientX },
    clientY: { value: init.clientY },
  });
  target.dispatchEvent(event);
}

describe('VoiceOverlay', () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  beforeEach(() => {
    vi.useFakeTimers();
    voiceMock.status = 'idle';
    voiceMock.start.mockClear();
    voiceMock.stop.mockClear();
    voiceMock.discardRecording.mockClear();
    voiceMock.options = null;
  });

  it('文件视图只隐藏浮层渲染层，useVoiceInput 仍保持挂载', () => {
    const view = renderOverlay();
    view.rerender(
      <VoiceOverlay
        preferences={preferences}
        mobile
        workspaceVisible={false}
        sessionId="session-a"
        sandboxName="sandbox-a"
        terminalStackRef={view.stackRef}
        onPreferencesChange={view.onPreferencesChange}
      />,
    );
    const overlay = screen.getByTestId('page-terminal-voice-overlay');
    expect(overlay.className).toContain('hidden');
    expect(voiceMock.options).not.toBeNull();
  });

  it('开关关闭或测试未通过时不渲染', () => {
    const disabled = renderOverlay({ enabled: false });
    expect(screen.queryByTestId('page-terminal-voice-overlay')).toBeNull();
    disabled.unmount();

    renderOverlay({ lastTestPassed: false });
    expect(screen.queryByTestId('page-terminal-voice-overlay')).toBeNull();
  });

  it('手机键盘弹起时隐藏浮层，收起后恢复而不卸载语音状态', () => {
    const viewport = installKeyboardViewport(480);
    renderOverlay({}, true);
    expect(screen.queryByTestId('page-terminal-voice-overlay')).toBeNull();
    render(<><input aria-label="搜索" /><textarea aria-label="终端" className="xterm-helper-textarea" /></>);
    act(() => screen.getByRole('textbox', { name: '搜索' }).focus());
    expect(screen.queryByTestId('page-terminal-voice-overlay')).toBeNull();
    const input = screen.getByRole('textbox', { name: '终端' });
    act(() => input.focus());
    expect(screen.queryByTestId('page-terminal-voice-overlay')).toBeNull();
    act(() => input.blur());
    expect(screen.queryByTestId('page-terminal-voice-overlay')).toBeNull();
    expect(voiceMock.options).not.toBeNull();

    act(() => {
      viewport.height = 800;
      viewport.emit('resize');
    });
    expect(screen.getByTestId('page-terminal-voice-overlay')).toBeTruthy();
    expect(voiceMock.options).not.toBeNull();
  });

  it('pointer: fine 但存在触点时与功能键条使用同一触屏判定', () => {
    const viewport = installKeyboardViewport(480, false, 5);
    renderOverlay({}, true);
    expect(screen.queryByTestId('page-terminal-voice-overlay')).toBeNull();

    act(() => {
      viewport.height = 800;
      viewport.emit('resize');
    });
    expect(screen.getByTestId('page-terminal-voice-overlay')).toBeTruthy();
  });

  it('桌面即使视口高度缩减也永不因键盘态隐藏', () => {
    const viewport = installKeyboardViewport(480);
    renderOverlay({}, false);
    expect(screen.getByTestId('page-terminal-voice-overlay')).toBeTruthy();

    act(() => {
      viewport.height = 800;
      viewport.emit('resize');
    });
    expect(screen.getByTestId('page-terminal-voice-overlay')).toBeTruthy();
  });

  it('pointerdown 立即触发录音 start', () => {
    const { paste, pin, unpin } = renderOverlay();
    const button = screen.getByTestId('page-terminal-voice-button');

    fireEvent.pointerDown(button, { pointerId: 1, clientX: 10, clientY: 10 });
    expect(pin).toHaveBeenCalledWith('session-a');
    expect(voiceMock.start).toHaveBeenCalledTimes(1);
    expect(voiceMock.start).toHaveBeenCalledWith(expect.objectContaining({ startedAt: expect.any(Number) }));

    fireEvent.pointerUp(button, { pointerId: 1, clientX: 10, clientY: 10 });
    expect(voiceMock.stop).toHaveBeenCalledTimes(1);

    voiceMock.options?.onResult?.('echo text', {
      sessionId: 'session-a',
      sandboxName: 'sandbox-a',
    });
    expect(paste).toHaveBeenCalledWith('echo text');
    expect(paste).not.toHaveBeenCalledWith(expect.stringContaining('\n'));
    expect(unpin).toHaveBeenCalledWith('session-a');
  });

  it('按下后位移超过 8px 会拖动但继续录音，松手后停止并插入结果', () => {
    const { paste, unpin, onPreferencesChange } = renderOverlay();
    const button = screen.getByTestId('page-terminal-voice-button');
    dispatchPointer(button, 'pointerdown', { pointerId: 2, clientX: 10, clientY: 10 });
    expect(voiceMock.start).toHaveBeenCalledTimes(1);

    dispatchPointer(button, 'pointermove', {
      pointerId: 2,
      clientX: 10 + VOICE_DRAG_THRESHOLD_PX + 1,
      clientY: 10,
    });
    expect(voiceMock.discardRecording).not.toHaveBeenCalled();
    expect(voiceMock.stop).not.toHaveBeenCalled();

    dispatchPointer(button, 'pointerup', { pointerId: 2, clientX: 20, clientY: 10 });
    expect(voiceMock.stop).toHaveBeenCalledTimes(1);
    expect(onPreferencesChange).toHaveBeenCalledWith({
      overlayPosition: { x: VOICE_DRAG_THRESHOLD_PX + 1, y: 0 },
    });

    voiceMock.options?.onResult?.('after drag', {
      sessionId: 'session-a',
      sandboxName: 'sandbox-a',
    });
    expect(paste).toHaveBeenCalledWith('after drag');
    expect(unpin).toHaveBeenCalledWith('session-a');
  });

  it('pointercancel 在没有 pointerup 时仍结束录音', () => {
    renderOverlay();
    const button = screen.getByTestId('page-terminal-voice-button');

    fireEvent.pointerDown(button, { pointerId: 3, clientX: 10, clientY: 10 });
    fireEvent.pointerCancel(button, { pointerId: 3, clientX: 10, clientY: 10 });

    expect(voiceMock.stop).toHaveBeenCalledTimes(1);
    expect(voiceMock.discardRecording).not.toHaveBeenCalled();
  });

  it('位移小于 8px 不改变持久化位置', () => {
    const { onPreferencesChange } = renderOverlay();
    const button = screen.getByTestId('page-terminal-voice-button');

    dispatchPointer(button, 'pointerdown', { pointerId: 4, clientX: 10, clientY: 10 });
    dispatchPointer(button, 'pointermove', {
      pointerId: 4,
      clientX: 10 + VOICE_DRAG_THRESHOLD_PX - 1,
      clientY: 10,
    });
    dispatchPointer(button, 'pointerup', {
      pointerId: 4,
      clientX: 10 + VOICE_DRAG_THRESHOLD_PX - 1,
      clientY: 10,
    });

    expect(onPreferencesChange).not.toHaveBeenCalled();
  });

  it('组件卸载清理会 discard 未结束的录音（与拖动取消无关）', () => {
    const view = renderOverlay();
    const button = screen.getByTestId('page-terminal-voice-button');

    fireEvent.pointerDown(button, { pointerId: 5, clientX: 10, clientY: 10 });
    view.unmount();

    expect(voiceMock.discardRecording).toHaveBeenCalledTimes(1);
  });

  it('目标实例失效时静默丢弃结果但仍解除 pin', () => {
    const { paste, unpin, alive } = renderOverlay();
    const button = screen.getByTestId('page-terminal-voice-button');
    fireEvent.pointerDown(button, { pointerId: 3, clientX: 10, clientY: 10 });
    alive.value = false;

    voiceMock.options?.onResult?.('discarded', {
      sessionId: 'session-a',
      sandboxName: 'sandbox-a',
    });

    expect(paste).not.toHaveBeenCalled();
    expect(unpin).toHaveBeenCalledWith('session-a');
  });

  it('录音态保持成功绿并显示水波类名，转写态不显示水波', () => {
    voiceMock.status = 'recording';
    renderOverlay();
    const recordingButton = screen.getByTestId('page-terminal-voice-button');
    expect(recordingButton.className).toContain('bg-success');
    expect(recordingButton.className).toContain('voice-recording-ripple');
    expect(recordingButton.className).not.toContain('bg-status-failed');

    cleanup();
    voiceMock.status = 'transcribing';
    renderOverlay();
    const transcribingButton = screen.getByTestId('page-terminal-voice-button');
    expect(transcribingButton.className).toContain('bg-success');
    expect(transcribingButton.className).not.toContain('voice-recording-ripple');
    expect(transcribingButton.getAttribute('aria-disabled')).toBe('true');
  });

  it('转写期间不触发录音，但仍可拖拽并持久化位置', () => {
    voiceMock.status = 'transcribing';
    const { onPreferencesChange } = renderOverlay();
    const button = screen.getByTestId('page-terminal-voice-button');
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(button.hasAttribute('disabled')).toBe(false);

    dispatchPointer(button, 'pointerdown', { pointerId: 4, clientX: 10, clientY: 10 });
    dispatchPointer(button, 'pointermove', { pointerId: 4, clientX: 40, clientY: 50 });
    dispatchPointer(button, 'pointerup', { pointerId: 4, clientX: 40, clientY: 50 });

    expect(voiceMock.start).not.toHaveBeenCalled();
    expect(onPreferencesChange).toHaveBeenCalledWith({
      overlayPosition: { x: 30, y: 40 },
    });
  });

  it('拖拽圆形按钮时视口钳位并持久化位置', () => {
    const { onPreferencesChange } = renderOverlay();
    const overlay = screen.getByTestId('page-terminal-voice-overlay');
    const button = screen.getByTestId('page-terminal-voice-button');
    vi.spyOn(overlay, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 300,
      height: 200,
      right: 300,
      bottom: 200,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    vi.stubGlobal('innerWidth', 300);
    vi.stubGlobal('innerHeight', 200);

    dispatchPointer(button, 'pointerdown', { pointerId: 5, clientX: 10, clientY: 10 });
    dispatchPointer(button, 'pointermove', { pointerId: 5, clientX: 1000, clientY: 1000 });
    dispatchPointer(button, 'pointerup', { pointerId: 5, clientX: 1000, clientY: 1000 });

    expect(onPreferencesChange).toHaveBeenCalledWith({
      overlayPosition: { x: 244, y: 144 },
    });
    expect(
      clampVoiceOverlayPosition(
        { x: 1000, y: 1000 },
        { left: 0, top: 0, width: 300, height: 200 },
        { offsetWidth: 56, offsetHeight: 56 },
        { width: 300, height: 200 },
      ),
    ).toEqual({ x: 244, y: 144 });
  });

  it('错误气泡显示固定文案并在约 5 秒后消失', async () => {
    voiceMock.status = 'error';
    renderOverlay();
    act(() => {
      voiceMock.options?.onError?.('Token 无效，请检查你的 Cloudflare 账户中的 API Token。');
    });
    expect(screen.getByTestId('page-terminal-voice-error').textContent).toBe(
      'Token 无效，请检查你的 Cloudflare 账户中的 API Token。',
    );

    await act(async () => {
      vi.advanceTimersByTime(5_000);
    });
    expect(screen.queryByTestId('page-terminal-voice-error')).toBeNull();
  });

  it('容器穿透且只有圆形按钮接收指针事件', () => {
    renderOverlay();
    const overlay = screen.getByTestId('page-terminal-voice-overlay');
    const button = screen.getByTestId('page-terminal-voice-button');
    expect(overlay.className).toContain('pointer-events-none');
    expect(button.className).toContain('pointer-events-auto');
    expect(screen.queryByTestId('page-terminal-voice-handle')).toBeNull();
  });
});
