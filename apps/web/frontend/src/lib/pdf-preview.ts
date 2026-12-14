import type { PDFDocumentLoadingTask, PDFDocumentProxy, PDFPageProxy, RenderTask } from 'pdfjs-dist';
import workerSrc from 'pdfjs-dist/build/pdf.worker.mjs?url';

import { calculatePdfCanvasSize, type PdfRotation, resolvePdfRotation } from './pdf-viewport';

type PdfRenderer = typeof import('pdfjs-dist');
let renderer: Promise<PdfRenderer> | undefined;

/** 包入口是 build/pdf.mjs。这里只静态引入同包非压缩 Worker 的 URL 字符串。 */
export function loadPdfRenderer(): Promise<PdfRenderer> {
  renderer ??= import('pdfjs-dist')
    .then(pdf => {
      pdf.GlobalWorkerOptions.workerSrc = workerSrc;
      return pdf;
    }, cause => {
      const error = new Error('Failed to load pdf.js', { cause });
      error.name = 'PdfModuleLoadError';
      throw error;
    })
    .catch(error => {
      renderer = undefined;
      throw error;
    });
  return renderer;
}

export type PdfErrorKind = 'module' | 'worker' | 'password' | 'invalid' | 'render' | 'cancelled';

/** 按名称匹配跨 Worker 传递的异常，取消后由调用方根据任务是否仍有效决定是否重试。 */
export function classifyPdfError(error: unknown): PdfErrorKind {
  const name = error && typeof error === 'object' && 'name' in error ? error.name : '';
  switch (name) {
    case 'AbortError':
    case 'AbortException':
    case 'RenderingCancelledException':
      return 'cancelled';
    case 'PdfModuleLoadError':
      return 'module';
    case 'PasswordException':
      return 'password';
    case 'InvalidPDFException':
    case 'FormatError':
      return 'invalid';
    case 'WorkerError':
      return 'worker';
  }
  const message = error && typeof error === 'object' && 'message' in error
    ? String(error.message) : String(error);
  if (/^Loading aborted\b/.test(message)) return 'cancelled';
  if (/worker/i.test(message)) return 'worker';
  return 'render';
}

function cancelled() {
  return new DOMException('PDF preview cancelled', 'AbortError');
}

export interface PdfPreviewSession {
  readonly promise: Promise<PDFDocumentProxy>;
  dispose(): Promise<void>;
}

const consumed = new WeakSet<ArrayBuffer>();

/**
 * 调用后 data 归会话独占，可能被转移至 Worker。外层不得再读取、缓存或复用它，
 * 重开文档需提供新字节。返回值同步可用，加载期间也可以 dispose。
 */
export function openPdfDocument({ data }: { data: ArrayBuffer }): PdfPreviewSession {
  if (!(data instanceof ArrayBuffer) || consumed.has(data)) {
    throw new TypeError('A new PDF ArrayBuffer is required');
  }
  consumed.add(data);
  let task: PDFDocumentLoadingTask | undefined;
  let document: PDFDocumentProxy | undefined;
  let disposal: Promise<void> | undefined;
  let abort: () => void;
  const cancellation = new Promise<never>((_, reject) => {
    abort = () => reject(cancelled());
  });

  function dispose(): Promise<void> {
    if (!disposal) {
      abort();
      // PDFDocumentProxy.destroy() 自身会销毁 loadingTask，只调用其中一个。
      disposal = document ? document.destroy() : task?.destroy() ?? Promise.resolve();
    }
    return disposal;
  }

  async function open() {
    const pdf = await loadPdfRenderer();
    if (disposal) throw cancelled();
    // 开发时 Worker 在包的 build/ 下，生产时辅助目录紧邻哈希化 Worker。
    const worker = new URL(workerSrc, import.meta.url);
    const assets = new URL(import.meta.env.DEV ? '../' : './pdfjs/', worker);
    task = pdf.getDocument({
      data: new Uint8Array(data),
      cMapUrl: new URL('cmaps/', assets).href,
      cMapPacked: true,
      standardFontDataUrl: new URL('standard_fonts/', assets).href,
      wasmUrl: new URL('wasm/', assets).href,
      isEvalSupported: false,
      // CSP 不允许动态编译 Wasm，OpenJPEG 的 JS 回退文件也在 wasmUrl 下。
      useWasm: false,
      disableRange: true,
      disableStream: true,
      disableAutoFetch: true,
    });
    const proxy = await task.promise;
    if (disposal) {
      // 若同一任务已经销毁，关联的 proxy 也已随之销毁。
      if (proxy.loadingTask !== task) await proxy.destroy();
      throw cancelled();
    }
    document = proxy;
    return proxy;
  }

  // pdf.js 销毁 Worker 时，未完成的 task.promise 不一定会立即结束。
  const promise = Promise.race([open(), cancellation]).catch(async error => {
    await dispose();
    throw error;
  });
  return { promise, dispose };
}

export function disposePdfSession(session: PdfPreviewSession): Promise<void> {
  return session.dispose();
}

interface CanvasState {
  sequence: number;
  task?: RenderTask;
  done: Promise<void>;
}

const canvases = new WeakMap<HTMLCanvasElement, CanvasState>();

/** 等待退出后，调用方可安全清空画布缓冲区。 */
export function cancelPdfRender(canvas: HTMLCanvasElement): Promise<void> {
  const state = canvases.get(canvas);
  if (!state) return Promise.resolve();
  state.sequence++;
  state.task?.cancel();
  state.task = undefined;
  return state.done;
}

/** 调用方交出 page 的本次使用权。过期请求以 cancelled 结束，包含尚在排队的页面。 */
export function renderPdfPage({ page, canvas, scale, rotation = 0, devicePixelRatio, maxCanvasPixels }: {
  page: PDFPageProxy;
  canvas: HTMLCanvasElement;
  scale: number;
  rotation?: PdfRotation;
  devicePixelRatio?: number;
  maxCanvasPixels?: number;
}): Promise<void> {
  const state = canvases.get(canvas) ?? { sequence: 0, done: Promise.resolve() };
  canvases.set(canvas, state);
  const previous = cancelPdfRender(canvas);
  const sequence = state.sequence;
  const render = previous.then(async () => {
    try {
      if (sequence !== state.sequence) throw cancelled();
      const effectiveRotation = resolvePdfRotation(page.rotate, rotation);
      const viewport = page.getViewport({ scale, rotation: effectiveRotation });
      const { width, height } = viewport;
      const size = calculatePdfCanvasSize({ width, height, devicePixelRatio, maxCanvasPixels });
      canvas.width = size.width;
      canvas.height = size.height;
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      state.task = page.render({
        canvas,
        viewport,
        transform: [size.outputScale, 0, 0, size.outputScale, 0, 0],
      });
      await state.task.promise;
    } catch (error) {
      if (sequence === state.sequence) throw error;
    } finally {
      state.task = undefined;
      page.cleanup();
    }
    if (sequence !== state.sequence) throw cancelled();
  });
  // 上一次的错误交给它的调用方，后续渲染只需等画布释放。
  state.done = render.catch(() => {});
  return render;
}
