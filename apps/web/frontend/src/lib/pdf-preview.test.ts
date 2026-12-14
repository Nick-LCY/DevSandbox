import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PDFPageProxy } from 'pdfjs-dist';

const mocks = vi.hoisted(() => ({
  factory: vi.fn(),
  getDocument: vi.fn(),
  GlobalWorkerOptions: { workerSrc: '' },
}));

vi.mock('pdfjs-dist', () => {
  mocks.factory();
  return { getDocument: mocks.getDocument, GlobalWorkerOptions: mocks.GlobalWorkerOptions };
});

import {
  cancelPdfRender,
  classifyPdfError,
  disposePdfSession,
  openPdfDocument,
  renderPdfPage,
} from './pdf-preview';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

function setupLoading() {
  const pending = deferred<{ destroy: () => Promise<void>; loadingTask?: unknown }>();
  const started = deferred<void>();
  const task = { promise: pending.promise, destroy: vi.fn(async () => {}) };
  mocks.getDocument.mockImplementationOnce(() => {
    started.resolve();
    return task;
  });
  const proxy = { destroy: vi.fn(async () => {}) };
  return { pending, started: started.promise, task, proxy };
}

beforeEach(() => {
  mocks.getDocument.mockReset();
});

describe('pdf.js initialization', () => {
  it('imports lazily, shares pending imports and retries after a failed import', async () => {
    expect(mocks.factory).not.toHaveBeenCalled();
    const { loadPdfRenderer } = await import('./pdf-preview');
    expect(mocks.factory).not.toHaveBeenCalled();
    mocks.factory.mockImplementationOnce(() => { throw new Error('offline'); });
    const failed = loadPdfRenderer();
    expect(loadPdfRenderer()).toBe(failed);
    expect(await failed.catch(classifyPdfError)).toBe('module');
    expect(mocks.factory).toHaveBeenCalledTimes(1);
    const retry = loadPdfRenderer();
    expect(retry).not.toBe(failed);
    expect(loadPdfRenderer()).toBe(retry);
    await retry;
    expect(mocks.factory).toHaveBeenCalledTimes(2);
  });

  it('configures the unminified worker next to the exact package entry', async () => {
    const { loadPdfRenderer } = await import('./pdf-preview');
    await loadPdfRenderer();
    const require = createRequire(import.meta.url);
    const main = require.resolve('pdfjs-dist');
    const worker = require.resolve('pdfjs-dist/build/pdf.worker.mjs');
    expect(mocks.GlobalWorkerOptions.workerSrc).toMatch(/\/pdfjs-dist\/build\/pdf\.worker\.mjs$/);
    expect(main).toMatch(/[/\\]build[/\\]pdf\.mjs$/);
    expect(worker).toBe(resolve(dirname(main), 'pdf.worker.mjs'));
  });
});

