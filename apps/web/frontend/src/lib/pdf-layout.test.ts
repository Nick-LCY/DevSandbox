import { describe, expect, it } from 'vitest';

import {
  buildPdfLayout,
  captureAnchor,
  compensateScroll,
  findVisiblePages,
  type PdfAnchor,
  restoreScroll,
  rotateAnchor,
} from './pdf-layout';

const a4 = { width: 595, height: 842, rotate: 0 };
const landscape = { width: 842, height: 595, rotate: 0 };
const fit = { mode: 'fit', userRotation: 0, availableWidth: 595 } as const;
const manual = { mode: 'manual', userRotation: 0, availableWidth: 100 } as const;

describe('buildPdfLayout', () => {
  it('adds the default gap only between portrait pages', () => {
    const result = buildPdfLayout({ ...fit, pages: [a4, a4, a4] });
    expect(result.pages).toEqual([0, 850, 1700].map((top, index) => ({
      index, top, left: 0, width: 595, height: 842, scale: 1,
    })));
    expect(result.contentHeight).toBe(2542);
    expect(result.contentWidth).toBe(595);
    expect(buildPdfLayout({ ...fit, pages: [a4] }).contentHeight).toBe(842);
  });

  it('fits each orientation to the same narrow width even below 25%', () => {
    const result = buildPdfLayout({ ...fit, pages: [a4, landscape], availableWidth: 100 });
    expect(result.pages.map(page => page.scale)).toEqual([100 / 595, 100 / 842]);
    expect(result.contentWidth).toBeCloseTo(100);
    for (const page of result.pages) {
      expect(page.width).toBeCloseTo(100);
      expect(page.left).toBeCloseTo(0);
    }
  });

  it.each([[0, 0.25], [1.5, 1.5], [5, 4], [NaN, 1]])('uses one clamped manual scale for %s', (manualScale, scale) => {
    const result = buildPdfLayout({ ...manual, pages: [a4, landscape], manualScale });
    expect(result.contentWidth).toBe(842 * scale);
    expect(result.pages[0]).toMatchObject({ scale, height: 842 * scale, left: (842 - 595) * scale / 2 });
    expect(result.pages[1]).toMatchObject({ scale, width: 842 * scale, left: 0 });
  });

  it('centers even the widest page when the available width is larger', () => {
    const result = buildPdfLayout({ ...manual, pages: [a4, landscape], availableWidth: 1000 });
    expect(result.contentWidth).toBe(1000);
    expect(result.pages.map(page => page.left)).toEqual([202.5, 79]);
  });

  it.each([0, -1, NaN, Infinity])('falls back to the rotated first page width for %s', availableWidth => {
    const result = buildPdfLayout({ ...fit, pages: [a4, landscape], userRotation: 90, availableWidth });
    expect(result).toEqual(buildPdfLayout({ ...fit, pages: [a4, landscape], userRotation: 90, availableWidth: 842 }));
    expect(buildPdfLayout({ ...fit, pages: [], availableWidth })).toEqual({ pages: [], contentWidth: 0, contentHeight: 0 });
  });

  it('combines native and user rotations before fitting', () => {
    const { pages } = buildPdfLayout({ ...fit, pages: [a4, { ...a4, rotate: 90 }], userRotation: 90 });
    expect(pages[0].scale).toBe(595 / 842);
    expect(pages[0].height).toBeCloseTo(595 * 595 / 842);
    expect(pages[1]).toMatchObject({ scale: 1, width: 595, height: 842 });
  });

  it('preserves fractional heights and gaps through 200 pages', () => {
    const pages = Array.from({ length: 200 }, (_, i) => i % 2 ? landscape : a4);
    const gap = 7.3;
    const availableWidth = 377.25;
    const result = buildPdfLayout({ ...fit, pages, gap, availableWidth });
    const expected = pages.reduce((sum, page) => sum + page.height * availableWidth / page.width, 0) + 199 * gap;
    const last = result.pages[199];
    expect(Math.abs(last.top + last.height - expected)).toBeLessThan(1e-6);
    expect(result.contentHeight).toBe(last.top + last.height);
  });
});

