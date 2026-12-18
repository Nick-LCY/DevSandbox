import { randomUUID } from 'node:crypto';

import { expect, test, type Page } from '@playwright/test';

import { clearTerminalSessions, createSandbox, deleteSandbox, listSandboxes } from '../helpers/api';
import { gotoDetail, openSettingsDrawer, toastItem } from '../helpers/console';
import { configureVoiceServer, readVoiceState, resetVoiceServer } from '../helpers/voice';
import {
  expectTerminalConnected,
  expectTerminalText,
  expectTerminalTextAbsent,
  focusTerminal,
  openTerminal,
  selectTerminal,
  surfaceOf,
  terminalText,
  typeInTerminalWithoutClick,
} from '../helpers/terminal';

const SANDBOX_NAME = `acc-v${process.pid}-${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const IMAGE = 'nicklin9907/sandbox-platform-base:0.3.0';
const VOICE_STORAGE_KEY = 'sandbox-console-voice-preferences-v1';
const CREDENTIALS = {
  accountId: '0123456789abcdef0123456789abcdef',
  token: 'test-token-for-voice-input-acceptance',
};

let sandboxClaimed = false;

async function clearVoicePreferences(page: Page): Promise<void> {
  await page.goto('/#/');
  await page.evaluate((key) => localStorage.removeItem(key), VOICE_STORAGE_KEY);
  await page.reload();
}

async function closeSettings(page: Page): Promise<void> {
  await page.getByTestId('page-settings-dialog').getByRole('button', { name: '关闭' }).click();
  await expect(page.getByTestId('page-settings-dialog')).toBeHidden();
}

async function configureVoice(page: Page, language: 'zh' | 'en' | 'auto' = 'zh'): Promise<void> {
  await openSettingsDrawer(page);
  await page.getByTestId('page-settings-tab-voice').click();
  await page.getByTestId('page-settings-voice-account-id-input').fill(CREDENTIALS.accountId);
  await page.getByTestId('page-settings-voice-token-input').fill(CREDENTIALS.token);
  await page.getByTestId('page-settings-voice-language-select').selectOption(language);
  await page.getByTestId('page-settings-voice-test-button').click();
  await expect(toastItem(page, 'success', 'voice-settings')).toContainText(
    '语音密钥可用，现已可以开启语音输入。',
  );
  const voiceSwitch = page.getByTestId('page-settings-voice-switch');
  await expect(voiceSwitch).toBeEnabled();
  await voiceSwitch.click();
  await expect(voiceSwitch).toHaveAttribute('aria-checked', 'true');
  await closeSettings(page);
}

async function prepareVoiceSession(
  page: Page,
  language: 'zh' | 'en' | 'auto' = 'zh',
): Promise<string> {
  await clearVoicePreferences(page);
  await configureVoice(page, language);
  await gotoDetail(page, SANDBOX_NAME);
  const sessionId = await openTerminal(page);
  await expectTerminalConnected(page);
  return sessionId;
}

async function pressAndRelease(page: Page, durationMs = 650): Promise<void> {
  const button = page.getByTestId('page-terminal-voice-button');
  await button.dispatchEvent('pointerdown', { pointerId: 1, clientX: 100, clientY: 100 });
  await page.waitForTimeout(150);
  await expect(button).toHaveAttribute('aria-label', '语音输入：松开结束录音', { timeout: 10_000 });
  await expect(button).toHaveClass(/voice-recording-ripple/);
  await expect(button).not.toHaveClass(/bg-status-failed/);
  await page.waitForTimeout(durationMs);
  await button.dispatchEvent('pointerup', { pointerId: 1, clientX: 100, clientY: 100 });
}

async function sttRequests() {
  return (await readVoiceState()).requests.filter((request) => request.path === '/edge/stt');
}

async function waitForSttRequest(): Promise<void> {
  await expect.poll(async () => (await sttRequests()).length, { timeout: 15_000 }).toBe(1);
}

async function cleanupSpecSandbox(): Promise<void> {
  if (!sandboxClaimed) {
    return;
  }
  await clearTerminalSessions(SANDBOX_NAME).catch(() => undefined);
  await deleteSandbox(SANDBOX_NAME).catch(() => undefined);
}

test.describe('控制台终端语音输入', () => {
  test.beforeAll(async () => {
    const existing = (await listSandboxes()).find((item) => item.name === SANDBOX_NAME);
    if (!existing) {
      await createSandbox({ name: SANDBOX_NAME, image: IMAGE, command: 'sleep infinity' });
    }
    sandboxClaimed = true;
    await clearTerminalSessions(SANDBOX_NAME);
  });

  test.afterAll(async () => {
    await cleanupSpecSandbox();
  });

  test.beforeEach(async () => {
    await resetVoiceServer();
    await clearTerminalSessions(SANDBOX_NAME);
  });

  test('设置页测试密钥成功后才允许开启，关闭时不渲染悬浮框', async ({ page }) => {
    await clearVoicePreferences(page);
    await gotoDetail(page, SANDBOX_NAME);
    await expect(page.getByTestId('page-terminal-voice-overlay')).toHaveCount(0);

    await configureVoice(page);
    await expect(page.getByTestId('page-terminal-voice-overlay')).toHaveCount(0);
    await gotoDetail(page, SANDBOX_NAME);
    await openTerminal(page);
    await expectTerminalConnected(page);
    await expect(page.getByTestId('page-terminal-voice-overlay')).toBeVisible();

    await openSettingsDrawer(page);
    await page.getByTestId('page-settings-tab-voice').click();
    const voiceSwitch = page.getByTestId('page-settings-voice-switch');
    await voiceSwitch.click();
    await expect(voiceSwitch).toHaveAttribute('aria-checked', 'false');
    await closeSettings(page);
    await gotoDetail(page, SANDBOX_NAME);
    await expect(page.getByTestId('page-terminal-voice-overlay')).toHaveCount(0);
  });

  test('按住说话只转写一次，结果插入绑定终端光标且不自动回车', async ({ page }) => {
    const sessionId = await prepareVoiceSession(page);
    await configureVoiceServer({ text: 'VOICE_RESULT' });

    await focusTerminal(page, sessionId);
    await pressAndRelease(page);
    await waitForSttRequest();
    await expectTerminalText(page, sessionId, 'VOICE_RESULT');

    await focusTerminal(page, sessionId);
    await page.keyboard.type('SUFFIX');
    await expect
      .poll(() => terminalText(page, sessionId))
      .toContain('VOICE_RESULTSUFFIX');
    expect(await terminalText(page, sessionId)).not.toContain('VOICE_RESULT\nSUFFIX');
    expect((await sttRequests()).length).toBe(1);
    expect((await sttRequests())[0].validWav).toBe(true);
  });

  test('转写期间切换会话，结果仍进入按下时的会话', async ({ page }) => {
    const firstSessionId = await prepareVoiceSession(page);
    const secondSessionId = await openTerminal(page);
    await expectTerminalConnected(page);
    await selectTerminal(page, firstSessionId);
    await configureVoiceServer({ text: 'BOUND_TO_FIRST', delayMs: 3_000 });

    await pressAndRelease(page);
    const button = page.getByTestId('page-terminal-voice-button');
    await expect(button).toHaveAttribute('aria-disabled', 'true');
    await expect(button).not.toBeDisabled();
    await selectTerminal(page, secondSessionId);
    await waitForSttRequest();
    await selectTerminal(page, firstSessionId);
    await expectTerminalText(page, firstSessionId, 'BOUND_TO_FIRST');
    await expectTerminalTextAbsent(page, secondSessionId, 'BOUND_TO_FIRST', 2_000);
  });

  test('短于 0.4 秒的录音不请求也不写终端', async ({ page }) => {
    const sessionId = await prepareVoiceSession(page);
    await configureVoiceServer({ text: 'SHOULD_NOT_APPEAR' });

    await pressAndRelease(page, 80);
    await page.waitForTimeout(800);
    expect(await sttRequests()).toHaveLength(0);
    await expectTerminalTextAbsent(page, sessionId, 'SHOULD_NOT_APPEAR', 2_000);
  });

  test('空文本和全空白文本静默结束', async ({ page }) => {
    const sessionId = await prepareVoiceSession(page);
    for (const text of ['', '   \n\t  ']) {
      await configureVoiceServer({ text });
      await pressAndRelease(page);
      await waitForSttRequest();
      await expect(page.getByTestId('page-terminal-voice-error')).toHaveCount(0);
      await expectTerminalTextAbsent(page, sessionId, '语音假上游文本', 2_000);
    }
  });

  test('默认中文带 language=zh，自动检测省略 language', async ({ page }) => {
    const sessionId = await prepareVoiceSession(page, 'zh');
    await configureVoiceServer({ text: 'LANG_ZH' });
    await pressAndRelease(page);
    await waitForSttRequest();
    expect((await sttRequests())[0]).toMatchObject({ languagePresent: true, language: 'zh', validWav: true });

    await configureVoiceServer({ text: 'LANG_AUTO' });
    await openSettingsDrawer(page);
    await page.getByTestId('page-settings-tab-voice').click();
    await page.getByTestId('page-settings-voice-language-select').selectOption('auto');
    await page.getByTestId('page-settings-voice-test-button').click();
    await expect(toastItem(page, 'success', 'voice-settings')).toContainText('语音密钥可用');
    await page.getByTestId('page-settings-voice-switch').click();
    await closeSettings(page);
    await gotoDetail(page, SANDBOX_NAME);
    await selectTerminal(page, sessionId);
    await configureVoiceServer({ text: 'LANG_AUTO' });
    await pressAndRelease(page);
    await waitForSttRequest();
    expect((await sttRequests())[0]).toMatchObject({ languagePresent: false, language: null });
  });

  test('固定错误文案覆盖 Token、账户、配额、413 和网络失败', async ({ page }) => {
    await prepareVoiceSession(page);
    const cases = [
      ['TOKEN_INVALID', 'Token 无效，请检查你的 Cloudflare 账户中的 API Token。'],
      ['ACCOUNT_MISMATCH', 'Account ID 与 Token 不匹配，请确认它们属于你的同一个 Cloudflare 账户。'],
      ['QUOTA_EXCEEDED', '你的 Cloudflare 账户的 Workers AI 配额或限流已用尽，请稍后再试或检查账户用量。'],
      ['PAYLOAD_TOO_LARGE', '录音过长，超过了请求体限制（413），请缩短录音后重试。'],
    ] as const;
    const button = page.getByTestId('page-terminal-voice-button');
    for (const [code, message] of cases) {
      await configureVoiceServer({ sttCode: code });
      await pressAndRelease(page);
      await expect(page.getByTestId('page-terminal-voice-error')).toHaveText(message);
    }
    await configureVoiceServer({ networkFailure: true });
    await pressAndRelease(page);
    await expect(page.getByTestId('page-terminal-voice-error')).toHaveText(
      '语音转写网络请求失败，请检查网络连接后重试。',
    );
    await expect(button).toBeEnabled();
  });

  test('悬浮框拖动持久化并钳制在视口内', async ({ page }) => {
    await prepareVoiceSession(page);
    const overlay = page.getByTestId('page-terminal-voice-overlay');
    const panel = overlay.locator('> div');
    const button = page.getByTestId('page-terminal-voice-button');
    const viewport = page.viewportSize();
    expect(viewport).not.toBeNull();

    const before = await panel.boundingBox();
    const buttonBox = await button.boundingBox();
    expect(before).not.toBeNull();
    expect(buttonBox).not.toBeNull();
    await button.dispatchEvent('pointerdown', {
      pointerId: 5,
      clientX: buttonBox!.x + 5,
      clientY: buttonBox!.y + 5,
    });
    await button.dispatchEvent('pointermove', { pointerId: 5, clientX: 100, clientY: 100 });
    await button.dispatchEvent('pointerup', { pointerId: 5, clientX: 100, clientY: 100 });
    const left = await panel.boundingBox();
    expect(left!.x).toBeGreaterThanOrEqual(0);
    expect(left!.y).toBeGreaterThanOrEqual(0);

    expect(left!.x !== before!.x || left!.y !== before!.y).toBe(true);
    const leftButton = await button.boundingBox();
    expect(leftButton).not.toBeNull();
    await button.dispatchEvent('pointerdown', {
      pointerId: 5,
      clientX: leftButton!.x + 5,
      clientY: leftButton!.y + 5,
    });
    await button.dispatchEvent('pointermove', {
      pointerId: 5,
      clientX: viewport!.width,
      clientY: viewport!.height,
    });
    await button.dispatchEvent('pointerup', {
      pointerId: 5,
      clientX: viewport!.width,
      clientY: viewport!.height,
    });
    const right = await panel.boundingBox();
    expect(right!.x + right!.width).toBeLessThanOrEqual(viewport!.width);
    expect(right!.y + right!.height).toBeLessThanOrEqual(viewport!.height);
    expect(left!.x !== before!.x || left!.y !== before!.y).toBe(true);

    await page.reload();
    await expect(page.getByTestId('page-terminal-voice-overlay')).toBeVisible();
    const restored = await page.getByTestId('page-terminal-voice-overlay').locator('> div').boundingBox();
    expect(restored!.x).toBeCloseTo(right!.x, 0);
    expect(restored!.y).toBeCloseTo(right!.y, 0);
  });

  test('拖拽超过阈值改变位置但继续录音，松手后发起一次请求并插入当前终端', async ({ page }) => {
    const sessionId = await prepareVoiceSession(page);
    await configureVoiceServer({ text: 'AFTER_DRAG' });
    const button = page.getByTestId('page-terminal-voice-button');
    const panel = page.getByTestId('page-terminal-voice-button-shell');
    const before = await panel.boundingBox();
    const box = await button.boundingBox();
    expect(before).not.toBeNull();
    expect(box).not.toBeNull();

    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await page.mouse.down();
    // **按住时长必须过最短录音时长**（400ms，见 src/lib/audio-capture.ts）：
    // 不到这个时长松手，录音会被判为「太短」而**不发转写请求**
    // （历史假红：按压约 200ms，等转写请求 15 秒超时，期望 1 / 实际 0）。
    // 这里分两段等：先按住到超过最短时长，再在按住状态下拖动，
    // 既满足最短时长，也保证「拖拽期间仍在录音」。
    await page.waitForTimeout(450);
    await page.mouse.move(box!.x + box!.width / 2 + 20, box!.y + box!.height / 2);
    await page.waitForTimeout(250);
    await page.mouse.up();
    await waitForSttRequest();
    await expectTerminalText(page, sessionId, 'AFTER_DRAG');

    const after = await panel.boundingBox();
    expect(after).not.toBeNull();
    expect(after!.x !== before!.x || after!.y !== before!.y).toBe(true);
    expect(await sttRequests()).toHaveLength(1);
  });

  test.describe('静音假麦克风', () => {
    test('全零 WAV 不产生转写请求且静默结束', async ({ page }) => {
      const sessionId = await prepareVoiceSession(page);
      await configureVoiceServer({ text: 'SILENCE_SHOULD_NOT_APPEAR' });

      await pressAndRelease(page);
      await page.waitForTimeout(800);

      expect(await sttRequests()).toHaveLength(0);
      await expect(page.getByTestId('page-terminal-voice-error')).toHaveCount(0);
      await expectTerminalTextAbsent(page, sessionId, 'SILENCE_SHOULD_NOT_APPEAR', 2_000);
    });
  });

  test('悬浮框视觉覆盖区域仍把交互交给终端，按钮可点击', async ({ page }) => {
    const sessionId = await prepareVoiceSession(page);
    await typeInTerminalWithoutClick(page, sessionId, 'seq 1 100');
    await expectTerminalText(page, sessionId, '100');

    const terminalSurface = surfaceOf(page, sessionId);
    const terminalBox = await terminalSurface.boundingBox();
    if (!terminalBox) {
      throw new Error('终端表面尺寸不可用');
    }
    const point = {
      x: terminalBox.x + Math.min(40, terminalBox.width / 2),
      y: terminalBox.y + Math.min(40, terminalBox.height / 2),
    };
    const target = await page.evaluate(({ x, y }) => {
      const element = document.elementFromPoint(x, y);
      return {
        className: typeof element?.className === 'string' ? element.className : '',
        isTerminalSurface: Boolean(element?.closest('[data-testid="page-sandbox-detail-terminal-surface"]')),
        isVoiceOverlay: Boolean(element?.closest('[data-testid="page-terminal-voice-overlay"]')),
      };
    }, point);
    expect(target.isTerminalSurface).toBe(true);
    expect(target.isVoiceOverlay).toBe(false);

    const viewport = surfaceOf(page, sessionId).locator('.xterm-viewport');
    await expect(viewport).toHaveCount(1);
    await page.mouse.move(point.x, point.y);
    await page.mouse.wheel(0, -400);
    await expect.poll(() => viewport.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);

    await expect(page.getByTestId('page-terminal-voice-button')).toBeVisible();
    await expect(page.getByTestId('page-terminal-voice-button')).toBeEnabled();
  });
});
