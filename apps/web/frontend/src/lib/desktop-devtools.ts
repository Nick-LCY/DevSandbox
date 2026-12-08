import { useEffect } from 'react';

import { invokeDesktop } from './desktop-ipc';

/**
 * 桌面壳开发者工具快捷键。
 *
 * 监听在捕获阶段注册，确保 Ctrl+Shift+I 不会先被终端内部处理后再触发浏览器默认行为。
 * F12 已经是终端保留键；两种快捷键都只在桌面形态下拦截并转给 Rust 命令。
 */
function isDevtoolsShortcut(event: KeyboardEvent): boolean {
  if (event.key === 'F12') {
    return true;
  }
  return (
    event.key.toLowerCase() === 'i' &&
    event.ctrlKey &&
    event.shiftKey &&
    !event.altKey &&
    !event.metaKey
  );
}

/** 仅在桌面形态挂载开发者工具快捷键，并随组件卸载移除监听。 */
export function useDesktopDevtoolsShortcut(enabled: boolean): void {
  useEffect(() => {
    if (!enabled) {
      return undefined;
    }

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (!isDevtoolsShortcut(event)) {
        return;
      }
      event.preventDefault();
      // 命令失败（例如旧桌面壳或窗口销毁）不应产生未处理的 Promise 拒绝。
      void invokeDesktop('open_devtools').catch(() => {});
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [enabled]);
}
