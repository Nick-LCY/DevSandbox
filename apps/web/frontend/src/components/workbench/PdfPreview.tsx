import { Check, ChevronLeft, ChevronRight, Loader2, Minus, Plus } from 'lucide-react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { useEffectEvent, useLayoutEffect, useRef, useState } from 'react';

import { cn } from '../../lib/cn';
import {
  cancelPdfRender,
  classifyPdfError,
  loadPdfRenderer,
  renderPdfPage,
  type PdfErrorKind,
  type PdfPreviewSession,
} from '../../lib/pdf-preview';
import { calculatePdfFitScale, clampPdfScale, normalizePdfPageNumber } from '../../lib/pdf-viewport';

export interface PdfPreviewProps {
  /** 外层持有并负责销毁会话。 */
  session: PdfPreviewSession;
  fileName: string;
  mobile: boolean;
  onError?: (kind: PdfErrorKind, message: string) => void;
  /** 模块或文档加载失败后，由外层用新字节创建新会话。 */
  onRetry?: () => void;
}

const ERROR_MESSAGES = {
  module: 'PDF 预览组件加载失败，可重试或下载文件查看',
  worker: '当前环境无法启动 PDF 渲染器，请下载文件查看',
  password: '此 PDF 已加密，无法在线预览，请下载后打开',
  invalid: 'PDF 文件损坏或格式不正确',
};

type Status = 'module' | 'parsing' | 'rendering' | 'ready' | 'cancelled'
  | { kind: PdfErrorKind; message: string };

const TOOL_BUTTON =
  'inline-flex shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50';

function PageNavigation({ page, total, mobile, onPage }: {
  page: number;
  total: number;
  mobile: boolean;
  onPage: (value: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const button = cn(TOOL_BUTTON, mobile ? 'size-11 border border-border bg-card' : 'size-8');

  function goTo(value: string | number) {
    const next = normalizePdfPageNumber(value, total);
    setDraft(null);
    setInvalid(next === null);
    if (next !== null) onPage(next);
  }

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-center gap-1.5">
        <button
          type="button" aria-label="上一页" title="上一页" className={button}
          data-testid="page-file-preview-pdf-prev-button"
          disabled={page === 1} onClick={() => goTo(page - 1)}
        >
          <ChevronLeft className="size-5" aria-hidden="true" />
        </button>
        <span className="whitespace-nowrap tabular-nums" data-testid="page-file-preview-pdf-page">
          {page} / {total}
        </span>
        <button
          type="button" aria-label="下一页" title="下一页" className={button}
          data-testid="page-file-preview-pdf-next-button"
          disabled={page === total} onClick={() => goTo(page + 1)}
        >
          <ChevronRight className="size-5" aria-hidden="true" />
        </button>
        <input
          aria-label="页码" inputMode="numeric" value={draft ?? String(page)}
          data-testid="page-file-preview-pdf-page-input"
          className={cn('w-14 rounded-lg border border-border bg-background px-1 text-center tabular-nums focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none', mobile ? 'h-11 text-base' : 'h-8')}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              event.preventDefault();
              goTo(draft ?? page);
            }
          }}
          onChange={(event) => {
            setInvalid(false);
            setDraft(event.target.value);
          }}
        />
        <button
          type="button" aria-label="确认跳转" title="确认跳转" className={button}
          onClick={() => goTo(draft ?? page)}
          data-testid="page-file-preview-pdf-jump-button"
        >
          <Check className="size-4" aria-hidden="true" />
        </button>
      </div>
      {invalid && <p role="alert" className="text-destructive">请输入 1 至 {total} 之间的整数页码</p>}
    </div>
  );
}

function useViewportWidth() {
  const viewport = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const element = viewport.current!;
    const measure = () => setWidth(element.clientWidth);
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(element);
    window.addEventListener('resize', measure);
    window.addEventListener('orientationchange', measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
      window.removeEventListener('orientationchange', measure);
    };
  }, []);
  return { viewport, width };
}

