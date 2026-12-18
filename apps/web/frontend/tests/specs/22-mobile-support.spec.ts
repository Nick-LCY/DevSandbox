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
import { fileRow } from '../helpers/file-pane';
import {
  expectTerminalMatches,
  expectTerminalText,
  startCatVWithMode,
  surfaceOf,
  terminalText,
  typeInTerminal,
} from '../helpers/terminal';

const SANDBOX_NAME = `acc-mob-${process.pid}-${randomUUID().replaceAll('-', '').slice(0, 6)}`;
const IMAGE = 'nicklin9907/sandbox-platform-base:0.3.0';

let sandboxClaimed = false;

// 移动能力只在本文件局部覆盖，不新增 Playwright project，避免桌面 spec 重跑一遍。
test.use({ ...devices['Pixel 7'], hasTouch: true });

async function openMobileTerminal(page: Page): Promise<string> {
  await page.goto(`/#/sandboxes/${encodeURIComponent(SANDBOX_NAME)}`);
  await expect(page.getByTestId('page-sandbox-detail-terminal-panel')).toBeVisible();
  // 每条用例已清空会话。手机端没有桌面标签条的新建按钮和连接状态文案。
  await page.getByTestId('page-sandbox-detail-terminal-empty-create-button').click();
  const surface = page.getByTestId('page-sandbox-detail-terminal-surface');
  await expect(surface).toBeVisible();
  await expect(surface.locator('.xterm-rows')).toHaveText(/\S/, { timeout: 60_000 });
  const sessionId = await surface.getAttribute('data-session-id');
  if (!sessionId) throw new Error('终端没有会话标识');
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

/** 由 Chromium 生成真实指针流，覆盖指针捕获与拖动中的事件重定向。 */
async function dispatchTouchSwipe(page: Page, points: Array<{ x: number; y: number }>): Promise<void> {
  const client = await page.context().newCDPSession(page);
  try {
    await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [points[0]] });
    for (const point of points.slice(1)) {
      await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point] });
    }
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } finally {
    await client.detach();
  }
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
    expect(tabsBox!.height).toBeCloseTo(44, 0);
    expect(surfaceBox!.y).toBeGreaterThanOrEqual(tabsBox!.y + tabsBox!.height);
    const barBox = await page.getByTestId('terminal-key-bar').boundingBox();
    expect(barBox).not.toBeNull();
    expect(surfaceBox!.y + surfaceBox!.height).toBeCloseTo(barBox!.y, 0);
    expect(barBox!.y + barBox!.height).toBeCloseTo(shellBox!.y + shellBox!.height, 0);

    await expect(page.getByTestId('page-layout-sidebar')).toHaveCount(0);
    await expect(page.getByTestId('page-file-pane')).toHaveCount(0);
    await expect(page.getByTestId('page-sandbox-detail-obsidian-tab')).toHaveCount(0);
    await expect(page.getByTestId('page-sandbox-detail-obsidian-workspace')).toHaveCount(0);

    const terminalTab = page.getByTestId('page-mobile-workspace-tabs-current');
    const terminalTabBox = await terminalTab.boundingBox();
    expect(terminalTabBox).not.toBeNull();
    // 当前会话标题是只读文本，三个可操作按钮单独检查触控尺寸。
    expect(terminalTabBox!.y).toBeGreaterThanOrEqual(tabsBox!.y);
    expect(terminalTabBox!.y + terminalTabBox!.height).toBeLessThanOrEqual(tabsBox!.y + tabsBox!.height);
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
    // **手机端打开 vault 后仍停在「预览」视图**：文件树只在「文件树」视图里渲染
    // （ObsidianWorkspace.tsx：mobileView === 'tree' 才渲染树，默认为 'preview'）。
    // 所以先把视图切到「文件树」，再断言树可见 —— 断言本身一个字不改，
    // 改的只是**先切视图再断言**的顺序。
    await expect(page.getByTestId('page-mobile-workspace-tabs-secondary')).toBeEnabled();
    await expect(page.getByTestId('page-sandbox-detail-obsidian-preview')).toBeVisible();
    await expect(page.getByTestId('page-sandbox-detail-obsidian-vault-tree')).toHaveCount(0);
    await page.getByTestId('page-mobile-workspace-tabs-secondary').click();
    await expect(page).toHaveURL(new RegExp(`#\/sandboxes\/${SANDBOX_NAME}\/obsidian\/tree$`));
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

  test('终端单击与功能键条：375px 下十键两行五列、整行开关居中且不遮终端末行', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    const sessionId = await openMobileTerminal(page);
    const surface = surfaceOf(page, sessionId);
    const input = surface.locator('.xterm-helper-textarea');
    const toggle = page.getByTestId('page-terminal-keyboard-toggle');
    await expect(toggle).toHaveAccessibleName('软键盘');
    await expect(input).toHaveAttribute('inputmode', 'none');
    await input.blur();
    await surface.locator('.xterm-screen').tap();
    await expect(input).toBeFocused();
    await expect(input).toHaveAttribute('inputmode', 'none');
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await toggle.tap();
    await expect(input).toBeFocused();
    await expect(input).not.toHaveAttribute('inputmode', 'none');
    await setSimulatedKeyboardViewport(page, 300);
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');

    const keyBar = page.getByTestId('terminal-key-bar');
    await expect(keyBar).toBeVisible();
    expect(
      await keyBar.evaluate((element) =>
        getComputedStyle(element).gridTemplateColumns.split(/\s+/).filter(Boolean),
      ),
    ).toHaveLength(5);
    const keyButtons = keyBar.locator('button[data-testid^="terminal-key-"]');
    const keyNames = [
      'Esc', 'Ctrl', 'Shift', 'Tab', '退格',
      '左方向键', '下方向键', '上方向键', '右方向键', 'Enter',
    ];
    await expect(keyButtons).toHaveCount(keyNames.length);
    for (const [index, name] of keyNames.entries()) {
      const button = keyButtons.nth(index);
      await expect(button).toHaveAccessibleName(name);
      const box = await button.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.width).toBeGreaterThanOrEqual(32);
      expect(box!.height).toBeGreaterThanOrEqual(40);
    }
    expect(await keyButtons.evaluateAll((buttons) => {
      const rows = new Set(buttons.map((button) => Math.round(button.getBoundingClientRect().top)));
      return rows.size;
    })).toBe(2);

    const first = await keyButtons.first().boundingBox();
    const last = await keyButtons.last().boundingBox();
    expect(first).not.toBeNull();
    expect(last).not.toBeNull();
    const keyBarBox = await keyBar.boundingBox();
    const toggleBox = await toggle.boundingBox();
    const surfaceBox = await surfaceOf(page, sessionId).boundingBox();
    expect(keyBarBox).not.toBeNull();
    expect(toggleBox).not.toBeNull();
    expect(surfaceBox).not.toBeNull();
    expect(toggleBox!.height).toBeGreaterThanOrEqual(28);
    expect(toggleBox!.height).toBeLessThanOrEqual(32);
    expect(toggleBox!.x).toBeCloseTo(first!.x, 0);
    expect(toggleBox!.x + toggleBox!.width).toBeCloseTo(last!.x + last!.width, 0);
    expect(toggleBox!.y).toBeGreaterThanOrEqual(keyBarBox!.y);
    expect(toggleBox!.y + toggleBox!.height).toBeLessThanOrEqual(first!.y);
    const icons = await toggle.locator('svg').evaluateAll((nodes) =>
      nodes.map((node) => {
        const { left, right, top, height } = node.getBoundingClientRect();
        return { left, right, top, height };
      }),
    );
    expect(icons).toHaveLength(2);
    expect(icons[0].right).toBeLessThan(icons[1].left);
    // 箭头过渡时外接矩形会变宽，按两个图标的中心点计算整组中心。
    const centerX = (icons[0].left + icons[0].right + icons[1].left + icons[1].right) / 4;
    expect(centerX).toBeCloseTo(toggleBox!.x + toggleBox!.width / 2, 0);
    for (const icon of icons) {
      expect(icon.top + icon.height / 2).toBeCloseTo(toggleBox!.y + toggleBox!.height / 2, 0);
    }
    expect(keyBarBox!.y).toBeGreaterThanOrEqual(surfaceBox!.y + surfaceBox!.height);
    await expect.poll(async () => {
      const lastRow = await surface.locator('.xterm-rows > div').last().boundingBox();
      return lastRow ? lastRow.y + lastRow.height : Infinity;
    }).toBeLessThanOrEqual(keyBarBox!.y);
    await toggle.tap();
    await expect(input).not.toBeFocused();
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  });

  test('开启 DEC 1000/1006 后，终端单击向 PTY 发送同一坐标的 SGR 按下和释放序列', async ({ page }) => {
    const sessionId = await openMobileTerminal(page);
    await startCatVWithMode(page, sessionId, '\\033[?1000h\\033[?1006h');
    const surface = surfaceOf(page, sessionId);
    await surface.locator('.xterm-screen').tap();
    // cat -v 将 ESC 显示为 ^[，大写 M 表示按下，小写 m 表示释放。
    const pair = /\^\[\[<0;(\d+;\d+)M\^\[\[<0;\1m/;
    await expectTerminalMatches(page, sessionId, pair, 60_000);
    const ctrl = page.getByTestId('terminal-key-ctrl');
    await ctrl.tap();
    await expect(ctrl).toHaveAttribute('aria-pressed', 'true');
    await surface.locator('.xterm-screen').tap();
    // 第二次轻触必须再产生一对完整序列，避免第一次的回显让断言误通过。
    await expect.poll(async () => {
      const text = await terminalText(page, sessionId);
      return text.match(new RegExp(pair.source, 'g'))?.length ?? 0;
    }, { timeout: 60_000 }).toBe(2);
    await expect(ctrl).toHaveAttribute('aria-pressed', 'true');
    await expect(surface.locator('.xterm-helper-textarea')).toHaveAttribute('inputmode', 'none');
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

    await dispatchTouchSwipe(page, [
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

    await dispatchTouchSwipe(page, [
      { x: 120, y: 400 },
      { x: 180, y: 402 },
      { x: 280, y: 404 },
    ]);
    await page.waitForTimeout(100);
    const wheelAfterHorizontal = await page.evaluate(
      () => (window as Window & { __mobileWheelCount?: number }).__mobileWheelCount ?? 0,
    );
    expect(wheelAfterHorizontal).toBe(wheelAfterVertical);
    await typeInTerminal(page, sessionId, "printf 'SCROLL_%s' OK");
    await expectTerminalText(page, sessionId, 'SCROLL_OK');
    await expect(surfaceOf(page, sessionId)).toBeVisible();
    expect(pageErrors).toEqual([]);
  });

  test.describe('桌面文件列表', () => {
    // describe 内只能覆盖浏览器上下文，defaultBrowserType 会要求启动新 worker。
    const { defaultBrowserType: _browser, ...desktop } = devices['Desktop Chrome'];
    test.use(desktop);

    test('桌面列表 hover 时仍有下载按钮', async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 900 });
      await openMobileTerminal(page);
      // Docker 提供的 /etc/hosts 是普通文件，起始目录和排序不影响定位。
      await page.locator('[data-testid="page-file-browser-crumb"][data-depth="-1"]').click();
      await fileRow(page, 'etc').click();
      const row = fileRow(page, 'hosts');
      const download = row.getByTestId('page-file-browser-row-download-button');
      await expect(row).toHaveAttribute('data-kind', 'file');
      await page.mouse.move(0, 0);
      await expect(download).toHaveCSS('opacity', '0');
      await row.hover();
      await expect(download).toHaveCSS('opacity', '1');
    });
  });
});
