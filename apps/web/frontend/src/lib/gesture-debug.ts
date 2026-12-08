const MAX_ENTRIES = 3000;
const VIEWPORT_THROTTLE_MS = 50;
const GESTURE_SUMMARY_DELAY_MS = 150;
const NEAR_CANCEL_MS = 100;
const TERMINAL_SURFACE_TEST_ID = 'page-sandbox-detail-terminal-surface';

export interface GestureDebugEntry {
  t: number;
  kind: string;
  [key: string]: unknown;
}

export interface GestureDebugApi {
  dump: () => string;
  clear: () => void;
  enabled: true;
}

declare global {
  interface Window {
    __gestureDebug?: GestureDebugApi;
  }
}

interface GestureState {
  id: number;
  source: 'pointer' | 'touch';
  startedAt: number;
  startX: number | null;
  startY: number | null;
  endX: number | null;
  endY: number | null;
  lastMoveAt: number | null;
  pathDistance: number;
  moveCount: number;
  canceled: boolean;
  cancelKind: string | null;
  cancelAt: number | null;
  endedAt: number | null;
  eventCounts: Map<string, number>;
}

interface TouchMoveRecord {
  entry: GestureDebugEntry;
  logged: boolean;
}

interface ViewportThrottle {
  lastLoggedAt: number;
  timer: number | null;
}

function roundMilliseconds(value: number): number {
  return Math.round(value * 10) / 10;
}

function urlEnabled(): boolean {
  try {
    return new URL(window.location.href).searchParams.get('gestureDebug') === '1';
  } catch {
    return false;
  }
}

function storageEnabled(): boolean {
  try {
    return window.localStorage.getItem('console-gesture-debug') === '1';
  } catch {
    return false;
  }
}

function targetElement(target: EventTarget | null): Element | null {
  return target instanceof Element ? target : null;
}

function targetDetails(target: EventTarget | null): Record<string, unknown> {
  const element = targetElement(target);
  return {
    targetTag: element?.tagName ?? '',
    targetTestId: element?.getAttribute('data-testid') ?? '',
    targetClass: (element?.getAttribute('class') ?? '').slice(0, 40),
  };
}

function pointDetails(clientX: number, clientY: number): Record<string, unknown> {
  let element: Element | null = null;
  try {
    element = document.elementFromPoint?.(clientX, clientY) ?? null;
  } catch {
    // The point can be outside a document during a browser transition.
  }
  return {
    pointTag: element?.tagName ?? '',
    pointTestId: element?.getAttribute('data-testid') ?? '',
  };
}

function touchActionDetails(target: EventTarget | null): Record<string, unknown> {
  let current = targetElement(target);
  let firstNonAuto = 'auto';
  let last = 'auto';
  for (let depth = 0; current && depth < 4; depth += 1) {
    let touchAction = 'auto';
    try {
      touchAction = getComputedStyle(current).touchAction || 'auto';
    } catch {
      // Detached nodes do not always have computed style.
    }
    last = touchAction;
    if (firstNonAuto === 'auto' && touchAction !== 'auto') {
      firstNonAuto = touchAction;
    }
    current = current.parentElement;
  }
  return { touchActionFirst: firstNonAuto, touchActionLast: last };
}

function scrollPosition(target: EventTarget | null): { scrollTop: number; scrollLeft: number } {
  const targetNode = targetElement(target);
  const element = targetNode ?? (document.scrollingElement ?? document.documentElement);
  const scrollable = element as Element & { scrollTop?: number; scrollLeft?: number };
  return {
    scrollTop: Number(scrollable.scrollTop ?? 0),
    scrollLeft: Number(scrollable.scrollLeft ?? 0),
  };
}

function firstTouch(event: TouchEvent): Touch | null {
  return event.touches[0] ?? event.changedTouches[0] ?? null;
}

function touchDetails(event: TouchEvent): Record<string, unknown> {
  const touch = firstTouch(event);
  return {
    touches: event.touches.length,
    changedTouches: event.changedTouches.length,
    firstIdentifier: touch?.identifier ?? null,
    clientX: touch?.clientX ?? null,
    clientY: touch?.clientY ?? null,
  };
}

