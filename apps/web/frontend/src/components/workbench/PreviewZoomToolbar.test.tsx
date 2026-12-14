// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  PreviewZoomToolbar,
  type PreviewZoomToolbarProps,
  resolveToolbarLayout,
  TOOLBAR_COMPACT_WIDTH,
  TOOLBAR_STANDARD_WIDTH,
} from './PreviewZoomToolbar';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function makeProps(kind: PreviewZoomToolbarProps['kind'] = 'pdf') {
  return {
    kind, testIdPrefix: `page-file-preview-${kind}`, scaleText: '100%',
    fitActive: true, actualActive: false, canZoomIn: true, canZoomOut: true,
    onZoomIn: vi.fn(), onZoomOut: vi.fn(), onFit: vi.fn(), onActualSize: vi.fn(), onRotate: vi.fn(),
  } satisfies PreviewZoomToolbarProps;
}

function mockResizeObserver() {
  const disconnect = vi.fn();
  let resize: (width: number) => void;
  vi.stubGlobal('ResizeObserver', class {
    constructor(private callback: ResizeObserverCallback) {}
    observe(target: Element) {
      resize = (width) => act(() => {
        expect(target).toBe(screen.getByRole('group'));
        this.callback([{ target, contentRect: { width } } as ResizeObserverEntry], this);
      });
    }
    unobserve() {}
    disconnect = disconnect;
  });
  return { resize: (width: number) => resize(width), disconnect };
}

function button(name: string) {
  return screen.getByRole<HTMLButtonElement>('button', { name });
}

function checkControlSizes(toolbar: HTMLElement, iconCount: number) {
  expect(toolbar.classList.contains('gap-1')).toBe(true);
  for (const control of toolbar.children) {
    expect(control.className).not.toMatch(/size-11|h-11|min-w-11/);
    expect(control.className.split(' ')).toEqual(expect.arrayContaining(['shrink-0', 'box-border', 'whitespace-nowrap']));
  }
  const icons = toolbar.querySelectorAll('button svg');
  expect(icons).toHaveLength(iconCount);
  for (const icon of icons) {
    expect(icon.classList.contains('size-4')).toBe(true);
    expect(icon.closest('button')?.classList.contains('size-8')).toBe(true);
  }
  for (const control of toolbar.querySelectorAll('button')) {
    expect(control.className).toContain('focus-visible:');
    expect(control.classList.contains('text-[12.5px]')).toBe(true);
  }
}

describe('resolveToolbarLayout', () => {
  it('两种布局各有五个 4px 间距', () => {
    expect(TOOLBAR_STANDARD_WIDTH).toBe(32 + 48 + 32 + 68 + 48 + 32 + 5 * 4);
    expect(TOOLBAR_COMPACT_WIDTH).toBe(32 + 36 + 32 + 32 + 36 + 32 + 5 * 4);
  });

  it.each([
    [222, 'compact'], [279, 'compact'], [280, 'standard'], [400, 'standard'],
    [NaN, 'compact'], [Infinity, 'compact'], [-Infinity, 'compact'],
  ] as const)('宽度 %s 使用 %s', (width, layout) => {
    expect(resolveToolbarLayout(width)).toBe(layout);
  });
});

