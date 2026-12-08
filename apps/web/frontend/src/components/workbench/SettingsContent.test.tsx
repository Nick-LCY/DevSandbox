// @vitest-environment jsdom

import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_BACKEND_BASE_URL } from '../../lib/connection';
import { DEFAULT_TERMINAL_PREFERENCES } from '../../lib/terminal-preferences';
import { ToastProvider } from '../Toast';
import { SettingsContent } from './SettingsContent';

const mocks = vi.hoisted(() => ({
  proxyStatus: vi.fn(),
  cacheImages: vi.fn(),
  listTemplates: vi.fn(),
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
});

afterEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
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
    expect(screen.getByText('代理设置', { selector: 'h3' }).className).not.toContain('uppercase');
    expect(screen.getByText('代理设置', { selector: 'h3' }).className).toContain('text-[12px]');
    expect(screen.getByText('语音设置', { selector: 'h3' }).className).not.toContain('tracking-[0.14em]');
    expect(screen.getByTestId('page-settings-terminal-interaction').className).toContain('rounded-xl');
    expect(screen.getByLabelText('连接配置').className).toContain('rounded-xl');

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

    expect(screen.getByTestId('page-settings-refresh-button').className).toContain('max-desktop:h-9');
    expect(screen.getByTestId('page-settings-restart-button').className).toContain('max-desktop:h-9');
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
