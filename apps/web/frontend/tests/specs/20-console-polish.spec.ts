import { expect, test } from '@playwright/test';

import { clearConnection } from '../helpers/connection';
import { openSettingsDrawer, toastItem } from '../helpers/console';
import { TEST_TOKEN } from '../helpers/auth';

const DESKTOP_RELEASES_URL = 'https://github.com/Nick-LCY/DevSandbox/releases';

test.describe('控制台首屏与连接配置微调', () => {
  test('设置抽屉 Enter 保存且不触发测试连接，下载入口属性正确', async ({ page }) => {
    await openSettingsDrawer(page);
    await expect(page.getByTestId('page-layout-health')).toHaveAttribute('data-health-state', 'ok', {
      timeout: 30_000,
    });

    let healthRequests = 0;
    const countHealth = (request: { url(): string; method(): string }): void => {
      if (request.method() === 'GET' && request.url().includes('/api/health')) {
        healthRequests += 1;
      }
    };
    page.on('request', countHealth);
    await page.getByTestId('page-settings-connection-token-input').fill(TEST_TOKEN);
    await page.getByTestId('page-settings-connection-token-input').press('Enter');

    await expect(toastItem(page, 'success', 'connection')).toContainText('连接配置已保存');
    await page.waitForTimeout(500);
    expect(healthRequests, 'Enter 保存不应触发测试连接').toBe(0);

    const link = page.getByTestId('page-settings-connection-download-link');
    await expect(link).toHaveAttribute('href', DESKTOP_RELEASES_URL);
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    await page.removeListener('request', countHealth);
  });

  test('连接引导页下载入口属性正确，React 就绪后加载层消失', async ({ page }) => {
    await clearConnection(page);
    await page.goto('/');

    await expect(page.getByTestId('page-connection-setup')).toBeVisible();
    await expect(page.getByTestId('page-loading-screen')).toHaveCount(0);

    const link = page.getByTestId('page-connection-download-link');
    await expect(link).toHaveAttribute('href', DESKTOP_RELEASES_URL);
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });
});
