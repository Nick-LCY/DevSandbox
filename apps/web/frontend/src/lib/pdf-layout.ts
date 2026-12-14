import {
  calculatePdfFitScale,
  clampPdfScale,
  getRotatedSize,
  type PdfRotation,
  resolvePdfRotation,
} from './pdf-viewport';

export interface PdfPageBaseSize {
  width: number;
  height: number;
  rotate: number;
}

export interface PdfPageRect {
  index: number;
  top: number;
  left: number;
  width: number;
  height: number;
  scale: number;
}

export interface PdfAnchor {
  pageIndex: number;
  u: number;
  v: number;
  viewportX: number;
  viewportY: number;
}

export function buildPdfLayout({
  pages, userRotation, mode, manualScale = 1, availableWidth, gap = 8,
}: {
  pages: PdfPageBaseSize[];
  userRotation: PdfRotation;
  mode: 'fit' | 'manual';
  manualScale?: number;
  availableWidth: number;
  gap?: number;
}): { pages: PdfPageRect[]; contentWidth: number; contentHeight: number } {
  const uniformScale = clampPdfScale(manualScale);
  let fitWidth = Number.isFinite(availableWidth) && availableWidth > 0 ? availableWidth : 0;
  let contentWidth = fitWidth;
  let contentHeight = 0;
  const rects = pages.map((base, index) => {
    const rotation = resolvePdfRotation(base.rotate, userRotation);
    const rotated = getRotatedSize(base.width, base.height, rotation);
    if (index === 0 && !fitWidth) fitWidth = rotated.width;
    const scale = mode === 'fit' ? calculatePdfFitScale(rotated.width, fitWidth) : uniformScale;
    const width = rotated.width * scale;
    const height = rotated.height * scale;
    const top = index === 0 ? 0 : contentHeight + gap;
    contentHeight = top + height;
    contentWidth = Math.max(contentWidth, fitWidth, width);
    return { index, top, left: 0, width, height, scale };
  });
  for (const page of rects) page.left = (contentWidth - page.width) / 2;
  return { pages: rects, contentWidth, contentHeight };
}

interface PdfViewport {
  pages: PdfPageRect[];
  scrollTop: number;
  scrollLeft: number;
  viewportHeight: number;
  viewportWidth: number;
}

function hasViewport({ pages, viewportWidth, viewportHeight }: PdfViewport): boolean {
  return pages.length > 0 && viewportWidth > 0 && viewportHeight > 0;
}

function bottom(page: PdfPageRect): number {
  return page.top + page.height;
}

