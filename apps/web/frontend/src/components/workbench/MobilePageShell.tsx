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
        className="relative flex h-11 shrink-0 items-center border-b border-border bg-card/98 px-1 backdrop-blur-sm"
      >
        <div className="flex h-full w-24 shrink-0 items-center">
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            data-testid={`${testId}-close`}
            className="grid size-8 shrink-0 place-items-center rounded-md text-foreground transition-[transform,background-color] duration-100 ease-out active:scale-[0.97] active:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
          >
            <X className="size-5" aria-hidden="true" />
          </button>
        </div>
        <h1 className="absolute left-1/2 -translate-x-1/2 whitespace-nowrap text-[15px] font-semibold tracking-tight">{title}</h1>
        <div className="ml-auto flex h-full w-24 shrink-0 items-center justify-end gap-1">{actions}</div>
      </header>
      <main className="min-h-0 flex-1 overflow-y-auto bg-background">{children}</main>
    </div>
  );
}
