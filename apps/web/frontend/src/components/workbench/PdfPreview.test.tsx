// @vitest-environment jsdom
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as runtime from '../../lib/pdf-preview';
import {
  PDF_DOCUMENT_CANVAS_PIXELS_DESKTOP, PDF_DOCUMENT_CANVAS_PIXELS_MOBILE, PDF_MAX_CANVAS_PIXELS,
} from '../../lib/pdf-viewport';
import { PdfPreview } from './PdfPreview';

const getDocument = vi.hoisted(() => vi.fn());
vi.mock('pdfjs-dist', () => ({ getDocument, GlobalWorkerOptions: { workerSrc: '' } }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

interface PageOptions {
  width?: number;
  height?: number;
  rotate?: number;
  job?: Promise<void>;
}

function fakePage(pageNumber: number, { width = 600, height = 800, rotate = 0, job = Promise.resolve() }: PageOptions = {}) {
  const cancel = vi.fn();
  return {
    pageNumber, rotate, cancel, cleanup: vi.fn(),
    getViewport: vi.fn(({ scale, rotation = rotate }: { scale: number; rotation?: number }) => {
      const swap = rotation % 180 !== 0;
      return { width: (swap ? height : width) * scale, height: (swap ? width : height) * scale };
    }),
    render: vi.fn(({ canvas }: { canvas: HTMLCanvasElement }) => ({
      // 取消后仍可能写入，直到任务真正退出。
      promise: job.then(() => { canvas.dataset.painted = String(pageNumber); }), cancel,
    })),
  };
}

type Page = ReturnType<typeof fakePage>;
function fakeDocument(numPages = 3, sizes: Record<number, PageOptions> = {}) {
  const pages = Array.from({ length: numPages }, (_, i) => fakePage(i + 1, sizes[i + 1]));
  const pending = new Map<number, Promise<Page>>();
  const failures = new Map<number, Error>();
  return {
    numPages, pages, pending, failures,
    getPage: vi.fn(async (number: number) => {
      const error = failures.get(number);
      if (error) throw error;
      return pending.get(number) ?? pages[number - 1];
    }),
    destroy: vi.fn(async () => {}),
  };
}

function open(promise: Promise<ReturnType<typeof fakeDocument>>) {
  getDocument.mockReturnValueOnce({ promise, destroy: vi.fn(async () => {}) });
  return runtime.openPdfDocument({ data: new ArrayBuffer(8) });
}

function mount(pdf = fakeDocument(), mobile = false) {
  const session = open(Promise.resolve(pdf));
  const props = { session, fileName: '示例.pdf', mobile, onError: vi.fn(), onRetry: vi.fn() };
  const view = render(<PdfPreview {...props} />);
  return { ...view, props, pdf };
}

const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const scale = () => screen.getByTestId('page-file-preview-pdf-scale').textContent;
const viewport = () => screen.getByTestId('page-file-preview-pdf-viewport');
const slot = (number: number) => viewport().querySelector<HTMLElement>(`div[data-page-index="${number - 1}"]`)!;
const canvas = (number = 1) => slot(number).querySelector('canvas')!;
const allCanvases = () => [...viewport().querySelectorAll('canvas')];
const flush = () => act(async () => {});
const click = async (name: string) => { fireEvent.click(button(name)); await flush(); };
const rotate = () => click('顺时针旋转 90°');
const frames = new Map<number, FrameRequestCallback>();
const observers = new Map<Element, ResizeObserverCallback>();
let width: number;
let height: number;

async function frame() {
  await act(async () => {
    const callbacks = [...frames.values()];
    frames.clear();
    callbacks.forEach(callback => callback(0));
  });
}
function scroll(top: number, left = 0) {
  fireEvent.scroll(viewport(), { target: { scrollTop: top, scrollLeft: left } });
}
async function move(top: number, left = 0) { scroll(top, left); await frame(); }
async function resize(nextWidth: number, nextHeight = height) {
  width = nextWidth;
  height = nextHeight;
  const element = viewport();
  observers.get(element)!([{
    target: element, contentRect: new DOMRect(0, 0, width, height),
    borderBoxSize: [], contentBoxSize: [], devicePixelContentBoxSize: [],
  }], {} as ResizeObserver);
  await frame();
}
function expectNear(actual: number, expected: number) {
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(2);
}

beforeEach(() => {
  getDocument.mockReset();
  width = 300;
  height = 200;
  let id = 0;
  frames.clear();
  observers.clear();
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => height);
  for (const prop of ['scrollTop', 'scrollLeft'] as const) {
    const offsets = new WeakMap<Element, number>();
    vi.spyOn(Element.prototype, prop, 'get').mockImplementation(function (this: Element) { return offsets.get(this) ?? 0; });
    vi.spyOn(Element.prototype, prop, 'set').mockImplementation(function (this: Element, n) { offsets.set(this, n); });
  }
  vi.stubGlobal('devicePixelRatio', 3);
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.set(++id, callback); return id; });
  vi.stubGlobal('cancelAnimationFrame', (handle: number) => frames.delete(handle));
  vi.stubGlobal('ResizeObserver', class {
    callback: ResizeObserverCallback;
    constructor(callback: ResizeObserverCallback) { this.callback = callback; }
    observe(element: Element) { observers.set(element, this.callback); }
    disconnect() { observers.forEach((fn, element) => { if (fn === this.callback) observers.delete(element); }); }
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('PdfPreview', () => {
  it('区分模块、解析、首屏加载和绘制阶段，StrictMode 下首页只取一次并绘制一次', async () => {
    const parsing = deferred<ReturnType<typeof fakeDocument>>();
    const loading = deferred<Page>();
    const painting = deferred<void>();
    const pdf = fakeDocument(100, { 1: { job: painting.promise } });
    pdf.pending.set(1, loading.promise);
    const session = open(parsing.promise);
    render(<StrictMode><PdfPreview session={session} fileName="示例.pdf" mobile={false} /></StrictMode>);
    const status = () => screen.getByTestId('page-file-preview-pdf-loading').textContent;
    expect(status()).toContain('加载 PDF 模块');
    expect(scale()).toBe('—');
    expect(button('放大').disabled).toBe(true);
    expect(screen.queryByRole('progressbar')).toBeNull();
    await flush();
    expect(status()).toContain('解析文档');
    await act(async () => parsing.resolve(pdf));
    expect(status()).toContain('加载首屏');
    await act(async () => loading.resolve(pdf.pages[0]));
    expect(status()).toContain('渲染页面');
    expect(pdf.getPage).toHaveBeenCalledExactlyOnceWith(1);
    expect(slot(100).style.height).toBe('400px');
    await act(async () => painting.resolve());
    expect(screen.queryByTestId('page-file-preview-pdf-loading')).toBeNull();
    expect(canvas().getAttribute('aria-label')).toBe('示例.pdf');
    expect(canvas().getAttribute('aria-description')).toBe('第 1 页');
    expect(allCanvases()).toHaveLength(1);
    expect(pdf.pages[0].render).toHaveBeenCalledOnce();
    expect(pdf.pages[0].cleanup).toHaveBeenCalledOnce();
  });

  it('跨页滚动每帧只处理最后的目标，按需绘制，无翻页、页码、输入框与校验提示', async () => {
    const { pdf } = mount(fakeDocument(30));
    await flush();
    scroll(408 * 6);
    scroll(408 * 19);
    expect(frames.size).toBe(1);
    expect(pdf.getPage).toHaveBeenCalledOnce();
    await frame();
    expect(canvas(20).dataset.painted).toBe('20');
    expect(canvas(1)).toBeNull();
    expect(pdf.pages[6].render).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /上一页|下一页|确认跳转/ })).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('spinbutton')).toBeNull();
    expect(screen.getByTestId('page-file-preview-pdf').querySelector('input')).toBeNull();
    expect(screen.getByTestId('page-file-preview-pdf').textContent).not.toMatch(/\d+\s*\/\s*\d+|第\s*\d+\s*页|页码/);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('适应宽度随尺寸变化，手动缩放不因窗口宽度重绘，切回适应后使用新宽度', async () => {
    const { pdf } = mount();
    await flush();
    expect(scale()).toBe('50%');
    expect(canvas().style.width).toBe('300px');
    expect([canvas().width, canvas().height]).toEqual([600, 800]);
    await resize(450);
    expect(scale()).toBe('75%');
    expect(canvas().style.width).toBe('450px');
    await click('放大');
    expect(scale()).toBe('100%');
    await click('缩小');
    expect(scale()).toBe('75%');
    await click('100%');
    expect(canvas().style.width).toBe('600px');
    const calls = pdf.getPage.mock.calls.length;
    await resize(240);
    expect(pdf.getPage).toHaveBeenCalledTimes(calls);
    await click('适应宽度');
    expect(scale()).toBe('40%');
    expect(canvas().style.width).toBe('240px');
  });

  it('超出像素预算只降低画布分辨率，保留布局尺寸和 25% 到 400% 的手动范围', async () => {
    mount(fakeDocument(1, { 1: { width: 4096, height: 2048 } }));
    await flush();
    await click('100%');
    for (let i = 0; i < 12; i++) fireEvent.click(button('放大'));
    await flush();
    expect(button('放大').disabled).toBe(true);
    expect(scale()).toBe('400%');
    expect(canvas().style.width).toBe('16384px');
    expect(canvas().style.height).toBe('8192px');
    expect(canvas().width * canvas().height).toBe(PDF_MAX_CANVAS_PIXELS);
    await click('100%');
    for (let i = 0; i < 3; i++) fireEvent.click(button('缩小'));
    await flush();
    expect(scale()).toBe('25%');
    expect(button('缩小').disabled).toBe(true);
  });

  it('快速滚动再缩放使旧绘制失效，等待同页旧任务退出后安全重绘', async () => {
    const painting = deferred<void>();
    const pdf = fakeDocument(8, { 5: { job: painting.promise } });
    const { props } = mount(pdf);
    await flush();
    await move(408 * 4 + 40);
    const old = canvas(5);
    const page = pdf.pages[4];
    await click('放大');
    await click('100%');
    expect(page.cancel).toHaveBeenCalledOnce();
    expect(page.cleanup).not.toHaveBeenCalled();
    expect(page.render).toHaveBeenCalledOnce();
    expect(old.width).toBeGreaterThan(0);
    await act(async () => painting.resolve());
    expect(page.cleanup.mock.invocationCallOrder[0]).toBeLessThan(page.render.mock.invocationCallOrder[1]);
    expect([old.width, old.height]).toEqual([0, 0]);
    expect(canvas(5)).not.toBe(old);
    expect(canvas(5).dataset.painted).toBe('5');
    expect(canvas(5).style.width).toBe('600px');
    expect(props.onError).not.toHaveBeenCalled();
  });

  it('迟到的 getPage 只清理，不更改当前视口或报错', async () => {
    const pending = deferred<Page>();
    const { pdf, props } = mount(fakeDocument(10));
    pdf.pending.set(3, pending.promise);
    await flush();
    await move(408 * 2);
    expect(scale()).toBe('—');
    await move(408 * 8);
    expect(scale()).toBe('50%');
    const current = canvas(9);
    const stale = fakePage(3, { height: 1700 });
    await act(async () => pending.resolve(stale));
    expect(stale.cleanup).toHaveBeenCalledOnce();
    expect(stale.render).not.toHaveBeenCalled();
    expect(canvas(9)).toBe(current);
    expect(current.dataset.painted).toBe('9');
    expect(viewport().scrollTop).toBe(408 * 8);
    expect(screen.queryByTestId('page-file-preview-pdf-loading')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(props.onError).not.toHaveBeenCalled();
  });

  it('中间页加载失败显示重新加载文档，点击触发 onRetry', async () => {
    height = 1050;
    const pdf = fakeDocument(3);
    pdf.failures.set(2, new Error('bad page'));
    const { props } = mount(pdf);
    await flush();
    const middle = within(slot(2));
    expect(middle.getByRole('alert').textContent).toContain('此页无法加载');
    expect(middle.queryByRole('button', { name: '重试' })).toBeNull();
    expect([canvas(1), canvas(3)].map(c => c.dataset.painted)).toEqual(['1', '3']);
    fireEvent.click(middle.getByRole('button', { name: '重新加载文档' }));
    expect(props.onRetry).toHaveBeenCalledOnce();
    expect(pdf.getPage).toHaveBeenCalledTimes(3);
    expect(props.onError).not.toHaveBeenCalled();
  });

  it('中间页渲染失败只重绘本页，不调用 onRetry', async () => {
    height = 1050;
    const pdf = fakeDocument(3);
    const page = pdf.pages[1];
    page.render.mockImplementationOnce(() => ({ promise: Promise.reject(new Error('bad canvas')), cancel: page.cancel }));
    const { props } = mount(pdf);
    await flush();
    expect(within(slot(2)).getByRole('alert').textContent).toContain('此页渲染失败');
    const before = [canvas(1), canvas(3)];
    expect(before.map(c => c.dataset.painted)).toEqual(['1', '3']);
    await click('重试');
    expect(canvas(2).dataset.painted).toBe('2');
    expect(canvas(1)).toBe(before[0]);
    expect(canvas(3)).toBe(before[1]);
    expect(pdf.pages.map(p => p.render.mock.calls.length)).toEqual([1, 2, 1]);
    expect(pdf.getPage).toHaveBeenCalledTimes(3);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(props.onRetry).not.toHaveBeenCalled();
    expect(props.onError).not.toHaveBeenCalled();
  });

  it.each([
    ['PdfModuleLoadError', 'module', 'PDF 预览组件加载失败，可重试或下载文件查看'],
    ['WorkerError', 'worker', '当前环境无法启动 PDF 渲染器，请下载文件查看'],
    ['PasswordException', 'password', '此 PDF 已加密，无法在线预览，请下载后打开'],
    ['InvalidPDFException', 'invalid', 'PDF 文件损坏或格式不正确'],
  ])('正确映射 %s，下载入口交给外层', async (name, kind, message) => {
    const pending = deferred<ReturnType<typeof fakeDocument>>();
    const session = open(pending.promise);
    const onError = vi.fn();
    const onRetry = vi.fn();
    render(<PdfPreview session={session} fileName="失败.pdf" mobile={false} onError={onError} onRetry={onRetry} />);
    await flush();
    await act(async () => pending.reject(Object.assign(new Error(), { name })));
    expect(screen.getByRole('alert').textContent).toContain(message);
    expect(onError).toHaveBeenCalledExactlyOnceWith(kind, message);
    expect(screen.queryByRole('button', { name: /下载/ })).toBeNull();
    if (kind === 'module') {
      fireEvent.click(button('重试'));
      expect(onRetry).toHaveBeenCalledOnce();
    } else {
      expect(screen.queryByRole('button', { name: '重试' })).toBeNull();
    }
  });

  it('首页加载失败保留其他页，新会话修正估算尺寸', async () => {
    height = 700;
    const pdf = fakeDocument();
    pdf.failures.set(1, new Error('page unavailable'));
    const { props, rerender } = mount(pdf);
    await flush();
    expect(within(slot(1)).getByRole('alert').textContent).toContain('此页无法加载');
    expect(canvas(2).dataset.painted).toBe('2');
    await click('重新加载文档');
    expect(props.onRetry).toHaveBeenCalledOnce();
    rerender(<PdfPreview {...props} session={open(Promise.resolve(fakeDocument()))} />);
    await flush();
    expect(canvas().dataset.painted).toBe('1');
    expect(slot(1).style.height).toBe('400px');
    expect(props.onError).not.toHaveBeenCalled();
  });

  it('有效绘制意外取消后自动重绘，成功后清除加载态', async () => {
    const painting = deferred<void>();
    const pdf = fakeDocument(3);
    pdf.pages[0].render.mockReturnValueOnce({ promise: painting.promise, cancel: vi.fn() });
    const { props } = mount(pdf);
    await flush();
    await act(async () => painting.reject({ name: 'RenderingCancelledException' }));
    expect(pdf.pages[0].cleanup).toHaveBeenCalledTimes(2);
    expect(pdf.getPage).toHaveBeenCalledOnce();
    expect(canvas().dataset.painted).toBe('1');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByTestId('page-file-preview-pdf-loading')).toBeNull();
    expect(props.onError).not.toHaveBeenCalled();
  });

  it('同一会话更新文件名时保留旋转、缩放和位置，已有和新画布都使用新名称', async () => {
    const { props, rerender } = mount(fakeDocument(8));
    await flush();
    await click('100%');
    await rotate();
    await move(608 * 2 + 60, 100);
    const current = canvas(3);
    rerender(<PdfPreview {...props} fileName="新名称.pdf" />);
    await flush();
    expect(canvas(3)).toBe(current);
    expect(current.getAttribute('aria-label')).toBe('新名称.pdf');
    expect([viewport().scrollTop, viewport().scrollLeft]).toEqual([608 * 2 + 60, 100]);
    await move(608 * 5 + 60);
    expect(canvas(6).style.width).toBe('800px');
    expect(canvas(6).getAttribute('aria-label')).toBe('新名称.pdf');
  });

  it('换文档回到顶部、适应宽度、零旋转，旧会话的失败被隔离', async () => {
    const { pdf, props, rerender } = mount(fakeDocument(10));
    await flush();
    await click('100%');
    await rotate();
    const pending = deferred<Page>();
    pdf.pending.set(6, pending.promise);
    await move(608 * 5 + 50, 120);
    expect(pdf.getPage).toHaveBeenCalledWith(6);
    const next = fakeDocument(5);
    rerender(<PdfPreview {...props} session={open(Promise.resolve(next))} />);
    await flush();
    await act(async () => pending.reject(new Error('stale page')));
    expect([viewport().scrollTop, viewport().scrollLeft]).toEqual([0, 0]);
    expect(button('适应宽度').getAttribute('aria-pressed')).toBe('true');
    expect(next.pages[0].getViewport).toHaveBeenLastCalledWith({ scale: 0.5, rotation: 0 });
    expect(scale()).toBe('50%');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(props.onError).not.toHaveBeenCalled();
    expect(pdf.destroy).not.toHaveBeenCalled();
  });

  it('换会话取消全部旧绘制，旧画布清空且不干扰新会话的独立画布', async () => {
    height = 580;
    const painting = deferred<void>();
    const pdf = fakeDocument(2, { 1: { job: painting.promise }, 2: { job: painting.promise } });
    const { props, rerender } = mount(pdf);
    await flush();
    const old = allCanvases();
    expect(old).toHaveLength(2);
    const next = fakeDocument(1, { 1: { height: 1200 } });
    rerender(<PdfPreview {...props} session={open(Promise.resolve(next))} />);
    await flush();
    for (const page of pdf.pages) expect(page.cancel).toHaveBeenCalledOnce();
    const fresh = canvas();
    expect(old).not.toContain(fresh);
    expect(fresh.height).toBe(1200);
    await act(async () => painting.resolve());
    for (const c of old) expect([c.width, c.height, c.isConnected]).toEqual([0, 0, false]);
    expect(canvas()).toBe(fresh);
    expect(fresh.classList.contains('invisible')).toBe(false);
    expect(props.onError).not.toHaveBeenCalled();
    expect(pdf.destroy).not.toHaveBeenCalled();
  });

  it('卸载断开监听并取消帧，全部画布等待任务退出后归零，外层保留会话', async () => {
    height = 580;
    const painting = deferred<void>();
    const { pdf, props, unmount } = mount(fakeDocument(2, { 1: { job: painting.promise } }));
    const dispose = vi.spyOn(props.session, 'dispose');
    await flush();
    const old = allCanvases();
    const element = viewport();
    scroll(20);
    expect(frames.size).toBe(1);
    unmount();
    fireEvent.scroll(element);
    expect(frames.size).toBe(0);
    expect(observers.size).toBe(0);
    expect(pdf.pages[0].cancel).toHaveBeenCalledOnce();
    expect(old[0].width).toBeGreaterThan(0);
    await act(async () => painting.resolve());
    expect(pdf.pages[0].cleanup).toHaveBeenCalledOnce();
    expect(old).toHaveLength(2);
    for (const c of old) expect([c.width, c.height]).toEqual([0, 0]);
    expect(dispose).not.toHaveBeenCalled();
    expect(pdf.destroy).not.toHaveBeenCalled();
    expect(props.onError).not.toHaveBeenCalled();
  });

  it('手机端连续滚动、六项工具栏、方向与尺寸变化及放大后横向滚动', async () => {
    mount(fakeDocument(8), true);
    await flush();
    const toolbar = screen.getByRole('group', { name: 'PDF 缩放' });
    expect(toolbar.children).toHaveLength(6);
    for (const name of ['放大', '缩小', '顺时针旋转 90°', '适应宽度', '100%']) {
      expect(within(toolbar).getByRole('button', { name })).toBeTruthy();
    }
    expect(within(toolbar).getByLabelText('当前比例').textContent).toBe('50%');
    await move(408 * 2 + 40);
    expect(canvas(3).dataset.painted).toBe('3');
    width = 600;
    fireEvent(window, new Event('orientationchange'));
    await frame();
    expect(canvas(3).style.width).toBe('600px');
    width = 360;
    fireEvent(window, new Event('resize'));
    await frame();
    expect(canvas(3).style.width).toBe('360px');
    await click('放大');
    expect(canvas(3).style.width).toBe('510px');
    expect(viewport().classList.contains('overflow-auto')).toBe(true);
    await move(viewport().scrollTop, 100);
    expect(viewport().scrollLeft).toBe(100);
  });

  it.each([false, true])('视口增高前浏览器先钳制 scrollTop，保持原阅读中心（提前滚动事件=%s）', async earlyScroll => {
    height = 400;
    mount(fakeDocument(1, { 1: { width: 300, height: 2000 } }));
    await flush();
    const element = viewport();
    const content = slot(1).parentElement!;
    let offset = 0;
    // jsdom 不计算滚动上限，模拟浏览器对每次写入的钳制。
    Object.defineProperty(element, 'scrollTop', {
      configurable: true,
      get: () => offset,
      set(value: number) {
        const extent = Math.max(parseFloat(content.style.height), parseFloat(content.style.minHeight) || 0);
        offset = Math.max(0, Math.min(value, extent - height));
      },
    });
    await move(1600);
    const center = element.scrollTop + height / 2;
    expect(center).toBe(1800);
    height = 800;
    element.scrollTop = 1600;
    expect(element.scrollTop).toBe(1200);
    if (earlyScroll) await move(1200);
    await resize(width, height);
    expectNear(element.scrollTop + height / 2, center);
    await move(1100);
    expect(content.style.minHeight).toBe('');
  });

  it('视口同时增宽增高时从钳制前的页内比例恢复中心', async () => {
    height = 400;
    mount(fakeDocument(1, { 1: { width: 300, height: 2000 } }));
    await flush();
    await move(1600);
    viewport().scrollTop = 1200;
    await resize(600, 800);
    expectNear(viewport().scrollTop + height / 2, 1800 * 2);
    expect(slot(1).parentElement!.style.minHeight).toBe('');
  });

  it('锚点页切换后取该页实际比例，原生旋转只计入一次，缩放和尺寸变化保持中心内容', async () => {
    mount(fakeDocument(5, { 3: { width: 800, height: 1200, rotate: 90 } }));
    await flush();
    await move(816 + 80);
    expect(scale()).toBe('25%');
    expect(slot(3).style.height).toBe('200px');
    expect(canvas(3).style.height).toBe('200px');
    expectNear(viewport().scrollTop, 816 + 90 - 100);
    await click('放大');
    expect(scale()).toBe('50%');
    expectNear(viewport().scrollTop, 816 + 180 - 100);
    await resize(400, 240);
    expectNear(viewport().scrollTop, 816 + 180 - 120);
    expectNear(viewport().scrollLeft, 100);
  });

  it('前序页异步取得真实尺寸时补偿高度差，沿用用户最新滚动位置', async () => {
    const pending = deferred<Page>();
    const { pdf } = mount(fakeDocument(10, { 3: { height: 1200 } }));
    pdf.pending.set(3, pending.promise);
    await flush();
    await move(408 * 3 + 40);
    expect(pdf.getPage).toHaveBeenCalledWith(3);
    const current = canvas(4);
    scroll(408 * 3 + 90);
    await act(async () => pending.resolve(pdf.pages[2]));
    await frame();
    expect(slot(3).style.height).toBe('600px');
    expectNear(viewport().scrollTop, 408 * 3 + 90 + 200);
    expect(canvas(4)).toBe(current);
    expect(pdf.pages[2].getViewport.mock.calls.filter(([args]) => args.rotation === undefined)).toHaveLength(1);
  });

  it('异步修正捕获锚点后、提交新布局前发生滚动时，以用户位置为准', async () => {
    const pending = deferred<Page>();
    const { pdf } = mount(fakeDocument(10, { 3: { height: 1200 } }));
    pdf.pending.set(3, pending.promise);
    await flush();
    await move(408 * 3 + 40);
    const draw = runtime.renderPdfPage;
    vi.spyOn(runtime, 'renderPdfPage').mockImplementationOnce(args => {
      const element = viewport();
      element.scrollTop = 2500;
      element.dispatchEvent(new Event('scroll'));
      return draw(args);
    });
    await act(async () => pending.resolve(pdf.pages[2]));
    await frame();
    expect(slot(3).style.height).toBe('600px');
    expect(viewport().scrollTop).toBe(2500);
    expect(canvas(6).dataset.painted).toBe('6');
  });

  it('顺时针旋转变换中心锚点，传递用户旋转，四次回到 0° 和原位置', async () => {
    const draw = vi.spyOn(runtime, 'renderPdfPage');
    const { pdf } = mount(fakeDocument(6));
    await flush();
    await click('100%');
    await move(808 * 2 + 200, 90);
    for (const rotation of [90, 180, 270, 0]) {
      draw.mockClear();
      await rotate();
      expect(draw).toHaveBeenCalledWith(expect.objectContaining({ page: pdf.pages[2], rotation }));
      if (rotation === 90) {
        // 中心 (240, 300) 顺时针转为 (500, 240)，前两页各减少 200px。
        expectNear(viewport().scrollTop, 608 * 2 + 240 - 100);
        expectNear(viewport().scrollLeft, 500 - 150);
      }
    }
    expectNear(viewport().scrollTop, 808 * 2 + 200);
    expectNear(viewport().scrollLeft, 90);
  });

  it('手机 300×800 下五张横版页全部可见，驻留上限为四也全部绘制', async () => {
    height = 800;
    const sizes = Object.fromEntries([1, 2, 3, 4, 5].map(n => [n, { width: 600, height: 300 }]));
    mount(fakeDocument(5, sizes), true);
    await flush();
    expect(slot(5).parentElement!.style.height).toBe('782px');
    expect(allCanvases().map(c => c.dataset.painted)).toEqual(['1', '2', '3', '4', '5']);
  });

  it.each([
    [true, PDF_DOCUMENT_CANVAS_PIXELS_MOBILE],
    [false, PDF_DOCUMENT_CANVAS_PIXELS_DESKTOP],
  ] as const)('八页同时可见时按比例降分辨率，总像素不超预算 mobile=%s', async (mobile, budget) => {
    width = 1200;
    height = 1608 * 8 - 8;
    mount(fakeDocument(10), mobile);
    await flush();
    expect(allCanvases()).toHaveLength(8);
    const ratio = Math.sqrt(budget / (8 * 1200 * 1600));
    for (let i = 1; i <= 8; i++) {
      const c = canvas(i);
      expect(c.dataset.painted).toBe(String(i));
      expect(c.classList.contains('invisible')).toBe(false);
      expect([c.width, c.height]).toEqual([Math.floor(1200 * ratio), Math.floor(1600 * ratio)]);
    }
    const pixels = allCanvases().reduce((sum, c) => sum + c.width * c.height, 0);
    expect(pixels).toBeLessThanOrEqual(budget);
    expect(pixels).toBeGreaterThan(budget * 0.99);
  });

  it.each([[true, 4], [false, 6]] as const)('预取页只占用可见页剩余的驻留名额 mobile=%s', async (mobile, limit) => {
    height = 408 * (limit - 1) - 8;
    mount(fakeDocument(10), mobile);
    await flush();
    await move(408);
    expect(allCanvases()).toHaveLength(limit);
    for (let i = 2; i <= limit; i++) expect(canvas(i).dataset.painted).toBe(String(i));
    expect([canvas(1), canvas(limit + 1)].filter(Boolean)).toHaveLength(1);
  });
});
