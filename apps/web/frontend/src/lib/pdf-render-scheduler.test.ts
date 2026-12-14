// @vitest-environment jsdom
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { describe, expect, it, vi } from 'vitest';

import {
  createPdfRenderScheduler, type SchedulerOptions, type SchedulerUpdate,
} from './pdf-render-scheduler';
import { PDF_MAX_CANVAS_PIXELS } from './pdf-viewport';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

function pdfPage(pageNumber: number) {
  return { pageNumber, cleanup: vi.fn() } as unknown as PDFPageProxy;
}

function layout(visible: number[], overrides: Partial<SchedulerUpdate> = {}): SchedulerUpdate {
  return {
    pages: Array.from({ length: 8 }, (_, index) => ({ index, width: 10, height: 10, scale: 1, rotate: 0 })),
    visible, prefetch: [], userRotation: 0, devicePixelRatio: 1, budget: 800,
    residentLimit: 8, layoutVersion: 1, ...overrides,
  };
}

function setup(concurrency?: number, resolveContainer?: SchedulerOptions['resolveContainer']) {
  const container = document.createElement('div');
  const getPage = vi.fn(async (number: number) => pdfPage(number));
  const destroy = vi.fn();
  const renderPage = vi.fn<NonNullable<SchedulerOptions['renderPage']>>(async ({ canvas, maxCanvasPixels }) => {
    canvas.width = maxCanvasPixels;
    canvas.height = 1;
    canvas.style.width = canvas.style.height = '10px';
  });
  const cancelRender = vi.fn(async (_canvas: HTMLCanvasElement) => {});
  const onStateChange = vi.fn();
  const onPageError = vi.fn();
  const scheduler = createPdfRenderScheduler({
    container, document: { getPage, destroy } as unknown as PDFDocumentProxy,
    concurrency, resolveContainer, renderPage, cancelRender, onStateChange, onPageError,
  });
  const requests = () => getPage.mock.calls.map(([number]) => number);
  const canvases = () => Array.from(container.querySelectorAll('canvas'));
  const ready = async (call: number) => {
    await getPage.mock.results[call].value;
    await renderPage.mock.results[call].value;
  };
  return {
    scheduler, container, getPage, destroy, renderPage, cancelRender, onStateChange, onPageError,
    requests, canvases, ready,
  };
}

