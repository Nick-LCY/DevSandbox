/**
 * 语音请求目标的判定：官方 Worker vs 自托管实例 vs 明确停用。
 *
 * 覆盖四条主线：
 * - **官方形态**：走构建期绝对端点（老行为不变，请求体与鉴权都不动）；
 * - **自托管且连的是本页面所在实例**：走该实例的 `/api/voice/*`，带平台
 *   Bearer；
 * - **自托管但手动切到了别的后端**：明确停用（语音密钥不发出去，平台令牌
 *   也不会用错）；
 * - **能力停用**：明文 HTTP（无麦克风能力）与缺令牌都明确停用。
 */

import { describe, expect, it } from 'vitest';

import { VOICE_INPUT_EDGE_STT_URL, VOICE_INPUT_EDGE_VERIFY_URL } from './voice-endpoint';
import {
  originOf,
  resolveVoiceTarget,
  VOICE_FOREIGN_INSTANCE_REASON,
  VOICE_INSECURE_CONTEXT_REASON,
  VOICE_MISSING_TOKEN_REASON,
  VOICE_UNKNOWN_INSTANCE_REASON,
} from './voice-target';

const SELF_HOSTED_ORIGIN = 'http://192.168.1.20:28642';

describe('语音目标判定', () => {
  it('官方形态：走构建期绝对端点（老行为不变）', () => {
    const target = resolveVoiceTarget({
      selfHosted: false,
      pageOrigin: SELF_HOSTED_ORIGIN,
      backendBaseUrl: 'http://10.0.0.5:8000',
      platformToken: 'sbx_test',
      secureContext: false,
    });

    expect(target).toEqual({
      kind: 'official',
      sttUrl: VOICE_INPUT_EDGE_STT_URL,
      verifyUrl: VOICE_INPUT_EDGE_VERIFY_URL,
    });
  });

  it('自托管且连的是本页面所在实例：走该实例的 /api/voice/*', () => {
    const target = resolveVoiceTarget({
      selfHosted: true,
      pageOrigin: SELF_HOSTED_ORIGIN,
      backendBaseUrl: SELF_HOSTED_ORIGIN,
      platformToken: ' sbx_test ',
      secureContext: true,
    });

    expect(target).toEqual({
      kind: 'self-hosted',
      sttUrl: `${SELF_HOSTED_ORIGIN}/api/voice/stt`,
      verifyUrl: `${SELF_HOSTED_ORIGIN}/api/voice/verify`,
      platformToken: 'sbx_test',
    });
  });

  it('自托管但手动切到了别的后端：明确停用（语音密钥不发出去）', () => {
    const target = resolveVoiceTarget({
      selfHosted: true,
      pageOrigin: SELF_HOSTED_ORIGIN,
      backendBaseUrl: 'http://10.0.0.5:8000',
      platformToken: 'sbx_test',
      secureContext: true,
    });

    expect(target).toEqual({
      kind: 'disabled',
      reason: VOICE_FOREIGN_INSTANCE_REASON,
    });
  });

  it('明文 HTTP（非安全上下文）：明确停用（不发送语音密钥）', () => {
    const target = resolveVoiceTarget({
      selfHosted: true,
      pageOrigin: SELF_HOSTED_ORIGIN,
      backendBaseUrl: SELF_HOSTED_ORIGIN,
      platformToken: 'sbx_test',
      secureContext: false,
    });

    expect(target).toEqual({
      kind: 'disabled',
      reason: VOICE_INSECURE_CONTEXT_REASON,
    });
  });

  it('页面 origin 取不到：明确停用', () => {
    const target = resolveVoiceTarget({
      selfHosted: true,
      pageOrigin: null,
      backendBaseUrl: SELF_HOSTED_ORIGIN,
      platformToken: 'sbx_test',
      secureContext: true,
    });

    expect(target).toEqual({
      kind: 'disabled',
      reason: VOICE_UNKNOWN_INSTANCE_REASON,
    });
  });

  it('尚未配置访问令牌：明确停用', () => {
    const target = resolveVoiceTarget({
      selfHosted: true,
      pageOrigin: SELF_HOSTED_ORIGIN,
      backendBaseUrl: SELF_HOSTED_ORIGIN,
      platformToken: '   ',
      secureContext: true,
    });

    expect(target).toEqual({
      kind: 'disabled',
      reason: VOICE_MISSING_TOKEN_REASON,
    });
  });
});

describe('地址 origin 推导', () => {
  it('http/https 取 origin，其余与非法值返回 null', () => {
    expect(originOf('http://10.0.0.5:8000')).toBe('http://10.0.0.5:8000');
    expect(originOf('https://sandbox.example')).toBe('https://sandbox.example');
    expect(originOf('ftp://host')).toBeNull();
    expect(originOf('不是地址')).toBeNull();
  });
});
