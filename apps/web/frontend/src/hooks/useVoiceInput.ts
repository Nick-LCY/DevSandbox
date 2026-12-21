import { useCallback, useEffect, useRef, useState } from 'react';

import { transcribeVoice, VoiceApiError, VoiceUnavailableError, VOICE_ERROR_MESSAGES } from '../api/voice';
import {
  MICROPHONE_ERROR_MESSAGE,
  MICROPHONE_UNAVAILABLE_MESSAGE,
  isRecordingLongEnough,
  startAudioCapture,
  type AudioCaptureResult,
  type AudioCaptureSession,
} from '../lib/audio-capture';
import {
  normalizeVoiceAccountId,
  normalizeVoiceCredential,
  type VoiceLanguage,
} from '../lib/voice-preferences';

export type VoiceInputStatus = 'idle' | 'recording' | 'transcribing' | 'error';

export interface VoiceRecordingContext {
  sessionId: string | null;
  sandboxName: string | null;
}

export interface VoiceResultMeta {
  durationMs: number;
  language: VoiceLanguage;
  sessionId: string | null;
  sandboxName: string | null;
}

export interface UseVoiceInputOptions {
  accountId: string;
  token: string;
  language?: VoiceLanguage;
  /** The settings switch. A disabled voice input never requests a microphone. */
  enabled?: boolean;
  /** Current route identity. Changes during recording discard the capture. */
  sessionId?: string | null;
  sandboxName?: string | null;
  onResult?: (text: string, meta: VoiceResultMeta) => void;
  onError?: (message: string) => void;
  /** Called when the current capture/transcription operation fully ends. */
  onFinish?: () => void;
  capture?: () => Promise<AudioCaptureSession>;
  transcribe?: typeof transcribeVoice;
}

export interface VoiceStartOptions {
  /** Monotonic time of the user's pointerdown, used for duration semantics. */
  startedAt?: number;
}

export const SILENCE_RMS_DBFS = -45;
export const SILENCE_PEAK_DBFS = -38;

function isSilentRecording(result: Pick<AudioCaptureResult, 'rmsDbfs' | 'peakDbfs'>): boolean {
  return result.rmsDbfs < SILENCE_RMS_DBFS && result.peakDbfs < SILENCE_PEAK_DBFS;
}

function contextEquals(left: VoiceRecordingContext, right: VoiceRecordingContext): boolean {
  return left.sessionId === right.sessionId && left.sandboxName === right.sandboxName;
}

function isMicrophoneFailure(error: unknown): boolean {
  const name =
    error !== null && typeof error === 'object' && 'name' in error
      ? (error as { name?: unknown }).name
      : undefined;
  return (
    name === 'NotAllowedError' ||
    name === 'PermissionDeniedError' ||
    name === 'NotFoundError' ||
    name === 'DevicesNotFoundError' ||
    name === 'SecurityError'
  );
}

function describeVoiceFailure(error: unknown): string {
  // 能力缺失（非安全上下文，浏览器不提供 getUserMedia）：与权限被拒分开说。
  if (
    error !== null &&
    typeof error === 'object' &&
    'name' in error &&
    (error as { name?: unknown }).name === 'NotSupportedError'
  ) {
    return MICROPHONE_UNAVAILABLE_MESSAGE;
  }
  if (isMicrophoneFailure(error)) {
    return MICROPHONE_ERROR_MESSAGE;
  }
  // 能力停用（自托管且手动切到了别的后端 / 明文 HTTP 无麦克风能力）：
  // 界面直接说清停用原因，不归类成上游转写失败。
  if (error instanceof VoiceUnavailableError) {
    return error.message;
  }
  if (error instanceof VoiceApiError) {
    return error.message;
  }
  return VOICE_ERROR_MESSAGES.UNCLASSIFIED;
}

/**
 * Coordinates one press-and-release voice capture. It deliberately has no UI;
 * the floating button in the next task can wire pointer down/up to start/stop.
 */