function pointerDetails(event: PointerEvent): Record<string, unknown> {
  const details: Record<string, unknown> = {
    pointerType: event.pointerType,
    pointerId: event.pointerId,
    isPrimary: event.isPrimary,
    buttons: event.buttons,
    clientX: event.clientX,
    clientY: event.clientY,
    movementX: event.movementX,
    movementY: event.movementY,
  };
  const element = targetElement(event.target);
  if (element && typeof element.hasPointerCapture === 'function') {
    details.hasPointerCapture = element.hasPointerCapture(event.pointerId);
  }
  return details;
}

function viewportValues(): Record<string, unknown> {
  const viewport = window.visualViewport;
  return {
    height: viewport?.height ?? null,
    offsetTop: viewport?.offsetTop ?? null,
    innerHeight: window.innerHeight,
  };
}

function installBadge(): void {
  const install = (): void => {
    if (document.querySelector('[data-gesture-debug-badge="1"]')) {
      return;
    }
    const badge = document.createElement('div');
    badge.className =
      'pointer-events-none fixed left-2 top-2 z-[99999] rounded bg-red-600 px-1.5 py-0.5 text-[10px] font-bold leading-none text-white shadow';
    badge.textContent = 'GD';
    badge.title = '手势诊断已开启';
    badge.setAttribute('aria-label', '手势诊断已开启');
    badge.dataset.gestureDebugBadge = '1';
    document.body.appendChild(badge);
  };

  if (document.body) {
    install();
  } else {
    document.addEventListener('DOMContentLoaded', install, { once: true, passive: true });
  }
}

