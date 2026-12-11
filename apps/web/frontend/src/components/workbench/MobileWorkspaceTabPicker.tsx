import { Loader2, X } from 'lucide-react';

import obsidianLogoUrl from '../../assets/brand/obsidian.svg';
import { cn } from '../../lib/cn';
import type { WorkspaceView } from '../../lib/router';
import { ModalShell } from './ModalShell';
import { dotClass, type TerminalTabItem } from './TerminalTabs';

interface MobileWorkspaceTabPickerProps {
  open: boolean;
  view: WorkspaceView;
  activeSessionId: string | null;
  tabs: TerminalTabItem[];
  busy: boolean;
  sandboxRunning: boolean;
  onOpenChange: (open: boolean) => void;
  onSelectSession: (sessionId: string) => void;
  onSelectObsidian: () => void;
  onCloseSession: (sessionId: string) => void;
  onNewSession: () => void;
}

/** 手机标签切换浮层；只列当前沙箱的终端会话与 Obsidian。 */
export function MobileWorkspaceTabPicker({
  open,
  view,
  activeSessionId,
  tabs,
  busy,
  sandboxRunning,
  onOpenChange,
  onSelectSession,
  onSelectObsidian,
  onCloseSession,
  onNewSession,
}: MobileWorkspaceTabPickerProps) {
  const chooseSession = (sessionId: string): void => {
    onSelectSession(sessionId);
    onOpenChange(false);
  };
  const chooseObsidian = (): void => {
    onSelectObsidian();
    onOpenChange(false);
  };

  const chooseOnKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, choose: () => void): void => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      choose();
    }
  };

  return (
    <ModalShell
      open={open}
      title="切换标签"
      testId="page-mobile-workspace-tab-picker"
      onOpenChange={onOpenChange}
      maxWidthPx={400}
      footer={
        <button
          type="button"
          onClick={onNewSession}
          disabled={busy || !sandboxRunning}
          data-testid="page-mobile-workspace-tab-picker-new-session"
          className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-lg border border-transparent bg-primary px-3 text-[13px] font-medium text-primary-foreground transition-colors hover:bg-primary/80 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50"
        >
          {busy ? <Loader2 className="size-3.5 animate-spin" aria-hidden="true" /> : null}
          新建会话
        </button>
      }
    >
      <div
        className="flex flex-col gap-1"
        data-testid="page-mobile-workspace-tab-picker-list"
        role="listbox"
        aria-label="工作区标签"
      >
        <button
          type="button"
          onClick={chooseObsidian}
          onKeyDown={(event) => chooseOnKeyDown(event, chooseObsidian)}
          role="option"
          aria-selected={view === 'obsidian' || view === 'tree'}
          data-testid="page-mobile-workspace-tab-picker-obsidian"
          className={cn(
            'flex min-h-10 items-center gap-2 rounded-lg px-2.5 text-left text-[13px] transition-colors',
            view === 'obsidian' || view === 'tree'
              ? 'bg-primary/15 text-primary'
              : 'text-foreground hover:bg-muted',
            'focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none',
          )}
        >
          <img
            src={obsidianLogoUrl}
            alt=""
            aria-hidden="true"
            data-testid="page-mobile-workspace-tab-picker-obsidian-logo"
            className="size-[14px] shrink-0"
          />
          <span className="min-w-0 flex-1 truncate">Obsidian</span>
        </button>
        {tabs.map((tab) => (
          <div
            key={tab.id}
            role="group"
            aria-label={tab.title}
            data-testid="page-mobile-workspace-tab-picker-session"
            data-session-id={tab.id}
            className={cn(
              'flex min-h-10 items-center gap-2 rounded-lg px-2.5 text-[13px] transition-colors',
              tab.id === activeSessionId && view !== 'obsidian' && view !== 'tree'
                ? 'bg-primary/15 text-primary'
                : 'text-foreground hover:bg-muted',
            )}
          >
            <span
              aria-hidden="true"
              data-testid="page-mobile-workspace-tab-picker-session-lifecycle"
              className={cn('size-2 shrink-0 rounded-full', dotClass(tab.state))}
            />
            <button
              type="button"
              role="option"
              aria-selected={tab.id === activeSessionId && view !== 'obsidian' && view !== 'tree'}
              data-testid="page-mobile-workspace-tab-picker-select"
              className="min-w-0 flex-1 truncate text-left focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
              onClick={() => chooseSession(tab.id)}
              onKeyDown={(event) => chooseOnKeyDown(event, () => chooseSession(tab.id))}
            >
              {tab.title}
            </button>
            <button
              type="button"
              aria-label={`关闭 ${tab.title}`}
              data-testid="page-mobile-workspace-tab-picker-close"
              className="grid size-8 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-destructive-soft hover:text-destructive focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
              onClick={(event) => {
                event.stopPropagation();
                onCloseSession(tab.id);
              }}
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          </div>
        ))}
      </div>
    </ModalShell>
  );
}
