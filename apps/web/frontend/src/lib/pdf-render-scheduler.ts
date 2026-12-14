import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';

import { cancelPdfRender, classifyPdfError, type PdfErrorKind, renderPdfPage } from './pdf-preview';
import { allocateCanvasBudget, calculatePdfCanvasSize, PDF_MAX_CANVAS_PIXELS, type PdfRotation } from './pdf-viewport';

export interface SchedulerPageInput {
  index: number;
  width: number;
  height: number;
  scale: number;
  rotate: number;
}

export interface SchedulerUpdate {
  pages: SchedulerPageInput[];
  visible: number[];
  prefetch: number[];
  userRotation: PdfRotation;
  devicePixelRatio: number;
  budget: number;
  residentLimit: number;
  layoutVersion: number;
}

export type PageFailureStage = 'load' | 'render';

export type SchedulerPageState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'ready' }
  | { kind: 'error'; error: PdfErrorKind; stage: PageFailureStage };

export interface SchedulerOptions {
  document: PDFDocumentProxy;
  container: HTMLElement;
  resolveContainer?: (index: number) => HTMLElement | null;
  renderPage?: (args: {
    page: PDFPageProxy;
    canvas: HTMLCanvasElement;
    scale: number;
    rotation: PdfRotation;
    devicePixelRatio: number;
    maxCanvasPixels: number;
  }) => Promise<void>;
  cancelRender?: (canvas: HTMLCanvasElement) => Promise<void>;
  concurrency?: number;
  onStateChange?: (state: SchedulerPageState, index: number) => void;
  onPageError?: (info: { index: number; kind: PdfErrorKind }) => void;
}

export interface PdfRenderScheduler {
  update(next: SchedulerUpdate): void;
  retryPage(index: number): void;
  getPageState(index: number): SchedulerPageState | undefined;
  dispose(): Promise<void>;
}

// 每次失效或重试都换一个对象，以对象身份作为页任务版本（包括离开后又返回的页）。
interface Target extends SchedulerPageInput {
  layoutVersion: number;
  rotation: PdfRotation;
  devicePixelRatio: number;
  pixels: number;
  state: SchedulerPageState;
  page?: PDFPageProxy;
  retriedCancellation?: boolean;
}

interface Reservation {
  target: Target;
  canvas?: HTMLCanvasElement;
  render?: Promise<void>;
  releasing?: Promise<void>;
}

function plan(next: SchedulerUpdate, previous: Map<number, Target>) {
  const visible = new Set(next.visible);
  const candidates = [];
  const pages = new Map<number, SchedulerPageInput>();
  for (const index of new Set([...visible, ...next.prefetch])) {
    // 可见页由总像素预算约束，预取只使用原驻留上限内的剩余名额。
    if (!visible.has(index) && pages.size >= next.residentLimit) break;
    const page = next.pages[index]?.index === index ? next.pages[index] : next.pages.find(p => p.index === index);
    if (!page) continue;
    const size = calculatePdfCanvasSize({
      width: page.width, height: page.height, devicePixelRatio: next.devicePixelRatio,
    });
    candidates.push({ id: String(index), pixels: size.width * size.height, visible: visible.has(index) });
    pages.set(index, page);
  }
  const allocations = allocateCanvasBudget({ candidates, budget: next.budget, perCanvasMax: PDF_MAX_CANVAS_PIXELS });
  const targets = new Map<number, Target>();
  for (const [index, page] of pages) {
    const pixels = allocations.get(String(index));
    if (!pixels) continue; // renderPdfPage 会把 0 夹到 1。
    const old = previous.get(index);
    if (old && old.layoutVersion === next.layoutVersion && old.pixels === pixels &&
        old.rotation === next.userRotation && old.devicePixelRatio === next.devicePixelRatio &&
        old.scale === page.scale && old.rotate === page.rotate && old.width === page.width && old.height === page.height) {
      targets.set(index, old);
    } else {
      targets.set(index, {
        ...page, pixels, layoutVersion: next.layoutVersion, rotation: next.userRotation,
        devicePixelRatio: next.devicePixelRatio, state: { kind: 'idle' },
      });
    }
  }
  return targets;
}