const square = { width: 100, height: 100, rotate: 0 };
const { pages } = buildPdfLayout({ ...manual, pages: [square, square, square], gap: 10 });
const viewport = { pages, viewportHeight: 100, viewportWidth: 100, scrollLeft: 0, scrollTop: 0 };

describe('findVisiblePages', () => {
  it.each([
    { scrollTop: 0, viewportHeight: 100, visible: [0], anchorPage: 0 },
    { scrollTop: 30, viewportHeight: 100, visible: [0, 1], anchorPage: 0 },
    { scrollTop: 80, viewportHeight: 100, visible: [1, 0], anchorPage: 1 },
    { scrollTop: 100, viewportHeight: 10, visible: [], anchorPage: 0 },
    { scrollTop: 106, viewportHeight: 4, visible: [], anchorPage: 1 },
    { scrollTop: 110, viewportHeight: 100, visible: [1], anchorPage: 1 },
    { scrollTop: 95, viewportHeight: 150, visible: [1, 2, 0], anchorPage: 1 },
    { scrollTop: 220, viewportHeight: 100, visible: [2], anchorPage: 2 },
  ])('scans from $scrollTop for $viewportHeight px', ({ scrollTop, viewportHeight, visible, anchorPage }) => {
    expect(findVisiblePages({ ...viewport, scrollTop, viewportHeight })).toMatchObject({ visible, anchorPage });
  });

  it('assigns a shared edge to the page that starts there', () => {
    const { pages } = buildPdfLayout({ ...manual, pages: [square, square], gap: 0 });
    const view = { ...viewport, pages, scrollTop: 50 };
    expect(findVisiblePages(view).anchorPage).toBe(1);
    expect(captureAnchor(view)).toMatchObject({ pageIndex: 1, v: 0 });
  });

  it('filters pages that only touch a horizontal edge and sorts by clipped area', () => {
    const { pages } = buildPdfLayout({ ...manual, pages: [{ ...square, width: 20 }, square], gap: 0 });
    const view = { ...viewport, pages, viewportWidth: 40, viewportHeight: 130 };
    expect(findVisiblePages(view).visible).toEqual([1]);
    expect(findVisiblePages({ ...view, scrollLeft: 60 }).visible).toEqual([1]);
    expect(findVisiblePages({ ...view, scrollLeft: 5 }).visible).toEqual([1, 0]);
    expect(findVisiblePages({ ...view, scrollLeft: 100 }).visible).toEqual([]);
  });

  it('uses independent 300 px before and 150 px after defaults', () => {
    const tall = { ...square, height: 300 };
    const { pages } = buildPdfLayout({ ...manual, pages: [tall, tall, tall], gap: 10 });
    const view = { ...viewport, pages, viewportHeight: 50 };
    expect(findVisiblePages({ ...view, scrollTop: 370 }).prefetch).toEqual([0]);
    expect(findVisiblePages({ ...view, scrollTop: 510 }).prefetch).toEqual([2, 0]);
    expect(findVisiblePages({ ...view, scrollTop: 510, prefetchBefore: 0 }).prefetch).toEqual([2]);
    expect(findVisiblePages({ ...view, scrollTop: 510, prefetchAfter: 0 }).prefetch).toEqual([0]);
  });

  it('caps each side separately and merges both sides from nearest to farthest', () => {
    const { pages } = buildPdfLayout({ ...manual, pages: Array(7).fill(square), gap: 10 });
    const view = { ...viewport, pages, scrollTop: 350, viewportHeight: 70 };
    expect(findVisiblePages(view)).toEqual({ visible: [3], prefetch: [4, 2], anchorPage: 3 });
    expect(findVisiblePages({ ...view, maxPrefetchPerSide: 2 }).prefetch).toEqual([4, 2, 5, 1]);
    expect(findVisiblePages({ ...view, maxPrefetchPerSide: 0 }).prefetch).toEqual([]);
  });

  it('prefetches both neighbors when the viewport lies in a gap', () => {
    expect(findVisiblePages({ ...viewport, scrollTop: 106, viewportHeight: 2 }).prefetch).toEqual([1, 0]);
  });

  it.each([{ pages: [] }, { viewportHeight: 0 }, { viewportWidth: 0 }])('handles empty view %j', overrides => {
    const view = { ...viewport, ...overrides };
    expect(findVisiblePages(view)).toEqual({ visible: [], prefetch: [], anchorPage: null });
    expect(captureAnchor(view)).toBeNull();
  });
});

