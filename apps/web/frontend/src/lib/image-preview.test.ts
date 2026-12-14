import { describe, expect, it } from 'vitest';

import {
  calculateImageFitScale,
  calculatePinchScale,
  calculatePinchView,
  clampImageOffset,
  clampImageScale,
  stepImageScale,
} from './image-preview';

describe('适应窗口', () => {
  it.each([
    ['横图按宽度', 1600, 600, 800, 600, 0.5],
    ['竖图按高度', 400, 2400, 800, 600, 0.25],
    ['小图不放大', 160, 120, 800, 600, 1],
    ['极大图允许低于手动下限', 80000, 60000, 800, 600, 0.01],
    ['容器宽度为零', 1600, 1200, 0, 600, 1],
    ['容器高度为零', 1600, 1200, 800, 0, 1],
    ['图片尚未加载', 0, 0, 800, 600, 1],
  ] as const)('%s', (_, naturalWidth, naturalHeight, containerWidth, containerHeight, expected) => {
    expect(calculateImageFitScale({ naturalWidth, naturalHeight, containerWidth, containerHeight }))
      .toBe(expected);
  });
});

describe('手动缩放', () => {
  it('限制在 10% 到 800%，按钮按 1.25 倍往返', () => {
    expect(clampImageScale(0)).toBe(0.1);
    expect(clampImageScale(10)).toBe(8);
    expect(stepImageScale(1, 'in')).toBe(1.25);
    expect(stepImageScale(1.25, 'out')).toBe(1);
    expect(stepImageScale(7, 'in')).toBe(8);
    expect(stepImageScale(0.11, 'out')).toBe(0.1);
  });

  it('触顶后用实际缩放倍数保持锚点，保留起始平移', () => {
    const start = { scale: 4, offsetX: 20, offsetY: -10, distance: 100, center: { x: 50, y: 30 } };
    const current = { distance: 300, center: { x: 70, y: 60 } };
    expect(calculatePinchView(start, current)).toEqual({ scale: 8, offsetX: 10, offsetY: -20 });
  });

  it.each([
    [100, 150, 0.75], [100, 50, 0.25], [100, 0, 0.1], [10, 200, 8], [0, 50, 0.5],
  ])('双指间距 %i → %i', (startDistance, currentDistance, expected) => {
    expect(calculatePinchScale({ startScale: 0.5, startDistance, currentDistance })).toBe(expected);
  });
});

describe('平移边界', () => {
  const frame = { containerWidth: 400, containerHeight: 300, offsetX: 500, offsetY: -400 };

  it('图片小于容器时居中', () => {
    expect(clampImageOffset({ ...frame, scaledWidth: 200, scaledHeight: 100 }))
      .toEqual({ offsetX: 0, offsetY: 0 });
  });

  it('分别限制两轴，保留范围内的偏移', () => {
    expect(clampImageOffset({ ...frame, scaledWidth: 800, scaledHeight: 600 }))
      .toEqual({ offsetX: 200, offsetY: -150 });
    expect(clampImageOffset({ ...frame, scaledWidth: 300, scaledHeight: 1200 }))
      .toEqual({ offsetX: 0, offsetY: -400 });
  });
});
