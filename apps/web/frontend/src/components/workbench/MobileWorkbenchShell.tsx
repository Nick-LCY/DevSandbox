import type { ReactNode } from 'react';

import { useVisualViewport } from '../../hooks/useVisualViewport';
import { MobileTopBar } from './MobileTopBar';

interface MobileWorkbenchShellProps {
  onMenuClick: () => void;
  sandboxName?: string | null;
  children: ReactNode;
}

/**
 * 手机工作台根布局：顶栏固定 44px，子内容负责自己的标签栏，余下空间交给终端。
 * 高度由 visualViewport 写入的 CSS 变量驱动，没有 JS 变量时回退到 100dvh。
 */
export function MobileWorkbenchShell({ onMenuClick, sandboxName = null, children }: MobileWorkbenchShellProps) {
  useVisualViewport();

  return (
    <div
      data-console-shell=""
      data-testid="mobile-workbench-shell"
      className="max-desktop:flex max-desktop:min-h-0 max-desktop:flex-col max-desktop:overflow-hidden max-desktop:overscroll-none max-desktop:bg-background max-desktop:text-foreground"
      style={{ height: 'var(--console-viewport-height, 100dvh)' }}
    >
      <MobileTopBar onMenuClick={onMenuClick} sandboxName={sandboxName} />
      <main className="max-desktop:flex max-desktop:min-h-0 max-desktop:flex-1 max-desktop:flex-col max-desktop:bg-background">
        {children}
      </main>
    </div>
  );
}
