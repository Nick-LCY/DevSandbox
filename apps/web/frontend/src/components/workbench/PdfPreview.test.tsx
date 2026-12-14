// @vitest-environment jsdom
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { openPdfDocument } from '../../lib/pdf-preview';
import { PDF_MAX_CANVAS_PIXELS } from '../../lib/pdf-viewport';
import { PdfPreview } from './PdfPreview';

const getDocument = vi.hoisted(() => vi.fn());
vi.mock('pdfjs-dist', () => ({ getDocument, GlobalWorkerOptions: { workerSrc: '' } }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

function fakePage(number: number, job = Promise.resolve(), width = 600, height = 800) {
  const cancel = vi.fn();
  const page = {
    getViewport: vi.fn(({ scale }: { scale: number }) => ({ width: width * scale, height: height * scale })),
    cleanup: vi.fn(),
    render: vi.fn(({ canvas }: { canvas: HTMLCanvasElement }) => {
      canvas.getContext('2d');
      // 即使 cancel 已调用，也让任务等到测试指定的时间才退出并写入结果。
      const promise = job.then(() => { canvas.dataset.painted = String(number); });
      return { promise, cancel };
    }),
  };
  return { page, cancel };
}

function fakeDocument() {
  return {
    numPages: 3,
    getPage: vi.fn(async (number: number) => fakePage(number).page),
    destroy: vi.fn(async () => {}),
  };
}

function open(promise: Promise<ReturnType<typeof fakeDocument>>) {
  getDocument.mockReturnValueOnce({ promise, destroy: vi.fn(async () => {}) });
  return openPdfDocument({ data: new ArrayBuffer(8) });
}

function mount(pdf = fakeDocument(), mobile = false) {
  const session = open(Promise.resolve(pdf));
  const props = { session, fileName: '示例.pdf', mobile, onError: vi.fn(), onRetry: vi.fn() };
  const view = render(<PdfPreview {...props} />);
  const canvas = screen.getByTestId('page-file-preview-pdf-canvas') as HTMLCanvasElement;
  return { ...view, props, pdf, canvas };
}

const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const pageInput = () => screen.getByRole<HTMLInputElement>('textbox', { name: '页码' });
const scale = () => screen.getByTestId('page-file-preview-pdf-scale').textContent;
const flush = () => act(async () => {});
let availableWidth: number;
let resize: () => void;
const disconnect = vi.fn();

beforeEach(() => {
  getDocument.mockReset();
  disconnect.mockClear();
  availableWidth = 300;
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => availableWidth);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({} as CanvasRenderingContext2D);
  vi.stubGlobal('devicePixelRatio', 3);
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { resize = callback; }
    observe() {}
    disconnect = disconnect;
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('PdfPreview', () => {
  it('区分模块、解析和渲染阶段，StrictMode 下也只绘制一次第一页', async () => {
    const parsing = deferred<ReturnType<typeof fakeDocument>>();
    const painting = deferred<void>();
    const pdf = fakeDocument();
    const { page } = fakePage(1, painting.promise);
    pdf.getPage.mockResolvedValueOnce(page);
    const session = open(parsing.promise);
    render(<StrictMode><PdfPreview session={session} fileName="示例.pdf" mobile={false} /></StrictMode>);
    expect(screen.getByRole('status').textContent).toContain('加载 PDF 模块');
    expect(screen.queryByRole('progressbar')).toBeNull();
    await flush();
    expect(screen.getByRole('status').textContent).toContain('解析文档');
    await act(async () => parsing.resolve(pdf));
    expect(screen.getByRole('status').textContent).toContain('渲染第 1 页');
    expect(screen.getByText('1 / 3')).toBeTruthy();
    expect(pageInput().value).toBe('1');
    expect(pdf.getPage).toHaveBeenCalledExactlyOnceWith(1);
    await act(async () => painting.resolve());
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByLabelText('示例.pdf 第 1 页')).toBeInstanceOf(HTMLCanvasElement);
    expect(document.querySelectorAll('canvas')).toHaveLength(1);
    expect(page.cleanup).toHaveBeenCalledOnce();
  });

  it('前后翻页并禁用首尾页越界按钮，按 Enter 与点击确认都能跳转', async () => {
    const { canvas } = mount();
    await flush();
    expect(button('上一页').disabled).toBe(true);
    expect(button('下一页').disabled).toBe(false);
    fireEvent.click(button('下一页'));
    await flush();
    expect(canvas.dataset.painted).toBe('2');
    expect(pageInput().value).toBe('2');
    fireEvent.click(button('上一页'));
    await flush();
    expect(canvas.dataset.painted).toBe('1');
    fireEvent.change(pageInput(), { target: { value: '3' } });
    fireEvent.keyDown(pageInput(), { key: 'Enter' });
    await flush();
    expect(button('下一页').disabled).toBe(true);
    expect(button('上一页').disabled).toBe(false);
    expect(screen.getByText('3 / 3')).toBeTruthy();
    fireEvent.change(pageInput(), { target: { value: '02' } });
    fireEvent.click(button('确认跳转'));
    await flush();
    expect(pageInput().value).toBe('2');
    expect(canvas.dataset.painted).toBe('2');
  });

  it('空值、非数字、非整数和越界均恢复上一个有效页码，不请求其他页面', async () => {
    const { pdf } = mount();
    await flush();
    fireEvent.click(button('下一页'));
    await flush();
    for (const value of ['', 'abc', '1.5', '0', '4']) {
      fireEvent.change(pageInput(), { target: { value } });
      fireEvent.keyDown(pageInput(), { key: 'Enter' });
      expect(pageInput().value).toBe('2');
      expect(screen.getByRole('alert').textContent).toContain('请输入 1 至 3 之间的整数页码');
    }
    expect(pdf.getPage).toHaveBeenCalledTimes(2);
    fireEvent.click(button('上一页'));
    await flush();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('默认适应宽度，手动缩放忽略容器变化，恢复适应后按当前宽度重绘', async () => {
    const { canvas, pdf } = mount();
    await flush();
    expect(scale()).toBe('50%');
    expect(canvas.style.width).toBe('300px');
    expect([canvas.width, canvas.height]).toEqual([600, 800]);
    availableWidth = 450;
    await act(async () => resize());
    expect(scale()).toBe('75%');
    expect(canvas.style.width).toBe('450px');
    fireEvent.click(button('放大'));
    await flush();
    expect(scale()).toBe('100%');
    fireEvent.click(button('缩小'));
    await flush();
    expect(scale()).toBe('75%');
    fireEvent.click(button('100%'));
    await flush();
    expect(canvas.style.width).toBe('600px');
    const calls = pdf.getPage.mock.calls.length;
    availableWidth = 240;
    await act(async () => resize());
    expect(pdf.getPage).toHaveBeenCalledTimes(calls);
    fireEvent.click(button('适应宽度'));
    await flush();
    expect(scale()).toBe('40%');
    expect(canvas.style.width).toBe('240px');
  });

  it('超出像素预算时仅降低画布分辨率，保留布局尺寸和手动缩放范围', async () => {
    const pdf = fakeDocument();
    pdf.getPage.mockImplementation(async () => fakePage(1, Promise.resolve(), 4096, 2048).page);
    const { canvas } = mount(pdf);
    await flush();
    fireEvent.click(button('100%'));
    for (let i = 0; i < 12; i++) fireEvent.click(button('放大'));
    await flush();
    expect(button('放大').disabled).toBe(true);
    expect(scale()).toBe('400%');
    expect(canvas.style.width).toBe('16384px');
    expect(canvas.style.height).toBe('8192px');
    expect(canvas.width * canvas.height).toBe(PDF_MAX_CANVAS_PIXELS);
    fireEvent.click(button('100%'));
    for (let i = 0; i < 3; i++) fireEvent.click(button('缩小'));
    await flush();
    expect(scale()).toBe('25%');
    expect(button('缩小').disabled).toBe(true);
  });

  it('连续翻页和缩放先取消旧任务，待其退出后才在同一画布上绘制最新目标', async () => {
    const pdf = fakeDocument();
    const oldJob = deferred<void>();
    const old = fakePage(1, oldJob.promise);
    const last = fakePage(3);
    pdf.getPage.mockResolvedValueOnce(old.page).mockResolvedValueOnce(last.page);
    const { canvas, props } = mount(pdf);
    await flush();
    expect(old.page.render).toHaveBeenCalledOnce();
    fireEvent.click(button('下一页'));
    fireEvent.click(button('下一页'));
    fireEvent.click(button('100%'));
    await flush();
    expect(old.cancel).toHaveBeenCalledOnce();
    expect(old.page.cleanup).not.toHaveBeenCalled();
    expect(last.page.render).not.toHaveBeenCalled();
    expect(screen.getByRole('status').textContent).toContain('渲染第 3 页');
    await act(async () => oldJob.resolve());
    expect(pdf.getPage.mock.calls).toEqual([[1], [3]]);
    expect(last.page.render).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ canvas }));
    expect(old.page.cleanup.mock.invocationCallOrder[0]).toBeLessThan(last.page.render.mock.invocationCallOrder[0]);
    expect(canvas.dataset.painted).toBe('3');
    expect(canvas.style.width).toBe('600px');
    expect(props.onError).not.toHaveBeenCalled();
  });

  it('迟到的 getPage 只清理页面，不覆盖已完成的新页', async () => {
    const pdf = fakeDocument();
    const old = fakePage(1);
    const pending = deferred<typeof old.page>();
    pdf.getPage.mockReturnValueOnce(pending.promise);
    const { canvas } = mount(pdf);
    await flush();
    fireEvent.click(button('下一页'));
    await flush();
    expect(canvas.dataset.painted).toBe('2');
    await act(async () => pending.resolve(old.page));
    expect(old.page.cleanup).toHaveBeenCalledOnce();
    expect(old.page.render).not.toHaveBeenCalled();
    expect(canvas.dataset.painted).toBe('2');
    expect(screen.getByText('2 / 3')).toBeTruthy();
  });

  it('渲染失败上报当前页，重试仅重绘本页', async () => {
    const { pdf, props, canvas } = mount();
    await flush();
    const painting = deferred<void>();
    const { page } = fakePage(2, painting.promise);
    pdf.getPage.mockResolvedValueOnce(page);
    fireEvent.click(button('下一页'));
    await flush();
    await act(async () => painting.reject(new Error('canvas failed')));
    expect(screen.getByRole('alert').textContent).toContain('第 2 页渲染失败');
    expect(props.onError).toHaveBeenCalledExactlyOnceWith('render', '第 2 页渲染失败');
    expect(page.cleanup).toHaveBeenCalledOnce();
    fireEvent.click(button('重试'));
    await flush();
    expect(props.onRetry).not.toHaveBeenCalled();
    expect(canvas.dataset.painted).toBe('2');
    expect(screen.queryByRole('alert')).toBeNull();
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

  it('当前任务主动取消时静默退出，不显示错误或持续加载', async () => {
    const pdf = fakeDocument();
    const painting = deferred<void>();
    const { page } = fakePage(1, painting.promise);
    pdf.getPage.mockResolvedValueOnce(page);
    const { props } = mount(pdf);
    await flush();
    await act(async () => painting.reject({ name: 'RenderingCancelledException' }));
    expect(page.cleanup).toHaveBeenCalledOnce();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    expect(props.onError).not.toHaveBeenCalled();
  });

  it('换文档恢复第一页和适应宽度，晚到的旧错误不影响新会话', async () => {
    const { pdf, props, rerender, canvas } = mount();
    await flush();
    fireEvent.click(button('100%'));
    await flush();
    const pending = deferred<ReturnType<typeof fakePage>['page']>();
    pdf.getPage.mockReturnValueOnce(pending.promise);
    fireEvent.click(button('下一页'));
    await flush();
    const next = fakeDocument();
    next.numPages = 5;
    rerender(<PdfPreview {...props} session={open(Promise.resolve(next))} />);
    await flush();
    await act(async () => pending.reject(new Error('stale page')));
    expect(screen.getByText('1 / 5')).toBeTruthy();
    expect(canvas.style.width).toBe('300px');
    expect(scale()).toBe('50%');
    expect(props.onError).not.toHaveBeenCalled();
    expect(pdf.destroy).not.toHaveBeenCalled();
  });

  it('换会话时等待旧渲染释放画布，清空后再绘制新文档', async () => {
    const pdf = fakeDocument();
    const painting = deferred<void>();
    const old = fakePage(1, painting.promise);
    pdf.getPage.mockResolvedValueOnce(old.page);
    const { props, rerender, canvas } = mount(pdf);
    await flush();
    const next = fakeDocument();
    const fresh = fakePage(1, Promise.resolve(), 600, 1200);
    next.getPage.mockResolvedValueOnce(fresh.page);
    rerender(<PdfPreview {...props} session={open(Promise.resolve(next))} />);
    await flush();
    expect(old.cancel).toHaveBeenCalledOnce();
    expect(fresh.page.render).not.toHaveBeenCalled();
    expect(canvas.height).toBe(800);
    await act(async () => painting.resolve());
    expect(old.page.cleanup).toHaveBeenCalledOnce();
    expect(fresh.page.render).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ canvas }));
    expect(canvas.height).toBe(1200);
    expect(canvas.classList.contains('invisible')).toBe(false);
    expect(props.onError).not.toHaveBeenCalled();
    expect(pdf.destroy).not.toHaveBeenCalled();
  });

  it('卸载取消绘制，任务退出后释放缓冲区，保留外层会话', async () => {
    const pdf = fakeDocument();
    const painting = deferred<void>();
    const { page, cancel } = fakePage(1, painting.promise);
    pdf.getPage.mockResolvedValueOnce(page);
    const { props, unmount, canvas } = mount(pdf);
    const dispose = vi.spyOn(props.session, 'dispose');
    await flush();
    unmount();
    expect(cancel).toHaveBeenCalledOnce();
    expect(canvas.width).toBeGreaterThan(0);
    await act(async () => painting.resolve());
    expect(page.cleanup).toHaveBeenCalledOnce();
    expect([canvas.width, canvas.height]).toEqual([0, 0]);
    expect(disconnect).toHaveBeenCalledOnce();
    expect(dispose).not.toHaveBeenCalled();
    expect(pdf.destroy).not.toHaveBeenCalled();
    expect(props.onError).not.toHaveBeenCalled();
  });

  it('手机端数字输入和翻页可用，适应时随方向和窗口宽度改变，放大后可滚动', async () => {
    const { canvas } = mount(fakeDocument(), true);
    await flush();
    expect(pageInput().inputMode).toBe('numeric');
    expect(button('适应宽度').getAttribute('aria-pressed')).toBe('true');
    fireEvent.change(pageInput(), { target: { value: '3' } });
    fireEvent.click(button('确认跳转'));
    fireEvent.click(button('上一页'));
    await flush();
    expect(canvas.dataset.painted).toBe('2');
    availableWidth = 600;
    fireEvent(window, new Event('orientationchange'));
    await flush();
    expect(canvas.style.width).toBe('600px');
    availableWidth = 360;
    fireEvent(window, new Event('resize'));
    await flush();
    expect(canvas.style.width).toBe('360px');
    fireEvent.click(button('放大'));
    await flush();
    expect(canvas.style.width).toBe('510px');
    expect(screen.getByTestId('page-file-preview-pdf-viewport').classList.contains('overflow-auto')).toBe(true);
  });
});
