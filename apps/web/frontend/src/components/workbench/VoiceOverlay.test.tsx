// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { VoiceOverlay, clampVoiceOverlayPosition } from './VoiceOverlay';

const voiceMock = vi.hoisted(() => ({
  status: 'idle' as 'idle' | 'recording' | 'transcribing' | 'error',
  start: vi.fn().mockResolvedValue(undefined),
  stop: vi.fn().mockResolvedValue(undefined),
  options: null as {
    onResult?: (text: string, meta: { sessionId: string | null; sandboxName: string | null }) => void;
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

function renderOverlay(overrides: Partial<typeof preferences> = {}) {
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
      sessionId="session-a"
      sandboxName="sandbox-a"
      terminalStackRef={stackRef}
      onPreferencesChange={onPreferencesChange}
    />,
  );
  return { ...view, paste, pin, unpin, stackRef, alive, onPreferencesChange };
}

describe('VoiceOverlay', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  beforeEach(() => {
    voiceMock.status = 'idle';
    voiceMock.start.mockClear();
    voiceMock.stop.mockClear();
    voiceMock.options = null;
  });

  it('开关关闭或测试未通过时不渲染', () => {
    const disabled = renderOverlay({ enabled: false });
    expect(screen.queryByTestId('page-terminal-voice-overlay')).toBeNull();
    disabled.unmount();

    renderOverlay({ lastTestPassed: false });
    expect(screen.queryByTestId('page-terminal-voice-overlay')).toBeNull();
  });

  it('按下即 pin，松开停止；结果通过 term.paste 插入且不自动回车', () => {
    const { paste, pin, unpin } = renderOverlay();
    const button = screen.getByTestId('page-terminal-voice-button');

    fireEvent.pointerDown(button, { pointerId: 1 });
    expect(pin).toHaveBeenCalledWith('session-a');
    expect(voiceMock.start).toHaveBeenCalledTimes(1);

    fireEvent.pointerUp(button, { pointerId: 1 });
    expect(voiceMock.stop).toHaveBeenCalledTimes(1);

    voiceMock.options?.onResult?.('echo text', {
      sessionId: 'session-a',
      sandboxName: 'sandbox-a',
    });
    expect(paste).toHaveBeenCalledWith('echo text');
    expect(paste).not.toHaveBeenCalledWith(expect.stringContaining('\n'));
    expect(unpin).toHaveBeenCalledWith('session-a');
  });

  it('目标实例失效时静默丢弃结果但仍解除 pin', () => {
    const { paste, unpin, alive } = renderOverlay();
    const button = screen.getByTestId('page-terminal-voice-button');
    fireEvent.pointerDown(button, { pointerId: 3 });
    alive.value = false;

    voiceMock.options?.onResult?.('discarded', {
      sessionId: 'session-a',
      sandboxName: 'sandbox-a',
    });

    expect(paste).not.toHaveBeenCalled();
    expect(unpin).toHaveBeenCalledWith('session-a');
  });
  it('转写期间按钮置灰且不能重复触发', () => {
    voiceMock.status = 'transcribing';
    renderOverlay();
    const button = screen.getByTestId('page-terminal-voice-button') as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.pointerDown(button, { pointerId: 1 });
    expect(voiceMock.start).not.toHaveBeenCalled();
  });

  it('拖动把手时视口钳位并持久化位置', () => {
    const { onPreferencesChange } = renderOverlay();
    const overlay = screen.getByTestId('page-terminal-voice-overlay');
    const handle = screen.getByTestId('page-terminal-voice-handle');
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
    Object.defineProperty(screen.getByTestId('page-terminal-voice-overlay').firstElementChild, 'offsetWidth', {
      configurable: true,
      value: 100,
    });
    Object.defineProperty(screen.getByTestId('page-terminal-voice-overlay').firstElementChild, 'offsetHeight', {
      configurable: true,
      value: 50,
    });
    vi.stubGlobal('innerWidth', 300);
    vi.stubGlobal('innerHeight', 200);

    fireEvent.pointerDown(handle, { pointerId: 2, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(handle, { pointerId: 2, clientX: 1000, clientY: 1000 });
    fireEvent.pointerUp(handle, { pointerId: 2, clientX: 1000, clientY: 1000 });

    expect(
      clampVoiceOverlayPosition(
        { x: 1000, y: 1000 },
        { left: 0, top: 0, width: 300, height: 200 },
        { offsetWidth: 100, offsetHeight: 50 },
        { width: 300, height: 200 },
      ),
    ).toEqual({ x: 200, y: 150 });
    expect(onPreferencesChange).toHaveBeenCalledWith({
      overlayPosition: expect.objectContaining({
        x: expect.any(Number),
        y: expect.any(Number),
      }),
    });
  });
});