export function PdfPreview({ session, fileName, mobile, onError, onRetry }: PdfPreviewProps) {
  const { viewport, width } = useViewportWidth();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sequence = useRef(0);
  const [loaded, setLoaded] = useState<{ session: PdfPreviewSession; pdf: PDFDocumentProxy } | null>(null);
  const pdf = loaded?.session === session ? loaded.pdf : null;
  const [status, setStatus] = useState<Status>('module');
  const [pageNumber, setPageNumber] = useState(1);
  const [manualScale, setManualScale] = useState<number | null>(null);
  const [fitScale, setFitScale] = useState(1);
  const [attempt, setAttempt] = useState(0);
  const fitWidth = manualScale === null ? width : 0;
  const scale = manualScale ?? fitScale;

  const reportError = useEffectEvent((error: unknown) => {
    const kind = classifyPdfError(error);
    if (kind === 'cancelled') {
      setStatus('cancelled');
      return;
    }
    const message = kind === 'render' ? `第 ${pageNumber} 页渲染失败` : ERROR_MESSAGES[kind];
    setStatus({ kind, message });
    onError?.(kind, message);
  });

  useLayoutEffect(() => {
    const canvas = canvasRef.current!;
    let active = true;
    setLoaded(null);
    setPageNumber(1);
    setManualScale(null);
    setFitScale(1);
    setStatus('module');
    // 与创建会话时共享同一个模块加载 Promise，同时立即接住会话的拒绝。
    const moduleReady = loadPdfRenderer().then(() => {
      if (active) setStatus('parsing');
    });
    void Promise.all([moduleReady, session.promise]).then(
      ([, pdf]) => {
        if (active) setLoaded({ session, pdf });
      },
      (error) => {
        if (active) reportError(error);
        active = false;
      },
    );
    return () => {
      active = false;
      void cancelPdfRender(canvas).then(() => {
        canvas.width = canvas.height = 0;
        canvas.style.width = canvas.style.height = '';
      });
    };
  }, [session]);

  useLayoutEffect(() => {
    if (!pdf) return;
    const element = viewport.current!;
    element.scrollLeft = element.scrollTop = 0;
  }, [pdf, pageNumber, viewport]);

  useLayoutEffect(() => {
    if (!pdf) return;
    const canvas = canvasRef.current!;
    const current = ++sequence.current;
    setStatus('rendering');

    async function draw(document: PDFDocumentProxy) {
      await cancelPdfRender(canvas);
      if (current !== sequence.current) return;
      const page = await document.getPage(pageNumber);
      // getPage 无法取消，迟到的页面尚未交给运行时，需要在这里释放。
      if (current !== sequence.current) {
        page.cleanup();
        return;
      }
      let requestedScale = manualScale;
      if (requestedScale === null) {
        try {
          requestedScale = calculatePdfFitScale(page.getViewport({ scale: 1 }).width, fitWidth);
          setFitScale(requestedScale);
        } catch (error) {
          page.cleanup();
          throw error;
        }
      }
      // 运行时用 calculatePdfCanvasSize 限制 DPR 和像素数，保留 CSS 尺寸并负责清理 page。
      await renderPdfPage({ page, canvas, scale: requestedScale, devicePixelRatio: window.devicePixelRatio });
      if (current === sequence.current) setStatus('ready');
    }

    void draw(pdf).catch((error) => {
      if (current === sequence.current) reportError(error);
    });
    return () => { sequence.current++; };
  }, [pdf, pageNumber, manualScale, fitWidth, attempt]);

  const loading = status === 'module' ? '加载 PDF 模块'
    : status === 'parsing' ? '解析文档'
    : status === 'rendering' ? `渲染第 ${pageNumber} 页` : null;
  const retry = typeof status === 'object' && status.kind === 'render' && pdf
    ? () => setAttempt(value => value + 1)
    : onRetry;
  const iconButton = cn(TOOL_BUTTON, mobile ? 'size-11' : 'size-8');
  const textButton = cn(TOOL_BUTTON, 'px-2', mobile ? 'h-11' : 'h-8');

  return (
    <div data-testid="page-file-preview-pdf" className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 text-[12.5px]">
      {pdf && (
        <div className={cn('flex flex-none items-center gap-1.5', mobile ? 'flex-col' : 'flex-wrap justify-between')}>
          <PageNavigation page={pageNumber} total={pdf.numPages} mobile={mobile} onPage={setPageNumber} />
          <div className="flex items-center gap-1">
            <button
              type="button" aria-label="缩小" title="缩小" className={iconButton}
              data-testid="page-file-preview-pdf-zoom-out-button"
              disabled={scale <= 0.25} onClick={() => setManualScale(clampPdfScale(scale - 0.25))}
            >
              <Minus className="size-4" aria-hidden="true" />
            </button>
            <span className="min-w-10 text-center tabular-nums" data-testid="page-file-preview-pdf-scale">
              {Math.round(scale * 100)}%
            </span>
            <button
              type="button" aria-label="放大" title="放大" className={iconButton}
              data-testid="page-file-preview-pdf-zoom-in-button"
              disabled={scale >= 4} onClick={() => setManualScale(clampPdfScale(scale + 0.25))}
            >
              <Plus className="size-4" aria-hidden="true" />
            </button>
            <button
              type="button" className={cn(textButton, manualScale === null && 'bg-muted text-foreground')}
              data-testid="page-file-preview-pdf-fit-button"
              aria-pressed={manualScale === null} onClick={() => setManualScale(null)}
            >
              适应宽度
            </button>
            <button
              type="button" className={textButton} data-testid="page-file-preview-pdf-reset-button"
              onClick={() => setManualScale(1)}
            >
              100%
            </button>
          </div>
        </div>
      )}
      {typeof status === 'object' && (
        <div
          role="alert" data-testid="page-file-preview-pdf-error"
          className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-card px-3 py-4 text-destructive"
        >
          {status.message}
          {(status.kind === 'module' || status.kind === 'render') && (
            <button
              type="button" className={cn(textButton, 'border border-border bg-background text-foreground')}
              data-testid="page-file-preview-pdf-retry-button"
              disabled={!retry} onClick={retry}
            >
              重试
            </button>
          )}
        </div>
      )}
      <div className="relative min-h-0 min-w-0 flex-1">
        <div
          ref={viewport} data-testid="page-file-preview-pdf-viewport"
          className="absolute inset-0 overflow-auto overscroll-contain rounded-lg border border-border bg-muted/40 [scrollbar-gutter:stable]"
        >
          <canvas
            ref={canvasRef} data-testid="page-file-preview-pdf-canvas"
            width={0} height={0}
            aria-label={`${fileName} 第 ${pageNumber} 页`}
            className={cn('mx-auto block max-w-none', status !== 'ready' && 'invisible')}
          />
        </div>
        {loading && (
          <div
            role="status" data-testid="page-file-preview-pdf-loading"
            className="absolute inset-x-0 top-0 flex items-center gap-2 px-3 py-2 text-muted-foreground"
          >
            <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
            {loading}…
          </div>
        )}
      </div>
    </div>
  );
}
