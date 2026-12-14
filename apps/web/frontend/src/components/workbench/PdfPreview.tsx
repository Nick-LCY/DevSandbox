import { Loader2 } from 'lucide-react';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import {
  buildPdfLayout, captureAnchor, compensateScroll, findVisiblePages, restoreScroll, rotateAnchor,
  type PdfAnchor, type PdfPageBaseSize, type PdfPageRect,
} from '../../lib/pdf-layout';
import {
  classifyPdfError, loadPdfRenderer, renderPdfPage, type PdfErrorKind, type PdfPreviewSession,
} from '../../lib/pdf-preview';
import { createPdfRenderScheduler, type PageFailureStage, type PdfRenderScheduler } from '../../lib/pdf-render-scheduler';
import {
  clampPdfScale, getRotatedSize, nextRotation, normalizePdfRotation, type PdfRotation,
  PDF_DOCUMENT_CANVAS_PIXELS_DESKTOP, PDF_DOCUMENT_CANVAS_PIXELS_MOBILE,
} from '../../lib/pdf-viewport';
import { PreviewZoomToolbar } from './PreviewZoomToolbar';

export interface PdfPreviewProps {
  /** 外层持有并负责销毁会话。 */
  session: PdfPreviewSession;
  fileName: string;
  mobile: boolean;
  onError?: (kind: PdfErrorKind, message: string) => void;
  /** 模块、文档或单页加载失败后，由外层用新字节创建新会话。 */
  onRetry?: () => void;
}

const ERROR_MESSAGES = {
  module: 'PDF 预览组件加载失败，可重试或下载文件查看',
  worker: '当前环境无法启动 PDF 渲染器，请下载文件查看',
  password: '此 PDF 已加密，无法在线预览，请下载后打开',
  invalid: 'PDF 文件损坏或格式不正确',
  render: 'PDF 文档加载失败',
};
const RETRY_BUTTON = 'h-8 rounded-lg border border-border bg-background px-2 text-foreground';
type Status = '加载 PDF 模块' | '解析文档' | '加载首屏' | { kind: PdfErrorKind; message: string } | null;
interface PageNotice {
  slot: HTMLElement;
  estimated: boolean;
  failure?: PageFailureStage;
}
interface ReadingPosition {
  anchor: PdfAnchor;
  sequence: number;
  rotation: PdfRotation;
  pages: PdfPageRect[];
  scrollTop: number;
}

function baseSize(page: PDFPageProxy): PdfPageBaseSize {
  const { width, height } = page.getViewport({ scale: 1 });
  if (![width, height].every(n => Number.isFinite(n) && n > 0)) throw new RangeError('Invalid PDF viewport');
  const rotate = normalizePdfRotation(page.rotate);
  // 默认 viewport 已包含原生旋转，布局需要未旋转的宽高。
  return { ...getRotatedSize(width, height, rotate), rotate };
}

function Loading({ text }: { text: string }) {
  return (
    <div role="status" data-testid="page-file-preview-pdf-loading"
      className="absolute inset-x-0 top-0 flex items-center gap-2 px-3 py-2 text-muted-foreground">
      <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />{text}…
    </div>
  );
}

