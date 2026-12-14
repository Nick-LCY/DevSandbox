import { Maximize, Minus, MoveHorizontal, Plus, RotateCwSquare } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';

import { cn } from '../../lib/cn';

// 六项依次占 32/48/32/68/48/32 或 32/36/32/32/36/32 px，另有五个 4px 间距。
export const TOOLBAR_STANDARD_WIDTH = 280;
export const TOOLBAR_COMPACT_WIDTH = 220;

export function resolveToolbarLayout(availableWidth: number): 'standard' | 'compact' {
  return Number.isFinite(availableWidth) && availableWidth >= TOOLBAR_STANDARD_WIDTH ? 'standard' : 'compact';
}

export interface PreviewZoomToolbarProps {
  kind: 'pdf' | 'image';
  scaleText: string;
  fitActive: boolean;
  actualActive: boolean;
  disabled?: boolean;
  canZoomIn: boolean;
  canZoomOut: boolean;
  onZoomIn(): void;
  onZoomOut(): void;
  onFit(): void;
  onActualSize(): void;
  onRotate(): void;
  testIdPrefix: string;
}

const BUTTON = 'inline-flex box-border shrink-0 items-center justify-center rounded-lg whitespace-nowrap text-[12.5px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring/50 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50 aria-pressed:bg-muted aria-pressed:text-foreground';
const ICON_BUTTON = cn(BUTTON, 'size-8');

export function PreviewZoomToolbar({
  kind, scaleText, fitActive, actualActive, disabled = false, canZoomIn, canZoomOut,
  onZoomIn, onZoomOut, onFit, onActualSize, onRotate, testIdPrefix,
}: PreviewZoomToolbarProps) {
  const toolbar = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState<'standard' | 'compact'>('standard');
  const compact = layout === 'compact';
  const fitLabel = kind === 'pdf' ? '适应宽度' : '适应窗口';
  const FitIcon = kind === 'pdf' ? MoveHorizontal : Maximize;

  useLayoutEffect(() => {
    if (!toolbar.current || typeof ResizeObserver !== 'function') return;
    const observer = new ResizeObserver(([entry]) => {
      setLayout(resolveToolbarLayout(entry.contentRect.width));
    });
    observer.observe(toolbar.current);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      ref={toolbar} role="group" aria-label={kind === 'pdf' ? 'PDF 缩放' : '图片缩放'}
      data-testid={`${testIdPrefix}-toolbar`}
      className="flex w-full min-w-0 shrink-0 box-border items-center gap-1 overflow-x-auto whitespace-nowrap text-[12.5px]"
    >
      <button
        type="button" aria-label="缩小" title="缩小" className={ICON_BUTTON}
        data-testid={`${testIdPrefix}-zoom-out`}
        disabled={disabled || !canZoomOut} onClick={onZoomOut}
      >
        <Minus className="size-4" aria-hidden="true" />
      </button>
      <output
        aria-label="当前比例" data-testid={`${testIdPrefix}-scale`}
        className={cn('box-border shrink-0 whitespace-nowrap text-center font-mono text-[12px] tabular-nums', compact ? 'w-9' : 'w-12')}
      >
        {scaleText}
      </output>
      <button
        type="button" aria-label="放大" title="放大" className={ICON_BUTTON}
        data-testid={`${testIdPrefix}-zoom-in`}
        disabled={disabled || !canZoomIn} onClick={onZoomIn}
      >
        <Plus className="size-4" aria-hidden="true" />
      </button>
      <button
        type="button" aria-label={fitLabel} title={fitLabel} aria-pressed={fitActive}
        className={compact ? ICON_BUTTON : cn(BUTTON, 'h-8 w-[68px] px-2')}
        data-testid={`${testIdPrefix}-fit`} disabled={disabled} onClick={onFit}
      >
        {compact ? <FitIcon className="size-4" aria-hidden="true" /> : fitLabel}
      </button>
      <button
        type="button" title="原始尺寸（100%）" aria-pressed={actualActive}
        className={cn(BUTTON, 'h-8 font-mono tabular-nums', compact ? 'w-9 px-0' : 'w-12 px-2')}
        data-testid={`${testIdPrefix}-actual`} disabled={disabled} onClick={onActualSize}
      >
        100%
      </button>
      <button
        type="button" aria-label="顺时针旋转 90°" title="顺时针旋转 90°" className={ICON_BUTTON}
        data-testid={`${testIdPrefix}-rotate`} disabled={disabled} onClick={onRotate}
      >
        <RotateCwSquare className="size-4" aria-hidden="true" />
      </button>
    </div>
  );
}
