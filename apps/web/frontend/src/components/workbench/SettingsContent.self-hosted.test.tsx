// @vitest-environment jsdom
/**
 * 自托管形态下设置页的语音区：**能力停用时明确说明，且不发起任何请求**。
 *
 * 覆盖两块：
 * - **手动切到别的后端实例**：语音输入停用（语音密钥不会发给别的实例），
 *   「测试密钥」按钮禁用，开关禁用，并给出原因；
 * - **明文 HTTP（非安全上下文）**：同样停用并给出原因。
 *
 * 官方形态（没有自托管标记）的老行为不在这里重复 —— 见既有的设置抽屉用例。
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_TERMINAL_PREFERENCES } from '../../lib/terminal-preferences';
import { ToastProvider } from '../Toast';
import { SettingsContent } from './SettingsContent';

const mocks = vi.hoisted(() => ({
  proxyStatus: vi.fn(),
  cacheImages: vi.fn(),
  listTemplates: vi.fn(),
  health: vi.fn(),
  verifyVoiceCredentials: vi.fn(),
}));

vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>();
  return {
    ...actual,
    api: {
      ...actual.api,
      proxyStatus: mocks.proxyStatus,
      cacheImages: mocks.cacheImages,
      listTemplates: mocks.listTemplates,
      health: mocks.health,
    },
  };
});

vi.mock('../../api/voice', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/voice')>();
  return { ...actual, verifyVoiceCredentials: mocks.verifyVoiceCredentials };
});

const PAGE_ORIGIN = 'http://192.168.1.20:28642';
const originalLocation = Object.getOwnPropertyDescriptor(window, 'location');

function markSelfHosted(): void {
  const meta = document.createElement('meta');
  meta.setAttribute('name', 'sandbox-hosting');
  meta.setAttribute('content', 'self');
  document.head.appendChild(meta);
}

function setPageOrigin(origin: string): void {
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { origin, protocol: new URL(origin).protocol, hostname: new URL(origin).hostname },
  });
}

function setSecureContext(value: boolean): void {
  Object.defineProperty(window, 'isSecureContext', {
    configurable: true,
    value,
  });
}

/** 渲染设置内容（连接配置 = 生效配置）。 */
function renderSettings(backendBaseUrl: string): void {
  render(
    <ToastProvider>
      <SettingsContent
        layout="stacked"
        open
        connection={{ backendBaseUrl, token: 'sbx_test' }}
        onConnectionChange={vi.fn()}
        terminalPreferences={DEFAULT_TERMINAL_PREFERENCES}
        onTerminalPreferencesChange={vi.fn()}
      />
    </ToastProvider>,
  );
}

beforeEach(() => {
  mocks.proxyStatus.mockResolvedValue({
    container: { exists: true, running: true },
    healthy: true,
    tcp_ok: true,
    ca_fetchable: true,
    cache_size_bytes: 0,
    certificate_ready: true,
    proxy_url: 'http://127.0.0.1:3128',
    detail: '正常',
  });
  mocks.cacheImages.mockResolvedValue({
    generated_at: '2026-01-01T00:00:00+00:00',
    images: [],
    size_files: 0,
    total_size: 0,
    skipped: 0,
  });
  mocks.listTemplates.mockResolvedValue([]);
  mocks.health.mockResolvedValue({ version: '0.7.0', api_version: 1, build: 'a1b2c3d' });
  markSelfHosted();
  setPageOrigin(PAGE_ORIGIN);
  setSecureContext(true);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  window.localStorage.clear();
  document.head.querySelectorAll('meta[name="sandbox-hosting"]').forEach((node) => {
    node.remove();
  });
  if (originalLocation) {
    Object.defineProperty(window, 'location', originalLocation);
  }
});

describe('自托管形态下设置页的语音区', () => {
  it('连的是本页所在实例：语音区照常可用（不显示停用原因）', () => {
    renderSettings(PAGE_ORIGIN);

    expect(screen.queryByTestId('page-settings-voice-disabled-reason')).toBeNull();

    // 填好凭据后「测试密钥」可用（未被停用原因禁用）。
    fireEvent.change(screen.getByTestId('page-settings-voice-account-id-input'), {
      target: { value: '0123456789abcdef0123456789abcdef' },
    });
    fireEvent.change(screen.getByTestId('page-settings-voice-token-input'), {
      target: { value: 'voice-test-token-123456' },
    });
    expect(
      (screen.getByTestId('page-settings-voice-test-button') as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it('手动切到别的后端实例：明确停用，测试密钥按钮禁用且不发请求', () => {
    renderSettings('http://10.0.0.5:8000');

    const reason = screen.getByTestId('page-settings-voice-disabled-reason');
    expect(reason.textContent).toContain('已停用');
    expect(
      (screen.getByTestId('page-settings-voice-test-button') as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(
      (screen.getByTestId('page-settings-voice-switch') as HTMLButtonElement).disabled,
    ).toBe(true);

    fireEvent.click(screen.getByTestId('page-settings-voice-test-button'));
    expect(mocks.verifyVoiceCredentials).not.toHaveBeenCalled();
  });

  it('明文 HTTP（非安全上下文）：明确停用，语音密钥不外发', () => {
    setSecureContext(false);
    renderSettings(PAGE_ORIGIN);

    const reason = screen.getByTestId('page-settings-voice-disabled-reason');
    expect(reason.textContent).toContain('安全上下文');
    expect(
      (screen.getByTestId('page-settings-voice-test-button') as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(mocks.verifyVoiceCredentials).not.toHaveBeenCalled();
  });
});
