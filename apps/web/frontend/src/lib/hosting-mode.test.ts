// @vitest-environment jsdom
/**
 * 运行形态探测：官方网页 / 桌面壳 vs 自托管（Linux 部署）。
 *
 * 覆盖三块：
 * - **自托管标记**：`<meta name="sandbox-hosting" content="self">` 的识别；
 * - **标记缺失**：仍是官方形态（老行为不变）；
 * - **页面 origin**：取到的是绝对地址，取不到时为 null。
 */

import { afterEach, describe, expect, it } from 'vitest';

import {
  isSelfHostedPage,
  pageOrigin,
  SELF_HOSTING_META_NAME,
  SELF_HOSTING_META_VALUE,
} from './hosting-mode';

afterEach(() => {
  document.head.querySelectorAll('meta[name="sandbox-hosting"]').forEach((node) => {
    node.remove();
  });
});

/** 插入自托管标记（后端在返回 index 时做的事）。 */
function markSelfHosted(content = SELF_HOSTING_META_VALUE): void {
  const meta = document.createElement('meta');
  meta.setAttribute('name', SELF_HOSTING_META_NAME);
  meta.setAttribute('content', content);
  document.head.appendChild(meta);
}

describe('自托管形态探测', () => {
  it('带 sandbox-hosting=self 标记 → 自托管形态', () => {
    markSelfHosted();
    expect(isSelfHostedPage()).toBe(true);
  });

  it('没有标记 → 官方网页 / 桌面形态（老行为不变）', () => {
    expect(isSelfHostedPage()).toBe(false);
  });

  it('标记内容不是 self → 不算自托管', () => {
    markSelfHosted('other');
    expect(isSelfHostedPage()).toBe(false);
  });

  it('标记内容大小写与空白不敏感', () => {
    markSelfHosted('  SELF  ');
    expect(isSelfHostedPage()).toBe(true);
  });
});

describe('页面 origin', () => {
  it('取到的是绝对地址（scheme + host + port）', () => {
    const origin = pageOrigin();
    expect(origin).not.toBeNull();
    expect(origin).toMatch(/^https?:\/\//);
    expect(new URL(origin as string).origin).toBe(origin);
  });

  it('origin 取不到时返回 null', () => {
    const original = window.location;
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { origin: 'null' },
    });
    try {
      expect(pageOrigin()).toBeNull();
    } finally {
      Object.defineProperty(window, 'location', {
        configurable: true,
        value: original,
      });
    }
  });
});
