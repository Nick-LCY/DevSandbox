import { useCallback, useEffect, useRef, useState, type PointerEvent, type RefObject } from 'react';

import { useVoiceInput, type VoiceInputStatus, type VoiceResultMeta } from '../../hooks/useVoiceInput';
import type { VoiceOverlayPosition, VoicePreferences } from '../../lib/voice-preferences';
import type { TerminalStackHandle } from '../TerminalStack';

export const DEFAULT_VOICE_OVERLAY_POSITION: VoiceOverlayPosition = { x: 16, y: 16 };

interface VoiceOverlayProps {
  preferences: VoicePreferences;
  sessionId: string | null;
  sandboxName: string | null;
  terminalStackRef: RefObject<TerminalStackHandle | null>;
  onPreferencesChange: (patch: Partial<VoicePreferences>) => void;
}

interface DragState {
  pointerId: number;
  startX: number;
  startY: number;
  startPosition: VoiceOverlayPosition;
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
    return '松开结束录音';
  }
  if (status === 'transcribing') {
    return '正在转写';
  }
  return '按住说话';
}

/**
 * Terminal voice input overlay.
 *
 * The root is deliberately pointer-transparent. Only the drag handle and voice
 * button opt back into pointer events, so terminal selection and scrolling work
 * through the panel's empty and visual areas.
 */
export function VoiceOverlay({
  preferences,
  sessionId,
  sandboxName,
  terminalStackRef,
  onPreferencesChange,
}: VoiceOverlayProps) {
  const enabled = preferences.enabled && preferences.lastTestPassed;
  const [position, setPosition] = useState<VoiceOverlayPosition>(
    () => preferences.overlayPosition ?? DEFAULT_VOICE_OVERLAY_POSITION,
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const positionRef = useRef(position);
  const dragRef = useRef<DragState | null>(null);
  const pendingPositionRef = useRef(position);
  const capturedHandleRef = useRef<{ handle: { paste: (text: string) => void; isAlive: () => boolean }; sessionId: string } | null>(null);
  const operationRef = useRef(0);
  const pressedRef = useRef(false);

  positionRef.current = position;

  useEffect(() => {
    if (!preferences.overlayPosition || dragRef.current) {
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

  const clampPosition = useCallback((next: VoiceOverlayPosition): VoiceOverlayPosition => {
    const container = containerRef.current;
    const panel = panelRef.current;
    if (!container || !panel) {
      return next;
    }
    const rect = container.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return next;
    }
    return clampVoiceOverlayPosition(
      next,
      rect,
      panel,
    );
  }, []);

  const applyPosition = useCallback((next: VoiceOverlayPosition, persist = false) => {
    const clamped = clampPosition(next);
    positionRef.current = clamped;
    pendingPositionRef.current = clamped;
    setPosition((previous) => (samePosition(previous, clamped) ? previous : clamped));
    if (persist && !samePosition(clamped, next)) {
      persistPosition(clamped);
    } else if (persist) {
      persistPosition(clamped);
    }
  }, [clampPosition, persistPosition]);

  useEffect(() => {
    if (!enabled) {
      return undefined;
    }
    const reclamp = (): void => {
      const next = clampPosition(positionRef.current);
      applyPosition(next, true);
    };
    window.addEventListener('resize', reclamp);
    const frame = window.requestAnimationFrame(reclamp);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener('resize', reclamp);
    };
  }, [applyPosition, clampPosition, enabled]);

  const releaseCapture = useCallback(() => {
    const captured = capturedHandleRef.current;
    if (captured) {
      terminalStackRef.current?.unpin(captured.sessionId);
      capturedHandleRef.current = null;
    }
    pressedRef.current = false;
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

  const startPress = useCallback(() => {
    if (voice.status === 'transcribing' || pressedRef.current) {
      return;
    }
    const targetSessionId = sessionId;
    const stack = terminalStackRef.current;
    const handle = stack?.getPasteHandle(targetSessionId);
    if (!targetSessionId || !stack || !handle || !handle.isAlive()) {
      return;
    }
    setErrorMessage(null);
    stack.pin(targetSessionId);
    capturedHandleRef.current = { handle, sessionId: targetSessionId };
    pressedRef.current = true;
    const operation = operationRef.current + 1;
    operationRef.current = operation;
    void voice.start().then(() => {
      // Pointerup can happen while getUserMedia is still resolving. Complete the
      // pending stop once start has finished, without creating a second request.
      if (operation === operationRef.current && !pressedRef.current) {
        void voice.stop();
      }
    });
  }, [sessionId, terminalStackRef, voice]);

  const stopPress = useCallback(() => {
    if (!pressedRef.current) {
      return;
    }
    pressedRef.current = false;
    void voice.stop();
  }, [voice]);

  const handleDragPointerDown = useCallback((event: PointerEvent<HTMLButtonElement>) => {
    event.preventDefault();
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startPosition: positionRef.current,
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }, []);

  const handleDragPointerMove = useCallback((event: PointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) {
      return;
    }
    applyPosition({
      x: drag.startPosition.x + event.clientX - drag.startX,
      y: drag.startPosition.y + event.clientY - drag.startY,
    });
  }, [applyPosition]);

  const finishDrag = useCallback((event: PointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) {
      return;
    }
    dragRef.current = null;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    persistPosition(pendingPositionRef.current);
  }, [persistPosition]);

  useEffect(() => () => {
    releaseCapture();
  }, [releaseCapture]);

  if (!enabled) {
    return null;
  }

  return (
    <div
      ref={containerRef}
      className="pointer-events-none absolute inset-0 z-30"
      data-testid="page-terminal-voice-overlay"
    >
      <div
        ref={panelRef}
        className="pointer-events-none absolute flex min-w-[156px] flex-col gap-1.5 rounded-lg border border-border/80 bg-card/90 p-2 shadow-lg backdrop-blur-sm"
        style={{ left: position.x, top: position.y }}
      >
        <button
          type="button"
          className="pointer-events-auto flex h-5 cursor-move items-center justify-center rounded text-[10px] text-muted-foreground hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
          aria-label="拖动语音悬浮框"
          data-testid="page-terminal-voice-handle"
          onPointerDown={handleDragPointerDown}
          onPointerMove={handleDragPointerMove}
          onPointerUp={finishDrag}
          onPointerCancel={finishDrag}
          onLostPointerCapture={(event) => finishDrag(event)}
        >
          ⋮⋮
        </button>
        <button
          type="button"
          className="pointer-events-auto h-8 rounded-md bg-primary px-3 text-[12px] text-primary-foreground transition-opacity hover:opacity-90 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50"
          aria-label={statusLabel(voice.status)}
          data-testid="page-terminal-voice-button"
          disabled={voice.status === 'transcribing'}
          onPointerDown={startPress}
          onPointerUp={stopPress}
          onPointerCancel={stopPress}
          onPointerLeave={stopPress}
        >
          {statusLabel(voice.status)}
        </button>
        {voice.status === 'error' && errorMessage && (
          <p
            className="max-w-[220px] text-[11px] leading-4 text-destructive"
            role="alert"
            data-testid="page-terminal-voice-error"
          >
            {errorMessage}
          </p>
        )}
      </div>
    </div>
  );
}
