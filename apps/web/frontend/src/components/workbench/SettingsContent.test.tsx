// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor, fireEvent } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_BACKEND_BASE_URL } from '../../lib/connection';
import { DEFAULT_TERMINAL_PREFERENCES } from '../../lib/terminal-preferences';
import { readServerVersionInfo, recordServerVersionInfo } from '../../lib/version';
import { ToastProvider } from '../Toast';
import { SettingsContent } from './SettingsContent';

const mocks = vi.hoisted(() => ({
  proxyStatus: vi.fn(),
  cacheImages: vi.fn(),
  listTemplates: vi.fn(),
  health: vi.fn(),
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
  return { ...actual, verifyVoiceCredentials: vi.fn() };
});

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
    total_files: 0,
    blob_files: 0,
    skipped_files: 0,
  });
  mocks.listTemplates.mockResolvedValue([]);
  // 健康检查：打开设置时读一次服务端版本（版本区靠它展示）。
  mocks.health.mockResolvedValue({
    version: '0.7.0',
    api_version: 1,
    build: 'a1b2c3d',
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  window.localStorage.clear();
  // 进程内的服务端版本缓存：用例之间复位（避免上一条用例的版本漏进下一条）。
  recordServerVersionInfo(null);
});

describe('SettingsContent', () => {
  it('stacked 模式按通用、代理、启动模板、语音顺序呈现全部区块', async () => {
    render(
      <ToastProvider>
        <SettingsContent
          layout="stacked"
          open
          connection={{ backendBaseUrl: DEFAULT_BACKEND_BASE_URL, token: 'sbx_test' }}
          onConnectionChange={vi.fn()}
          terminalPreferences={DEFAULT_TERMINAL_PREFERENCES}
          onTerminalPreferencesChange={vi.fn()}
        />
      </ToastProvider>,
    );

    await screen.findByTestId('page-settings-template-empty');
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(screen.getByTestId('page-settings-terminal-interaction')).toBeTruthy();
    expect(screen.getByTestId('page-settings-proxy-section')).toBeTruthy();
    expect(screen.getByLabelText('启动模板')).toBeTruthy();
    expect(screen.getByTestId('page-settings-voice-section')).toBeTruthy();

    const credentialInputs = [
      screen.getByTestId('page-settings-connection-base-url-input'),
      screen.getByTestId('page-settings-connection-token-input'),
      screen.getByTestId('page-settings-voice-account-id-input'),
      screen.getByTestId('page-settings-voice-token-input'),
    ];
    for (const input of credentialInputs) {
      expect(input.getAttribute('autocomplete')).toBe('off');
      expect(input.getAttribute('autocapitalize')).toBe('none');
      expect(input.getAttribute('autocorrect')).toBe('off');
      expect(input.getAttribute('spellcheck')).toBe('false');
    }

    expect(screen.getByTestId('page-settings-refresh-button').className).toContain('h-8');
    expect(screen.getByTestId('page-settings-restart-button').className).toContain('h-8');
    expect(screen.getByTestId('page-settings-cache-images-refresh-button').className).toContain(
      'max-desktop:min-h-8',
    );
    expect(screen.getByTestId('page-settings-template-refresh-button').className).toContain(
      'max-desktop:min-h-8',
    );
    expect(screen.getByTestId('page-settings-voice-test-button').className).toContain('h-8');
    expect(screen.getByTestId('page-settings-connection-test-button').className).toContain('h-8');
    expect(screen.getByTestId('page-settings-connection-save-button').className).toContain('h-8');
    expect(screen.getByTestId('page-settings-voice-token-visibility-button').className).toContain(
      'max-desktop:size-8',
    );

    const sections = [
      screen.getByTestId('page-settings-general-section'),
      screen.getByTestId('page-settings-proxy-stack'),
      screen.getByTestId('page-settings-templates-section'),
      screen.getByTestId('page-settings-voice-stack'),
    ];
    for (let index = 0; index < sections.length - 1; index += 1) {
      expect(
        sections[index].compareDocumentPosition(sections[index + 1]) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
  });

  it('手机 stacked 布局的缓存表格可横向滚动且保持最小可读宽度，桌面不加 min-width', async () => {
    mocks.cacheImages.mockResolvedValue({
      generated_at: '2026-01-01T00:00:00+00:00',
      images: [{
        repo: 'library/nginx',
        tags: ['latest'],
        digest: 'sha256:aa27bb3390799fefbf6b0ea27ff75b6b44d21beb6f8be93919fedcb0e60b3ea2',
        total_size_bytes: 1000,
        cached_at: '2026-01-01T00:00:00+00:00',
      }],
      total_files: 1,
      blob_files: 1,
      skipped_files: 0,
    });
    const common = {
      open: true,
      connection: { backendBaseUrl: DEFAULT_BACKEND_BASE_URL, token: 'sbx_test' },
      onConnectionChange: vi.fn(),
      terminalPreferences: DEFAULT_TERMINAL_PREFERENCES,
      onTerminalPreferencesChange: vi.fn(),
    } as const;

    const mobile = render(
      <ToastProvider>
        <SettingsContent {...common} layout="stacked" />
      </ToastProvider>,
    );
    await screen.findByTestId('page-settings-cache-images-row');
    expect(screen.getByTestId('page-settings-cache-images-scroll').className).toContain('overflow-auto');
    expect(screen.getByTestId('page-settings-cache-images-table').className).toContain('min-w-[560px]');

    mobile.unmount();
    render(
      <ToastProvider>
        <SettingsContent {...common} layout="tabs" />
      </ToastProvider>,
    );
    await screen.findByTestId('page-settings-cache-images-row');
    expect(screen.getByTestId('page-settings-cache-images-table').className).not.toContain('min-w-[560px]');
  });
});

describe('SettingsContent 的版本展示与接口版本兼容判定', () => {
  function settingsElement(backendBaseUrl: string) {
    return (
      <ToastProvider>
        <SettingsContent
          layout="stacked"
          open
          connection={{ backendBaseUrl, token: 'sbx_test' }}
          onConnectionChange={vi.fn()}
          terminalPreferences={DEFAULT_TERMINAL_PREFERENCES}
          onTerminalPreferencesChange={vi.fn()}
        />
      </ToastProvider>
    );
  }

  function renderSettings(backendBaseUrl = DEFAULT_BACKEND_BASE_URL) {
    return render(settingsElement(backendBaseUrl));
  }

  it('连接区展示客户端版本；服务端版本还没拿到时写「未获取」', async () => {
    renderSettings();

    // 客户端版本：构建期注入的值（单元测试里是占位值）。
    const client = await screen.findByTestId('page-settings-client-version');
    expect(client.textContent).toContain('v');

    // 服务端版本与接口版本：还没拿到就降级展示（不编内容、不报错）。
    expect(screen.getByTestId('page-settings-server-version').textContent).toBe('未获取');
    expect(screen.getByTestId('page-settings-api-version').textContent).toBe('未获取');
  });

  it('工作台健康轮询拿到过服务端版本：连接区直接展示它', async () => {
    // 工作台侧栏的健康轮询会把服务端版本记进进程内缓存（不必为开一次设置
    // 再打一次健康检查）。
    recordServerVersionInfo(
      readServerVersionInfo({
        status: 'ok',
        version: '0.7.0',
        data_root_configured: true,
        api_version: 1,
        build: 'a1b2c3d',
      }),
      DEFAULT_BACKEND_BASE_URL,
    );

    renderSettings();

    const server = await screen.findByTestId('page-settings-server-version');
    expect(server.textContent).toBe('v0.7.0（构建 a1b2c3d）');
    expect(screen.getByTestId('page-settings-api-version').textContent).toBe('1（兼容）');
  });

  it('切换后端地址后隐藏旧服务端版本和构建信息', async () => {
    recordServerVersionInfo(
      readServerVersionInfo({
        status: 'ok',
        version: '0.7.0',
        data_root_configured: true,
        api_version: 1,
        build: 'oldbuild',
      }),
      DEFAULT_BACKEND_BASE_URL,
    );
    const view = renderSettings();
    expect(screen.getByTestId('page-settings-server-version').textContent).toContain('oldbuild');

    view.rerender(settingsElement('http://backend-b:28642'));

    await waitFor(() => {
      expect(screen.getByTestId('page-settings-server-version').textContent).toBe('未获取');
      expect(screen.getByTestId('page-settings-api-version').textContent).toBe('未获取');
    });
  });

  it('工作台轮询拿到新的服务端版本：连接区的展示跟着更新', async () => {
    renderSettings();

    expect(screen.getByTestId('page-settings-server-version').textContent).toBe('未获取');

    // 工作台侧的健康轮询拿到新版本（进程内缓存）→ 版本展示跟着更新，
    // 不必重开设置。
    act(() => {
      recordServerVersionInfo(
        readServerVersionInfo({
          status: 'ok',
          version: '0.7.0',
          data_root_configured: true,
          api_version: 1,
          build: 'a1b2c3d',
        }),
        DEFAULT_BACKEND_BASE_URL,
      );
    });

    await waitFor(() =>
      expect(screen.getByTestId('page-settings-server-version').textContent).toBe(
        'v0.7.0（构建 a1b2c3d）',
      ),
    );
    expect(screen.getByTestId('page-settings-api-version').textContent).toBe('1（兼容）');
  });

  it('「测试连接」成功：展示服务端版本与接口版本（兼容）', async () => {
    renderSettings();

    fireEvent.click(screen.getByTestId('page-settings-connection-test-button'));

    const toast = await screen.findByTestId('page-toast-item');
    expect(toast.getAttribute('data-toast-kind')).toBe('success');
    expect(toast.getAttribute('data-toast-source')).toBe('connection');

    const server = screen.getByTestId('page-settings-server-version');
    await waitFor(() => expect(server.textContent).toBe('v0.7.0（构建 a1b2c3d）'));
    expect(screen.getByTestId('page-settings-api-version').textContent).toBe('1（兼容）');
  });

  it('服务端没给接口版本：降级展示「未知」，不报错', async () => {
    mocks.health.mockResolvedValue({ version: '0.1.0' });

    renderSettings();

    fireEvent.click(screen.getByTestId('page-settings-connection-test-button'));

    const apiVersion = await screen.findByTestId('page-settings-api-version');
    await waitFor(() => expect(apiVersion.textContent).toContain('未知'));
    expect(apiVersion.textContent).not.toContain('不兼容');
    // 信息提示，不是错误：没有就地错误条，toast 说明无法确认兼容性。
    expect(screen.queryByTestId('page-settings-connection-error')).toBeNull();
    const toast = await screen.findByTestId('page-toast-item');
    expect(toast.getAttribute('data-toast-kind')).toBe('info');
    expect(toast.textContent).toContain('无法确认兼容性');
  });

  it('接口版本对不上：版本区写明不兼容，「测试连接」弹明确提示', async () => {
    mocks.health.mockResolvedValue({
      version: '0.7.0',
      api_version: 2,
      build: 'a1b2c3d',
    });

    renderSettings();

    fireEvent.click(screen.getByTestId('page-settings-connection-test-button'));

    const toast = await screen.findByTestId('page-toast-item');
    expect(toast.getAttribute('data-toast-kind')).toBe('error');
    expect(toast.getAttribute('data-toast-source')).toBe('connection');
    expect(toast.textContent).toContain('接口版本不兼容');

    const apiVersion = screen.getByTestId('page-settings-api-version');
    await waitFor(() => expect(apiVersion.textContent).toContain('2（不兼容'));
    expect(apiVersion.textContent).toContain('客户端支持 1');
  });
});