describe('PDF document lifetime', () => {
  it('passes only owned bytes and local asset options, with code evaluation and range requests disabled', async () => {
    const { pending, proxy, task } = setupLoading();
    const data = new ArrayBuffer(8);
    const input = { data, url: '/api/file', httpHeaders: {}, withCredentials: true };
    const session = openPdfDocument(input);
    expect(() => openPdfDocument({ data })).toThrow(TypeError);
    pending.resolve(proxy);
    expect(await session.promise).toBe(proxy);
    const options = mocks.getDocument.mock.calls[0][0];
    expect(options.data.buffer).toBe(data);
    expect(options).toEqual({
      data: new Uint8Array(data),
      cMapUrl: expect.stringMatching(/\/pdfjs-dist\/cmaps\/$/),
      cMapPacked: true,
      standardFontDataUrl: expect.stringMatching(/\/pdfjs-dist\/standard_fonts\/$/),
      wasmUrl: expect.stringMatching(/\/pdfjs-dist\/wasm\/$/),
      isEvalSupported: false,
      useWasm: false,
      disableRange: true,
      disableStream: true,
      disableAutoFetch: true,
    });
    const disposal = disposePdfSession(session);
    expect(disposePdfSession(session)).toBe(disposal);
    await disposal;
    expect(proxy.destroy).toHaveBeenCalledTimes(1);
    expect(task.destroy).not.toHaveBeenCalled();
  });

  it('can dispose before the renderer resolves', async () => {
    const session = openPdfDocument({ data: new ArrayBuffer(8) });
    await disposePdfSession(session);
    expect(await session.promise.catch(classifyPdfError)).toBe('cancelled');
    expect(mocks.getDocument).not.toHaveBeenCalled();
  });

  it('destroys a pending task once and releases a late document without publishing it', async () => {
    const { pending, started, task, proxy } = setupLoading();
    const session = openPdfDocument({ data: new ArrayBuffer(8) });
    await started;
    await Promise.all([disposePdfSession(session), disposePdfSession(session)]);
    expect(task.destroy).toHaveBeenCalledTimes(1);
    expect(await session.promise.catch(classifyPdfError)).toBe('cancelled');
    pending.resolve(proxy);
    await pending.promise;
    expect(proxy.destroy).toHaveBeenCalledTimes(1);
  });

  it('does not destroy the same loading task twice when its proxy arrives after disposal', async () => {
    const { pending, started, task, proxy } = setupLoading();
    const session = openPdfDocument({ data: new ArrayBuffer(8) });
    await started;
    await session.dispose();
    pending.resolve({ ...proxy, loadingTask: task });
    expect(await session.promise.catch(classifyPdfError)).toBe('cancelled');
    expect(task.destroy).toHaveBeenCalledOnce();
    expect(proxy.destroy).not.toHaveBeenCalled();
  });

  it.each([
    ['PasswordException', 'password'],
    ['InvalidPDFException', 'invalid'],
    ['FormatError', 'invalid'],
    ['WorkerError', 'worker'],
    ['AbortException', 'cancelled'],
    ['RenderingCancelledException', 'cancelled'],
    ['Error', 'render'],
  ])('classifies %s and disposes the rejected task', async (name, kind) => {
    const { pending, started, task } = setupLoading();
    const session = openPdfDocument({ data: new ArrayBuffer(8) });
    await started;
    pending.reject(Object.assign(new Error(), { name }));
    expect(await session.promise.catch(classifyPdfError)).toBe(kind);
    await disposePdfSession(session);
    expect(task.destroy).toHaveBeenCalledTimes(1);
  });

  it('recognizes worker setup errors reported as ordinary Errors', () => {
    expect(classifyPdfError(new Error('Setting up fake worker failed: import failed'))).toBe('worker');
    expect(classifyPdfError(new Error('The API version does not match the Worker version'))).toBe('worker');
  });
});

function mockPage(rotate = 0) {
  const job = deferred<void>();
  const task = { cancel: vi.fn(), promise: job.promise };
  const page = {
    rotate,
    getViewport: vi.fn(({ rotation = rotate }: { rotation?: number }) => (
      rotation === 90 || rotation === 270 ? { width: 800, height: 600 } : { width: 600, height: 800 }
    )),
    render: vi.fn(() => task),
    cleanup: vi.fn(),
  };
  return { page: page as unknown as PDFPageProxy, task, job };
}

