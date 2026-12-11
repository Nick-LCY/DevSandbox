import { ChevronDown, File, FolderTree, Monitor, Network } from 'lucide-react';

import obsidianLogoUrl from '../../assets/brand/obsidian.svg';
import { cn } from '../../lib/cn';
import type { WorkspaceView } from '../../lib/router';
import { dotClass, type TerminalTabItem } from './TerminalTabs';

interface MobileWorkspaceTabsProps {
  view: WorkspaceView;
  activeSession: TerminalTabItem | null;
  vaultRootSet: boolean;
  onMainView: () => void;
  onSecondaryView: () => void;
  onOpenPicker: () => void;
}

/** 手机工作区的单行当前标签摘要；标签切换本身由最右按钮打开浮层。 */
export function MobileWorkspaceTabs({
  view,
  activeSession,
  vaultRootSet,
  onMainView,
  onSecondaryView,
  onOpenPicker,
}: MobileWorkspaceTabsProps) {
  const obsidian = view === 'obsidian' || view === 'tree';
  const mainActive = obsidian ? view === 'obsidian' : view === 'terminal';
  const secondaryActive = obsidian ? view === 'tree' : view === 'files';
  const secondaryDisabled = obsidian ? !vaultRootSet : !activeSession;
  const label = obsidian ? 'Obsidian' : activeSession?.title ?? '终端';
  const state = activeSession?.state ?? 'exited';

  return (
    <div
      className="flex h-11 min-h-11 shrink-0 items-center gap-1 border-b border-border bg-card px-2 text-[12px]"
      data-testid="page-mobile-workspace-tabs"
      role="toolbar"
      aria-label="当前工作区标签"
    >
      <div
        className="flex min-w-0 flex-1 items-center gap-2 px-1"
        data-testid="page-mobile-workspace-tabs-current"
      >
        {obsidian ? (
          <img
            src={obsidianLogoUrl}
            alt=""
            aria-hidden="true"
            data-testid="page-mobile-workspace-tabs-obsidian-logo"
            className="size-[14px] shrink-0"
          />
        ) : (
          <span
            aria-hidden="true"
            data-testid="page-mobile-workspace-tabs-lifecycle"
            className={cn('size-2 shrink-0 rounded-full', dotClass(state))}
          />
        )}
        <span className="min-w-0 truncate text-foreground">{label}</span>
      </div>
      <button
        type="button"
        onClick={onMainView}
        aria-label={obsidian ? '预览' : '终端'}
        aria-pressed={mainActive}
        data-active={mainActive ? 'true' : 'false'}
        data-testid="page-mobile-workspace-tabs-main"
        className={cn(
          'inline-flex min-h-8 min-w-8 shrink-0 items-center justify-center gap-1 rounded-md px-2 transition-colors',
          mainActive ? 'bg-primary/15 text-primary' : 'text-muted-foreground hover:bg-muted hover:text-foreground',
          'focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none',
        )}
      >
        {obsidian ? <Monitor className="size-3.5" aria-hidden="true" /> : <Network className="size-3.5" aria-hidden="true" />}
        <span className="sr-only">{obsidian ? '预览' : '终端'}</span>
      </button>
      <button
        type="button"
        onClick={onSecondaryView}
        disabled={secondaryDisabled}
        aria-label={obsidian ? '文件树' : '文件浏览'}
        aria-pressed={secondaryActive}
        data-active={secondaryActive ? 'true' : 'false'}
        data-testid="page-mobile-workspace-tabs-secondary"
        className={cn(
          'inline-flex min-h-8 min-w-8 shrink-0 items-center justify-center gap-1 rounded-md px-2 transition-colors',
          secondaryActive ? 'bg-primary/15 text-primary' : 'text-muted-foreground hover:bg-muted hover:text-foreground',
          'focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none',
          'disabled:pointer-events-none disabled:opacity-40',
        )}
      >
        {obsidian ? <FolderTree className="size-3.5" aria-hidden="true" /> : <File className="size-3.5" aria-hidden="true" />}
        <span className="sr-only">{obsidian ? '文件树' : '文件浏览'}</span>
      </button>
      <button
        type="button"
        onClick={onOpenPicker}
        aria-label="切换标签"
        data-testid="page-mobile-workspace-tabs-picker"
        className="grid min-h-8 min-w-8 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
      >
        <ChevronDown className="size-4" aria-hidden="true" />
      </button>
    </div>
  );
}
