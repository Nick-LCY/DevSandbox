import type { ReactNode } from 'react';
import { X } from 'lucide-react';

import { useVisualViewport } from '../../hooks/useVisualViewport';

interface MobilePageShellProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
  actions?: ReactNode;
  testId: string;
}

/** 手机独立全屏页外壳：不复用 DrawerShell 的遮罩、侧滑宽度或抽屉语义。 */
export function MobilePageShell({
  title,
  onClose,
  children,
  actions,
  testId,
}: MobilePageShellProps) {
  useVisualViewport();

  return (
    <div
      data-console-shell=""
      data-testid={testId}
      className="flex min-h-0 flex-col overflow-hidden bg-background text-foreground"
      style={{ height: 'var(--console-viewport-height, 100dvh)' }}
    >
      <header
        data-testid={`${testId}-header`}
        className="flex h-11 shrink-0 items-center border-b border-primary-hover bg-primary px-1 text-primary-foreground"
      >
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭"
          data-testid={`${testId}-close`}
          className="grid size-8 shrink-0 place-items-center rounded-md text-primary-foreground transition-[transform,background-color] duration-100 ease-out active:scale-[0.97] active:bg-primary-foreground/15 focus-visible:ring-3 focus-visible:ring-primary-foreground/50 focus-visible:outline-none"
        >
          <X className="size-5" aria-hidden="true" />
        </button>
        <h1 className="min-w-0 flex-1 truncate text-center text-[14px] font-medium">{title}</h1>
        <div className="flex min-w-8 shrink-0 items-center justify-end gap-1">{actions}</div>
      </header>
      <main className="min-h-0 flex-1 overflow-y-auto bg-background">{children}</main>
    </div>
  );
}
