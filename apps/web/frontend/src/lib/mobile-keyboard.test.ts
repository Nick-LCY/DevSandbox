import { describe, expect, it } from 'vitest';

import { isKeyboardOpen } from './mobile-keyboard';

describe('isKeyboardOpen', () => {
  it('触屏设备的 visualViewport 高度缩减达到 100px 时判定软键盘已弹起', () => {
    expect(isKeyboardOpen({ innerHeight: 800, viewportHeight: 480, offsetTop: 0 }, true)).toBe(true);
    expect(isKeyboardOpen({ innerHeight: 800, viewportHeight: 480, offsetTop: 20 }, true)).toBe(true);
  });

  it('双阈值滞回：99→100 打开、100→70 保持、70→59 关闭、59→80 保持关闭', () => {
    expect(isKeyboardOpen({ innerHeight: 800, viewportHeight: 701, offsetTop: 0 }, true, false)).toBe(false);
    expect(isKeyboardOpen({ innerHeight: 800, viewportHeight: 700, offsetTop: 0 }, true, false)).toBe(true);
    expect(isKeyboardOpen({ innerHeight: 800, viewportHeight: 730, offsetTop: 0 }, true, true)).toBe(true);
    expect(isKeyboardOpen({ innerHeight: 800, viewportHeight: 741, offsetTop: 0 }, true, true)).toBe(false);
    expect(isKeyboardOpen({ innerHeight: 800, viewportHeight: 720, offsetTop: 0 }, true, false)).toBe(false);
    expect(isKeyboardOpen({ innerHeight: 800, viewportHeight: 700, offsetTop: 0 }, true, false)).toBe(true);
    expect(isKeyboardOpen({ innerHeight: 800, viewportHeight: 741, offsetTop: 0 }, true, true)).toBe(false);
    expect(isKeyboardOpen({ innerHeight: 800, viewportHeight: 730, offsetTop: 0 }, true, false)).toBe(false);
  });

  it('工具栏轻微变化、没有 visualViewport 或非触屏设备保持关闭', () => {
    expect(isKeyboardOpen({ innerHeight: 800, viewportHeight: null, offsetTop: 0 }, true)).toBe(false);
    expect(isKeyboardOpen({ innerHeight: 800, viewportHeight: 480, offsetTop: 0 }, false)).toBe(false);
  });
});
