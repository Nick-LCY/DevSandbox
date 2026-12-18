/**
 * 客户端版本信息与服务端接口版本兼容判定。
 *
 * 覆盖三件事：
 * - **构建期注入的取值**：版本号与构建短哈希取注入值；没注入时落占位值
 *   （单元测试不经过 vite 的 `define`，两个标识符在运行时不存在）；
 * - **兼容只认接口版本**：对得上 = 兼容；对不上 = 明确提示；服务端没给
 *   接口版本 = 未知（降级展示，不报错，也**不**当成兼容）；
 * - **展示换算**：版本号带 `v` 前缀、构建短哈希带「构建」前缀，缺的那份
 *   不编内容出来。
 */
import { describe, expect, it, vi } from 'vitest';

import type { HealthResponse } from '../api/types';
import {
  CLIENT_API_VERSION,
  describeServiceVersion,
  evaluateCompatibility,
  FALLBACK_CLIENT_BUILD,
  FALLBACK_CLIENT_VERSION,
  formatBuild,
  formatVersion,
  formatVersionInfo,
  lastKnownServerVersionInfo,
  readClientVersionInfo,
  readServerVersionInfo,
  recordServerVersionInfo,
  subscribeServerVersionInfo,
  SUPPORTED_API_VERSIONS,
} from './version';

/** 造一份健康检查响应（字段按后端契约给）。 */
function health(overrides: Partial<HealthResponse> = {}): HealthResponse {
  return {
    status: 'ok',
    version: '0.7.0',
    data_root_configured: true,
    api_version: 1,
    build: 'a1b2c3d',
    ...overrides,
  };
}

describe('客户端版本信息', () => {
  it('构建期没注入时落占位值（不报错，也不显示空版本）', () => {
    const info = readClientVersionInfo();

    expect(info.version).toBe(FALLBACK_CLIENT_VERSION);
    expect(info.build).toBe(FALLBACK_CLIENT_BUILD);
  });
});

describe('服务端版本信息的读取', () => {
  it('字段齐全时原样读出', () => {
    const info = readServerVersionInfo(health());

    expect(info.version).toBe('0.7.0');
    expect(info.build).toBe('a1b2c3d');
    expect(info.apiVersion).toBe(1);
  });

  it('历史后端没有接口版本字段：接口版本降级为 null（= 未知）', () => {
    const info = readServerVersionInfo(health({ api_version: undefined }));

    expect(info.apiVersion).toBeNull();
  });

  it('接口版本不是整数时同样按未知处理', () => {
    const info = readServerVersionInfo(
      health({ api_version: '1' as unknown as number }),
    );

    expect(info.apiVersion).toBeNull();
  });

  it('整个响应缺失时各项降级为空（不抛异常）', () => {
    const info = readServerVersionInfo(null);

    expect(info.version).toBe('');
    expect(info.build).toBe('');
    expect(info.apiVersion).toBeNull();
  });
});

describe('服务端版本信息的进程内缓存', () => {
  it('记下后能读回；内容没变时不通知订阅者', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeServerVersionInfo(listener);
    try {
      recordServerVersionInfo(null);
      expect(listener).not.toHaveBeenCalled();

      const info = readServerVersionInfo(health());
      recordServerVersionInfo(info);
      expect(listener).toHaveBeenCalledTimes(1);
      expect(lastKnownServerVersionInfo()).toEqual(info);

      // 内容相同：健康轮询每一拍都一样，不该反复通知（避免无谓重渲染）。
      recordServerVersionInfo(readServerVersionInfo(health()));
      expect(listener).toHaveBeenCalledTimes(1);

      // 内容变了：通知一次。
      recordServerVersionInfo(readServerVersionInfo(health({ build: 'fffffff' })));
      expect(listener).toHaveBeenCalledTimes(2);
    } finally {
      unsubscribe();
      recordServerVersionInfo(null);
    }
  });

  it('切换后端基址后不返回上一个后端的构建信息', () => {
    const info = readServerVersionInfo(health());
    recordServerVersionInfo(info, 'http://backend-a:28642');

    expect(lastKnownServerVersionInfo('http://backend-a:28642')).toEqual(info);
    expect(lastKnownServerVersionInfo('http://backend-b:28642')).toBeNull();

    recordServerVersionInfo(null);
  });
});