describe('PDF canvas lifetime', () => {
  it('swaps physical and CSS dimensions when the user rotates clockwise', async () => {
    const canvas = { style: {} } as HTMLCanvasElement;
    const { page, job } = mockPage();
    job.resolve();
    await renderPdfPage({ page, canvas, scale: 1, rotation: 90, devicePixelRatio: 2 });
    expect(page.getViewport).toHaveBeenCalledWith({ scale: 1, rotation: 90 });
    expect(page.render).toHaveBeenCalledWith(expect.objectContaining({
      viewport: { width: 800, height: 600 }, transform: [2, 0, 0, 2, 0, 0],
    }));
    expect(canvas).toMatchObject({ width: 1600, height: 1200, style: { width: '800px', height: '600px' } });
  });

  it('applies native rotation exactly once when the user leaves the page unrotated', async () => {
    const canvas = { style: {} } as HTMLCanvasElement;
    const { page, job } = mockPage(90);
    job.resolve();
    await renderPdfPage({ page, canvas, scale: 1, rotation: 0, devicePixelRatio: 2, maxCanvasPixels: 480_000 });
    expect(page.getViewport).toHaveBeenCalledWith({ scale: 1, rotation: 90 });
    expect(canvas).toMatchObject({ width: 800, height: 600, style: { width: '800px', height: '600px' } });
  });

  it('keeps the other rotated canvas rendering when one is cancelled', async () => {
    const canvasA = { style: {} } as HTMLCanvasElement;
    const canvasB = { style: {} } as HTMLCanvasElement;
    const a = mockPage();
    const b = mockPage(90);
    const first = renderPdfPage({ canvas: canvasA, page: a.page, scale: 1, rotation: 90 }).catch(classifyPdfError);
    const second = renderPdfPage({ canvas: canvasB, page: b.page, scale: 1, rotation: 270 });
    await Promise.resolve();
    const done = cancelPdfRender(canvasA);
    expect(a.task.cancel).toHaveBeenCalledOnce();
    expect(b.task.cancel).not.toHaveBeenCalled();
    expect(b.page.getViewport).toHaveBeenCalledWith({ scale: 1, rotation: 0 });
    a.job.resolve();
    b.job.resolve();
    await done;
    expect(await first).toBe('cancelled');
    await second;
    expect(canvasB).toMatchObject({ width: 600, height: 800 });
    expect(a.page.cleanup).toHaveBeenCalledOnce();
    expect(b.page.cleanup).toHaveBeenCalledOnce();
  });

  it('waits for cancellation, skips queued pages and keeps the latest render', async () => {
    const canvas = { style: {} } as HTMLCanvasElement;
    const first = mockPage();
    const skipped = mockPage();
    const last = mockPage();
    const old = renderPdfPage({ canvas, page: first.page, scale: 1 }).catch(classifyPdfError);
    await Promise.resolve();
    expect(first.page.render).toHaveBeenCalledOnce();
    const stale = renderPdfPage({ canvas, page: skipped.page, scale: 1 }).catch(classifyPdfError);
    const current = renderPdfPage({ canvas, page: last.page, scale: 2, devicePixelRatio: 3 });
    await Promise.resolve();
    expect(first.task.cancel).toHaveBeenCalledOnce();
    expect(last.page.render).not.toHaveBeenCalled();
    expect(canvas.width).toBe(600);
    first.job.resolve(); // 旧任务即使成功返回，也不能作为当前页发布。
    expect(await old).toBe('cancelled');
    expect(await stale).toBe('cancelled');
    expect(skipped.page.render).not.toHaveBeenCalled();
    last.job.resolve();
    await current;
    expect(last.page.getViewport).toHaveBeenCalledWith({ scale: 2, rotation: 0 });
    expect(last.page.render).toHaveBeenCalledWith(expect.objectContaining({
      canvas, transform: [2, 0, 0, 2, 0, 0],
    }));
    expect(canvas).toMatchObject({ width: 1200, height: 1600, style: { width: '600px', height: '800px' } });
    for (const { page } of [first, skipped, last]) expect(page.cleanup).toHaveBeenCalledOnce();
  });

  it('cancels explicitly on exit, isolates canvases and cleans up failures', async () => {
    const canvas = { style: {} } as HTMLCanvasElement;
    const otherCanvas = { style: {} } as HTMLCanvasElement;
    const a = mockPage();
    const b = mockPage();
    const first = renderPdfPage({ canvas, page: a.page, scale: 1 }).catch(classifyPdfError);
    const second = renderPdfPage({ canvas: otherCanvas, page: b.page, scale: 1 }).catch(classifyPdfError);
    await Promise.resolve();
    const done = cancelPdfRender(canvas);
    expect(a.task.cancel).toHaveBeenCalledOnce();
    expect(b.task.cancel).not.toHaveBeenCalled();
    a.job.reject(new Error('cancelled'));
    b.job.reject(new Error('canvas failed'));
    await done;
    expect(await first).toBe('cancelled');
    expect(await second).toBe('render');
    expect(a.page.cleanup).toHaveBeenCalledOnce();
    expect(b.page.cleanup).toHaveBeenCalledOnce();
  });
});