describe.each([
  ['pdf', '适应宽度', 'lucide-move-horizontal'],
  ['image', '适应窗口', 'lucide-maximize'],
] as const)('PreviewZoomToolbar (%s)', (kind, fitLabel, iconClass) => {
  it('没有 ResizeObserver 时按标准尺寸和固定顺序展示六项', () => {
    vi.stubGlobal('ResizeObserver', undefined);
    const props = makeProps(kind);
    render(<PreviewZoomToolbar {...props} />);
    const toolbar = screen.getByTestId(`${props.testIdPrefix}-toolbar`);
    const scale = screen.getByRole('status', { name: '当前比例' });
    const fit = button(fitLabel);
    const actual = button('100%');
    expect(Array.from(toolbar.children)).toEqual([
      button('缩小'), scale, button('放大'), fit, actual, button('顺时针旋转 90°'),
    ]);
    expect(Array.from(toolbar.children, el => el.getAttribute('data-testid'))).toEqual(
      ['zoom-out', 'scale', 'zoom-in', 'fit', 'actual', 'rotate'].map(id => `${props.testIdPrefix}-${id}`),
    );
    checkControlSizes(toolbar, 3);
    expect(scale.textContent).toBe('100%');
    expect(scale.className).toContain('w-12');
    expect(fit.textContent).toBe(fitLabel);
    expect(fit.className).toContain('h-8 w-[68px] px-2');
    expect(actual.className.split(' ')).toEqual(expect.arrayContaining(['h-8', 'w-12', 'px-2']));
  });

  it('监听自身宽度，在紧凑态保留适应按钮的名称、提示和 100% 文字，变宽后恢复', () => {
    const { resize, disconnect } = mockResizeObserver();
    const props = makeProps(kind);
    const { unmount } = render(<PreviewZoomToolbar {...props} />);
    const toolbar = screen.getByRole('group');
    resize(279);
    expect(button(fitLabel).textContent).toBe('');
    resize(222);
    checkControlSizes(toolbar, 4);
    expect(toolbar.children).toHaveLength(6);
    const fit = button(fitLabel);
    expect(fit.getAttribute('aria-label')).toBe(fitLabel);
    expect(fit.title).toBe(fitLabel);
    expect(fit.querySelector('svg')?.classList.contains(iconClass)).toBe(true);
    expect(screen.getByRole('status').className).toContain('w-9');
    expect(button('100%').textContent).toBe('100%');
    expect(button('100%').className).toContain('w-9 px-0');
    fireEvent.click(fit);
    expect(props.onFit).toHaveBeenCalledOnce();
    resize(280);
    expect(button(fitLabel).textContent).toBe(fitLabel);
    expect(screen.getByRole('status').className).toContain('w-12');
    unmount();
    expect(disconnect).toHaveBeenCalledOnce();
  });
});

describe('PreviewZoomToolbar 交互', () => {
  it.each(['—', '<1%', '125%'])('以 12px 等宽数字原样显示 %s', scaleText => {
    render(<PreviewZoomToolbar {...makeProps()} scaleText={scaleText} />);
    const scale = screen.getByRole('status');
    expect(scale.textContent).toBe(scaleText);
    expect(scale.className.split(' ')).toEqual(expect.arrayContaining(['text-[12px]', 'font-mono', 'tabular-nums']));
  });

  it('五个按钮各自触发对应回调，旋转和激活状态由外部控制', () => {
    const props = makeProps();
    const { rerender } = render(<PreviewZoomToolbar {...props} />);
    for (const [name, callback] of [
      ['缩小', props.onZoomOut], ['放大', props.onZoomIn], ['适应宽度', props.onFit],
      ['100%', props.onActualSize], ['顺时针旋转 90°', props.onRotate],
    ] as const) {
      expect(callback).not.toHaveBeenCalled();
      fireEvent.click(button(name));
      expect(callback).toHaveBeenCalledOnce();
    }
    expect(button('适应宽度').getAttribute('aria-pressed')).toBe('true');
    expect(button('100%').getAttribute('aria-pressed')).toBe('false');
    rerender(<PreviewZoomToolbar {...props} fitActive={false} actualActive />);
    expect(button('适应宽度').getAttribute('aria-pressed')).toBe('false');
    expect(button('100%').getAttribute('aria-pressed')).toBe('true');
  });

  it('分别处理缩放上下限，整体禁用时所有按钮均不可用', () => {
    const props = makeProps();
    const { rerender } = render(<PreviewZoomToolbar {...props} canZoomIn={false} />);
    expect(button('放大').disabled).toBe(true);
    expect(button('缩小').disabled).toBe(false);
    rerender(<PreviewZoomToolbar {...props} canZoomOut={false} />);
    expect(button('放大').disabled).toBe(false);
    expect(button('缩小').disabled).toBe(true);
    rerender(<PreviewZoomToolbar {...props} disabled />);
    for (const control of screen.getAllByRole<HTMLButtonElement>('button')) {
      expect(control.disabled).toBe(true);
      fireEvent.click(control);
    }
    for (const callback of [props.onZoomOut, props.onZoomIn, props.onFit, props.onActualSize, props.onRotate]) {
      expect(callback).not.toHaveBeenCalled();
    }
  });
});