export function installGestureDebug(): void {
  if (window.__gestureDebug || (!urlEnabled() && !storageEnabled())) {
    return;
  }

  const enabledAt = performance.now();
  const entries: GestureDebugEntry[] = [];
  const viewportThrottles: Record<'resize' | 'scroll', ViewportThrottle> = {
    resize: { lastLoggedAt: -Infinity, timer: null },
    scroll: { lastLoggedAt: -Infinity, timer: null },
  };
  let nextGestureId = 1;
  let gesture: GestureState | null = null;
  let gestureEndTimer: number | null = null;
  let touchMoveCount = 0;
  let touchMoveHistory: TouchMoveRecord[] = [];
  let terminalWheelCount = 0;
  let terminalLastWheelDeltaY: number | null = null;
  const lastScrollByTarget = new WeakMap<EventTarget, { scrollTop: number; scrollLeft: number }>();

  const now = (): number => roundMilliseconds(performance.now() - enabledAt);

  const appendEntry = (kind: string, fields: Record<string, unknown> = {}): GestureDebugEntry => {
    const entry: GestureDebugEntry = { t: now(), kind, ...fields };
    if (entries.length >= MAX_ENTRIES) {
      entries.shift();
    }
    entries.push(entry);
    console.log('[gd]', JSON.stringify(entry));
    return entry;
  };

  const updateGesture = (
    kind: string,
    clientX: number | null,
    clientY: number | null,
    eventTime: number,
    isMove: boolean,
    isCancel: boolean,
  ): void => {
    if (!gesture) {
      return;
    }
    gesture.eventCounts.set(kind, (gesture.eventCounts.get(kind) ?? 0) + 1);
    if (clientX !== null && clientY !== null) {
      if (gesture.endX !== null && gesture.endY !== null) {
        gesture.pathDistance += Math.hypot(clientX - gesture.endX, clientY - gesture.endY);
      }
      gesture.endX = clientX;
      gesture.endY = clientY;
    }
    if (isMove) {
      gesture.moveCount += 1;
      gesture.lastMoveAt = eventTime;
    }
    if (isCancel) {
      gesture.canceled = true;
      gesture.cancelKind = kind;
      gesture.cancelAt = eventTime;
    }
  };

  const finishGesture = (): void => {
    if (gestureEndTimer !== null) {
      window.clearTimeout(gestureEndTimer);
      gestureEndTimer = null;
    }
    if (!gesture) {
      return;
    }
    const finished = gesture;
    gesture = null;
    const counts = [...finished.eventCounts.entries()]
      .map(([kind, count]) => `${kind}=${count}`)
      .join(',');
    const displacementX =
      finished.startX !== null && finished.endX !== null ? finished.endX - finished.startX : null;
    const displacementY =
      finished.startY !== null && finished.endY !== null ? finished.endY - finished.startY : null;
    appendEntry('gesture-summary', {
      gestureId: finished.id,
      source: finished.source,
      startX: finished.startX,
      startY: finished.startY,
      endX: finished.endX,
      endY: finished.endY,
      displacementX,
      displacementY,
      displacement:
        displacementX === null || displacementY === null ? null : Math.hypot(displacementX, displacementY),
      pathDistance: roundMilliseconds(finished.pathDistance),
      duration: roundMilliseconds((finished.endedAt ?? finished.cancelAt ?? now()) - finished.startedAt),
      moveCount: finished.moveCount,
      canceled: finished.canceled,
      cancelKind: finished.cancelKind,
      cancelTime: finished.cancelAt,
      cancelAfterLastMove:
        finished.cancelAt !== null && finished.lastMoveAt !== null
          ? roundMilliseconds(finished.cancelAt - finished.lastMoveAt)
          : null,
      eventCounts: counts,
    });
  };

  const scheduleGestureFinish = (): void => {
    if (gestureEndTimer !== null) {
      window.clearTimeout(gestureEndTimer);
    }
    gestureEndTimer = window.setTimeout(finishGesture, GESTURE_SUMMARY_DELAY_MS);
  };

  const beginPointerGesture = (event: PointerEvent): void => {
    if (gesture) {
      finishGesture();
    }
    const eventTime = now();
    gesture = {
      id: nextGestureId++,
      source: 'pointer',
      startedAt: eventTime,
      startX: event.clientX,
      startY: event.clientY,
      endX: event.clientX,
      endY: event.clientY,
      lastMoveAt: null,
      pathDistance: 0,
      moveCount: 0,
      canceled: false,
      cancelKind: null,
      cancelAt: null,
      endedAt: null,
      eventCounts: new Map(),
    };
  };

  const ensureTouchGesture = (touch: Touch | null): void => {
    if (gesture) {
      return;
    }
    const eventTime = now();
    gesture = {
      id: nextGestureId++,
      source: 'touch',
      startedAt: eventTime,
      startX: touch?.clientX ?? null,
      startY: touch?.clientY ?? null,
      endX: touch?.clientX ?? null,
      endY: touch?.clientY ?? null,
      lastMoveAt: null,
      pathDistance: 0,
      moveCount: 0,
      canceled: false,
      cancelKind: null,
      cancelAt: null,
      endedAt: null,
      eventCounts: new Map(),
    };
  };

  const recordPointer = (kind: string, event: PointerEvent): void => {
    if (kind === 'pointerdown') {
      beginPointerGesture(event);
    }
    const eventTime = now();
    updateGesture(
      kind,
      event.clientX,
      event.clientY,
      eventTime,
      kind === 'pointermove',
      kind === 'pointercancel',
    );
    const position = scrollPosition(document);
    appendEntry(kind, {
      ...pointerDetails(event),
      ...targetDetails(event.target),
      ...pointDetails(event.clientX, event.clientY),
      ...touchActionDetails(event.target),
      scrollTop: position.scrollTop,
      scrollLeft: position.scrollLeft,
      ...viewportValues(),
    });
    if (kind === 'pointerup' || kind === 'pointercancel') {
      if (gesture) {
        gesture.endedAt = eventTime;
      }
      scheduleGestureFinish();
    }
  };

  const recordTouch = (kind: string, event: TouchEvent): void => {
    const touch = firstTouch(event);
    if (kind === 'touchstart') {
      touchMoveCount = 0;
      touchMoveHistory = [];
      ensureTouchGesture(touch);
    }
    const eventTime = now();
    const clientX = touch?.clientX ?? null;
    const clientY = touch?.clientY ?? null;
    updateGesture(kind, clientX, clientY, eventTime, kind === 'touchmove', kind === 'touchcancel');
    const fields = {
      ...touchDetails(event),
      ...targetDetails(event.target),
      ...(clientX !== null && clientY !== null
        ? pointDetails(clientX, clientY)
        : { pointTag: '', pointTestId: '' }),
      ...touchActionDetails(event.target),
    };
    if (kind === 'touchmove') {
      touchMoveCount += 1;
      const moveRecord: TouchMoveRecord = {
        entry: { t: eventTime, kind, ...fields },
        logged: touchMoveCount === 1 || touchMoveCount % 5 === 0,
      };
      touchMoveHistory.push(moveRecord);
      if (touchMoveHistory.length > 20) {
        touchMoveHistory.shift();
      }
      if (moveRecord.logged) {
        appendEntry(kind, fields);
      }
    } else {
      appendEntry(kind, fields);
    }
    if (kind === 'touchcancel') {
      for (const move of touchMoveHistory.slice(-3)) {
        if (!move.logged) {
          move.logged = true;
          appendEntry('touchmove', { ...move.entry, sampledLate: true });
        }
      }
    }
    if (kind === 'touchend' || kind === 'touchcancel') {
      if (gesture) {
        gesture.endedAt = eventTime;
      }
      scheduleGestureFinish();
    }
  };

  const recordPointerCapture = (kind: 'pointercapture' | 'lostpointercapture', event: PointerEvent): void => {
    appendEntry(kind, {
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      ...targetDetails(event.target),
    });
  };

  const isTerminalWheel = (event: WheelEvent): boolean => {
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    return path.some(
      (target) => target instanceof Element && target.getAttribute('data-testid') === TERMINAL_SURFACE_TEST_ID,
    );
  };

  const recordTerminalWheel = (event: WheelEvent): void => {
    if (!isTerminalWheel(event)) {
      return;
    }
    terminalWheelCount += 1;
    terminalLastWheelDeltaY = event.deltaY;
    appendEntry('terminal-wheel', {
      cumulativeCount: terminalWheelCount,
      deltaY: event.deltaY,
      recentDeltaY: terminalLastWheelDeltaY,
      ...targetDetails(event.target),
    });
  };

  const recordScroll = (event: Event): void => {
    const scrollTarget = event.target ?? document;
    const position = scrollPosition(scrollTarget);
    const previous = lastScrollByTarget.get(scrollTarget) ?? position;
    lastScrollByTarget.set(scrollTarget, position);
    appendEntry('scroll', {
      ...targetDetails(event.target),
      scrollTop: position.scrollTop,
      scrollLeft: position.scrollLeft,
      deltaTop: position.scrollTop - previous.scrollTop,
      deltaLeft: position.scrollLeft - previous.scrollLeft,
    });
  };

  const recordViewport = (kind: 'resize' | 'scroll'): void => {
    const throttle = viewportThrottles[kind];
    const elapsed = performance.now() - throttle.lastLoggedAt;
    const emit = (): void => {
      throttle.timer = null;
      throttle.lastLoggedAt = performance.now();
      appendEntry(`visualViewport.${kind}`, viewportValues());
    };
    if (elapsed >= VIEWPORT_THROTTLE_MS) {
      emit();
      return;
    }
    if (throttle.timer === null) {
      throttle.timer = window.setTimeout(emit, Math.max(0, VIEWPORT_THROTTLE_MS - elapsed));
    }
  };

  const clear = (): void => {
    entries.length = 0;
    gesture = null;
    touchMoveHistory = [];
    terminalWheelCount = 0;
    terminalLastWheelDeltaY = null;
    if (gestureEndTimer !== null) {
      window.clearTimeout(gestureEndTimer);
      gestureEndTimer = null;
    }
  };

  const dump = (): string => {
    const pointerCancels = entries.filter((entry) => entry.kind === 'pointercancel');
    const touchCancels = entries.filter((entry) => entry.kind === 'touchcancel');
    const cancellations = [...pointerCancels, ...touchCancels];
    const summaries = entries.filter((entry) => entry.kind === 'gesture-summary');
    const nearCancel = (kind: string): boolean =>
      cancellations.some((cancel) =>
        entries.some(
          (entry) => entry.kind === kind && Math.abs(Number(entry.t) - Number(cancel.t)) <= NEAR_CANCEL_MS,
        ),
      );
    const lines = [
      'Gesture diagnostics summary',
      `pointercancel count: ${pointerCancels.length}`,
      `terminal wheel count: ${terminalWheelCount}, last deltaY: ${terminalLastWheelDeltaY ?? 'n/a'}`,
    ];
    for (const cancel of pointerCancels) {
      lines.push(
        `pointercancel t=${cancel.t} pointerType=${String(cancel.pointerType ?? '')} targetTestId=${String(cancel.targetTestId ?? '')} pointTestId=${String(cancel.pointTestId ?? '')} scroll=${String(cancel.scrollTop ?? 0)},${String(cancel.scrollLeft ?? 0)} visualViewport.height=${String(cancel.height ?? 'n/a')}`,
      );
    }
    lines.push(`gesture segments: ${summaries.length}`);
    for (const summary of summaries) {
      lines.push(
        `gesture #${String(summary.gestureId)} ${String(summary.source)} start=${String(summary.startX)},${String(summary.startY)} end=${String(summary.endX)},${String(summary.endY)} displacement=${String(summary.displacement)} duration=${String(summary.duration)}ms moves=${String(summary.moveCount)} cancel=${String(summary.canceled)} cancelAfterLastMove=${String(summary.cancelAfterLastMove)}ms`,
      );
    }
    lines.push(
      `touchcancel: ${touchCancels.length > 0 ? `yes (${touchCancels.map((entry) => entry.t).join(', ')})` : 'no'}`,
    );
    lines.push(
      `near pointercancel ±100ms: scroll=${nearCancel('scroll') ? 'yes' : 'no'} longtask=${nearCancel('longtask') ? 'yes' : 'no'}`,
    );
    lines.push('events:');
    lines.push(...entries.map((entry) => JSON.stringify(entry)));
    const text = lines.join('\n');
    console.log(text);
    return text;
  };

  window.__gestureDebug = { dump, clear, enabled: true };

  const pointerKinds = ['pointerdown', 'pointermove', 'pointerup', 'pointercancel'] as const;
  const pointerCaptureKinds = [
    { event: 'gotpointercapture', kind: 'pointercapture' as const },
    { event: 'lostpointercapture', kind: 'lostpointercapture' as const },
  ];
  for (const { event: eventName, kind } of pointerCaptureKinds) {
    window.addEventListener(
      eventName,
      (event) => recordPointerCapture(kind, event as PointerEvent),
      { capture: true, passive: true },
    );
  }
  for (const kind of pointerKinds) {
    window.addEventListener(kind, (event) => recordPointer(kind, event as PointerEvent), {
      capture: true,
      passive: true,
    });
  }
  const touchKinds = ['touchstart', 'touchmove', 'touchend', 'touchcancel'] as const;
  for (const kind of touchKinds) {
    window.addEventListener(kind, (event) => recordTouch(kind, event as TouchEvent), {
      capture: true,
      passive: true,
    });
  }
  window.addEventListener('wheel', (event) => recordTerminalWheel(event as WheelEvent), {
    capture: true,
    passive: true,
  });
  window.addEventListener('scroll', recordScroll, { capture: true, passive: true });
  window.addEventListener('selectstart', (event) => appendEntry('selectstart', targetDetails(event.target)), {
    capture: true,
    passive: true,
  });
  window.addEventListener('contextmenu', (event) => appendEntry('contextmenu', targetDetails(event.target)), {
    capture: true,
    passive: true,
  });
  window.addEventListener('dragstart', (event) => appendEntry('dragstart', targetDetails(event.target)), {
    capture: true,
    passive: true,
  });
  window.addEventListener(
    'visibilitychange',
    () => appendEntry('visibilitychange', { state: document.visibilityState }),
    { capture: true, passive: true },
  );
  window.addEventListener('blur', () => appendEntry('blur'), { capture: true, passive: true });
  window.addEventListener('focus', () => appendEntry('focus'), { capture: true, passive: true });
  window.addEventListener('resize', () => appendEntry('resize', viewportValues()), {
    capture: true,
    passive: true,
  });
  const viewport = window.visualViewport;
  viewport?.addEventListener('resize', () => recordViewport('resize'), { passive: true });
  viewport?.addEventListener('scroll', () => recordViewport('scroll'), { passive: true });

  if (typeof PerformanceObserver !== 'undefined') {
    try {
      const observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          if (entry.duration > 50) {
            appendEntry('longtask', { duration: roundMilliseconds(entry.duration) });
          }
        }
      });
      observer.observe({ type: 'longtask', buffered: true });
    } catch {
      // PerformanceObserver can exist without supporting longtask.
    }
  }

  installBadge();
  console.info(
    '[gd] 手势诊断已开启：在桌面 Chrome DevTools 手机模式复现后执行 copy(window.__gestureDebug.dump()) 复制完整日志；也可先执行 window.__gestureDebug.clear() 清空。',
  );
}
