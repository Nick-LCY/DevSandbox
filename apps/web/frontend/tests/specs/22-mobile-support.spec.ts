/**
 * 手机端支持主验收：在真实后端与真实沙箱上覆盖移动工作台、全屏路由、
 * 设置堆叠、功能键条静态布局和终端触摸手势。
 *
 * 软键盘本身不在 Playwright 证据范围内。功能键条用 visualViewport 高度
 * 缩减模拟「键盘态」，Android Chrome 上的逐键不收键盘仍由用户真机核验。
 */

import { randomUUID } from 'node:crypto';

import { devices, expect, test, type Page } from '@playwright/test';

import { clearTerminalSessions, createSandbox, deleteSandbox, listSandboxes } from '../helpers/api';
import {
  expectTerminalConnected,
  expectTerminalText,
  openTerminal,
  surfaceOf,
  typeInTerminal,
} from '../helpers/terminal';

const SANDBOX_NAME = `acc-mob-${process.pid}-${randomUUID().replaceAll('-', '').slice(0, 6)}`;
const IMAGE = 'nicklin9907/sandbox-platform-base:0.3.0';

let sandboxClaimed = false;

// 移动能力只在本文件局部覆盖，不新增 Playwright project，避免桌面 spec 重跑一遍。
test.use({ ...devices['Pixel 7'], hasTouch: true });

async function openSandboxRoute(page: Page): Promise<void> {
  await page.goto(`/#/sandboxes/${encodeURIComponent(SANDBOX_NAME)}`);
  await expect(page.getByTestId('page-sandbox-detail-terminal-panel')).toBeVisible();
  await expect
    .poll(
      async () => await page.getByTestId('page-sandbox-detail-terminal-new-button').isEnabled(),
      { timeout: 30_000, message: '移动工作台没有等到运行中的沙箱终端入口' },
    )
    .toBe(true);
}

async function openMobileTerminal(page: Page): Promise<string> {
  await openSandboxRoute(page);
  const sessionId = await openTerminal(page);
  await expectTerminalConnected(page);
  await expect(surfaceOf(page, sessionId)).toBeVisible();
  return sessionId;
}

async function assertMinimumTargetSize(page: Page, testId: string): Promise<void> {
  const box = await page.getByTestId(testId).boundingBox();
  expect(box, `${testId} 没有可见边界`).not.toBeNull();
  expect(box!.width, `${testId} 宽度不足 32px`).toBeGreaterThanOrEqual(32);
  expect(box!.height, `${testId} 高度不足 32px`).toBeGreaterThanOrEqual(32);
}

async function setSimulatedKeyboardViewport(page: Page, height: number): Promise<void> {
  await page.evaluate((keyboardHeight) => {
    const viewport = window.visualViewport;
    if (!viewport) {
      throw new Error('当前浏览器没有 visualViewport，无法模拟键盘态');
    }
    Object.defineProperty(viewport, 'height', {
      configurable: true,
      get: () => window.innerHeight - keyboardHeight,
    });
    viewport.dispatchEvent(new Event('resize'));
    window.dispatchEvent(new Event('resize'));
  }, height);
}

/**
 * 在真实浏览器 DOM 上派发 TouchEvent，走产品的捕获阶段触摸状态机。
 * 这覆盖可模拟的触摸路径，不把合成事件扩展解释为 iOS 或 Android 真机表现。
 */
async function dispatchTouchSwipe(
  page: Page,
  sessionId: string,
  points: Array<{ x: number; y: number }>,
): Promise<void> {
  await page.evaluate(
    ({ sessionId: currentSessionId, points: touchPoints }) => {
      const surface = document.querySelector<HTMLElement>(
        `[data-testid="page-sandbox-detail-terminal-surface"][data-session-id="${CSS.escape(currentSessionId)}"]`,
      );
      const target = surface?.querySelector<HTMLElement>('.xterm');
      if (!target) {
        throw new Error('找不到移动终端的 xterm 触摸目标');
      }

      const makeTouch = (point: { x: number; y: number }): Touch =>
        new Touch({
          identifier: 1,
          target,
          clientX: point.x,
          clientY: point.y,
          screenX: point.x,
          screenY: point.y,
          pageX: point.x,
          pageY: point.y,
        });
      const dispatch = (
        type: 'touchstart' | 'touchmove' | 'touchend',
        active: Touch[],
        changed: Touch[],
      ): void => {
        target.dispatchEvent(
          new TouchEvent(type, {
            bubbles: true,
            cancelable: true,
            touches: active,
            changedTouches: changed,
            targetTouches: active,
          }),
        );
      };

      const first = makeTouch(touchPoints[0]);
      dispatch('touchstart', [first], [first]);
      for (const point of touchPoints.slice(1)) {
        const next = makeTouch(point);
        dispatch('touchmove', [next], [next]);
      }
      const last = makeTouch(touchPoints[touchPoints.length - 1]);
      dispatch('touchend', [], [last]);
    },
    { sessionId, points },
  );
}