describe('PDF reading anchor', () => {
  it('round-trips a fractional viewport center on a narrower, centered page', () => {
    const { pages } = buildPdfLayout({ ...manual, pages: [landscape, a4, a4] });
    const view = { ...viewport, pages, scrollLeft: 540.2, scrollTop: 980.3, viewportWidth: 201, viewportHeight: 301 };
    const anchor = captureAnchor(view)!;
    expect(anchor).toMatchObject({ pageIndex: 1, viewportX: 100.5, viewportY: 150.5 });
    expect(anchor.u).toBeCloseTo((640.7 - 123.5) / 595);
    expect(anchor.v).toBeCloseTo((1130.8 - 603) / 842);
    const restored = restoreScroll({ pages, anchor });
    expect(Math.abs(restored.scrollTop - view.scrollTop)).toBeLessThan(0.5);
    expect(Math.abs(restored.scrollLeft - view.scrollLeft)).toBeLessThan(0.5);
  });

  it.each([[52, 0, 1], [55, 0, 1], [58, 1, 0]])('clamps to the nearer gap edge at %i', (scrollTop, pageIndex, v) => {
    const view = { ...viewport, scrollTop };
    expect(captureAnchor(view)).toMatchObject({ pageIndex, v });
    expect(findVisiblePages(view).anchorPage).toBe(pageIndex);
  });

  it('restores the same page coordinates after zoom and clamps at document edges', () => {
    const anchor = captureAnchor({ ...viewport, scrollTop: 110 })!;
    const zoomed = buildPdfLayout({ ...manual, pages: [square, square, square], manualScale: 2, gap: 10 });
    expect(restoreScroll({ pages: zoomed.pages, anchor })).toEqual({ scrollTop: 260, scrollLeft: 50 });
    const start = { ...anchor, pageIndex: 0, u: 0, v: 0 };
    const end = { ...anchor, pageIndex: 2, u: 1, v: 1 };
    expect(restoreScroll({ pages, anchor: start })).toEqual({ scrollTop: 0, scrollLeft: 0 });
    expect(restoreScroll({ pages, anchor: end })).toEqual({ scrollTop: 220, scrollLeft: 0 });
    expect(restoreScroll({ pages: [], anchor })).toEqual({ scrollTop: 0, scrollLeft: 0 });
    expect(restoreScroll({ pages, anchor: { ...anchor, u: NaN, v: Infinity } })).toEqual({ scrollTop: 0, scrollLeft: 0 });
  });

  const anchor: PdfAnchor = { pageIndex: 2, u: 0.25, v: 0.625, viewportX: 180, viewportY: 320 };
  it.each([
    [0, 0.25, 0.625], [90, 0.375, 0.25], [180, 0.75, 0.375], [270, 0.625, 0.75],
  ] as const)('rotates page coordinates clockwise by %i degrees', (angle, u, v) => {
    expect(rotateAnchor(anchor, angle)).toEqual({ ...anchor, u, v });
  });

  it('returns to the original anchor after four quarter turns', () => {
    let current = anchor;
    for (let i = 0; i < 4; i++) current = rotateAnchor(current, 90);
    expect(current).toEqual(anchor);
  });
});

describe('compensateScroll', () => {
  it.each([[125, 145], [70, 90], [100, 120]])('accounts only for earlier pages when page 0 becomes %i px', (height, expected) => {
    const { pages: pagesAfter } = buildPdfLayout({
      ...manual, gap: 10, pages: [{ ...square, height }, { ...square, height: 140 }, a4],
    });
    expect(compensateScroll({ pagesBefore: pages, pagesAfter, scrollTop: 120, anchorPage: 1 })).toBe(expected);
    expect(compensateScroll({ pagesBefore: pages, pagesAfter, scrollTop: 230, anchorPage: 2 })).toBe(230 + height - 100 + 40);
  });
});
