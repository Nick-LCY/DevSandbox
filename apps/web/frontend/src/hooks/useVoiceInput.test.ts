// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { useVoiceInput } from './useVoiceInput';

function captureResult(
  durationMs: number,
  audioBase64 = 'd2F2',
  loudness: { rmsDbfs: number; peakDbfs: number } = { rmsDbfs: -25, peakDbfs: -20 },
): {
  wav: Blob;
  audioBase64: string;
  durationMs: number;
  sampleCount: number;
  rmsDbfs: number;
  peakDbfs: number;
} {
  return { wav: new Blob(), audioBase64, durationMs, sampleCount: 1, ...loudness };
}

describe('useVoiceInput', () => {
  it('drops recordings shorter than 0.4 seconds without transcribing', async () => {
    const stop = vi.fn().mockResolvedValue(captureResult(399));
    const transcribe = vi.fn();
    const onResult = vi.fn();
    const { result } = renderHook(() =>
      useVoiceInput({
        accountId: 'account',
        token: 'token',
        enabled: true,
        capture: vi.fn().mockResolvedValue({ stop, discard: vi.fn() }),
        transcribe,
        onResult,
      }),
    );

    await act(async () => result.current.start());
    await act(async () => result.current.stop());

    expect(stop).toHaveBeenCalledTimes(1);
    expect(transcribe).not.toHaveBeenCalled();
    expect(onResult).not.toHaveBeenCalled();
    expect(result.current.status).toBe('idle');
  });

  it.each([
    ['全零 PCM', -Infinity, -Infinity, false],
    ['约 -70 dBFS 极低噪声', -70, -70, false],
    ['约 -25 dBFS 正常语音', -25, -25, true],
    ['RMS -50 dBFS 但峰值 -20 dBFS 的瞬态', -50, -20, true],
  ])('%s 在请求边界按双条件过滤', async (_label, rmsDbfs, peakDbfs, shouldUpload) => {
    const transcribe = vi.fn().mockResolvedValue('transcribed');
    const { result } = renderHook(() =>
      useVoiceInput({
        accountId: 'account',
        token: 'token',
        enabled: true,
        capture: vi.fn().mockResolvedValue({
          stop: vi.fn().mockResolvedValue(captureResult(400, 'pcm-wav', { rmsDbfs, peakDbfs })),
          discard: vi.fn(),
        }),
        transcribe,
      }),
    );

    await act(async () => result.current.start());
    await act(async () => result.current.stop());

    expect(transcribe).toHaveBeenCalledTimes(shouldUpload ? 1 : 0);
    expect(result.current.status).toBe('idle');
  });

  it('does not start a second capture while recording or transcribing', async () => {
    let resolveTranscribe: (text: string) => void = () => undefined;
    const transcribe = vi.fn(
      () => new Promise<string>((resolve) => {
        resolveTranscribe = resolve;
      }),
    );
    const capture = vi.fn().mockResolvedValue({
      stop: vi.fn().mockResolvedValue(captureResult(400)),
      discard: vi.fn(),
    });
    const { result } = renderHook(() =>
      useVoiceInput({
        accountId: 'account',
        token: 'token',
        enabled: true,
        capture,
        transcribe,
      }),
    );

    await act(async () => result.current.start());
    await act(async () => result.current.start());
    expect(capture).toHaveBeenCalledTimes(1);

    await act(async () => {
      void result.current.stop();
    });
    expect(result.current.status).toBe('transcribing');
    await act(async () => result.current.start());
    expect(capture).toHaveBeenCalledTimes(1);

    await act(async () => resolveTranscribe('done'));
    expect(result.current.status).toBe('idle');
  });

  it('keeps the press-time session binding when the session changes during transcription', async () => {
    let resolveTranscribe: (text: string) => void = () => undefined;
    const onResult = vi.fn();
    const transcribe = vi.fn(
      () => new Promise<string>((resolve) => {
        resolveTranscribe = resolve;
      }),
    );
    const { result, rerender } = renderHook(
      ({ sessionId }) =>
        useVoiceInput({
          accountId: 'account',
          token: 'token',
          enabled: true,
          sessionId,
          sandboxName: 'sandbox-a',
          capture: vi.fn().mockResolvedValue({
            stop: vi.fn().mockResolvedValue(captureResult(400)),
            discard: vi.fn(),
          }),
          transcribe,
          onResult,
        }),
      { initialProps: { sessionId: 'session-a' } },
    );

    await act(async () => result.current.start());
    await act(async () => {
      void result.current.stop();
    });
    expect(result.current.status).toBe('transcribing');
    rerender({ sessionId: 'session-b' });
    await act(async () => resolveTranscribe('bound result'));

    expect(onResult).toHaveBeenCalledWith(
      'bound result',
      expect.objectContaining({ sessionId: 'session-a', sandboxName: 'sandbox-a' }),
    );
    expect(result.current.status).toBe('idle');
  });


  it('omits language for automatic detection and ignores blank results', async () => {
    const transcribe = vi.fn().mockResolvedValue('   ');
    const onResult = vi.fn();
    const { result } = renderHook(() =>
      useVoiceInput({
        accountId: 'account',
        token: 'token',
        enabled: true,
        language: 'auto',
        capture: vi.fn().mockResolvedValue({
          stop: vi.fn().mockResolvedValue(captureResult(400)),
          discard: vi.fn(),
        }),
        transcribe,
        onResult,
      }),
    );

    await act(async () => result.current.start());
    await act(async () => result.current.stop());

    expect(transcribe).toHaveBeenCalledWith({
      accountId: 'account',
      token: 'token',
      audioBase64: 'd2F2',
    });
    expect(onResult).not.toHaveBeenCalled();
    expect(result.current.status).toBe('idle');
  });

  it('discards an active recording when the session changes', async () => {
    const discard = vi.fn().mockResolvedValue(undefined);
    const capture = vi.fn().mockResolvedValue({
      stop: vi.fn(),
      discard,
    });
    const transcribe = vi.fn();
    const { result, rerender } = renderHook(
      ({ sessionId, sandboxName }) =>
        useVoiceInput({
          accountId: 'account',
          token: 'token',
          enabled: true,
          sessionId,
          sandboxName,
          capture,
          transcribe,
        }),
      { initialProps: { sessionId: 'session-a', sandboxName: 'sandbox-a' } },
    );

    await act(async () => result.current.start());
    expect(result.current.status).toBe('recording');
    rerender({ sessionId: 'session-b', sandboxName: 'sandbox-a' });
    await act(async () => {});

    expect(discard).toHaveBeenCalledTimes(1);
    expect(transcribe).not.toHaveBeenCalled();
    expect(result.current.status).toBe('idle');
  });
});