test.describe('手机端支持主验收', () => {
  test.beforeAll(async () => {
    const existing = (await listSandboxes()).find((item) => item.name === SANDBOX_NAME);
    if (existing) {
      throw new Error(`验收沙箱名意外已存在，拒绝复用：${SANDBOX_NAME}`);
    }
    sandboxClaimed = true;
    try {
      await createSandbox({
        name: SANDBOX_NAME,
        image: IMAGE,
        command: 'sleep infinity',
      });
    } catch (error) {
      await deleteSandbox(SANDBOX_NAME).catch(() => undefined);
      sandboxClaimed = false;
      throw error;
    }
  });

  test.afterAll(async () => {
    if (!sandboxClaimed) {
      return;
    }
    await clearTerminalSessions(SANDBOX_NAME).catch(() => undefined);
    await deleteSandbox(SANDBOX_NAME).catch(() => undefined);
  });

  test.beforeEach(async () => {
    // 终端会话是宿主侧持久资源；每条用例清场，但所有用例复用同一真实沙箱。
    await clearTerminalSessions(SANDBOX_NAME);
  });

  test('手机工作台布局：顶栏、标签栏与终端占满剩余空间', async ({ page }) => {
    await page.setViewportSize({ width: 412, height: 915 });
    const sessionId = await openMobileTerminal(page);

    const shell = page.getByTestId('mobile-workbench-shell');
    const shellBox = await shell.boundingBox();
    const topBar = page.getByTestId('mobile-top-bar');
    const topBarBox = await topBar.boundingBox();
    const tabs = page.getByTestId('page-mobile-workspace-tabs');
    const tabsBox = await tabs.boundingBox();
    const surface = surfaceOf(page, sessionId);
    const surfaceBox = await surface.boundingBox();

    expect(shellBox).not.toBeNull();
    expect(topBarBox).not.toBeNull();
    expect(tabsBox).not.toBeNull();
    expect(surfaceBox).not.toBeNull();
    expect(topBarBox!.height).toBeCloseTo(44, 0);
    // Pixel 7 的设备像素取整可能把 CSS 42px 渲染为 41px；允许单像素光栅误差。
    expect(tabsBox!.height).toBeGreaterThanOrEqual(41);
    expect(tabsBox!.height).toBeLessThanOrEqual(43);
    expect(surfaceBox!.y).toBeGreaterThanOrEqual(topBarBox!.y + 42 + 40);
    expect(surfaceBox!.y + surfaceBox!.height).toBeCloseTo(shellBox!.y + shellBox!.height, 0);

    await expect(page.getByTestId('page-layout-sidebar')).toHaveCount(0);
    await expect(page.getByTestId('page-file-pane')).toHaveCount(0);
    await expect(page.getByTestId('page-sandbox-detail-obsidian-tab')).toHaveCount(0);
    await expect(page.getByTestId('page-sandbox-detail-obsidian-workspace')).toHaveCount(0);

    const terminalTab = page.getByTestId('page-mobile-workspace-tabs-current');
    const terminalTabBox = await terminalTab.boundingBox();
    expect(terminalTabBox).not.toBeNull();
    expect(terminalTabBox!.height).toBeGreaterThanOrEqual(32);
    await assertMinimumTargetSize(page, 'page-mobile-workspace-tabs-main');
    await assertMinimumTargetSize(page, 'page-mobile-workspace-tabs-secondary');
    await assertMinimumTargetSize(page, 'page-mobile-workspace-tabs-picker');
    // 手机端明确不提供终端面板全屏入口；全屏按钮只保留在桌面布局。
    await assertMinimumTargetSize(page, 'mobile-top-bar-menu');
    await expect(page.getByTestId('page-sandbox-detail-terminal-fullscreen-button')).toHaveCount(0);
    await expect(page.getByTestId('page-sandbox-detail-terminal-tab')).toHaveCount(0);
    await expect(page.getByTestId('page-sandbox-detail-obsidian-tab')).toHaveCount(0);
  });

  test('手机标签浮层切换与终端 / 文件视图路由、可见性', async ({ page }) => {
    await page.setViewportSize({ width: 412, height: 915 });
    const sessionId = await openMobileTerminal(page);
    await typeInTerminal(
      page,
      sessionId,
      "cd /tmp && printf '# C2 Mobile' > /tmp/c2-mobile.md && printf C2_MOBILE_READY",
    );
    await expectTerminalText(page, sessionId, 'C2_MOBILE_READY');

    await page.getByTestId('page-mobile-workspace-tabs-picker').click();
    const picker = page.getByTestId('page-mobile-workspace-tab-picker');
    await expect(picker).toBeVisible();
    await expect(picker.getByTestId('page-mobile-workspace-tab-picker-obsidian')).toBeVisible();
    await picker.getByTestId('page-mobile-workspace-tab-picker-obsidian').click();
    await expect(page).toHaveURL(new RegExp(`#\/sandboxes\/${SANDBOX_NAME}\/obsidian$`));
    await expect(page.getByTestId('page-mobile-workspace-tabs-obsidian-logo')).toHaveCount(1);
    await expect(page.getByTestId('page-mobile-workspace-tabs-lifecycle')).toHaveCount(0);
    await expect(page.getByTestId('page-mobile-workspace-tabs-secondary')).toBeDisabled();

    await expect(page.getByTestId('page-sandbox-detail-obsidian-onboarding')).toBeVisible();
    await page.getByTestId('page-sandbox-detail-obsidian-root-input').fill('/tmp');
    await page.getByTestId('page-sandbox-detail-obsidian-root-open-button').click();
    await expect(page.getByTestId('page-sandbox-detail-obsidian-vault-tree')).toBeVisible();
    const mobileMarkdown = page.locator(
      '[data-testid="page-sandbox-detail-obsidian-tree-file"][data-path="/tmp/c2-mobile.md"]',
    );
    await expect(mobileMarkdown).toBeVisible();

    await page.getByTestId('page-mobile-workspace-tabs-secondary').click();
    await expect(page).toHaveURL(new RegExp(`#\/sandboxes\/${SANDBOX_NAME}\/obsidian\/tree$`));
    await expect(page.getByTestId('page-sandbox-detail-obsidian-vault-tree')).toBeVisible();
    await expect(page.getByTestId('page-sandbox-detail-obsidian')).toHaveClass(/rounded-none/);
    await expect(page.getByTestId('page-sandbox-detail-obsidian')).not.toHaveClass(/(^| )border( |$)/);
    await expect(page.getByTestId('page-sandbox-detail-obsidian-preview')).toHaveCount(0);
    await expect(page.getByTestId('page-sandbox-detail-obsidian-divider')).toHaveCount(0);

    await mobileMarkdown.click();
    await expect(page).toHaveURL(new RegExp(`#\/sandboxes\/${SANDBOX_NAME}\/obsidian$`));
    await expect(page.getByTestId('page-sandbox-detail-obsidian-preview-title')).toHaveText(
      'c2-mobile.md',
    );
    await expect(
      page.getByTestId('page-sandbox-detail-obsidian-preview-change-root-button'),
    ).toBeVisible();

    await page.getByTestId('page-mobile-workspace-tabs-secondary').click();
    await expect(page.getByTestId('page-sandbox-detail-obsidian-change-root-button')).toBeVisible();
    await page.getByTestId('page-sandbox-detail-obsidian-change-root-button').click();
    await expect(page.getByTestId('page-sandbox-detail-obsidian-root-input')).toBeVisible();
    await page.getByTestId('page-sandbox-detail-obsidian-root-input').click();
    await expect(page).toHaveURL(new RegExp(`#\/sandboxes\/${SANDBOX_NAME}\/obsidian\/tree$`));

    await page.goto(`/#/sandboxes/${SANDBOX_NAME}/${sessionId}/files`);
    await expect(page.getByTestId('page-mobile-file-browser-view')).toBeVisible();
    await expect(page.getByTestId('page-file-pane-collapse-button')).toHaveCount(0);
    const fileRow = page.locator(
      '[data-testid="page-file-browser-row"][data-name="c2-mobile.md"]',
    );
    await expect(fileRow).toBeVisible();
    await fileRow.click();
    await expect(page.getByTestId('page-file-preview-body')).toBeVisible();
    await expect(page.getByTestId('page-file-preview-toolbar-download-button')).toBeVisible();
    await page.getByTestId('page-file-preview-back-button').click();
    await expect(page.getByTestId('page-file-browser-parent-row')).toBeVisible();
    await page.getByTestId('page-file-browser-parent-row').click();
    await expect(
      page.locator('[data-testid="page-file-browser-crumb"][aria-current="page"]'),
    ).toHaveCount(1);
    await expect(page.getByTestId('page-file-browser-parent-row')).toHaveCount(0);
    await expect(page.getByTestId('page-file-browser-row-download-button')).toHaveCount(0);
    await expect(surfaceOf(page, sessionId)).toBeHidden();

    await page.goto(`/#/sandboxes/${SANDBOX_NAME}/${sessionId}`);
    await expect(page.getByTestId('page-mobile-file-browser-view')).toHaveCount(0);
    await expect(surfaceOf(page, sessionId)).toBeVisible();
  });
  test('沙箱列表页：头部顺序正确，点击列表项直接进入终端', async ({ page }) => {
    await page.setViewportSize({ width: 412, height: 915 });
    await openMobileTerminal(page);
    await page.getByTestId('mobile-top-bar-menu').click();
    await expect(page).toHaveURL(/#\/sandboxes$/);

    const listPage = page.getByTestId('mobile-sandboxes-page');
    await expect(listPage).toBeVisible();
    const header = page.getByTestId('mobile-sandboxes-page-header');
    await expect(header).toContainText('沙箱控制台');
    await expect(header.locator('button')).toHaveCount(3);
    expect(
      await header.locator('button').evaluateAll((buttons) =>
        buttons.map((button) => button.getAttribute('data-testid')),
      ),
    ).toEqual([
      'mobile-sandboxes-page-close',
      'mobile-sandboxes-theme-toggle',
      'mobile-sandboxes-settings',
    ]);
    await expect(page.getByTestId('mobile-sandboxes-list')).toBeVisible();
    await expect(listPage.locator('main > *')).toHaveCount(1);
    await expect(page.getByTestId('page-layout-sidebar')).toHaveCount(0);
    await expect(page.getByTestId('page-sandbox-detail-dialog')).toHaveCount(0);

    const item = page.locator(
      `[data-testid="page-sandbox-list-item"][data-sandbox-name="${SANDBOX_NAME}"]`,
    );
    await expect(item).toHaveCount(1);
    await item.click();
    // 当前沙箱项保留最近会话上下文，因此地址可能带原 session 第三段。
    await expect(page).toHaveURL(new RegExp(`#\\/sandboxes\\/${SANDBOX_NAME}(?:\\/[^#]+)?$`));
    await expect(page.getByTestId('mobile-workbench-shell')).toBeVisible();
    await expect(page.getByTestId('page-sandbox-detail-terminal-panel')).toBeVisible();
    await expect(page.getByTestId('mobile-sandboxes-page')).toHaveCount(0);
    await expect(page.getByTestId('page-sandbox-detail-dialog')).toHaveCount(0);
  });

  test('返回链：终端 → 列表 → 设置 → 列表 → 原终端，无历史时回工作台', async ({ page }) => {
    await page.setViewportSize({ width: 412, height: 915 });
    const sessionId = await openMobileTerminal(page);
    const originalHash = new URL(page.url()).hash;
    expect(originalHash).toContain(`/${encodeURIComponent(sessionId)}`);

    await page.getByTestId('mobile-top-bar-menu').click();
    await expect(page).toHaveURL(/#\/sandboxes$/);
    await page.getByTestId('mobile-sandboxes-settings').click();
    await expect(page).toHaveURL(/#\/settings$/);
    await expect(page.getByTestId('mobile-settings-page')).toBeVisible();

    await page.getByTestId('mobile-settings-page-close').click();
    await expect(page).toHaveURL(/#\/sandboxes$/);
    await expect(page.getByTestId('mobile-sandboxes-page')).toBeVisible();
    await page.getByTestId('mobile-sandboxes-page-close').click();
    await expect(page).toHaveURL(originalHash);
    await expect(page.getByTestId('mobile-workbench-shell')).toBeVisible();
    await expect(page.getByTestId('page-sandbox-detail-terminal-panel')).toBeVisible();

    // 新页面直达设置页时没有可消费的手机路由栈，关闭应 replace 回 #/。
    const directPage = await page.context().newPage();
    await directPage.setViewportSize({ width: 412, height: 915 });
    await directPage.goto('/#/settings');
    await expect(directPage.getByTestId('mobile-settings-page')).toBeVisible();
    await directPage.getByTestId('mobile-settings-page-close').click();
    await expect(directPage).toHaveURL(/#\/$/);
    await expect(directPage.getByTestId('mobile-workbench-shell')).toBeVisible();
    await directPage.close();
  });

  test('设置页：四个堆叠区块在场，无 tablist，缓存表可横向滚动', async ({ page }) => {
    await page.setViewportSize({ width: 412, height: 915 });
    await page.goto('/#/settings');
    await expect(page.getByTestId('mobile-settings-page')).toBeVisible();
    await expect(page.getByRole('tablist')).toHaveCount(0);

    const sections = [
      page.getByTestId('page-settings-general-section'),
      page.getByTestId('page-settings-proxy-stack'),
      page.getByTestId('page-settings-templates-section'),
      page.getByTestId('page-settings-voice-stack'),
    ];
    for (const section of sections) {
      await expect(section).toBeVisible();
    }
    for (let index = 0; index < sections.length - 1; index += 1) {
      const current = await sections[index].boundingBox();
      const next = await sections[index + 1].boundingBox();
      expect(current).not.toBeNull();
      expect(next).not.toBeNull();
      expect(next!.y).toBeGreaterThan(current!.y);
    }
    await expect(page.getByTestId('page-settings-terminal-interaction')).toBeVisible();
    await expect(page.getByTestId('page-settings-connection-test-button')).toBeVisible();
    await expect(page.getByTestId('page-settings-refresh-button')).toBeVisible();
    await expect(page.getByTestId('page-settings-templates-section')).toBeVisible();
    await expect(page.getByTestId('page-settings-voice-section')).toBeVisible();

    const refresh = page.getByTestId('page-settings-cache-images-refresh-button');
    await expect(refresh).toBeEnabled({ timeout: 30_000 });
    const rows = page.getByTestId('page-settings-cache-images-row');
    await expect(rows).not.toHaveCount(0, { timeout: 30_000 });
    const scroller = page.getByTestId('page-settings-cache-images-scroll');
    await expect(scroller).toBeVisible();
    const metrics = await scroller.evaluate((element) => ({
      clientWidth: element.clientWidth,
      scrollWidth: element.scrollWidth,
    }));
    expect(metrics.scrollWidth, '手机缓存镜像表没有产生横向溢出').toBeGreaterThan(metrics.clientWidth);
    await scroller.evaluate((element) => {
      element.scrollLeft = element.scrollWidth;
    });
    await expect
      .poll(() => scroller.evaluate((element) => element.scrollLeft), {
        message: '缓存镜像表滚动容器无法横向滚动',
      })
      .toBeGreaterThan(0);
  });

  test('功能键条静态布局：375px 下十键两行五列、开关居中且不遮终端末行', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    const sessionId = await openMobileTerminal(page);
    // 只模拟 visualViewport 缩减来触发键盘态；不弹出真实软键盘。
    await setSimulatedKeyboardViewport(page, 300);

    const keyBar = page.getByTestId('terminal-key-bar');
    await expect(keyBar).toBeVisible();
    expect(
      await keyBar.evaluate((element) =>
        getComputedStyle(element).gridTemplateColumns.split(/\s+/).filter(Boolean),
      ),
    ).toHaveLength(5);
    const keyButtons = keyBar.locator('button[data-testid^="terminal-key-"]');
    expect(await keyButtons.evaluateAll((buttons) => buttons.map((button) => button.getAttribute('aria-label')))).toEqual([
      'Esc',
      'Ctrl',
      'Shift',
      'Tab',
      '退格',
      '←',
      '↓',
      '↑',
      '→',
      'Enter',
    ]);
    await expect(keyButtons).toHaveCount(10);
    for (const button of await keyButtons.all()) {
      const box = await button.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.width).toBeGreaterThanOrEqual(32);
      expect(box!.height).toBeGreaterThanOrEqual(32);
    }
    expect(await keyButtons.evaluateAll((buttons) => {
      const rows = new Set(buttons.map((button) => Math.round(button.getBoundingClientRect().top)));
      return rows.size;
    })).toBe(2);

    const toggle = page.getByTestId('page-terminal-keyboard-toggle');
    await expect(toggle).toBeVisible();
    await assertMinimumTargetSize(page, 'page-terminal-keyboard-toggle');
    const keyBarBox = await keyBar.boundingBox();
    const toggleBox = await toggle.boundingBox();
    const surfaceBox = await surfaceOf(page, sessionId).boundingBox();
    expect(keyBarBox).not.toBeNull();
    expect(toggleBox).not.toBeNull();
    expect(surfaceBox).not.toBeNull();
    expect(toggleBox!.x + toggleBox!.width / 2).toBeCloseTo(
      keyBarBox!.x + keyBarBox!.width / 2,
      0,
    );
    // 键区的正常流布局在终端表面之后；胶囊的视觉凸出不侵入终端末行。
    expect(keyBarBox!.y).toBeGreaterThanOrEqual(surfaceBox!.y + surfaceBox!.height);
    await expect(surfaceOf(page, sessionId)).toBeVisible();
  });

  test('触摸滚动：纵向手势进入 WheelEvent，横向手势放行且终端保持可用', async ({ page }) => {
    await page.setViewportSize({ width: 412, height: 915 });
    const sessionId = await openMobileTerminal(page);
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await page.evaluate((currentSessionId) => {
      const surface = document.querySelector<HTMLElement>(
        `[data-testid="page-sandbox-detail-terminal-surface"][data-session-id="${CSS.escape(currentSessionId)}"]`,
      );
      const target = surface?.querySelector<HTMLElement>('.xterm');
      if (!target) {
        throw new Error('找不到触摸滚动监听目标');
      }
      (window as Window & { __mobileWheelCount?: number }).__mobileWheelCount = 0;
      target.addEventListener('wheel', () => {
        const state = window as Window & { __mobileWheelCount?: number };
        state.__mobileWheelCount = (state.__mobileWheelCount ?? 0) + 1;
      });
    }, sessionId);

    await dispatchTouchSwipe(page, sessionId, [
      { x: 200, y: 600 },
      { x: 202, y: 560 },
      { x: 204, y: 480 },
    ]);
    await expect
      .poll(() => page.evaluate(() => (window as Window & { __mobileWheelCount?: number }).__mobileWheelCount ?? 0))
      .toBeGreaterThan(0);
    const wheelAfterVertical = await page.evaluate(
      () => (window as Window & { __mobileWheelCount?: number }).__mobileWheelCount ?? 0,
    );

    await dispatchTouchSwipe(page, sessionId, [
      { x: 120, y: 400 },
      { x: 180, y: 402 },
      { x: 280, y: 404 },
    ]);
    await page.waitForTimeout(100);
    const wheelAfterHorizontal = await page.evaluate(
      () => (window as Window & { __mobileWheelCount?: number }).__mobileWheelCount ?? 0,
    );
    expect(wheelAfterHorizontal).toBe(wheelAfterVertical);
    await expectTerminalConnected(page);
    await expect(surfaceOf(page, sessionId)).toBeVisible();
    expect(pageErrors).toEqual([]);
  });

  test.describe('桌面文件列表', () => {
    test.use({ ...devices['Desktop Chrome'], hasTouch: false });

    test('桌面列表 hover 时仍有下载按钮', async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 900 });
      const sessionId = await openMobileTerminal(page);
      await page.goto(`/#/sandboxes/${SANDBOX_NAME}/${sessionId}/files`);

      const row = page.getByTestId('page-file-browser-row').first();
      const download = row.getByTestId('page-file-browser-row-download-button');
      await expect(row).toBeVisible();
      await row.hover();
      await expect(download).toBeVisible();
    });
  });
});