describe('PDF 渲染调度', () => {
  it('按页索引挂载画布，容器为空时仍跟踪并释放未挂载的画布', async () => {
    const slot = document.createElement('div');
    const { scheduler, ready, canvases, renderPage, cancelRender } = setup(2, index => index === 2 ? slot : null);
    scheduler.update(layout([2, 1]));
    await ready(1);
    const [mounted, detached] = renderPage.mock.calls.map(([args]) => args.canvas);
    expect(slot.firstChild).toBe(mounted);
    expect(mounted.dataset.pageIndex).toBe('2');
    expect(detached.parentElement).toBeNull();
    expect(canvases()).toHaveLength(0);
    expect(scheduler.getPageState(1)).toEqual({ kind: 'ready' });
    await scheduler.dispose();
    expect(slot.childElementCount).toBe(0);
    expect(cancelRender).toHaveBeenCalledWith(detached);
    expect([detached.width, detached.height]).toEqual([0, 0]);
  });

  it('按可见面积、预取距离排队，去重并把 getPage 与 render 合计限制在两条流水线', async () => {
    const { scheduler, getPage, renderPage, requests, canvases, onPageError } = setup();
    const loads = Array.from({ length: 4 }, () => deferred<PDFPageProxy>());
    const renders = Array.from({ length: 4 }, () => deferred<void>());
    let pipelines = 0;
    let rendering = 0;
    getPage.mockImplementation(number => {
      expect(++pipelines).toBeLessThanOrEqual(2);
      return loads[number - 1].promise;
    });
    renderPage.mockImplementation(async ({ page }) => {
      expect(++rendering).toBeLessThanOrEqual(2);
      expect(pipelines).toBeLessThanOrEqual(2);
      await renders[page.pageNumber - 1].promise;
      rendering--;
      pipelines--;
    });
    const next = layout([2, 0, 2], { prefetch: [0, 3, 1, 4], residentLimit: 4 });
    scheduler.update(next);
    expect(requests()).toEqual([3, 1]);
    expect(scheduler.getPageState(3)).toEqual({ kind: 'idle' });
    for (const index of [0, 2, 3, 1]) {
      loads[index].resolve(pdfPage(index + 1));
      await loads[index].promise;
      expect(rendering).toBe(index === 0 ? 1 : 2);
      if (index === 0) continue;
      scheduler.update(next);
      expect(canvases().length).toBeLessThanOrEqual(4);
      renders[index].resolve();
      await renderPage.mock.results.at(-1)!.value;
    }
    renders[0].resolve();
    await renderPage.mock.results[0].value;
    expect(requests()).toEqual([3, 1, 4, 2]);
    expect(pipelines).toBe(0);
    expect(canvases()).toHaveLength(4);
    expect(onPageError).not.toHaveBeenCalled();
    await scheduler.dispose();
  });

  it('快速滚动不提前归还 getPage 并发名额，丢弃未开始的旧队列', async () => {
    const { scheduler, getPage, requests, renderPage, onPageError } = setup();
    const pending = deferred<PDFPageProxy>();
    const failed = deferred<PDFPageProxy>();
    getPage.mockReturnValueOnce(pending.promise).mockReturnValueOnce(failed.promise);
    scheduler.update(layout([0, 1], { prefetch: [2] }));
    scheduler.update(layout([3], { prefetch: [4] }));
    scheduler.update(layout([6], { prefetch: [5] }));
    expect(requests()).toEqual([1, 2]);
    const stale = pdfPage(1);
    pending.resolve(stale);
    await pending.promise;
    expect(stale.cleanup).toHaveBeenCalledTimes(1);
    expect(requests()).toEqual([1, 2, 7]);
    failed.reject(new Error('late failure'));
    await failed.promise.catch(() => {});
    expect(requests()).toEqual([1, 2, 7, 6]);
    expect(onPageError).not.toHaveBeenCalled();
    expect(scheduler.getPageState(0)).toBeUndefined();
    await getPage.mock.results[3].value;
    await renderPage.mock.results[1].value;
    expect(scheduler.getPageState(6)).toEqual({ kind: 'ready' });
    await scheduler.dispose();
  });

  it('分配可见页与预取页的额度，零额度不进入 getPage，重复 update 不重复计账', async () => {
    const { scheduler, renderPage, requests, ready, canvases, cancelRender } = setup(4);
    const next = layout([1, 0], { prefetch: [2, 3], budget: 201 });
    scheduler.update(next);
    scheduler.update(next);
    await ready(2);
    expect(requests()).toEqual([2, 1, 4]);
    expect(renderPage.mock.calls.map(([args]) => args.maxCanvasPixels)).toEqual([100, 100, 1]);
    expect(canvases().reduce((sum, c) => sum + c.width * c.height, 0)).toBe(201);
    scheduler.update(layout([0], { budget: 0 }));
    await Promise.all(cancelRender.mock.results.map(r => r.value));
    expect(requests()).toEqual([2, 1, 4]);
    expect(canvases()).toHaveLength(0);
    await scheduler.dispose();
  });

  it('旧画布取消期间仍占像素，getPage 预留与画布分配共用预算', async () => {
    const { scheduler, getPage, renderPage, cancelRender, requests, ready, canvases } = setup(3);
    const cancel = deferred<void>();
    cancelRender.mockReturnValueOnce(cancel.promise);
    scheduler.update(layout([0], { budget: 200 }));
    await ready(0);
    const load = deferred<PDFPageProxy>();
    getPage.mockReturnValueOnce(load.promise);
    scheduler.update(layout([1, 2], { budget: 200 }));
    expect(requests()).toEqual([1, 2]);
    load.resolve(pdfPage(2));
    await ready(1);
    expect(requests()).toEqual([1, 2]);
    expect(canvases()).toHaveLength(2);
    const totals: number[] = [];
    renderPage.mockImplementationOnce(async ({ canvas, maxCanvasPixels }) => {
      canvas.width = maxCanvasPixels;
      canvas.height = 1;
      totals.push(canvases().reduce((sum, c) => sum + c.width * c.height, 0));
    });
    cancel.resolve();
    await cancel.promise;
    await ready(2);
    expect(totals).toEqual([200]);
    expect(requests()).toEqual([1, 2, 3]);
    await scheduler.dispose();
  });

  it('额度变化时重新分配，按每页尺寸、DPR 和单画布上限计算需求', async () => {
    const { scheduler, renderPage, cancelRender, ready } = setup();
    const next = layout([0, 1], { budget: 150, userRotation: 90, devicePixelRatio: 3 });
    next.pages[1].scale = 0.5;
    next.pages[1].rotate = 270;
    scheduler.update(next);
    await ready(1);
    expect(renderPage.mock.calls[1][0]).toMatchObject({
      rotation: 90, scale: 0.5, devicePixelRatio: 3, maxCanvasPixels: 75,
    });
    next.pages[1].width = 4096;
    next.pages[1].height = 2048;
    scheduler.update({ ...next, budget: PDF_MAX_CANVAS_PIXELS * 2 });
    await Promise.all(cancelRender.mock.results.map(r => r.value));
    await ready(3);
    expect(renderPage.mock.calls.slice(2).map(([args]) => args.maxCanvasPixels)).toEqual([400, PDF_MAX_CANVAS_PIXELS]);
    await scheduler.dispose();
  });

  it('下调预算和常驻上限时，旧画布逐个退出，额度足够后才接纳新页', async () => {
    const { scheduler, cancelRender, ready, requests, canvases } = setup();
    const first = deferred<void>();
    const second = deferred<void>();
    cancelRender.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    scheduler.update(layout([0, 1], { budget: 200, residentLimit: 2 }));
    await ready(1);
    const [a, b] = canvases();
    scheduler.update(layout([2], { budget: 50, residentLimit: 1 }));
    expect(requests()).toEqual([1, 2]);
    second.resolve();
    await second.promise;
    expect(canvases()).toEqual([a]);
    expect(b.width).toBe(0);
    expect(requests()).toEqual([1, 2]);
    first.resolve();
    await first.promise;
    expect(a.width).toBe(0);
    await ready(2);
    expect(requests()).toEqual([1, 2, 3]);
    expect(canvases().map(c => c.width * c.height)).toEqual([50]);
    await scheduler.dispose();
  });

  it('等待取消才释放常驻名额，期间同页重新进入视口会重新入队', async () => {
    const { scheduler, cancelRender, ready, requests, canvases } = setup();
    const cancel = deferred<void>();
    cancelRender.mockReturnValueOnce(cancel.promise);
    const next = layout([0], { residentLimit: 1 });
    scheduler.update(next);
    await ready(0);
    const [old] = canvases();
    scheduler.update({ ...next, visible: [1] });
    scheduler.update(next);
    expect(cancelRender).toHaveBeenCalledExactlyOnceWith(old);
    expect(canvases()).toEqual([old]);
    expect(old.width).toBe(100);
    expect(old.style.width).toBe('10px');
    expect(requests()).toEqual([1]);
    cancel.resolve();
    await cancel.promise;
    expect(old.parentElement).toBeNull();
    expect([old.width, old.height, old.style.width, old.style.height]).toEqual([0, 0, '', '']);
    await ready(1);
    expect(requests()).toEqual([1, 1]);
    expect(canvases()).toHaveLength(1);
    expect(canvases()[0]).not.toBe(old);
    expect(scheduler.getPageState(0)).toEqual({ kind: 'ready' });
    await scheduler.dispose();
  });
});

