import { Loader2, Mic } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject } from 'react';

import { useVoiceInput, type VoiceInputStatus, type VoiceResultMeta } from '../../hooks/useVoiceInput';
import { useKeyboardOpen } from '../../lib/mobile-keyboard';
import type { VoiceOverlayPosition, VoicePreferences } from '../../lib/voice-preferences';
import type { TerminalStackHandle } from '../TerminalStack';
import { TERMINAL_VOICE_OVERLAY_TEST_ID } from '../../lib/terminal-touch-scroll';

export const VOICE_BUTTON_SIZE_PX = 56;
export const VOICE_OVERLAY_EDGE_OFFSET_PX = 24;
export const VOICE_DRAG_THRESHOLD_PX = 8;
export const VOICE_RECORDING_DECISION_WINDOW_MS = 120;
export const VOICE_ERROR_BUBBLE_DURATION_MS = 5_000;

/** Coordinates are relative to the terminal region's top-left corner. */
export const DEFAULT_VOICE_OVERLAY_POSITION: VoiceOverlayPosition = { x: 0, y: 0 };

interface VoiceOverlayProps {
  preferences: VoicePreferences;
  sessionId: string | null;
  sandboxName: string | null;
  /** 手机工作台：软键盘弹起时隐藏浮层，但不卸载语音会话。 */
  mobile?: boolean;
  terminalStackRef: RefObject<TerminalStackHandle | null>;
  onPreferencesChange: (patch: Partial<VoicePreferences>) => void;
}

type GestureMode = 'pending' | 'recording' | 'dragging';

interface GestureState {
  pointerId: number;
  startX: number;
  startY: number;
  startedAt: number;
  startPosition: VoiceOverlayPosition;
  lastX: number;
  lastY: number;
  traveledDistance: number;
  mode: GestureMode;
  cancelObserved: boolean;
}

function monotonicNow(): number {
  return typeof performance === 'undefined' ? Date.now() : performance.now();
}

function samePosition(left: VoiceOverlayPosition, right: VoiceOverlayPosition): boolean {
  return left.x === right.x && left.y === right.y;
}

/** Clamp coordinates relative to the terminal region while respecting viewport edges. */
export function clampVoiceOverlayPosition(
  position: VoiceOverlayPosition,
  containerRect: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>,
  panelSize: Pick<HTMLElement, 'offsetWidth' | 'offsetHeight'>,
  viewport: { width: number; height: number } = {
    width: typeof window === 'undefined' ? 0 : window.innerWidth,
    height: typeof window === 'undefined' ? 0 : window.innerHeight,
  },
): VoiceOverlayPosition {
  const panelWidth = Number.isFinite(panelSize.offsetWidth) ? panelSize.offsetWidth : 0;
  const panelHeight = Number.isFinite(panelSize.offsetHeight) ? panelSize.offsetHeight : 0;
  const containerLeft = Number.isFinite(containerRect.left) ? containerRect.left : 0;
  const containerTop = Number.isFinite(containerRect.top) ? containerRect.top : 0;
  const containerWidth = Number.isFinite(containerRect.width) ? containerRect.width : 0;
  const containerHeight = Number.isFinite(containerRect.height) ? containerRect.height : 0;
  const viewportWidth = Number.isFinite(viewport.width) ? viewport.width : 0;
  const viewportHeight = Number.isFinite(viewport.height) ? viewport.height : 0;
  const safeX = Number.isFinite(position.x) ? position.x : 0;
  const safeY = Number.isFinite(position.y) ? position.y : 0;
  const minX = Math.max(0, -containerLeft);
  const minY = Math.max(0, -containerTop);
  const maxX = Math.max(minX, Math.min(
    containerWidth - panelWidth,
    viewportWidth - containerLeft - panelWidth,
  ));
  const maxY = Math.max(minY, Math.min(
    containerHeight - panelHeight,
    viewportHeight - containerTop - panelHeight,
  ));
  return {
    x: Math.min(maxX, Math.max(minX, safeX)),
    y: Math.min(maxY, Math.max(minY, safeY)),
  };
}

function statusLabel(status: VoiceInputStatus): string {
  if (status === 'recording') {
    return '语音输入：松开结束录音';
  }
  if (status === 'transcribing') {
    return '语音输入：正在转写';
  }
  return '语音输入：按住说话';
}

/**
 * Terminal voice input overlay.
 *
 * The root and its positioning shell are deliberately pointer-transparent. The
 * single circular button is the only pointer target, so terminal selection and
 * scrolling continue to pass through the rest of the covered region.
 */
