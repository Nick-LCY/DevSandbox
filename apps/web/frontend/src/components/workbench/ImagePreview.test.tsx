// @vitest-environment jsdom
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { validateMediaSignature } from '../../lib/media-preview';
import { ImagePreview, type ImagePreviewProps } from './ImagePreview';

// 2×2 纯色图，原始字节可独立解码。jsdom 只模拟浏览器加载完成后的尺寸和事件。
const samples = [
  ['a.png', 'image/png', 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR42mN06TjDwMDAxMDAwMDAAAASwgGcV2tXWAAAAABJRU5ErkJggg=='],
  ['a.jpeg', 'image/jpeg', '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAACAAIDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAP/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAABv/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AJAFA2//2Q=='],
  ['a.gif', 'image/gif', 'R0lGODdhAgACAIEAAESIzAAAAAAAAAAAACwAAAAAAgACAAAIBgABCAQQEAA7'],
  ['a.webp', 'image/webp', 'UklGRjgAAABXRUJQVlA4ICwAAADQAQCdASoCAAIAAUAmJaACdLoB+AADsAD+y7f/ziWOp3dB//zBK/INyoAAAA=='],
  ['a.bmp', 'image/bmp', 'Qk1GAAAAAAAAADYAAAAoAAAAAgAAAAIAAAABABgAAAAAABAAAADEDgAAxA4AAAAAAAAAAAAAzIhEzIhEAADMiETMiEQAAA=='],
  ['a.ico', 'image/x-icon', 'AAABAAEAAgIAAAAAIABPAAAAFgAAAIlQTkcNChoKAAAADUlIRFIAAAACAAAAAggCAAAA/dSacwAAABZJREFUeNpjdOk4w8DAwMTAwMDAwAAAEsIBnFdrV1gAAAAASUVORK5CYII='],
  ['a.avif', 'image/avif', 'AAAAIGZ0eXBhdmlmAAAAAGF2aWZtaWYxbWlhZk1BMUIAAADrbWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAcGljdAAAAAAAAAAAAAAAAAAAAAAOcGl0bQAAAAAAAQAAAB5pbG9jAAAAAEQAAAEAAQAAAAEAAAETAAAAJwAAAChpaW5mAAAAAAABAAAAGmluZmUCAAAAAAEAAGF2MDFDb2xvcgAAAABqaXBycAAAAEtpcGNvAAAAFGlzcGUAAAAAAAAAAgAAAAIAAAAQcGl4aQAAAAADCAgIAAAADGF2MUOBAAwAAAAAE2NvbHJuY2x4AAEADQAGgAAAABdpcG1hAAAAAAAAAAEAAQQBAoMEAAAAL21kYXQSAAoIGAA2iAhoNCAyGRTHh4ZlAgggnlAAAABIWtlcx3NM8jl/GCY='],
] as const;

function sample() {
  return new Blob([Uint8Array.from(atob(samples[0][2]), (c) => c.charCodeAt(0))], { type: 'image/png' });
}

const props: ImagePreviewProps = {
  fileName: 'a.png', mime: 'image/png', blob: sample(), mobile: false,
};

class FakePointerEvent extends MouseEvent {
  readonly pointerId: number;
  readonly pointerType: string;

  constructor(type: string, init: PointerEventInit = {}) {
    super(type, init);
    this.pointerId = init.pointerId ?? 1;
    this.pointerType = init.pointerType ?? 'mouse';
  }
}

let resize: (width: number, height: number) => void;
const disconnect = vi.fn();
const create = vi.fn<(blob: Blob | MediaSource) => string>();
const revoke = vi.fn<(url: string) => void>();

beforeEach(() => {
  vi.clearAllMocks();
  let index = 0;
  create.mockImplementation(() => `blob:preview-${++index}`);
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = create;
    static revokeObjectURL = revoke;
  });
  vi.stubGlobal('PointerEvent', FakePointerEvent);
  vi.stubGlobal('ResizeObserver', class {
    constructor(private callback: ResizeObserverCallback) {}
    observe(element: Element) {
      if (element.getAttribute('data-testid') !== 'page-file-preview-image-viewport') return;
      resize = (width, height) => act(() => {
        this.callback([{ target: element, contentRect: { width, height } } as ResizeObserverEntry], this);
      });
    }
    unobserve() {}
    disconnect = disconnect;
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function load(width = 800, height = 600, name = props.fileName) {
  const img = screen.getByAltText<HTMLImageElement>(name);
  Object.defineProperties(img, {
    naturalWidth: { value: width },
    naturalHeight: { value: height },
  });
  fireEvent.load(img);
  return img;
}

function button(id: 'zoom-in' | 'zoom-out' | 'actual' | 'fit' | 'rotate') {
  return screen.getByTestId<HTMLButtonElement>(`page-file-preview-image-${id}`);
}

function scale() {
  return screen.getByTestId('page-file-preview-image-scale').textContent;
}

function setup(mobile = false, width = 800, height = 600) {
  const result = render(<ImagePreview {...props} mobile={mobile} />);
  resize(400, 300);
  const img = load(width, height);
  const viewport = screen.getByRole('group', { name: '图片查看区域' });
  const captured = new Set<number>();
  viewport.setPointerCapture = (id) => captured.add(id);
  viewport.hasPointerCapture = (id) => captured.has(id);
  viewport.releasePointerCapture = (id) => captured.delete(id);
  function pointer(type: string, pointerId: number, clientX = 0, clientY = 0) {
    const init = { pointerId, clientX, clientY, pointerType: mobile ? 'touch' : 'mouse', bubbles: true };
    fireEvent(viewport, new PointerEvent(type, init));
    // 浏览器在正常抬手之后自动释放捕获并派发 lostpointercapture。
    if (type === 'pointerup' && captured.delete(pointerId)) {
      fireEvent(viewport, new PointerEvent('lostpointercapture', init));
    }
  }
  function tap(id: number) {
    pointer('pointerdown', id, 50, 50);
    pointer('pointerup', id, 50, 50);
  }
  return { ...result, img, viewport, pointer, tap, captured };
}

describe('图片加载与缩放', () => {
  it.each(samples)('%s 只使用已校验 Blob 的 URL，加载完成后显示小图', (fileName, mime, data) => {
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    expect(validateMediaSignature('image', bytes, fileName)).toBe(mime);
    const blob = new Blob([bytes], { type: mime });
    render(<ImagePreview {...props} fileName={fileName} mime={mime} blob={blob} />);
    resize(400, 300);
    expect(screen.getByText('正在读取…')).toBeTruthy();
    expect(button('zoom-in').disabled).toBe(true);
    expect(button('rotate').disabled).toBe(true);
    expect(create).toHaveBeenCalledExactlyOnceWith(blob);
    const img = load(2, 2, fileName);
    expect(img.getAttribute('src')).toBe('blob:preview-1');
    expect(img.classList.contains('invisible')).toBe(false);
    expect(screen.queryByText('正在读取…')).toBeNull();
    expect(screen.queryByRole('button', { name: '复制' })).toBeNull();
    expect(scale()).toBe('100%');
  });

  it('等待异步解码完成后按最新容器尺寸初始化，极小比例仍能辨认', async () => {
    render(<ImagePreview {...props} />);
    resize(400, 300);
    const img = screen.getByAltText<HTMLImageElement>(props.fileName);
    let finish!: () => void;
    img.decode = () => new Promise<void>((resolve) => { finish = resolve; });
    load(80000, 60000);
    expect(screen.getByText('正在读取…')).toBeTruthy();
    resize(320, 240);
    await act(async () => finish());
    expect(scale()).toBe('<1%');
    expect(img.style.transform).toContain('scale(0.004)');
    expect(button('zoom-out').disabled).toBe(true);
  });

  it('缺少 ResizeObserver 时仍可按首帧容器尺寸适应', () => {
    vi.stubGlobal('ResizeObserver', undefined);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockReturnValue(new DOMRect(0, 0, 400, 300));
    render(<ImagePreview {...props} />);
    load();
    expect(scale()).toBe('50%');
  });

  it('只在适应模式跟随容器尺寸变化，手动缩放遵守上下限', () => {
    const { img } = setup();
    expect(scale()).toBe('50%');
    resize(200, 300);
    expect(scale()).toBe('25%');
    expect(button('actual')).toBe(screen.getByRole('button', { name: '100%' }));
    fireEvent.click(button('actual'));
    expect(scale()).toBe('100%');
    resize(400, 300);
    expect(scale()).toBe('100%');
    const plus = button('zoom-in');
    const minus = button('zoom-out');
    fireEvent.click(plus);
    expect(scale()).toBe('125%');
    resize(600, 600);
    expect(scale()).toBe('125%');
    fireEvent.click(minus);
    expect(img.style.transform).toContain('scale(1)');
    for (let i = 0; i < 10; i++) fireEvent.click(plus);
    expect(scale()).toBe('800%');
    expect(plus.disabled).toBe(true);
    for (let i = 0; i < 20; i++) fireEvent.click(minus);
    expect(scale()).toBe('10%');
    expect(minus.disabled).toBe(true);
    fireEvent.click(button('fit'));
    expect(scale()).toBe('75%');
  });

  it('桌面仅在溢出时捕获鼠标，平移与容器变化都受边界限制', () => {
    const { pointer, img, captured, viewport } = setup();
    pointer('pointerdown', 1);
    expect(captured.size).toBe(0);
    fireEvent.click(button('actual'));
    pointer('pointerdown', 1, 100, 100);
    expect(captured.has(1)).toBe(true);
    pointer('pointermove', 1, 650, -500);
    expect(img.style.transform).toContain('translate(200px, -150px)');
    pointer('pointerup', 1);
    pointer('pointermove', 1, 0, 0);
    expect(img.style.transform).toContain('translate(200px, -150px)');
    resize(600, 650);
    expect(img.style.transform).toContain('translate(100px, 0px)');
    expect(fireEvent.wheel(viewport, { deltaY: 20 })).toBe(true);
    expect(viewport.classList.contains('touch-none')).toBe(false);
  });
});

describe('图片旋转', () => {
  it('绕图片中心顺时针旋转一周，变换顺序始终为平移、缩放、旋转', () => {
    const { img } = setup();
    expect(img.style.transformOrigin).toBe('center');
    expect(img.style.transform).toBe('translate(0px, 0px) scale(0.5) rotate(0deg)');
    for (const angle of [90, 180, 270, 0]) {
      fireEvent.click(button('rotate'));
      const fit = angle === 90 || angle === 270 ? 0.375 : 0.5;
      expect(img.style.transform).toBe(`translate(0px, 0px) scale(${fit}) rotate(${angle}deg)`);
    }
  });

  it('竖图旋转后从按高度适应改为按宽度适应，容器变化后仍居中', () => {
    const { img } = setup(false, 400, 1000);
    expect(scale()).toBe('30%');
    fireEvent.click(button('rotate'));
    expect(scale()).toBe('40%');
    expect(button('fit').getAttribute('aria-pressed')).toBe('true');
    resize(500, 300);
    expect(img.style.transform).toBe('translate(0px, 0px) scale(0.5) rotate(90deg)');
  });

  it('按旋转后的宽高判断是否允许拖动，并分别限制两个轴的偏移', () => {
    const { pointer, img, captured } = setup();
    fireEvent.click(button('actual'));
    resize(800, 600);
    pointer('pointerdown', 1);
    expect(captured.size).toBe(0);
    fireEvent.click(button('rotate'));
    pointer('pointerdown', 2);
    expect(captured.has(2)).toBe(true);
    pointer('pointermove', 2, 500, -500);
    expect(img.style.transform).toContain('translate(0px, -100px)');
    resize(400, 300);
    pointer('pointermove', 2, -500, 500);
    expect(img.style.transform).toContain('translate(-100px, 250px)');
  });

  it('100% 和自定义比例下每次都将当前偏移顺时针旋转 90° 并重新夹取', () => {
    const { pointer, img } = setup();
    fireEvent.click(button('actual'));
    pointer('pointerdown', 1);
    pointer('pointermove', 1, 180, 50);
    pointer('pointerup', 1);
    fireEvent.click(button('rotate'));
    expect(button('actual').getAttribute('aria-pressed')).toBe('true');
    expect(img.style.transform).toBe('translate(-50px, 180px) scale(1) rotate(90deg)');
    fireEvent.click(button('zoom-in'));
    fireEvent.click(button('rotate'));
    expect(img.style.transform).toBe('translate(-180px, -50px) scale(1.25) rotate(180deg)');
    resize(900, 600);
    fireEvent.click(button('rotate'));
    expect(img.style.transform).toBe('translate(0px, -50px) scale(1.25) rotate(270deg)');
  });
});

describe('手机手势', () => {
  it('共用工具栏显示 32px 控件和 12px 比例文字，图片本身不拦截手势', () => {
    const { img } = setup(true);
    for (const id of ['zoom-out', 'zoom-in', 'rotate', 'fit', 'actual'] as const) {
      expect(button(id).className).not.toMatch(/h-11|min-w-11|size-11/);
      const size = id === 'fit' || id === 'actual' ? 'h-8' : 'size-8';
      expect(button(id).classList.contains(size)).toBe(true);
    }
    expect(button('actual').textContent).toBe('100%');
    expect(screen.getByTestId('page-file-preview-image-scale').classList.contains('text-[12px]')).toBe(true);
    expect(img.draggable).toBe(false);
    expect(img.classList.contains('pointer-events-none')).toBe(true);
  });

  it('查看区域独占触控，双指中心锚定图片，抬起一指后从剩余触点继续平移', () => {
    const { pointer, img, viewport } = setup(true);
    const toolbar = screen.getByTestId('page-file-preview-image-toolbar');
    expect(toolbar.closest('.touch-none')).toBeNull();
    expect(toolbar.classList.contains('overflow-x-auto')).toBe(true);
    expect(viewport.classList.contains('touch-none')).toBe(true);
    pointer('pointerdown', 1, 100, 100);
    pointer('pointerdown', 2, 200, 100);
    pointer('pointermove', 2, 300, 100);
    // 相对容器中心，双指中心从 (-50, -50) 到 (0, -50)，距离翻倍。
    expect(scale()).toBe('100%');
    expect(img.style.transform).toContain('translate(100px, 50px)');
    pointer('pointerup', 1, 100, 100);
    pointer('pointermove', 2, 330, 80);
    expect(img.style.transform).toContain('translate(130px, 30px)');
    pointer('pointerup', 2, 330, 80);
    pointer('pointermove', 2, 0, 0);
    expect(img.style.transform).toContain('translate(130px, 30px)');
  });

  it('90° 下保持双指中心对应的图像点跟随移动后的中心', () => {
    const { img, pointer } = setup(true);
    fireEvent.click(button('rotate'));
    pointer('pointerdown', 1, 190, 100);
    pointer('pointerdown', 2, 290, 100);
    pointer('pointermove', 2, 390, 100);
    // 中心从 (40, -50) 移至 (90, -50)，距离翻倍，原锚点放大后为 (80, -100)。
    expect(img.style.transform).toBe('translate(10px, 50px) scale(0.75) rotate(90deg)');
  });

  it('适应比例为 0.005 时向内捏合保持起始比例，再向外捏合可平滑放大', () => {
    const { img, pointer } = setup(true, 80000, 60000);
    expect(img.style.transform).toContain('scale(0.005)');
    pointer('pointerdown', 1, 100, 150);
    pointer('pointerdown', 2, 200, 150);
    pointer('pointermove', 2, 150, 150);
    expect(img.style.transform).toContain('scale(0.005)');
    pointer('pointermove', 2, 300, 150);
    expect(img.style.transform).toContain('scale(0.01)');
  });

  it('第二个触点捕获失败会释放已有捕获，按钮和新手势仍然可用', () => {
    const { viewport, pointer, captured, img } = setup(true);
    pointer('pointerdown', 1, 100, 100);
    vi.spyOn(viewport, 'setPointerCapture').mockImplementationOnce(() => {
      throw new DOMException('Inactive pointer', 'NotFoundError');
    });
    expect(() => pointer('pointerdown', 2, 200, 100)).not.toThrow();
    expect(captured.size).toBe(0);
    fireEvent.click(button('zoom-in'));
    expect(scale()).toBe('63%');
    pointer('pointermove', 1, 200, 200);
    pointer('pointermove', 2, 300, 100);
    expect(img.style.transform).toContain('translate(0px, 0px) scale(0.625)');
    pointer('pointerdown', 3, 100, 100);
    pointer('pointermove', 3, 120, 110);
    expect(img.style.transform).toContain('translate(20px, 10px)');
  });

  it('双指缩放中旋转释放两个捕获，旧触点不能再改变视图', () => {
    const { img, pointer, captured } = setup(true);
    pointer('pointerdown', 1, 100, 100);
    pointer('pointerdown', 2, 200, 100);
    pointer('pointermove', 2, 300, 100);
    expect(captured.size).toBe(2);
    fireEvent.click(button('rotate'));
    expect(captured.size).toBe(0);
    const rotated = img.style.transform;
    expect(rotated).toBe('translate(-50px, 100px) scale(1) rotate(90deg)');
    pointer('pointermove', 1, 150, 120);
    pointer('pointermove', 2, 350, 100);
    expect(img.style.transform).toBe(rotated);
  });

  it('旋转前后的轻触不组成双击，旋转后双击仍切换 100% 和适应窗口', () => {
    const { img, tap } = setup(true);
    tap(1);
    fireEvent.click(button('rotate'));
    tap(2);
    expect(img.style.transform).toContain('scale(0.375) rotate(90deg)');
    tap(3);
    expect(img.style.transform).toContain('scale(1) rotate(90deg)');
    tap(4);
    tap(5);
    expect(img.style.transform).toContain('scale(0.375) rotate(90deg)');
  });

  it('双击在适应窗口与 100% 间切换，拖动不计为轻触', () => {
    const { pointer, tap, img } = setup(true);
    tap(1);
    tap(2);
    expect(scale()).toBe('100%');
    pointer('pointerdown', 3, 80, 80);
    pointer('pointermove', 3, 50, 50);
    pointer('pointerup', 3, 50, 50);
    tap(4);
    expect(scale()).toBe('100%');
    tap(5);
    expect(scale()).toBe('50%');
    expect(img.style.transform).toContain('translate(0px, 0px)');
  });

  it.each(['pointercancel', 'lostpointercapture'])('%s 清空双指状态，新手势可用，卸载释放捕获', (type) => {
    const { pointer, img, captured, unmount } = setup(true);
    pointer('pointerdown', 1, 100, 100);
    pointer('pointerdown', 2, 200, 100);
    pointer(type, 1);
    pointer('pointermove', 2, 300, 100);
    expect(scale()).toBe('50%');
    expect(captured.size).toBe(0);
    fireEvent.click(button('actual'));
    pointer('pointerdown', 3, 80, 80);
    pointer('pointermove', 3, 90, 100);
    expect(img.style.transform).toContain('translate(10px, 20px)');
    unmount();
    expect(captured.size).toBe(0);
    expect(disconnect).toHaveBeenCalledTimes(2); // 视口和工具栏各一个观察器
  });
});

describe('图片资源生命周期', () => {
  it('同名换图和改名都释放旧 URL，重置旋转、缩放、平移和捕获', () => {
    const { pointer, rerender, img, captured, unmount } = setup();
    fireEvent.click(button('actual'));
    fireEvent.click(button('rotate'));
    expect(img.style.transform).toContain('rotate(90deg)');
    pointer('pointerdown', 1, 20, 30);
    pointer('pointermove', 1, 70, 90);
    expect(img.style.transform).toContain('translate(50px, 60px)');
    const blob = sample();
    rerender(<ImagePreview {...props} blob={blob} />);
    expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:preview-1');
    expect(captured.size).toBe(0);
    expect(screen.getByText('正在读取…')).toBeTruthy();
    resize(400, 300);
    const next = load();
    expect(next.src).toBe('blob:preview-2');
    expect(scale()).toBe('50%');
    expect(next.style.transform).toBe('translate(0px, 0px) scale(0.5) rotate(0deg)');
    fireEvent.click(button('zoom-in'));
    fireEvent.click(button('rotate'));
    expect(next.style.transform).toContain('rotate(90deg)');
    rerender(<ImagePreview {...props} blob={blob} fileName="b.png" />);
    expect(revoke).toHaveBeenLastCalledWith('blob:preview-2');
    resize(400, 300);
    expect(load(800, 600, 'b.png').style.transform).toContain('rotate(0deg)');
    expect(scale()).toBe('50%');
    unmount();
    expect(revoke.mock.calls).toEqual([['blob:preview-1'], ['blob:preview-2'], ['blob:preview-3']]);
  });

  it.each(['error', 'decode', 'zero'])('加载失败 %s 立即释放 URL 并上报中文错误', async (kind) => {
    const onError = vi.fn();
    const { unmount } = render(<ImagePreview {...props} onError={onError} />);
    const img = screen.getByAltText<HTMLImageElement>(props.fileName);
    if (kind === 'error') {
      fireEvent.error(img);
    } else if (kind === 'zero') {
      load(0, 0);
    } else {
      img.decode = vi.fn().mockRejectedValue(new Error('decode failed'));
      await act(async () => { load(); });
    }
    expect(onError).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('图片解码失败'));
    expect(screen.getByRole('alert').textContent).toBe(onError.mock.calls[0][0]);
    expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:preview-1');
    unmount();
    expect(revoke).toHaveBeenCalledOnce();
  });

  it.each(['resolve', 'reject'])('换图后忽略上一张图迟到的 decode %s', async (result) => {
    const onError = vi.fn();
    const { rerender } = render(<ImagePreview {...props} onError={onError} />);
    const old = screen.getByAltText<HTMLImageElement>(props.fileName);
    let finish!: () => void;
    old.decode = () => new Promise<void>((resolve, reject) => {
      finish = result === 'resolve' ? resolve : reject;
    });
    load(200, 200);
    expect(screen.getByText('正在读取…')).toBeTruthy();
    rerender(<ImagePreview {...props} blob={sample()} onError={onError} />);
    resize(400, 300);
    load();
    await act(async () => finish());
    expect(scale()).toBe('50%');
    expect(onError).not.toHaveBeenCalled();
    expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:preview-1');
  });

  it('StrictMode 重挂载和最终卸载逐个配对创建与撤销', () => {
    const { unmount } = render(<StrictMode><ImagePreview {...props} /></StrictMode>);
    expect(create).toHaveBeenCalledTimes(2);
    expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:preview-1');
    expect(load().src).toBe('blob:preview-2');
    unmount();
    expect(revoke).toHaveBeenCalledTimes(create.mock.calls.length);
    expect(revoke.mock.calls.map(([url]) => url)).toEqual(create.mock.results.map(({ value }) => value));
  });
});
