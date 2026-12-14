import { describe, expect, it } from 'vitest';

import {
  calculateImageFitScale,
  calculatePinchScale,
  calculatePinchView,
  calculateRotatedFitScale,
  calculateRotatedPinchView,
  clampImageOffset,
  clampImageScale,
  getRotatedImageSize,
  isQuarterTurnImage,
  nextImageRotation,
  normalizeImageRotation,
  rotateImagePoint,
  scaleImageOffsetForRotation,
  stepImageScale,
} from './image-preview';

describe('图片旋转', () => {
  it.each([
    [0, 0], [90, 90], [180, 180], [270, 270], [360, 0], [-90, 270], [450, 90],
    [46, 90], [-44, 0], [NaN, 0], [Infinity, 0], [-Infinity, 0],
  ])('将 %s° 归一化到 %i°', (value, expected) => {
    expect(normalizeImageRotation(value)).toBe(expected);
  });

  it('顺时针旋转四次回到原角度', () => {
    const first = nextImageRotation(0);
    const second = nextImageRotation(first);
    const third = nextImageRotation(second);
    expect([first, second, third, nextImageRotation(third)]).toEqual([90, 180, 270, 0]);
  });

  it.each([
    [0, false, 400, 900], [90, true, 900, 400],
    [180, false, 400, 900], [270, true, 900, 400],
  ] as const)('%i° 的宽高', (rotation, swapped, width, height) => {
    expect(isQuarterTurnImage(rotation)).toBe(swapped);
    expect(getRotatedImageSize(400, 900, rotation)).toEqual({ width, height });
  });

  const points = [[0, 3, -5], [90, 5, 3], [180, -3, 5], [270, -5, -3]] as const;
  it.each(points)('坐标顺时针旋转 %i°', (rotation, x, y) => {
    expect(rotateImagePoint({ x: 3, y: -5 }, rotation)).toEqual({ x, y });
  });

  it.each(points)('手动平移偏移量随图片旋转 %i°', (rotation, x, y) => {
    expect(scaleImageOffsetForRotation({ x: 3, y: -5 }, rotation)).toEqual({ x, y });
  });
});

describe('适应窗口', () => {
  const portrait = { naturalWidth: 400, naturalHeight: 2400, containerWidth: 800, containerHeight: 600 };

  it('竖图旋转 90° 后由按高度适应改为按宽度适应', () => {
    expect(calculateRotatedFitScale({ ...portrait, rotation: 0 })).toBe(600 / 2400);
    expect(calculateRotatedFitScale({ ...portrait, rotation: 90 })).toBe(800 / 2400);
  });

  it('旋转后仍不放大小图，容器任一轴为零时安全回退', () => {
    expect(calculateRotatedFitScale({ ...portrait, naturalHeight: 500, rotation: 270 })).toBe(1);
    expect(calculateRotatedFitScale({ ...portrait, containerWidth: 0, rotation: 90 })).toBe(1);
    expect(calculateRotatedFitScale({ ...portrait, containerHeight: 0, rotation: 90 })).toBe(1);
  });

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

describe('双指缩放下限与旋转锚点', () => {
  it('极小比例向内捏合时以起始比例为下限，省略下限仍夹到 10%', () => {
    const pinch = { startScale: 0.005, startDistance: 100, currentDistance: 50 };
    expect(calculatePinchScale(pinch)).toBe(0.1);
    expect(calculatePinchScale({ ...pinch, lowerBound: pinch.startScale })).toBe(0.005);
    expect(calculatePinchScale({ ...pinch, lowerBound: pinch.startScale, currentDistance: 200 })).toBe(0.01);
    expect(calculatePinchScale({ ...pinch, lowerBound: pinch.startScale, startDistance: 0 })).toBe(0.005);
  });

  it.each([50, 0, 2000])('从 50%% 起捏合至间距 %i 时传入起始比例不改变结果', (currentDistance) => {
    const pinch = { startScale: 0.5, startDistance: 100, currentDistance };
    expect(calculatePinchScale({ ...pinch, lowerBound: pinch.startScale })).toBe(calculatePinchScale(pinch));
  });

  const start = { scale: 0.5, offsetX: 20, offsetY: -10, distance: 100, center: { x: 50, y: 30 } };
  const current = { distance: 150, center: { x: 70, y: 60 } };

  it('0° 下与原入口的比例及两轴偏移逐值一致', () => {
    const expected = calculatePinchView(start, current);
    expect(expected).toEqual({ scale: 0.75, offsetX: 25, offsetY: 0 });
    expect(calculateRotatedPinchView({ start, current, rotation: 0 })).toStrictEqual(expected);
  });

  it('90° 下原图锚点 (80, -60) 缩放后跟随移动的双指中心', () => {
    // 起始屏幕向量 (30, 40) 逆旋转并除以 0.5，得到原图锚点 (80, -60)。
    const next = calculateRotatedPinchView({ start, current, rotation: 90 });
    expect(next).toEqual({ scale: 0.75, offsetX: 25, offsetY: 0 });
    expect({ x: next.offsetX + 60 * next.scale, y: next.offsetY + 80 * next.scale }).toEqual(current.center);
  });

  it('两个入口都自动使用极小起始比例，触底后仅跟随中心平移', () => {
    const tiny = { ...start, scale: 0.005 };
    const inward = { ...current, distance: 50 };
    const expected = { scale: 0.005, offsetX: 40, offsetY: 20 };
    expect(calculatePinchView(tiny, inward)).toEqual(expected);
    expect(calculateRotatedPinchView({ start: tiny, current: inward, rotation: 0 })).toEqual(expected);
    expect(calculateRotatedPinchView({ start: tiny, current: inward, rotation: 270 })).toEqual(expected);
  });
});

describe('平移边界', () => {
  const frame = { containerWidth: 400, containerHeight: 300, offsetX: 500, offsetY: -400 };

  it('传入旋转后的缩放尺寸时按屏幕轴限制偏移', () => {
    const { width, height } = getRotatedImageSize(300, 1200, 90);
    expect(clampImageOffset({ ...frame, scaledWidth: width, scaledHeight: height }))
      .toEqual({ offsetX: 400, offsetY: 0 });
  });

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
