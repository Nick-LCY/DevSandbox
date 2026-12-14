export const PDF_MAX_CANVAS_PIXELS = 8_388_608;
export const PDF_MAX_DEVICE_PIXEL_RATIO = 2;

/** 无效输入不触发翻页，调用方保留当前页。 */
export function normalizePdfPageNumber(value: string | number, totalPages: number): number | null {
  if (typeof value === 'string' && !/^\d+$/.test(value.trim())) return null;
  const page = Number(value);
  return Number.isSafeInteger(page) && page >= 1 && page <= totalPages ? page : null;
}

/** 适应宽度允许小于手动缩放下限，例如在手机上查看大幅图纸。 */
export function calculatePdfFitScale(pageWidth: number, availableWidth: number): number {
  const scale = availableWidth / pageWidth;
  return pageWidth > 0 && Number.isFinite(scale) && scale > 0 ? scale : 1;
}

export function clampPdfScale(scale: number): number {
  return Number.isFinite(scale) ? Math.min(4, Math.max(0.25, scale)) : 1;
}

/** width / height 是缩放后 viewport 的 CSS 尺寸。只降低画布分辨率，保留布局尺寸。 */
export function calculatePdfCanvasSize({
  width,
  height,
  devicePixelRatio = 1,
  maxCanvasPixels = PDF_MAX_CANVAS_PIXELS,
}: {
  width: number;
  height: number;
  devicePixelRatio?: number;
  maxCanvasPixels?: number;
}) {
  if (![width, height].every(value => Number.isFinite(value) && value > 0)) {
    throw new RangeError('Invalid PDF viewport');
  }
  const budget = Number.isFinite(maxCanvasPixels)
    ? Math.min(PDF_MAX_CANVAS_PIXELS, Math.max(1, Math.floor(maxCanvasPixels)))
    : PDF_MAX_CANVAS_PIXELS;
  const dpr = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
  // 极窄页面的短边至少占一个像素，长边也必须单独受预算约束。
  const outputScale = Math.min(
    dpr,
    PDF_MAX_DEVICE_PIXEL_RATIO,
    Math.sqrt(budget / (width * height)),
    budget / Math.max(width, height),
  );
  return {
    width: Math.max(1, Math.floor(width * outputScale)),
    height: Math.max(1, Math.floor(height * outputScale)),
    outputScale,
  };
}
