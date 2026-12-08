import type { CSSProperties } from 'react';

import type { SandboxSummary } from '../../api/types';
import { cn } from '../../lib/cn';

interface SandboxListProps {
  sandboxes: SandboxSummary[];
  selectedName: string | null;
  onSelect: (name: string) => void;
  /** 手机列表使用工作台卡片表面；桌面侧栏继续使用原有暗色令牌。 */
  mobile?: boolean;
}

/**
 * 沙箱状态点的颜色。
 *
 * 运行=品牌绿，启动中 / 停止中=琥珀（带脉冲），已停止=灰，失败=红。
 * 状态点用 `bg-current`，颜色由文字色令牌决定。
 */
function stateClass(state: string, mobile = false): string {
  switch (state) {
    case 'running':
      return 'text-status-running';
    case 'starting':
    case 'stopping':
      return mobile ? 'text-status-busy' : 'text-status-busy animate-status-pulse';
    case 'failed':
      return 'text-status-failed';
    case 'stopped':
      return 'text-status-stopped';
    default:
      return 'text-status-stopped';
  }
}

function stateBadgeClass(state: string): string {
  switch (state) {
    case 'running':
      return 'bg-success-soft text-success';
    case 'starting':
    case 'stopping':
      return 'bg-warning-soft text-status-busy';
    case 'failed':
      return 'bg-destructive-soft text-status-failed';
    case 'stopped':
    default:
      return 'bg-status-stopped-soft text-status-stopped';
  }
}

/**
 * 沙箱列表项。
 *
 * 桌面侧栏选中态沿用原有背景高亮；手机端使用实心卡片与 3px 绿色左条，
 * 两种分支都不依赖透明叠加来表达层级。
 */
export function SandboxList({ sandboxes, selectedName, onSelect, mobile = false }: SandboxListProps) {
  if (sandboxes.length === 0) {
    if (mobile) {
      return (
        <div
          className="flex flex-col items-center justify-center px-5 py-20 text-center"
          data-testid="page-sandbox-list-empty"
        >
          <span
            aria-hidden="true"
            className="mb-4 grid size-10 place-items-center rounded-lg border border-border bg-card font-mono text-[18px] text-faint"
          >
            ∅
          </span>
          <p className="font-mono text-[12px] uppercase tracking-[0.14em] text-faint">NO SANDBOXES</p>
          <p className="mt-2 max-w-[260px] text-[13px] leading-relaxed text-muted-foreground">
            还没有沙箱。点「新建沙箱」从宿主本地镜像里选一个开始。
          </p>
        </div>
      );
    }
    return (
      <p className="px-2 py-3 text-[12px] leading-relaxed text-sidebar-muted" data-testid="page-sandbox-list-empty">
        还没有沙箱。点「新建沙箱」从宿主本地镜像里选一个开始。
      </p>
    );
  }

  return (
    <ul className={mobile ? 'm-0 list-none space-y-2 p-0' : 'm-0 list-none space-y-0.5 p-0'}>
      {sandboxes.map((item, index) => {
        const active = item.name === selectedName;
        return (
          <li
            key={item.name}
            className={mobile ? 'mobile-sandbox-item' : undefined}
            style={mobile ? ({ '--mobile-list-index': Math.min(index, 7) } as CSSProperties) : undefined}
          >
            <button
              type="button"
              onClick={() => onSelect(item.name)}
              data-testid="page-sandbox-list-item"
              data-sandbox-name={item.name}
              data-sandbox-state={item.state}
              aria-current={active ? 'true' : undefined}
              className={cn(
                mobile
                  ? 'relative flex w-full items-start gap-2.5 rounded-md border border-border bg-card px-3 py-2.5 text-left transition-[transform,background-color] duration-100 ease-out active:scale-[0.99] active:bg-accent'
                  : 'flex w-full items-start gap-2 rounded-lg px-2 py-2 text-left transition-colors',
                'focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none',
                active
                  ? mobile
                    ? 'border-l-[3px] border-l-primary pl-[9px]'
                    : 'bg-sidebar-active'
                  : mobile
                    ? undefined
                    : 'hover:bg-sidebar-hover',
              )}
            >
              <span
                aria-hidden="true"
                className={cn('mt-1.5 size-[7px] shrink-0 rounded-full bg-current', stateClass(item.state, mobile))}
              />
              <span className="min-w-0 flex-1">
                <span
                  className={cn(
                    mobile
                      ? 'block truncate font-mono text-[14px] leading-tight font-semibold tracking-[-0.01em] text-foreground'
                      : 'block truncate text-[13px] leading-tight font-medium',
                    !mobile && (active ? 'text-sidebar-foreground' : 'text-sidebar-foreground/90'),
                  )}
                  data-testid="page-sandbox-list-item-name"
                >
                  {item.name}
                </span>
                {mobile ? (
                  <span className="mt-2 flex min-w-0 items-center gap-1.5 font-mono text-[11px] leading-tight">
                    <span
                      className={cn(
                        'inline-flex shrink-0 items-center rounded-full px-1.5 py-0.5 text-[11px] leading-none',
                        stateBadgeClass(item.state),
                      )}
                      data-testid="page-sandbox-list-item-state"
                    >
                      {item.state_label}
                    </span>
                    <span aria-hidden="true" className="text-faint">·</span>
                    <span
                      className="min-w-0 truncate text-muted-foreground"
                      data-testid="page-sandbox-list-item-image"
                    >
                      {item.image}
                    </span>
                  </span>
                ) : (
                  <span className="mt-0.5 flex items-center gap-1 text-[11px] leading-tight text-sidebar-muted">
                    <span className="truncate" data-testid="page-sandbox-list-item-state">
                      {item.state_label}
                    </span>
                    <span aria-hidden="true" className="opacity-40">
                      ·
                    </span>
                    <span className="truncate" data-testid="page-sandbox-list-item-image">
                      {item.image}
                    </span>
                  </span>
                )}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
