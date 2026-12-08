// @vitest-environment jsdom

import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useDesktopDevtoolsShortcut } from './desktop-devtools';

function ShortcutHarness({ enabled }: { enabled: boolean }) {
  useDesktopDevtoolsShortcut(enabled);
  return null;
}

function injectDesktopRuntime(): ReturnType<typeof vi.fn> {
  const invoke = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(window, '__TAURI_INTERNALS__', {
    value: { invoke },
    configurable: true,
  });
  return invoke;
}

function keyDown(key: string, modifiers: Partial<KeyboardEventInit> = {}): KeyboardEvent {
  return new KeyboardEvent('keydown', {
    key,
    bubbles: true,
    cancelable: true,
    ...modifiers,
  });
}

afterEach(() => {
  cleanup();
  delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
});

describe('useDesktopDevtoolsShortcut', () => {
  it('桌面形态下按 F12 / Ctrl+Shift+I 调用 open_devtools 并阻止默认行为', () => {
    const invoke = injectDesktopRuntime();
    render(<ShortcutHarness enabled />);

    const f12 = keyDown('F12');
    const inspect = keyDown('i', { ctrlKey: true, shiftKey: true });

    expect(window.dispatchEvent(f12)).toBe(false);
    expect(window.dispatchEvent(inspect)).toBe(false);
    expect(invoke).toHaveBeenNthCalledWith(1, 'open_devtools', undefined);
    expect(invoke).toHaveBeenNthCalledWith(2, 'open_devtools', undefined);
  });

  it('非桌面形态不注册快捷键', () => {
    const invoke = injectDesktopRuntime();
    render(<ShortcutHarness enabled={false} />);

    const event = keyDown('F12');
    expect(window.dispatchEvent(event)).toBe(true);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('组件卸载后不再响应快捷键', () => {
    const invoke = injectDesktopRuntime();
    const view = render(<ShortcutHarness enabled />);
    view.unmount();

    const event = keyDown('F12');
    expect(window.dispatchEvent(event)).toBe(true);
    expect(invoke).not.toHaveBeenCalled();
  });
});