/** 首个底边严格超过 y 的页，越过文档末尾时返回 pages.length。 */
function firstEndingAfter(pages: PdfPageRect[], y: number): number {
  let lo = 0;
  let hi = pages.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (bottom(pages[mid]) > y) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/** 连续纵向排版按中心线选页，空隙正中优先前页。 */
function nearestPage(pages: PdfPageRect[], y: number): PdfPageRect {
  const index = firstEndingAfter(pages, y);
  const previous = pages[index - 1];
  const next = pages[index];
  if (!next) return previous;
  if (!previous || y >= next.top) return next;
  return y - bottom(previous) <= next.top - y ? previous : next;
}

export function findVisiblePages(viewport: PdfViewport & {
  prefetchBefore?: number;
  prefetchAfter?: number;
  maxPrefetchPerSide?: number;
}): { visible: number[]; prefetch: number[]; anchorPage: number | null } {
  if (!hasViewport(viewport)) return { visible: [], prefetch: [], anchorPage: null };
  const {
    pages, scrollTop, scrollLeft, viewportWidth, viewportHeight,
    prefetchBefore = 300, prefetchAfter = 150, maxPrefetchPerSide = 1,
  } = viewport;
  const right = scrollLeft + viewportWidth;
  const end = scrollTop + viewportHeight;
  const overlapWidth = (page: PdfPageRect) => Math.min(right, page.left + page.width) - Math.max(scrollLeft, page.left);

  const first = firstEndingAfter(pages, scrollTop);
  const visible: { index: number; area: number }[] = [];
  let after = first;
  while (after < pages.length && pages[after].top < end) {
    const page = pages[after++];
    const width = overlapWidth(page);
    if (width <= 0) continue;
    const height = Math.min(end, bottom(page)) - Math.max(scrollTop, page.top);
    visible.push({ index: page.index, area: width * height });
  }

  const prefetch: { index: number; distance: number }[] = [];
  function collect(start: number, step: -1 | 1, range: number) {
    const limit = Math.floor(maxPrefetchPerSide);
    let count = 0;
    for (let i = start; pages[i] && count < limit; i += step) {
      const page = pages[i];
      const distance = step === -1 ? scrollTop - bottom(page) : page.top - end;
      if (distance >= range) break;
      if (overlapWidth(page) <= 0) continue;
      prefetch.push({ index: page.index, distance });
      count++;
    }
  }
  collect(first - 1, -1, prefetchBefore);
  collect(after, 1, prefetchAfter);
  return {
    visible: visible.sort((a, b) => b.area - a.area).map(page => page.index),
    prefetch: prefetch.sort((a, b) => a.distance - b.distance).map(page => page.index),
    anchorPage: nearestPage(pages, scrollTop + viewportHeight / 2).index,
  };
}

function clamp(value: number, max: number): number {
  return Number.isFinite(value) && Number.isFinite(max) ? Math.max(0, Math.min(max, value)) : 0;
}

export function captureAnchor(viewport: PdfViewport): PdfAnchor | null {
  if (!hasViewport(viewport)) return null;
  const { pages, scrollTop, scrollLeft, viewportWidth, viewportHeight } = viewport;
  const viewportX = viewportWidth / 2;
  const viewportY = viewportHeight / 2;
  const page = nearestPage(pages, scrollTop + viewportY);
  return {
    pageIndex: page.index,
    u: clamp((scrollLeft + viewportX - page.left) / page.width, 1),
    v: clamp((scrollTop + viewportY - page.top) / page.height, 1),
    viewportX,
    viewportY,
  };
}

export function restoreScroll({ pages, anchor }: {
  pages: PdfPageRect[];
  anchor: PdfAnchor;
}): { scrollTop: number; scrollLeft: number } {
  const page = pages[anchor.pageIndex];
  if (!page) return { scrollTop: 0, scrollLeft: 0 };
  // 各页居中，左右留白相等。锚点的视口坐标是视口宽高的一半。
  const contentWidth = page.width + 2 * page.left;
  const contentHeight = bottom(pages[pages.length - 1]);
  const { u, v, viewportX, viewportY } = anchor;
  return {
    scrollTop: clamp(page.top + v * page.height - viewportY, contentHeight - 2 * viewportY),
    scrollLeft: clamp(page.left + u * page.width - viewportX, contentWidth - 2 * viewportX),
  };
}

export function rotateAnchor(anchor: PdfAnchor, userRotation: PdfRotation): PdfAnchor {
  const { u, v } = anchor;
  switch (userRotation) {
    case 0: return anchor;
    case 90: return { ...anchor, u: 1 - v, v: u };
    case 180: return { ...anchor, u: 1 - u, v: 1 - v };
    case 270: return { ...anchor, u: v, v: 1 - u };
  }
}

export function compensateScroll({ pagesBefore, pagesAfter, scrollTop, anchorPage }: {
  pagesBefore: PdfPageRect[];
  pagesAfter: PdfPageRect[];
  scrollTop: number;
  anchorPage: number;
}): number {
  let delta = 0;
  const end = Math.min(anchorPage, pagesBefore.length, pagesAfter.length);
  for (let i = 0; i < end; i++) delta += pagesAfter[i].height - pagesBefore[i].height;
  return scrollTop + delta;
}
