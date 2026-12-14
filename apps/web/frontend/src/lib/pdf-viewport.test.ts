import { describe, expect, it } from 'vitest';

import {
  allocateCanvasBudget,
  calculatePdfCanvasSize,
  calculatePdfFitScale,
  clampPdfScale,
  getRotatedSize,
  isQuarterTurn,
  nextRotation,
  normalizePdfRotation,
  PDF_MAX_CANVAS_PIXELS,
  resolvePdfRotation,
} from './pdf-viewport';

describe('PDF rotation', () => {
  it.each([
    [0, 0], [90, 90], [180, 180], [270, 270], [360, 0], [-90, 270], [450, 90],
    [NaN, 0], [Infinity, 0], [89, 90], [-179, 180],
  ])('normalizes %s degrees to %s', (value, expected) => {
    expect(normalizePdfRotation(value)).toBe(expected);
  });

  it('returns to zero after four clockwise turns', () => {
    const first = nextRotation(0);
    const second = nextRotation(first);
    const third = nextRotation(second);
    expect([first, second, third, nextRotation(third)]).toEqual([90, 180, 270, 0]);
  });

  it.each([
    [0, false, 600, 800], [90, true, 800, 600], [180, false, 600, 800], [270, true, 800, 600],
  ] as const)('computes the size at %i degrees', (rotation, swapped, width, height) => {
    expect(isQuarterTurn(rotation)).toBe(swapped);
    expect(getRotatedSize(600, 800, rotation)).toEqual({ width, height });
  });

  it('combines native and user rotation modulo 360', () => {
    expect(resolvePdfRotation(90, 90)).toBe(180);
    expect(resolvePdfRotation(270, 270)).toBe(180);
    expect(resolvePdfRotation(90, 0)).toBe(90);
  });
});

describe('PDF document canvas budget', () => {
  const candidates = [
    { id: 'next', pixels: 60, visible: false },
    { id: 'a', pixels: 100, visible: true },
    { id: 'b', pixels: 50, visible: true },
    { id: 'previous', pixels: 20, visible: false },
  ];

  it('meets all requests when the document has enough pixels', () => {
    const result = allocateCanvasBudget({ candidates, budget: 250, perCanvasMax: 120 });
    expect(result).toEqual(new Map([['a', 100], ['b', 50], ['next', 60], ['previous', 20]]));
  });

  it('scales visible pages proportionally and skips prefetch when necessary', () => {
    const result = allocateCanvasBudget({ candidates, budget: 90, perCanvasMax: 120 });
    expect(result).toEqual(new Map([['a', 60], ['b', 30], ['next', 0], ['previous', 0]]));
  });

  it('shares only the remaining budget proportionally between prefetched pages', () => {
    const result = allocateCanvasBudget({ candidates, budget: 190, perCanvasMax: 120 });
    expect(result).toEqual(new Map([['a', 100], ['b', 50], ['next', 30], ['previous', 10]]));
  });

  it('caps demand per page before distributing the remaining pixels', () => {
    const result = allocateCanvasBudget({ candidates, budget: 150, perCanvasMax: 40 });
    expect(result).toEqual(new Map([['a', 40], ['b', 40], ['next', 40], ['previous', 20]]));
  });

  it('returns an empty map for an empty document', () => {
    expect(allocateCanvasBudget({ candidates: [], budget: 100, perCanvasMax: 40 })).toEqual(new Map());
  });

  it.each([0, -1, NaN])('allocates zero pixels for budget %s', budget => {
    const result = allocateCanvasBudget({ candidates, budget, perCanvasMax: 120 });
    expect([...result.values()]).toEqual([0, 0, 0, 0]);
  });

  it('counts a repeated page once using its largest request and visible priority', () => {
    const result = allocateCanvasBudget({
      candidates: [...candidates, { id: 'next', pixels: 40, visible: true }, candidates[1]],
      budget: 210,
      perCanvasMax: 120,
    });
    expect(result).toEqual(new Map([['a', 100], ['b', 50], ['next', 60], ['previous', 0]]));
  });

  it('keeps fractional shares within the integer budget without wasting pixels', () => {
    const result = allocateCanvasBudget({ candidates, budget: 10.5, perCanvasMax: 120 });
    expect([...result.values()].every(Number.isInteger)).toBe(true);
    expect([...result.values()].reduce((sum, pixels) => sum + pixels, 0)).toBe(10);
  });
});

describe('PDF viewport', () => {
  it('fits the available width independently of manual zoom limits', () => {
    expect(calculatePdfFitScale(600, 900)).toBe(1.5);
    expect(calculatePdfFitScale(3000, 300)).toBe(0.1);
    expect(calculatePdfFitScale(0, 600)).toBe(1);
    expect(calculatePdfFitScale(600, 0)).toBe(1);
  });

  it('limits manual zoom to 25% through 400%', () => {
    expect([0, 0.25, 1.5, 4, 5, NaN].map(clampPdfScale)).toEqual([0.25, 0.25, 1.5, 4, 4, 1]);
  });

  it.each([[1, 1], [1.5, 1.5], [2, 2], [3, 2], [NaN, 1]])('limits DPR %s to %s', (devicePixelRatio, outputScale) => {
    expect(calculatePdfCanvasSize({ width: 600, height: 800, devicePixelRatio })).toEqual({
      width: 600 * outputScale, height: 800 * outputScale, outputScale,
    });
  });

  it('reduces resolution proportionally even below DPR 1', () => {
    expect(calculatePdfCanvasSize({ width: 8192, height: 4096, devicePixelRatio: 3 })).toEqual({
      width: 4096, height: 2048, outputScale: 0.5,
    });
  });

  it('enforces both the hard limit and a smaller caller budget', () => {
    for (const maxCanvasPixels of [127, 2 ** 28]) {
      for (const [width, height] of [[10000, 7071], [0.1, 2 ** 30], [2 ** 30, 1]]) {
        const size = calculatePdfCanvasSize({ width, height, maxCanvasPixels });
        expect(size.width * size.height).toBeGreaterThan(0);
        expect(size.width * size.height).toBeLessThanOrEqual(Math.min(PDF_MAX_CANVAS_PIXELS, maxCanvasPixels));
      }
    }
    expect(() => calculatePdfCanvasSize({ width: Infinity, height: 1 })).toThrow(RangeError);
  });
});