export function VoiceOverlay({
  preferences,
  sessionId,
  sandboxName,
  mobile = false,
  terminalStackRef,
  onPreferencesChange,
}: VoiceOverlayProps) {
  const enabled = preferences.enabled && preferences.lastTestPassed;
  const keyboardOpen = useKeyboardOpen(mobile);
  const hiddenByKeyboard = mobile && keyboardOpen;
  const [position, setPosition] = useState<VoiceOverlayPosition>(
    () => preferences.overlayPosition ?? DEFAULT_VOICE_OVERLAY_POSITION,
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const positionRef = useRef(position);
  const gestureRef = useRef<GestureState | null>(null);
  const gestureTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingPositionRef = useRef(position);
  const capturedHandleRef = useRef<{
    handle: { paste: (text: string) => void; isAlive: () => boolean };
    sessionId: string;
  } | null>(null);
  const recordingOperationRef = useRef(0);
  const recordingEndedRef = useRef(false);
  const errorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  positionRef.current = position;

  useEffect(() => {
    if (!preferences.overlayPosition || gestureRef.current) {
      return;
    }
    setPosition(preferences.overlayPosition);
    positionRef.current = preferences.overlayPosition;
  }, [preferences.overlayPosition]);

  const persistPosition = useCallback(
    (next: VoiceOverlayPosition) => {
      onPreferencesChange({ overlayPosition: next });
    },
    [onPreferencesChange],
  );

  const panelSize = useCallback((): Pick<HTMLElement, 'offsetWidth' | 'offsetHeight'> => {
    const button = buttonRef.current;
    return {
      offsetWidth: button?.offsetWidth || VOICE_BUTTON_SIZE_PX,
      offsetHeight: button?.offsetHeight || VOICE_BUTTON_SIZE_PX,
    };
  }, []);

  const clampPosition = useCallback((next: VoiceOverlayPosition): VoiceOverlayPosition => {
    const container = containerRef.current;
    if (!container) {
      return next;
    }
    const rect = container.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return next;
    }
    return clampVoiceOverlayPosition(next, rect, panelSize());
  }, [panelSize]);

  const applyPosition = useCallback((next: VoiceOverlayPosition, persist = false) => {
    const clamped = clampPosition(next);
    positionRef.current = clamped;
    pendingPositionRef.current = clamped;
    setPosition((previous) => (samePosition(previous, clamped) ? previous : clamped));
    if (persist) {
      persistPosition(clamped);
    }
  }, [clampPosition, persistPosition]);

  const defaultPosition = useCallback((): VoiceOverlayPosition => {
    const container = containerRef.current;
    if (!container) {
      return DEFAULT_VOICE_OVERLAY_POSITION;
    }
    const rect = container.getBoundingClientRect();
    const size = panelSize();
    return {
      x: rect.width - size.offsetWidth - VOICE_OVERLAY_EDGE_OFFSET_PX,
      y: rect.height - size.offsetHeight - VOICE_OVERLAY_EDGE_OFFSET_PX,
    };
  }, [panelSize]);

  useEffect(() => {
    if (!enabled) {
      return undefined;
    }
    const reclamp = (): void => {
      const next = clampPosition(
        preferences.overlayPosition ? positionRef.current : defaultPosition(),
      );
      applyPosition(next, Boolean(preferences.overlayPosition));
    };
    window.addEventListener('resize', reclamp);
    const frame = window.requestAnimationFrame(reclamp);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener('resize', reclamp);
    };
  }, [applyPosition, clampPosition, defaultPosition, enabled, preferences.overlayPosition]);

  const releaseCapture = useCallback(() => {
    const captured = capturedHandleRef.current;
    if (captured) {
      terminalStackRef.current?.unpin(captured.sessionId);
      capturedHandleRef.current = null;
    }
  }, [terminalStackRef]);

  const handleResult = useCallback((text: string, _meta: VoiceResultMeta) => {
    const captured = capturedHandleRef.current;
    try {
      if (captured && captured.handle.isAlive()) {
        // The handle is the only insertion path: xterm owns bracketed paste semantics.
        captured.handle.paste(text);
      }
    } finally {
      releaseCapture();
    }
  }, [releaseCapture]);

  const handleFinish = useCallback(() => {
    releaseCapture();
  }, [releaseCapture]);

  const handleError = useCallback((message: string) => {
    setErrorMessage(message);
    if (errorTimerRef.current) {
      clearTimeout(errorTimerRef.current);
    }
    errorTimerRef.current = setTimeout(() => {
      setErrorMessage(null);
      errorTimerRef.current = null;
    }, VOICE_ERROR_BUBBLE_DURATION_MS);
  }, []);

  const voice = useVoiceInput({
    accountId: preferences.accountId,
    token: preferences.token,
    language: preferences.language,
    enabled,
    sessionId,
    sandboxName,
    onResult: handleResult,
    onError: handleError,
    onFinish: handleFinish,
  });
  const voiceRef = useRef(voice);
  voiceRef.current = voice;

  const clearGestureTimer = useCallback(() => {
    if (gestureTimerRef.current) {
      clearTimeout(gestureTimerRef.current);
      gestureTimerRef.current = null;
    }
  }, []);

  const discardRecording = useCallback(() => {
    recordingEndedRef.current = true;
    recordingOperationRef.current += 1;
    void voice.discardRecording();
    releaseCapture();
  }, [releaseCapture, voice]);

  const startRecording = useCallback((gesture: GestureState) => {
    const captured = capturedHandleRef.current;
    if (!captured || voice.status === 'transcribing') {
      return;
    }
    gesture.mode = 'recording';
    recordingEndedRef.current = false;
    const operation = recordingOperationRef.current + 1;
    recordingOperationRef.current = operation;
    void voice.start({ startedAt: gesture.startedAt }).then(() => {
      if (operation === recordingOperationRef.current && recordingEndedRef.current) {
        void voice.stop(monotonicNow());
      }
    });
  }, [voice]);

  const capturePressTarget = useCallback(() => {
    if (voice.status === 'transcribing') {
      return;
    }
    const targetSessionId = sessionId;
    const stack = terminalStackRef.current;
    const handle = stack?.getPasteHandle(targetSessionId);
    if (!targetSessionId || !stack || !handle || !handle.isAlive()) {
      return;
    }
    stack.pin(targetSessionId);
    capturedHandleRef.current = { handle, sessionId: targetSessionId };
  }, [sessionId, terminalStackRef, voice.status]);

  const beginGesture = useCallback((pointerId: number, startX: number, startY: number, startedAt = monotonicNow()) => {
    if (gestureRef.current) {
      return;
    }
    setErrorMessage(null);
    capturePressTarget();
    const gesture: GestureState = {
      pointerId,
      startX,
      startY,
      startedAt,
      startPosition: positionRef.current,
      lastX: startX,
      lastY: startY,
      traveledDistance: 0,
      mode: 'pending',
      cancelObserved: false,
    };
    gestureRef.current = gesture;
    // Capture the stable button itself at pointerdown. Its SVG child may be
    // replaced while recording, but the button remains the drag owner.
    if (pointerId !== 0 && buttonRef.current) {
      if (!buttonRef.current.hasPointerCapture?.(pointerId)) {
        buttonRef.current.setPointerCapture?.(pointerId);
      }
    }
    if (voice.status !== 'transcribing') {
      gestureTimerRef.current = setTimeout(() => {
        gestureTimerRef.current = null;
        const current = gestureRef.current;
        if (current && current.pointerId === pointerId && current.mode === 'pending') {
          startRecording(current);
        }
      }, VOICE_RECORDING_DECISION_WINDOW_MS);
    }
  }, [capturePressTarget, startRecording, voice.status]);

  const startDragging = useCallback((gesture: GestureState, event: PointerEvent<HTMLButtonElement>) => {
    clearGestureTimer();
    if (gesture.mode === 'recording') {
      discardRecording();
    } else {
      releaseCapture();
    }
    gesture.mode = 'dragging';
    applyPosition({
      x: gesture.startPosition.x + event.clientX - gesture.startX,
      y: gesture.startPosition.y + event.clientY - gesture.startY,
    });
  }, [applyPosition, clearGestureTimer, discardRecording, releaseCapture]);

  const finishGesture = useCallback((event: PointerEvent<HTMLButtonElement>) => {
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) {
      return;
    }
    clearGestureTimer();
    gestureRef.current = null;
    const button = buttonRef.current;
    if (button?.hasPointerCapture?.(event.pointerId)) {
      button.releasePointerCapture(event.pointerId);
    }
    if (gesture.mode === 'recording') {
      recordingEndedRef.current = true;
      void voice.stop(monotonicNow());
    } else if (gesture.mode === 'dragging') {
      persistPosition(pendingPositionRef.current);
    } else {
      releaseCapture();
    }
  }, [clearGestureTimer, persistPosition, releaseCapture, voice]);

  const observePointerCancel = useCallback((event: PointerEvent<HTMLButtonElement>) => {
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) {
      return;
    }
    // pointercancel can be followed by window-level pointermove after capture
    // is released. Keep the gesture alive and downgrade cancel to a diagnostic
    // state so a continuing drag can still cross the drag threshold.
    if (!gesture.cancelObserved) {
      gesture.cancelObserved = true;
    }
  }, []);

  const handlePointerDown = useCallback((event: PointerEvent<HTMLButtonElement>) => {
    event.preventDefault();
    beginGesture(event.pointerId, event.clientX, event.clientY);
  }, [beginGesture]);

  const handlePointerMove = useCallback((event: PointerEvent<HTMLButtonElement>) => {
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) {
      return;
    }
    if (gesture.mode !== 'dragging') {
      gesture.traveledDistance += Math.hypot(event.clientX - gesture.lastX, event.clientY - gesture.lastY);
      gesture.lastX = event.clientX;
      gesture.lastY = event.clientY;
      if (gesture.traveledDistance > VOICE_DRAG_THRESHOLD_PX) {
        startDragging(gesture, event);
      } else {
        return;
      }
    } else {
      applyPosition({
        x: gesture.startPosition.x + event.clientX - gesture.startX,
        y: gesture.startPosition.y + event.clientY - gesture.startY,
      });
    }
    event.preventDefault();
  }, [applyPosition, startDragging]);

  const handleKeyDown = useCallback((event: KeyboardEvent<HTMLButtonElement>) => {
    if ((event.key !== ' ' && event.key !== 'Enter') || event.repeat) {
      return;
    }
    event.preventDefault();
    beginGesture(0, 0, 0);
  }, [beginGesture]);

  const handleKeyUp = useCallback((event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== ' ' && event.key !== 'Enter') {
      return;
    }
    event.preventDefault();
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== 0) {
      return;
    }
    clearGestureTimer();
    gestureRef.current = null;
    if (gesture.mode === 'recording') {
      recordingEndedRef.current = true;
      void voice.stop(monotonicNow());
    } else {
      releaseCapture();
    }
  }, [clearGestureTimer, releaseCapture, voice]);

  useEffect(() => {
    const handleWindowPointerMove = (event: globalThis.PointerEvent): void => {
      handlePointerMove(event as unknown as PointerEvent<HTMLButtonElement>);
    };
    const handleWindowPointerUp = (event: globalThis.PointerEvent): void => {
      finishGesture(event as unknown as PointerEvent<HTMLButtonElement>);
    };
    const handleWindowPointerCancel = (event: globalThis.PointerEvent): void => {
      observePointerCancel(event as unknown as PointerEvent<HTMLButtonElement>);
    };
    window.addEventListener('pointermove', handleWindowPointerMove);
    window.addEventListener('pointerup', handleWindowPointerUp);
    window.addEventListener('pointercancel', handleWindowPointerCancel);
    return () => {
      window.removeEventListener('pointermove', handleWindowPointerMove);
      window.removeEventListener('pointerup', handleWindowPointerUp);
      window.removeEventListener('pointercancel', handleWindowPointerCancel);
    };
  }, [observePointerCancel, finishGesture, handlePointerMove]);

  useEffect(() => () => {
    clearGestureTimer();
    if (errorTimerRef.current) {
      clearTimeout(errorTimerRef.current);
    }
    if (gestureRef.current?.mode === 'recording') {
      void voiceRef.current.discardRecording();
    }
    const pointerId = gestureRef.current?.pointerId;
    if (pointerId !== undefined && pointerId !== 0 && buttonRef.current?.hasPointerCapture?.(pointerId)) {
      buttonRef.current.releasePointerCapture(pointerId);
    }
    gestureRef.current = null;
    releaseCapture();
  }, [clearGestureTimer, releaseCapture]);

  if (!enabled || hiddenByKeyboard) {
    return null;
  }

  const recording = voice.status === 'recording';
  const transcribing = voice.status === 'transcribing';

  return (
    <div
      ref={containerRef}
      className="pointer-events-none absolute inset-0 z-30 overflow-hidden"
      data-testid={TERMINAL_VOICE_OVERLAY_TEST_ID}
    >
      <div
        className="pointer-events-none absolute"
        style={{ left: position.x, top: position.y }}
        data-testid="page-terminal-voice-button-shell"
      >
        {errorMessage && (
          <p
            className="pointer-events-none absolute right-0 bottom-full mb-2 w-max max-w-[280px] rounded-md border border-border bg-popover px-2.5 py-1.5 text-[11px] leading-4 text-popover-foreground shadow-md"
            role="alert"
            data-testid="page-terminal-voice-error"
          >
            {errorMessage}
          </p>
        )}
        <button
          ref={buttonRef}
          type="button"
          className={`pointer-events-auto relative flex size-14 touch-none items-center justify-center rounded-full bg-success text-primary-foreground shadow-lg transition-[background-color,opacity,transform] hover:bg-primary-hover focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none ${
            recording ? 'voice-recording-ripple' : ''
          } ${transcribing ? 'cursor-move opacity-60' : ''}`}
          aria-label={statusLabel(voice.status)}
          aria-disabled={transcribing}
          aria-pressed={recording}
          title="语音输入：按住说话"
          data-testid="page-terminal-voice-button"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={finishGesture}
          onPointerCancel={observePointerCancel}
          onKeyDown={handleKeyDown}
          onKeyUp={handleKeyUp}
        >
          {transcribing ? (
            <Loader2 className="size-5 animate-spin" aria-hidden="true" />
          ) : (
            <Mic className="size-6" aria-hidden="true" />
          )}
        </button>
      </div>
    </div>
  );
}
