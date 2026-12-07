import { describe, expect, it } from 'vitest';

import {
  hasMeaningfulViewportChange,
  measureConsoleViewport,
  pixelValue,
} from './mobile-viewport';

describe('mobile viewport helpers', () => {
  it('将可视高度与底边整数像素化', () => {
    expect(
      measureConsoleViewport({ innerHeight: 800, viewportHeight: 499.6, offsetTop: 1.2 }),
    ).toEqual({ height: 500, keyboardTop: 501 });
  });

  it('没有 visualViewport 时退回 innerHeight', () => {
    expect(measureConsoleViewport({ innerHeight: 720, viewportHeight: null, offsetTop: 0 })).toEqual({
      height: 720,
      keyboardTop: 720,
    });
    expect(pixelValue(Number.NaN)).toBe(0);
  });

  it('小于 1px 的原始尺寸变化不触发更新', () => {
    const previous = { innerHeight: 800, viewportHeight: 500, offsetTop: 0 };
    expect(
      hasMeaningfulViewportChange(previous, {
        innerHeight: 800.5,
        viewportHeight: 500.5,
        offsetTop: 0.5,
      }),
    ).toBe(false);
    expect(
      hasMeaningfulViewportChange(previous, {
        innerHeight: 800,
        viewportHeight: 501,
        offsetTop: 0,
      }),
    ).toBe(true);
  });
});
