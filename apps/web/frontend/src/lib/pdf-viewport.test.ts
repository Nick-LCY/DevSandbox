import { describe, expect, it } from 'vitest';

import {
  calculatePdfCanvasSize,
  calculatePdfFitScale,
  clampPdfScale,
  normalizePdfPageNumber,
  PDF_MAX_CANVAS_PIXELS,
} from './pdf-viewport';

describe('PDF viewport', () => {
  it('accepts the first and last page, including numeric text', () => {
    expect(normalizePdfPageNumber(1, 7)).toBe(1);
    expect(normalizePdfPageNumber(' 07 ', 7)).toBe(7);
  });

  it.each([0, -1, 8, 1.5, NaN, Infinity, '', ' ', 'abc', '2e0', '1.0'])('ignores invalid page %s', value => {
    expect(normalizePdfPageNumber(value, 7)).toBeNull();
  });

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
