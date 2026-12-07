// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as router from '../../lib/router';
import { DEFAULT_BACKEND_BASE_URL } from '../../lib/connection';
import { DEFAULT_TERMINAL_PREFERENCES } from '../../lib/terminal-preferences';
import { ToastProvider } from '../Toast';
import { MobileSettingsPage } from './MobileSettingsPage';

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
  cleanup();
  vi.clearAllMocks();
  window.localStorage.clear();
});

describe('MobileSettingsPage', () => {
  it('是无 tablist 的全屏设置页，并按四区块顺序堆叠', async () => {
    render(
      <ToastProvider>
        <MobileSettingsPage
          connection={{ backendBaseUrl: DEFAULT_BACKEND_BASE_URL, token: 'sbx_test' }}
          onConnectionChange={vi.fn()}
          terminalPreferences={DEFAULT_TERMINAL_PREFERENCES}
          onTerminalPreferencesChange={vi.fn()}
        />
      </ToastProvider>,
    );

    expect(screen.getByRole('heading', { name: '设置' })).toBeTruthy();
    expect(screen.queryByRole('tablist')).toBeNull();
    await screen.findByTestId('page-settings-template-empty');

    const sections = [
      screen.getByTestId('page-settings-general-section'),
      screen.getByTestId('page-settings-proxy-stack'),
      screen.getByTestId('page-settings-templates-section'),
      screen.getByTestId('page-settings-voice-stack'),
    ];
    expect(sections[0].compareDocumentPosition(sections[1]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(sections[1].compareDocumentPosition(sections[2]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(sections[2].compareDocumentPosition(sections[3]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByTestId('page-settings-voice-section')).toBeTruthy();
  });

  it('关闭按钮调用全屏路由返回', () => {
    const close = vi.spyOn(router, 'closeMobileFullscreenRoute');
    render(
      <ToastProvider>
        <MobileSettingsPage
          connection={{ backendBaseUrl: DEFAULT_BACKEND_BASE_URL, token: 'sbx_test' }}
          onConnectionChange={vi.fn()}
          terminalPreferences={DEFAULT_TERMINAL_PREFERENCES}
          onTerminalPreferencesChange={vi.fn()}
        />
      </ToastProvider>,
    );

    fireEvent.click(screen.getByTestId('mobile-settings-page-close'));

    expect(close).toHaveBeenCalledTimes(1);
  });
});