describe('接口版本兼容判定', () => {
  it('接口版本在支持集合里：兼容', () => {
    const compatibility = evaluateCompatibility(readServerVersionInfo(health()));

    expect(compatibility.state).toBe('compatible');
    expect(SUPPORTED_API_VERSIONS).toContain(CLIENT_API_VERSION);
  });

  it('接口版本对不上：明确提示，并报出双方版本', () => {
    const compatibility = evaluateCompatibility(
      readServerVersionInfo(health({ api_version: 2 })),
    );

    expect(compatibility.state).toBe('incompatible');
    if (compatibility.state !== 'incompatible') {
      throw new Error('预期判定为不兼容');
    }
    expect(compatibility.apiVersion).toBe(2);
    expect(compatibility.message).toContain('接口版本不兼容');
    expect(compatibility.message).toContain('客户端支持接口版本 1');
    expect(compatibility.message).toContain('服务端为 2');
  });

  it('服务端没给接口版本：判为未知（既不当兼容，也不当成不兼容报错）', () => {
    const compatibility = evaluateCompatibility(
      readServerVersionInfo(health({ api_version: undefined })),
    );

    expect(compatibility.state).toBe('unknown');
    if (compatibility.state !== 'unknown') {
      throw new Error('预期判定为未知');
    }
    // 未知也要说清楚：不为历史 0.1.0 后端提供专门兼容。
    expect(compatibility.message).toContain('api_version');
    expect(compatibility.message).toContain('0.1.0');
  });

  it('兼容判定只看接口版本：版本号与构建号不同不影响结论', () => {
    const compatible = evaluateCompatibility(
      readServerVersionInfo(health({ version: '9.9.9', build: 'ffffffff' })),
    );
    const mismatched = evaluateCompatibility(
      readServerVersionInfo(health({ version: '0.1.0', build: 'old', api_version: 7 })),
    );

    expect(compatible.state).toBe('compatible');
    expect(mismatched.state).toBe('incompatible');
  });
});

describe('版本展示换算', () => {
  it('版本号带 v 前缀，构建短哈希带「构建」前缀', () => {
    expect(formatVersion('0.7.0')).toBe('v0.7.0');
    expect(formatBuild('a1b2c3d')).toBe('构建 a1b2c3d');
  });

  it('缺的那份不编内容出来', () => {
    expect(formatVersion('')).toBe('未知版本');
    expect(formatBuild('')).toBe('构建未知');
    expect(formatVersionInfo({ version: '0.7.0', build: '' })).toBe('v0.7.0');
  });

  it('版本与构建合成一行', () => {
    expect(formatVersionInfo({ version: '0.7.0', build: 'a1b2c3d' })).toBe(
      'v0.7.0（构建 a1b2c3d）',
    );
  });
});

describe('侧栏健康自检的一行文案', () => {
  it('接口版本对得上：版本、构建与接口版本都在里头', () => {
    const server = readServerVersionInfo(health());
    const text = describeServiceVersion(server, evaluateCompatibility(server));

    expect(text).toBe('服务正常（v0.7.0 · 构建 a1b2c3d · 接口 1）');
  });

  it('服务端没给接口版本：降级展示「接口版本未知」，不静默当兼容', () => {
    const server = readServerVersionInfo(health({ api_version: undefined }));
    const text = describeServiceVersion(server, evaluateCompatibility(server));

    expect(text).toBe('服务正常（v0.7.0 · 构建 a1b2c3d · 接口版本未知）');
  });

  it('服务端没给构建短哈希：那一段不出现', () => {
    const server = readServerVersionInfo(health({ build: undefined }));
    const text = describeServiceVersion(server, evaluateCompatibility(server));

    expect(text).toBe('服务正常（v0.7.0 · 接口 1）');
  });
});