describe('页任务版本、失败和清理', () => {
  it('layoutVersion 变化后，迟到的 getPage 只 cleanup 一次，不覆盖已就绪的新版本', async () => {
    const { scheduler, getPage, renderPage, onStateChange, onPageError } = setup();
    const first = deferred<PDFPageProxy>();
    const stale = pdfPage(1);
    const latest = pdfPage(1);
    getPage.mockReturnValueOnce(first.promise).mockResolvedValueOnce(latest);
    scheduler.update(layout([0], { budget: 100, residentLimit: 1 }));
    scheduler.update(layout([0], { budget: 100, residentLimit: 1, layoutVersion: 2 }));
    await getPage.mock.results[1].value;
    await renderPage.mock.results[0].value;
    expect(scheduler.getPageState(0)).toEqual({ kind: 'ready' });
    onStateChange.mockClear();
    first.resolve(stale);
    await first.promise;
    expect(stale.cleanup).toHaveBeenCalledTimes(1);
    expect(latest.cleanup).not.toHaveBeenCalled();
    expect(renderPage).toHaveBeenCalledTimes(1);
    expect(renderPage.mock.calls[0][0].page).toBe(latest);
    expect(onStateChange).not.toHaveBeenCalled();
    expect(onPageError).not.toHaveBeenCalled();
    expect(scheduler.getPageState(0)).toEqual({ kind: 'ready' });
    await scheduler.dispose();
  });

  it.each(['resolve', 'reject'] as const)('同布局重试后旧 render 的 %s 不回调、不释放新画布', async outcome => {
    const { scheduler, getPage, renderPage, cancelRender, canvases, onPageError, onStateChange } = setup();
    const first = deferred<void>();
    const cancel = deferred<void>();
    renderPage.mockReturnValueOnce(first.promise);
    cancelRender.mockReturnValueOnce(cancel.promise);
    scheduler.update(layout([0]));
    await getPage.mock.results[0].value;
    const [old] = canvases();
    scheduler.retryPage(0);
    expect(cancelRender).toHaveBeenCalledExactlyOnceWith(old);
    expect(getPage).toHaveBeenCalledTimes(1);
    cancel.resolve();
    await cancel.promise;
    await renderPage.mock.results[1].value;
    const [current] = canvases();
    expect(current).not.toBe(old);
    onStateChange.mockClear();
    if (outcome === 'resolve') first.resolve();
    else first.reject(new Error('stale render'));
    await first.promise.catch(() => {});
    expect(canvases()).toEqual([current]);
    expect(current.width).toBe(100);
    expect(cancelRender).toHaveBeenCalledTimes(1);
    expect(onPageError).not.toHaveBeenCalled();
    expect(onStateChange).not.toHaveBeenCalled();
    expect(scheduler.getPageState(0)).toEqual({ kind: 'ready' });
    await scheduler.dispose();
  });

  it('getPage 失败标记为 load，retryPage 不再请求且不影响相邻页', async () => {
    const { scheduler, getPage, renderPage, requests, onPageError, canvases } = setup(1);
    getPage.mockRejectedValueOnce(Object.assign(new Error('bad page'), { name: 'FormatError' }));
    const next = layout([0, 1], { budget: 200, residentLimit: 2 });
    scheduler.update(next);
    await getPage.mock.results[0].value.catch(() => {});
    await getPage.mock.results[1].value;
    await renderPage.mock.results[0].value;
    const failure = { kind: 'error', error: 'invalid', stage: 'load' };
    expect(scheduler.getPageState(0)).toEqual(failure);
    expect(scheduler.getPageState(1)).toEqual({ kind: 'ready' });
    expect(onPageError).toHaveBeenCalledExactlyOnceWith({ index: 0, kind: 'invalid' });
    scheduler.update(next);
    scheduler.retryPage(0);
    expect(scheduler.getPageState(0)).toEqual(failure);
    expect(requests()).toEqual([1, 2]);
    expect(canvases()).toHaveLength(1);
    await scheduler.dispose();
  });

  it('渲染失败标记为 render，retryPage 复用页对象重绘且不重新 getPage', async () => {
    const { scheduler, renderPage, destroy, requests, onPageError, canvases, ready } = setup(1);
    renderPage.mockRejectedValueOnce(Object.assign(new Error('bad render'), { name: 'FormatError' }));
    const next = layout([0, 1], { budget: 200, residentLimit: 2 });
    scheduler.update(next);
    await ready(0).catch(() => {});
    await ready(1);
    expect(scheduler.getPageState(0)).toEqual({ kind: 'error', error: 'invalid', stage: 'render' });
    expect(scheduler.getPageState(1)).toEqual({ kind: 'ready' });
    expect(onPageError).toHaveBeenCalledExactlyOnceWith({ index: 0, kind: 'invalid' });
    const [neighbor] = canvases();
    scheduler.update(next);
    scheduler.retryPage(0);
    await renderPage.mock.results[2].value;
    expect(renderPage.mock.calls[2][0].page).toBe(renderPage.mock.calls[0][0].page);
    expect(scheduler.getPageState(0)).toEqual({ kind: 'ready' });
    expect(requests()).toEqual([1, 2]);
    expect(canvases()).toEqual([neighbor, renderPage.mock.calls[2][0].canvas]);
    await scheduler.dispose();
    expect(destroy).not.toHaveBeenCalled();
  });

  it.each(['AbortError', 'RenderingCancelledException'])('有效任务收到 %s 时只自动入队一次并成功', async name => {
    const { scheduler, getPage, renderPage, onPageError, onStateChange, canvases, cancelRender } = setup(1);
    const released = deferred<void>();
    cancelRender.mockReturnValueOnce(released.promise);
    renderPage.mockRejectedValueOnce(new DOMException('aborted', name));
    scheduler.update(layout([0], { residentLimit: 1, budget: 100 }));
    await getPage.mock.results[0].value;
    await renderPage.mock.results[0].value.catch(() => {});
    expect(scheduler.getPageState(0)).toEqual({ kind: 'idle' });
    expect(renderPage).toHaveBeenCalledOnce();
    released.resolve();
    await released.promise;
    await renderPage.mock.results[1].value;
    expect(onStateChange.mock.calls.map(([state]) => state.kind)).toEqual(['loading', 'idle', 'loading', 'ready']);
    expect(onPageError).not.toHaveBeenCalled();
    expect(getPage).toHaveBeenCalledOnce();
    expect(canvases()).toEqual([renderPage.mock.calls[1][0].canvas]);
    await scheduler.dispose();
  });

  it('连续两次取消后停止自动入队，进入可手动重试的 render 错误', async () => {
    const { scheduler, getPage, renderPage, cancelRender, onPageError, canvases } = setup(1);
    const error = new DOMException('aborted', 'AbortError');
    renderPage.mockRejectedValueOnce(error).mockRejectedValueOnce(error);
    const next = layout([0], { residentLimit: 1, budget: 100 });
    scheduler.update(next);
    await getPage.mock.results[0].value;
    for (const attempt of [0, 1]) {
      await renderPage.mock.results[attempt].value.catch(() => {});
      await cancelRender.mock.results[attempt].value;
    }
    scheduler.update(next);
    expect(renderPage).toHaveBeenCalledTimes(2);
    expect(scheduler.getPageState(0)).toEqual({ kind: 'error', error: 'cancelled', stage: 'render' });
    expect(onPageError).toHaveBeenCalledExactlyOnceWith({ index: 0, kind: 'cancelled' });
    expect(canvases()).toHaveLength(0);
    scheduler.retryPage(0);
    await renderPage.mock.results[2].value;
    expect(getPage).toHaveBeenCalledOnce();
    expect(scheduler.getPageState(0)).toEqual({ kind: 'ready' });
    await scheduler.dispose();
  });

  it('已移出视口的任务取消时静默退出，不重新入队', async () => {
    const { scheduler, getPage, renderPage, onPageError, onStateChange } = setup(1);
    const job = deferred<void>();
    renderPage.mockReturnValueOnce(job.promise);
    scheduler.update(layout([0]));
    await getPage.mock.results[0].value;
    scheduler.update(layout([]));
    onStateChange.mockClear();
    job.reject(new DOMException('stale', 'AbortError'));
    await job.promise.catch(() => {});
    expect(onStateChange).not.toHaveBeenCalled();
    expect(onPageError).not.toHaveBeenCalled();
    expect(renderPage).toHaveBeenCalledOnce();
    expect(scheduler.getPageState(0)).toBeUndefined();
    await scheduler.dispose();
  });

  it('默认渲染器只合并一次原生旋转，dispose 等待在途渲染退出并只 cleanup 一次', async () => {
    const container = document.createElement('div');
    const sibling = container.appendChild(document.createElement('span'));
    const started = deferred<void>();
    const task = deferred<void>();
    const cancel = vi.fn();
    const page = {
      rotate: 90,
      getViewport: vi.fn(() => ({ width: 10, height: 10 })),
      render: vi.fn(() => {
        started.resolve();
        return { promise: task.promise, cancel };
      }),
      cleanup: vi.fn(),
    };
    const onStateChange = vi.fn();
    const onPageError = vi.fn();
    const scheduler = createPdfRenderScheduler({
      container, document: { getPage: async () => page } as unknown as PDFDocumentProxy,
      onStateChange, onPageError,
    });
    const next = layout([0], { userRotation: 90 });
    next.pages[0].rotate = 90;
    scheduler.update(next);
    await started.promise;
    expect(page.getViewport).toHaveBeenCalledExactlyOnceWith({ scale: 1, rotation: 180 });
    const canvas = container.querySelector('canvas')!;
    expect([canvas.width, canvas.height]).toEqual([10, 10]);
    onStateChange.mockClear();
    const disposal = scheduler.dispose();
    expect(scheduler.dispose()).toBe(disposal);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(canvas.parentElement).toBe(container);
    task.resolve();
    await disposal;
    expect(page.cleanup).toHaveBeenCalledTimes(1);
    expect([canvas.width, canvas.height, canvas.style.width, canvas.style.height]).toEqual([0, 0, '', '']);
    expect([...container.children]).toEqual([sibling]);
    expect(onStateChange).not.toHaveBeenCalled();
    expect(onPageError).not.toHaveBeenCalled();
  });

  it('自定义取消器拒绝时仍等待写入退出，dispose 期间不能同步重新入队', async () => {
    const { scheduler, getPage, renderPage, cancelRender, requests, canvases, onPageError } = setup();
    const render = deferred<void>();
    renderPage.mockReturnValueOnce(render.promise);
    cancelRender.mockImplementationOnce(async () => {
      scheduler.update(layout([1]));
      throw new Error('cancel failed');
    });
    scheduler.update(layout([0]));
    await getPage.mock.results[0].value;
    const disposal = scheduler.dispose();
    await cancelRender.mock.results[0].value.catch(() => {});
    expect(requests()).toEqual([1]);
    expect(canvases()).toHaveLength(1);
    render.reject(new Error('late render failure'));
    await disposal;
    expect(canvases()).toHaveLength(0);
    expect(onPageError).not.toHaveBeenCalled();
  });

  it('dispose 清空队列，忽略后续 update、retry 以及迟到的 getPage 成功和失败', async () => {
    const { scheduler, getPage, renderPage, onStateChange, onPageError, requests } = setup();
    const first = deferred<PDFPageProxy>();
    const second = deferred<PDFPageProxy>();
    getPage.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    scheduler.update(layout([0, 1, 2]));
    onStateChange.mockClear();
    const disposal = scheduler.dispose();
    expect(scheduler.dispose()).toBe(disposal);
    await disposal;
    scheduler.update(layout([3]));
    scheduler.retryPage(1);
    const stale = pdfPage(1);
    first.resolve(stale);
    second.reject(new Error('late failure'));
    await Promise.allSettled([first.promise, second.promise]);
    expect(stale.cleanup).toHaveBeenCalledTimes(1);
    expect(requests()).toEqual([1, 2]);
    expect(scheduler.getPageState(0)).toBeUndefined();
    expect(renderPage).not.toHaveBeenCalled();
    expect(onStateChange).not.toHaveBeenCalled();
    expect(onPageError).not.toHaveBeenCalled();
  });
});
