// @vitest-environment jsdom
/**
 * 自托管形态下的连接配置默认地址。
 *
 * 覆盖三块：
 * - **首次连接**：默认地址是**页面所属实例的 origin**（绝对地址），用户只填
 *   令牌即可；
 * - **已存连接**：不被默认值覆盖（用户改过的后端照旧生效）；
 * - **官方形态**：默认地址仍是 `http://127.0.0.1:8000`（老行为不变）。
 */
import { afterEach, describe, expect, it } from 'vitest';

import {
  DEFAULT_BACKEND_BASE_URL,
  readStoredConnection,
  writeStoredConnection,
} from './connection';

const originalLocation = Object.getOwnPropertyDescriptor(window, 'location');

function setPageOrigin(origin: string): void {
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { origin, protocol: new URL(origin).protocol, hostname: new URL(origin).hostname },
  });
}

function markSelfHosted(): void {
  const meta = document.createElement('meta');
  meta.setAttribute('name', 'sandbox-hosting');
  meta.setAttribute('content', 'self');
  document.head.appendChild(meta);
}

/** 一个最小的 Storage 替身。 */
function memoryStorage(initial: Record<string, string> = {}): Storage {
  const map = new Map(Object.entries(initial));
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => Array.from(map.keys())[index] ?? null,
    removeItem: (key: string) => {
      map.delete(key);
    },
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

afterEach(() => {
  document.head.querySelectorAll('meta[name="sandbox-hosting"]').forEach((node) => {
    node.remove();
  });
  if (originalLocation) {
    Object.defineProperty(window, 'location', originalLocation);
  }
});

describe('自托管形态的默认后端地址', () => {
  it('首次连接：默认地址是页面所属实例的 origin（绝对地址）', () => {
    markSelfHosted();
    setPageOrigin('http://192.168.1.20:28642');

    expect(readStoredConnection(memoryStorage())).toEqual({
      backendBaseUrl: 'http://192.168.1.20:28642',
      token: '',
    });
  });

  it('已存连接不被默认值覆盖（用户改过的后端照旧生效）', () => {
    markSelfHosted();
    setPageOrigin('http://192.168.1.20:28642');
    const store = memoryStorage();
    writeStoredConnection({ backendBaseUrl: 'http://10.0.0.5:8000', token: 'sbx_abc' }, store);

    expect(readStoredConnection(store)).toEqual({
      backendBaseUrl: 'http://10.0.0.5:8000',
      token: 'sbx_abc',
    });
  });

  it('官方形态：默认地址仍是 http://127.0.0.1:8000（老行为不变）', () => {
    setPageOrigin('http://192.168.1.20:28642');

    expect(readStoredConnection(memoryStorage())).toEqual({
      backendBaseUrl: DEFAULT_BACKEND_BASE_URL,
      token: '',
    });
  });
});
