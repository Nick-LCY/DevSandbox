import { describe, expect, it } from 'vitest';

import { isKeyboardOpen } from './mobile-keyboard';

describe('isKeyboardOpen', () => {
  it('visualViewport 底部被明显遮挡时判定软键盘已弹起', () => {
    expect(isKeyboardOpen({ innerHeight: 800, viewportHeight: 480, offsetTop: 0 })).toBe(true);
    expect(isKeyboardOpen({ innerHeight: 800, viewportHeight: 480, offsetTop: 20 })).toBe(true);
  });

  it('工具栏轻微变化、没有 visualViewport 或 offset 后没有遮挡时保持关闭', () => {
    expect(isKeyboardOpen({ innerHeight: 800, viewportHeight: 701, offsetTop: 0 })).toBe(false);
    expect(isKeyboardOpen({ innerHeight: 800, viewportHeight: null, offsetTop: 0 })).toBe(false);
    expect(isKeyboardOpen({ innerHeight: 800, viewportHeight: 800, offsetTop: 20 })).toBe(false);
  });
});
