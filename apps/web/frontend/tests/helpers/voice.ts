import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

import { CONSOLE_STATIC_PORT, CONSOLE_TEST_PORT } from '../playwright.config';
import { RUNTIME_DIR, TESTS_DIR } from './paths';
import { waitPortFree } from './server';

export const DEFAULT_VOICE_PORT = Number(process.env.VOICE_TEST_PORT ?? '8300');
export const VOICE_HOST = '127.0.0.1';
const VOICE_RUNTIME_FILE = path.join(RUNTIME_DIR, 'voice.json');
const VOICE_SERVER_FILE = path.join(TESTS_DIR, 'helpers', 'voice-server.mjs');

export interface VoiceRuntime {
  pid: number;
  port: number;
  host: string;
  endpoint: string;
  controlUrl: string;
}

export interface VoiceRequestRecord {
  path: string;
  languagePresent: boolean;
  language: string | null;
  validWav: boolean | null;
  status: number;
  code: string | null;
}

export interface VoiceState {
  requests: VoiceRequestRecord[];
  verifyCode: string | null;
  sttCode: string | null;
  text: string;
  delayMs: number;
  networkFailure: boolean;
}

async function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once('error', () => resolve(false));
    probe.once('listening', () => probe.close(() => resolve(true)));
    probe.listen(port, VOICE_HOST);
  });
}

async function waitForVoice(port: number, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://${VOICE_HOST}:${port}/__voice__/state`, {
        signal: AbortSignal.timeout(500),
      });
      if (response.ok) {
        return;
      }
    } catch {
      // Keep polling until the child is listening.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`假语音上游在 ${timeoutMs} 毫秒内没有就绪（端口 ${port}）`);
}

export async function startVoiceServer(port = DEFAULT_VOICE_PORT): Promise<VoiceRuntime> {
  if (!(await portFree(port))) {
    throw new Error(`假语音上游端口 ${port} 已被占用，请设置 VOICE_TEST_PORT 换一个端口`);
  }
  fs.mkdirSync(RUNTIME_DIR, { recursive: true });
  const child: ChildProcess = spawn(process.execPath, [VOICE_SERVER_FILE, String(port)], {
    cwd: TESTS_DIR,
    env: {
      ...process.env,
      CONSOLE_STATIC_PORT: String(CONSOLE_STATIC_PORT),
      CONSOLE_TEST_PORT: String(CONSOLE_TEST_PORT),
    },
    stdio: ['ignore', 'ignore', 'ignore'],
  });
  const runtime: VoiceRuntime = {
    pid: child.pid ?? -1,
    port,
    host: VOICE_HOST,
    endpoint: `http://${VOICE_HOST}:${port}/edge/stt`,
    controlUrl: `http://${VOICE_HOST}:${port}/__voice__`,
  };
  fs.writeFileSync(VOICE_RUNTIME_FILE, JSON.stringify(runtime, null, 2), 'utf-8');
  try {
    await waitForVoice(port);
  } catch (error) {
    await stopVoiceServer(runtime).catch(() => undefined);
    throw error;
  }
  return runtime;
}

function isAlive(pid: number): boolean {
  if (pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export async function stopVoiceServer(runtime: VoiceRuntime): Promise<void> {
  if (isAlive(runtime.pid)) {
    try {
      process.kill(runtime.pid, 'SIGTERM');
    } catch {
      // The child exited between the probe and the signal.
    }
    await waitPortFree(runtime.port, 10_000).catch(() => undefined);
  }
  if (fs.existsSync(VOICE_RUNTIME_FILE)) {
    fs.rmSync(VOICE_RUNTIME_FILE, { force: true });
  }
}

export function readVoiceRuntime(): VoiceRuntime {
  if (!fs.existsSync(VOICE_RUNTIME_FILE)) {
    throw new Error(`找不到假语音上游运行信息：${VOICE_RUNTIME_FILE}`);
  }
  return JSON.parse(fs.readFileSync(VOICE_RUNTIME_FILE, 'utf-8')) as VoiceRuntime;
}

async function controlRequest<T>(runtime: VoiceRuntime, action: string, body?: object): Promise<T> {
  const response = await fetch(`${runtime.controlUrl}/${action}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    throw new Error(`假语音上游控制请求失败：${action} HTTP ${response.status}`);
  }
  return (await response.json()) as T;
}

export function resetVoiceServer(): Promise<{ ok: true }> {
  return controlRequest<{ ok: true }>(readVoiceRuntime(), 'reset', {});
}

export function configureVoiceServer(options: {
  verifyCode?: string | null;
  sttCode?: string | null;
  text?: string;
  delayMs?: number;
  networkFailure?: boolean;
}): Promise<{ ok: true }> {
  return controlRequest<{ ok: true }>(readVoiceRuntime(), 'configure', options);
}

export async function readVoiceState(): Promise<VoiceState> {
  return controlRequest<VoiceState>(readVoiceRuntime(), 'state');
}