export function createPdfRenderScheduler({
  document, container, resolveContainer, renderPage = renderPdfPage, cancelRender = cancelPdfRender,
  concurrency = 2, onStateChange, onPageError,
}: SchedulerOptions): PdfRenderScheduler {
  let targets = new Map<number, Target>();
  const reservations = new Map<number, Reservation>();
  let budget = 0;
  let residentLimit = 0;
  let pixels = 0;
  let running = 0;
  let pumping = false;
  let disposal: Promise<void> | undefined;

  function current(target: Target) {
    return targets.get(target.index) === target;
  }

  function publish(target: Target, state: SchedulerPageState) {
    target.state = state;
    onStateChange?.(state, target.index);
  }

  function refund(reservation: Reservation) {
    const { index } = reservation.target;
    if (reservations.get(index) !== reservation) return;
    reservations.delete(index);
    pixels -= reservation.target.pixels;
  }

  async function removeCanvas(reservation: Reservation, canvas: HTMLCanvasElement) {
    try {
      await cancelRender(canvas);
    } catch {
      // 自定义取消器失败时，也必须等正在写画布的任务退出。
      await reservation.render?.catch(() => {});
    }
    if (reservations.get(reservation.target.index) !== reservation || reservation.canvas !== canvas) return;
    canvas.width = canvas.height = 0;
    canvas.style.width = canvas.style.height = '';
    canvas.remove();
    refund(reservation);
    pump();
  }

  function release(reservation: Reservation) {
    if (!reservation.canvas) {
      // getPage 无法取消。失效后它不再有权创建画布，但仍占用流水线。
      refund(reservation);
      return;
    }
    return reservation.releasing ??= removeCanvas(reservation, reservation.canvas);
  }

  async function run(reservation: Reservation) {
    const { target } = reservation;
    const { index, scale, rotation, devicePixelRatio, pixels: maxCanvasPixels } = target;
    let page: PDFPageProxy | undefined;
    try {
      publish(target, { kind: 'loading' });
      if (!current(target)) return;
      page = target.page ?? await document.getPage(index + 1);
      if (!current(target)) return;
      target.page = page;
      const canvas = container.ownerDocument.createElement('canvas');
      canvas.width = canvas.height = 0;
      canvas.dataset.pageIndex = String(index);
      reservation.canvas = canvas;
      const parent = resolveContainer ? resolveContainer(index) : container;
      parent?.appendChild(canvas);
      // 原生旋转和 cleanup 都由 renderPdfPage 处理。
      const args = { page, canvas, scale, rotation, devicePixelRatio, maxCanvasPixels };
      page = undefined;
      reservation.render = renderPage(args);
      await reservation.render;
      if (current(target)) publish(target, { kind: 'ready' });
    } catch (error) {
      if (!current(target)) return;
      const kind = classifyPdfError(error);
      if (kind === 'cancelled' && !target.retriedCancellation) {
        // 只有当前任务意外取消才重排一次，旧画布释放后再由 pump 接手。
        target.retriedCancellation = true;
        publish(target, { kind: 'idle' });
        return;
      }
      publish(target, { kind: 'error', error: kind, stage: target.page ? 'render' : 'load' });
      if (current(target)) onPageError?.({ index, kind });
    } finally {
      // 文档可能已随预览关闭。迟到页的 cleanup 失败也不能卡住流水线。
      try { page?.cleanup(); } catch { /* best effort */ }
      running--;
      if (target.state.kind !== 'ready') release(reservation);
      pump();
    }
  }

  function pump() {
    if (pumping || disposal) return;
    pumping = true;
    try {
      // Map 的插入顺序就是本轮优先级。回调可能同步 update，每次都取最新队首。
      while (running < concurrency && reservations.size < residentLimit) {
        const target = [...targets.values()].find(page => page.state.kind === 'idle');
        if (!target || reservations.has(target.index) || pixels + target.pixels > budget) break;
        const reservation = { target };
        reservations.set(target.index, reservation);
        pixels += target.pixels;
        running++;
        void run(reservation);
      }
    } finally {
      pumping = false;
    }
  }

  function update(next: SchedulerUpdate) {
    if (disposal) return;
    targets = plan(next, targets);
    budget = next.budget;
    residentLimit = Math.max(next.residentLimit, next.visible.length);
    for (const reservation of reservations.values()) {
      if (!current(reservation.target)) release(reservation);
    }
    pump();
  }

  function retryPage(index: number) {
    const target = targets.get(index);
    // pdf.js 会缓存 getPage 的 rejected Promise，加载失败只能重建文档会话。
    if (!target || (target.state.kind === 'error' && target.state.stage === 'load')) return;
    targets.set(index, { ...target, retriedCancellation: false, state: { kind: 'idle' } });
    const reservation = reservations.get(index);
    if (reservation) release(reservation);
    pump();
  }

  function dispose() {
    if (!disposal) {
      targets.clear();
      // 在调用外部取消器前关闭入口，防止同步回调重新入队。
      let finish!: () => void;
      disposal = new Promise<void>(resolve => { finish = resolve; });
      void Promise.all([...reservations.values()].map(release)).then(finish);
    }
    return disposal;
  }

  return { update, retryPage, getPageState: index => targets.get(index)?.state, dispose };
}
