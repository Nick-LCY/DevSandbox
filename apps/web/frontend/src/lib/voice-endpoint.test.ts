import { describe, expect, it } from 'vitest';

import {
  resolveVoiceEndpoint,
  VOICE_INPUT_EDGE_STT_URL,
  VOICE_INPUT_EDGE_VERIFY_URL,
} from './voice-endpoint';

describe('voice endpoint resolution', () => {
  it('默认相对路径解析到当前生产 origin', () => {
    const stt = resolveVoiceEndpoint(undefined, 'https://dev.sankabox.com');
    expect(stt).toBe('https://dev.sankabox.com/edge/stt');
    expect(new URL('/edge/verify', stt).toString()).toBe('https://dev.sankabox.com/edge/verify');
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

  it('无 window / 无 origin 时保留 SSR 官方绝对回退', () => {
    expect(resolveVoiceEndpoint(undefined, null)).toBe('https://dev.sankabox.com/edge/stt');
  });

  it('模块常量在当前测试环境仍是可请求的绝对 URL', () => {
    expect(VOICE_INPUT_EDGE_STT_URL).toMatch(/^https?:\/\//);
    expect(VOICE_INPUT_EDGE_VERIFY_URL).toMatch(/^https?:\/\/[^/]+\/edge\/verify$/);
  });
});