export function PdfPreview({ session, fileName, mobile, onError, onRetry }: PdfPreviewProps) {
  const viewport = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const scheduler = useRef<PdfRenderScheduler | null>(null);
  const sequence = useRef(0);
  const pending = useRef<ReadingPosition | null>(null);
  const lastStableAnchorRef = useRef<PdfAnchor | null>(null);
  const [status, setStatus] = useState<Status>('加载 PDF 模块');
  const [notices, setNotices] = useState(new Map<number, PageNotice>());
  const [sizes, setSizes] = useState<PdfPageBaseSize[]>([]);
  const [dimensions, setDimensions] = useState({ width: 0, height: 0, dpr: 1 });
  const [manualScale, setManualScale] = useState<number | null>(null);
  const [anchorPage, setAnchorPage] = useState<number | null>(null);
  const [{ userRotation, layoutVersion }, setRotation] = useState({ userRotation: 0 as PdfRotation, layoutVersion: 0 });
  const mode = manualScale === null ? 'fit' : 'manual';
  const layout = useMemo(() => buildPdfLayout({
    pages: sizes, availableWidth: dimensions.width, userRotation, mode, manualScale: manualScale ?? 1,
  }), [sizes, dimensions.width, userRotation, mode, manualScale]);
  const pages = useMemo(() => layout.pages.map(rect => ({ ...rect, rotate: sizes[rect.index].rotate })), [layout, sizes]);
  const scale = anchorPage === null ? undefined : pages[anchorPage]?.scale;
  const estimating = mode === 'fit' && anchorPage !== null && notices.get(anchorPage)?.estimated;

  function readViewport() {
    const { scrollLeft, scrollTop } = viewport.current!;
    return { pages, scrollLeft, scrollTop, viewportWidth: dimensions.width, viewportHeight: dimensions.height };
  }

  function rememberPosition(stable?: PdfAnchor | null) {
    if (pending.current?.sequence === sequence.current) return;
    const view = readViewport();
    const anchor = stable ?? captureAnchor(view);
    if (anchor) pending.current = { anchor, sequence: sequence.current, rotation: userRotation, pages, scrollTop: view.scrollTop };
  }

  const measure = useEffectEvent(() => {
    const { clientWidth: width, clientHeight: height } = viewport.current!;
    const dpr = window.devicePixelRatio;
    if (dimensions.width === width && dimensions.height === height && dimensions.dpr === dpr) return false;
    // 浏览器可能已经按新视口钳制了滚动位置，优先使用上一帧的阅读锚点。
    rememberPosition(lastStableAnchorRef.current);
    setDimensions({ width, height, dpr });
    return true;
  });

  const updateVisible = useEffectEvent(() => {
    const current = scheduler.current;
    if (!current) return;
    const view = readViewport();
    lastStableAnchorRef.current = captureAnchor(view);
    if (view.scrollTop + view.viewportHeight <= layout.contentHeight) content.current!.style.minHeight = '';
    const { visible, prefetch, anchorPage } = findVisiblePages(view);
    setAnchorPage(anchorPage);
    current.update({
      pages, visible, prefetch, userRotation, layoutVersion, devicePixelRatio: dimensions.dpr,
      budget: mobile ? PDF_DOCUMENT_CANVAS_PIXELS_MOBILE : PDF_DOCUMENT_CANVAS_PIXELS_DESKTOP,
      residentLimit: mobile ? 4 : 6,
    });
    // 被移出渲染集合的任务不会再发布完成事件，及时移除对应的提示。
    const targets = new Set([...visible, ...prefetch].filter(index => current.getPageState(index)));
    setNotices(previous => {
      if ([...previous.keys()].every(index => targets.has(index))) return previous;
      return new Map([...previous].filter(([index]) => targets.has(index)));
    });
  });

  useLayoutEffect(() => {
    const element = viewport.current!;
    let frame: number | undefined;
    function schedule() {
      frame ??= requestAnimationFrame(() => {
        frame = undefined;
        // 钳制引起的 scroll 可以早于 ResizeObserver，先检查尺寸再保存锚点。
        if (!measure()) updateVisible();
      });
    }
    function scroll() { sequence.current++; schedule(); }
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
    observer?.observe(element);
    element.addEventListener('scroll', scroll, { passive: true });
    window.addEventListener('resize', schedule);
    window.addEventListener('orientationchange', schedule);
    return () => {
      observer?.disconnect();
      element.removeEventListener('scroll', scroll);
      window.removeEventListener('resize', schedule);
      window.removeEventListener('orientationchange', schedule);
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [session]);

  const reportError = useEffectEvent((error: unknown) => {
    const kind = classifyPdfError(error);
    if (kind === 'cancelled') return setStatus(null);
    const message = ERROR_MESSAGES[kind];
    setStatus({ kind, message });
    onError?.(kind, message);
  });

  const labelCanvas = useEffectEvent((canvas: HTMLCanvasElement) => {
    canvas.setAttribute('aria-label', fileName);
  });
  useLayoutEffect(() => {
    content.current!.querySelectorAll('canvas').forEach(labelCanvas);
  }, [fileName]);

  const correctSize = useEffectEvent((index: number, size: PdfPageBaseSize) => {
    const old = sizes[index];
    if (old.width === size.width && old.height === size.height && old.rotate === size.rotate) return;
    rememberPosition();
    setSizes(previous => {
      const next = previous.slice();
      next[index] = size;
      return next;
    });
  });

  useLayoutEffect(() => {
    const container = content.current!;
    lastStableAnchorRef.current = null;
    container.style.minHeight = '';
    const slot = (index: number) => container.children.item(index) as HTMLElement | null;
    let active = true;
    let first: PDFPageProxy | undefined;
    const measured = new Set<number>();
    pending.current = null;
    viewport.current!.scrollLeft = viewport.current!.scrollTop = 0;
    setRotation({ userRotation: 0, layoutVersion: 0 });
    setManualScale(null);
    setAnchorPage(null);
    setSizes([]);
    setNotices(new Map());
    setStatus('加载 PDF 模块');

    function notice(index: number, failure?: PageFailureStage) {
      const element = slot(index);
      if (!element) return;
      const value = { slot: element, estimated: !measured.has(index), failure };
      setNotices(previous => new Map(previous).set(index, value));
    }
    function clearNotice(index: number) {
      setNotices(previous => {
        if (!previous.has(index)) return previous;
        const next = new Map(previous);
        next.delete(index);
        return next;
      });
    }

    async function initialize(pdf: PDFDocumentProxy) {
      if (!active) return;
      setStatus('加载首屏');
      // 首页不可读时仍保留其页槽和重试入口，其他页可继续加载。
      let estimate = { width: 612, height: 792, rotate: 0 };
      let firstFailure: { error: unknown } | undefined;
      try {
        first = await pdf.getPage(1);
        if (!active) return first.cleanup();
        estimate = baseSize(first);
        measured.add(0);
      } catch (error) {
        if (!active) return;
        first?.cleanup();
        first = undefined;
        firstFailure = { error };
      }

      // 将首屏测量持有的页交给调度器一次，之后的请求由 pdf.js 自行缓存。
      const source: PDFDocumentProxy = Object.create(pdf);
      source.getPage = async number => {
        if (number === 1 && firstFailure) throw firstFailure.error;
        if (number === 1 && first) {
          const page = first;
          first = undefined;
          return page;
        }
        return pdf.getPage(number);
      };
      scheduler.current = createPdfRenderScheduler({
        document: source, container, resolveContainer: slot,
        onStateChange(state, index) {
          if (state.kind === 'loading') notice(index);
          if (state.kind === 'error') notice(index, state.stage);
          if (state.kind === 'ready') clearNotice(index);
        },
        async renderPage(args) {
          const { canvas, page } = args;
          const index = Number(canvas.dataset.pageIndex);
          canvas.className = 'absolute inset-0 block max-w-none invisible';
          labelCanvas(canvas);
          canvas.setAttribute('aria-description', `第 ${index + 1} 页`);
          if (!measured.has(index)) {
            try {
              correctSize(index, baseSize(page));
              measured.add(index);
            } catch (error) {
              page.cleanup();
              throw error;
            }
          }
          await renderPdfPage(args);
          canvas.classList.remove('invisible');
        },
      });
      setSizes(Array.from({ length: pdf.numPages }, () => estimate));
      setStatus(null);
    }

    const moduleReady = loadPdfRenderer().then(() => { if (active) setStatus('解析文档'); });
    void Promise.all([moduleReady, session.promise]).then(([, pdf]) => initialize(pdf)).catch(error => {
      if (active) reportError(error);
      active = false;
    });
    return () => {
      active = false;
      void scheduler.current?.dispose();
      scheduler.current = null;
      first?.cleanup();
    };
  }, [session]);

  useLayoutEffect(() => {
    const saved = pending.current;
    pending.current = null;
    if (saved && saved.sequence === sequence.current) {
      const delta = normalizePdfRotation(userRotation - saved.rotation);
      const anchor = {
        ...rotateAnchor(saved.anchor, delta), viewportX: dimensions.width / 2, viewportY: dimensions.height / 2,
      };
      const restored = restoreScroll({ pages, anchor });
      const index = anchor.pageIndex;
      // 锚点页自身不变时按前序页高度差平移，保留落在页间隙中的偏移。
      if (!delta && saved.pages[index].height === pages[index]?.height && anchor.viewportY === saved.anchor.viewportY) {
        restored.scrollTop = compensateScroll({
          pagesBefore: saved.pages, pagesAfter: pages, scrollTop: saved.scrollTop, anchorPage: index,
        });
      }
      // 末页靠底时，增高后的视口可能没有足够的滚动空间让原锚点居中。
      const style = content.current!.style;
      if (anchor.viewportY !== saved.anchor.viewportY || style.minHeight) {
        const page = pages[index];
        const top = Math.max(0, page.top + anchor.v * page.height - anchor.viewportY);
        const bottom = top + dimensions.height;
        style.minHeight = top > 0 && bottom > layout.contentHeight ? `${bottom}px` : '';
        restored.scrollTop = top;
      }
      Object.assign(viewport.current!, restored);
    }
    updateVisible();
  }, [pages, dimensions, mobile, layoutVersion, userRotation]);

  function zoom(value: number | null) {
    if (manualScale === value) return;
    rememberPosition();
    setManualScale(value);
  }
  function stepZoom(step: number) {
    const anchor = captureAnchor(readViewport());
    if (anchor) zoom(clampPdfScale(pages[anchor.pageIndex].scale + step));
  }
  function rotate() {
    rememberPosition();
    setRotation(old => ({ userRotation: nextRotation(old.userRotation), layoutVersion: old.layoutVersion + 1 }));
  }

  // 滚动、页级状态和比例文字更新时复用全部页槽。
  const slots = useMemo(() => pages.map(({ index, top, left, width, height }) => (
    <div key={index} data-page-index={index} className="absolute overflow-clip bg-white"
      style={{ top, left, width, height }} />
  )), [pages]);

  return (
    <section data-testid="page-file-preview-pdf" className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 text-[12.5px]">
      <PreviewZoomToolbar kind="pdf" testIdPrefix="page-file-preview-pdf"
        scaleText={scale === undefined || estimating ? '—' : `${Math.round(scale * 100)}%`}
        fitActive={mode === 'fit'} actualActive={manualScale === 1} disabled={scale === undefined}
        canZoomIn={scale !== undefined && scale < 4} canZoomOut={scale !== undefined && scale > 0.25}
        onZoomIn={() => stepZoom(0.25)} onZoomOut={() => stepZoom(-0.25)}
        onFit={() => zoom(null)} onActualSize={() => zoom(1)} onRotate={rotate} />
      {status && typeof status === 'object' && (
        <div role="alert" data-testid="page-file-preview-pdf-error"
          className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-card px-3 py-4 text-destructive">
          {status.message}
          {(status.kind === 'module' || status.kind === 'render') && (
            <button type="button" className={RETRY_BUTTON} data-testid="page-file-preview-pdf-retry-button"
              disabled={!onRetry} onClick={onRetry}>重试</button>
          )}
        </div>
      )}
      <div className="relative min-h-0 min-w-0 flex-1">
        <div ref={viewport} data-testid="page-file-preview-pdf-viewport"
          className="absolute inset-0 overflow-auto overscroll-contain rounded-lg border border-border bg-muted/40 [overflow-anchor:none] [scrollbar-gutter:stable]">
          <div ref={content} className="relative" style={{ width: layout.contentWidth, height: layout.contentHeight }}>
            {slots}
          </div>
          {Array.from(notices, ([index, { slot, failure }]) => createPortal(failure ? (
            <div role="alert" className="sticky left-0 top-0 flex w-fit flex-wrap items-center gap-2 rounded-lg bg-card p-2 text-destructive">
              {failure === 'load' ? '此页无法加载' : '此页渲染失败'}
              {failure === 'load' ? (
                <button type="button" className={RETRY_BUTTON} disabled={!onRetry} onClick={onRetry}>重新加载文档</button>
              ) : (
                <button type="button" className={RETRY_BUTTON} onClick={() => scheduler.current?.retryPage(index)}>重试</button>
              )}
            </div>
          ) : <Loading text="渲染页面" />, slot, index))}
        </div>
        {typeof status === 'string' && <Loading text={status} />}
      </div>
    </section>
  );
}
