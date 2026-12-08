import { readFileSync } from 'node:fs';

import { describe, expect, it, vi } from 'vitest';

import {
  resolveVoiceEndpoint,
  VOICE_INPUT_EDGE_STT_URL,
  VOICE_INPUT_EDGE_VERIFY_URL,
} from './voice-endpoint';

describe('voice endpoint resolution', () => {
  it('生产配置提供绝对 HTTPS 语音端点及绝对 VERIFY 地址', () => {
    const envContents = readFileSync(
      new URL('../../.env.production', import.meta.url),
      'utf8',
    );
    const endpoint = envContents.match(/^\s*VITE_VOICE_ENDPOINT\s*=\s*(.+?)\s*$/m)?.[1];

    expect(endpoint).toMatch(/^https:\/\//);
    const sttUrl = new URL(endpoint!);
    expect(sttUrl.protocol).toBe('https:');
    expect(sttUrl.hostname).not.toBe('');

    const verifyUrl = new URL('/edge/verify', sttUrl);
    expect(verifyUrl.protocol).toBe('https:');
    expect(verifyUrl.hostname).toBe(sttUrl.hostname);
    expect(verifyUrl.pathname).toBe('/edge/verify');
  });

  it('未配置时保持相对默认路径的开发语义', () => {
    expect(resolveVoiceEndpoint(undefined, 'http://localhost:5173')).toBe(
      'http://localhost:5173/edge/stt',
    );
    expect(resolveVoiceEndpoint(undefined, null)).toBe('/edge/stt');
  });

  it('配置绝对地址时导出的 STT / VERIFY 地址不受桌面 origin 影响', async () => {
    vi.resetModules();
    vi.stubEnv('VITE_VOICE_ENDPOINT', 'https://dev.sankabox.com/edge/stt');
    vi.stubGlobal('window', { location: { origin: 'http://tauri.localhost' } });

    try {
      const configured = await import('./voice-endpoint');
      expect(configured.VOICE_INPUT_EDGE_STT_URL).toBe(
        'https://dev.sankabox.com/edge/stt',
      );
      expect(configured.VOICE_INPUT_EDGE_VERIFY_URL).toBe(
        'https://dev.sankabox.com/edge/verify',
      );
    } finally {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });

  it('VITE_VOICE_ENDPOINT 的绝对地址优先，并强制 edge 路径', () => {
    expect(
      resolveVoiceEndpoint('https://voice.example.test/custom/path', 'https://dev.sankabox.com'),
    ).toBe('https://voice.example.test/edge/stt');
  });

  it('支持局域网明文 HTTP 地址', () => {
    expect(
      resolveVoiceEndpoint('http://192.168.1.20:5173/edge/stt', 'https://dev.sankabox.com'),
    ).toBe('http://192.168.1.20:5173/edge/stt');
  });

  it('相对配置仍派生当前 origin', () => {
    expect(resolveVoiceEndpoint('/voice', 'http://192.168.1.20:5173')).toBe(
      'http://192.168.1.20:5173/edge/stt',
    );
  });

  it('非法 scheme 回退到当前 origin 的默认端点', () => {
    expect(resolveVoiceEndpoint('ftp://voice.example.test/stt', 'https://dev.sankabox.com')).toBe(
      'https://dev.sankabox.com/edge/stt',
    );
  });

  it('空 host 的 HTTP 地址被拒绝并回退到默认端点', () => {
    expect(resolveVoiceEndpoint('http:///edge/stt', 'https://dev.sankabox.com')).toBe(
      'https://dev.sankabox.com/edge/stt',
    );
  });

  it('查询串与 hash 被规范化清掉', () => {
    expect(
      resolveVoiceEndpoint('https://voice.example.test/stt?token=bad#fragment', 'https://dev.sankabox.com'),
    ).toBe('https://voice.example.test/edge/stt');
  });

  it('无 window / 无 origin 时保留相对默认端点', () => {
    expect(resolveVoiceEndpoint(undefined, null)).toBe('/edge/stt');
  });

  it('模块常量在开发测试环境保持相对地址', () => {
    expect(VOICE_INPUT_EDGE_STT_URL).toBe('/edge/stt');
    expect(VOICE_INPUT_EDGE_VERIFY_URL).toBe('/edge/verify');
  });
});
