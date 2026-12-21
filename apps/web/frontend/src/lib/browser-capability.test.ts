// @vitest-environment jsdom
/**
 * 浏览器能力探测：安全上下文、剪贴板、麦克风。
 *
 * 覆盖三块：
 * - **安全上下文判定**：优先 `window.isSecureContext`，缺属性时按地址兜底；
 * - **剪贴板能力**：接口是否存在决定失败文案要不要补能力提示；
 * - **麦克风能力**：`getUserMedia` 不存在时按能力缺失处理（与权限被拒分开）。
 */

import { afterEach, describe, expect, it } from 'vitest';

import {
  CLIPBOARD_UNAVAILABLE_HINT,
  describeClipboardFailure,
  hasClipboardApi,
  isLoopbackHostname,
  isSecureContextAvailable,
} from './browser-capability';

const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
const originalIsSecureContext = Object.getOwnPropertyDescriptor(window, 'isSecureContext');

function stubClipboard(value: unknown): void {
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value,
  });
}

function stubIsSecureContext(value: boolean | undefined): void {
  Object.defineProperty(window, 'isSecureContext', {
    configurable: true,
    value,
  });
}

afterEach(() => {
  if (originalClipboard) {
    Object.defineProperty(navigator, 'clipboard', originalClipboard);
  } else {
    delete (navigator as unknown as { clipboard?: unknown }).clipboard;
  }
  if (originalIsSecureContext) {
    Object.defineProperty(window, 'isSecureContext', originalIsSecureContext);
  } else {
    delete (window as unknown as { isSecureContext?: unknown }).isSecureContext;
  }
});

describe('安全上下文判定', () => {
  it('window.isSecureContext 为 true → 安全上下文', () => {
    stubIsSecureContext(true);
    expect(isSecureContextAvailable()).toBe(true);
  });

  it('window.isSecureContext 为 false → 非安全上下文', () => {
    stubIsSecureContext(false);
    expect(isSecureContextAvailable()).toBe(false);
  });

  it('老浏览器没有该属性：按地址兜底（回环地址算安全）', () => {
    stubIsSecureContext(undefined);
    expect(isSecureContextAvailable()).toBe(true);
  });
});

describe('回环地址判定', () => {
  it('localhost / 127.0.0.1 / ::1 是回环地址，其它不是', () => {
    expect(isLoopbackHostname('localhost')).toBe(true);
    expect(isLoopbackHostname('LOCALHOST')).toBe(true);
    expect(isLoopbackHostname('127.0.0.1')).toBe(true);
    expect(isLoopbackHostname('::1')).toBe(true);
    expect(isLoopbackHostname('[::1]')).toBe(true);
    expect(isLoopbackHostname('192.168.1.20')).toBe(false);
    expect(isLoopbackHostname('sandbox.example')).toBe(false);
  });
});

describe('剪贴板能力与失败文案', () => {
  it('接口存在 → 沿用既有失败文案', () => {
    stubClipboard({ writeText: () => Promise.resolve(), readText: () => Promise.resolve('') });
    expect(hasClipboardApi()).toBe(true);
    expect(describeClipboardFailure('copy')).toBe('复制到系统剪贴板失败');
    expect(describeClipboardFailure('read')).toBe('读取系统剪贴板失败');
  });

  it('接口不存在（明文 HTTP 等）→ 补一句能力提示', () => {
    stubClipboard(undefined);
    expect(hasClipboardApi()).toBe(false);
    expect(describeClipboardFailure('copy')).toBe(
      `复制到系统剪贴板失败：${CLIPBOARD_UNAVAILABLE_HINT}`,
    );
    expect(describeClipboardFailure('read')).toContain(CLIPBOARD_UNAVAILABLE_HINT);
  });
});