export function useVoiceInput({
  accountId,
  token,
  language = 'zh',
  enabled = false,
  sessionId = null,
  sandboxName = null,
  onResult,
  onError,
  onFinish,
  capture = startAudioCapture,
  transcribe = transcribeVoice,
}: UseVoiceInputOptions): {
  start: (options?: VoiceStartOptions) => Promise<void>;
  stop: (endedAt?: number) => Promise<void>;
  discardRecording: () => Promise<void>;
  status: VoiceInputStatus;
} {
  const [status, setStatus] = useState<VoiceInputStatus>('idle');
  const statusRef = useRef<VoiceInputStatus>('idle');
  const captureRef = useRef<AudioCaptureSession | null>(null);
  const operationRef = useRef(0);
  const recordingStartedAtRef = useRef<number | null>(null);
  const contextRef = useRef<VoiceRecordingContext>({ sessionId, sandboxName });
  const recordingContextRef = useRef<VoiceRecordingContext | null>(null);
  const onResultRef = useRef(onResult);
  const onErrorRef = useRef(onError);
  const onFinishRef = useRef(onFinish);
  onResultRef.current = onResult;
  onErrorRef.current = onError;
  onFinishRef.current = onFinish;
  contextRef.current = { sessionId, sandboxName };
  const normalizedAccountId = normalizeVoiceAccountId(accountId);
  const normalizedToken = normalizeVoiceCredential(token);

  const setVoiceStatus = useCallback((next: VoiceInputStatus) => {
    statusRef.current = next;
    setStatus(next);
  }, []);

  const reportError = useCallback(
    (error: unknown) => {
      const message = describeVoiceFailure(error);
      setVoiceStatus('error');
      onErrorRef.current?.(message);
    },
    [setVoiceStatus],
  );

  const start = useCallback(async (options: VoiceStartOptions = {}) => {
    if (!enabled || (statusRef.current !== 'idle' && statusRef.current !== 'error')) {
      return;
    }
    if (statusRef.current === 'error') {
      setVoiceStatus('idle');
    }
    if (normalizedAccountId === '' || normalizedToken === '') {
      reportError(new VoiceApiError('BAD_REQUEST'));
      onFinishRef.current?.();
      return;
    }

    const operation = operationRef.current + 1;
    operationRef.current = operation;
    recordingStartedAtRef.current = options.startedAt ?? performance.now();
    const recordingContext = { ...contextRef.current };
    recordingContextRef.current = recordingContext;
    try {
      const nextCapture = await capture();
      if (
        operation !== operationRef.current ||
        !contextEquals(recordingContext, contextRef.current)
      ) {
        await nextCapture.discard();
        recordingContextRef.current = null;
        recordingStartedAtRef.current = null;
        onFinishRef.current?.();
        return;
      }
      captureRef.current = nextCapture;
      setVoiceStatus('recording');
    } catch (error) {
      recordingContextRef.current = null;
      recordingStartedAtRef.current = null;
      if (operation === operationRef.current) {
        reportError(error);
      }
      onFinishRef.current?.();
    }
  }, [capture, enabled, normalizedAccountId, normalizedToken, reportError, setVoiceStatus]);

  const stop = useCallback(async (endedAt?: number) => {
    if (statusRef.current !== 'recording' || !captureRef.current) {
      return;
    }
    const operation = operationRef.current;
    const activeCapture = captureRef.current;
    captureRef.current = null;
    setVoiceStatus('transcribing');
    try {
      const result = await activeCapture.stop();
      if (operation !== operationRef.current) {
        return;
      }
      const pointerDurationMs = recordingStartedAtRef.current === null
        ? 0
        : Math.max(0, (endedAt ?? performance.now()) - recordingStartedAtRef.current);
      const durationMs = Math.max(result.durationMs, pointerDurationMs);
      recordingStartedAtRef.current = null;
      if (!isRecordingLongEnough(durationMs)) {
        recordingContextRef.current = null;
        setVoiceStatus('idle');
        onFinishRef.current?.();
        return;
      }
      if (isSilentRecording(result)) {
        recordingContextRef.current = null;
        setVoiceStatus('idle');
        onFinishRef.current?.();
        return;
      }
      const audioBase64 = result.audioBase64;
      const text = await transcribe({
        accountId: normalizedAccountId,
        token: normalizedToken,
        audioBase64,
        ...(language !== 'auto' ? { language } : {}),
      });
      if (operation !== operationRef.current) {
        return;
      }
      const meta: VoiceResultMeta = {
        durationMs,
        language,
        sessionId: recordingContextRef.current?.sessionId ?? null,
        sandboxName: recordingContextRef.current?.sandboxName ?? null,
      };
      recordingContextRef.current = null;
      setVoiceStatus('idle');
      if (text.trim() !== '') {
        onResultRef.current?.(text, meta);
      }
      onFinishRef.current?.();
    } catch (error) {
      recordingContextRef.current = null;
      recordingStartedAtRef.current = null;
      if (operation === operationRef.current) {
        reportError(error);
      }
      onFinishRef.current?.();
    }
  }, [language, normalizedAccountId, normalizedToken, reportError, setVoiceStatus, transcribe]);

  const discardRecording = useCallback(async () => {
    operationRef.current += 1;
    const activeCapture = captureRef.current;
    captureRef.current = null;
    recordingContextRef.current = null;
    recordingStartedAtRef.current = null;
    if (activeCapture) {
      await activeCapture.discard();
    }
    onFinishRef.current?.();
    if (statusRef.current === 'recording') {
      setVoiceStatus('idle');
    }
  }, [setVoiceStatus]);

  useEffect(() => {
    const recordingContext = recordingContextRef.current;
    if (
      recordingContext &&
      statusRef.current === 'recording' &&
      !contextEquals(recordingContext, contextRef.current)
    ) {
      void discardRecording();
    }
  }, [discardRecording, sandboxName, sessionId]);

  useEffect(
    () => () => {
      operationRef.current += 1;
      const activeCapture = captureRef.current;
      captureRef.current = null;
      if (activeCapture) {
        void activeCapture.discard();
      }
      onFinishRef.current?.();
    },
    [],
  );

  return { start, stop, discardRecording, status };
}

export { describeVoiceFailure };
