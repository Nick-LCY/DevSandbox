export const PDF_MAX_CANVAS_PIXELS = 8_388_608;
export const PDF_MAX_DEVICE_PIXEL_RATIO = 2;
export const PDF_DOCUMENT_CANVAS_PIXELS_MOBILE = 8_388_608;
export const PDF_DOCUMENT_CANVAS_PIXELS_DESKTOP = 16_777_216;

export type PdfRotation = 0 | 90 | 180 | 270;

/** 取最接近的直角，非有限值视为未旋转。 */
export function normalizePdfRotation(value: number): PdfRotation {
  if (!Number.isFinite(value)) return 0;
  const turns = Math.round((value % 360) / 90);
  return ([0, 90, 180, 270] as const)[(turns + 4) % 4];
}

export function nextRotation(rotation: PdfRotation): PdfRotation {
  return normalizePdfRotation(rotation + 90);
}

export function isQuarterTurn(rotation: PdfRotation): boolean {
  return rotation === 90 || rotation === 270;
}

export function getRotatedSize(width: number, height: number, rotation: PdfRotation): { width: number; height: number } {
  return isQuarterTurn(rotation) ? { width: height, height: width } : { width, height };
}

export function resolvePdfRotation(pageRotate: number, userRotation: PdfRotation): PdfRotation {
  return normalizePdfRotation(pageRotate + userRotation);
}

function wholePixels(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
}

/** 同一页合并为最大需求，可见优先。额度为 0 的页由调度器跳过。 */
export function allocateCanvasBudget({ candidates, budget, perCanvasMax }: {
  candidates: { id: string; pixels: number; visible: boolean }[];
  budget: number;
  perCanvasMax: number;
}): Map<string, number> {
  const limit = wholePixels(perCanvasMax);
  const pages = new Map<string, { pixels: number; visible: boolean }>();
  for (const { id, pixels, visible } of candidates) {
    const previous = pages.get(id);
    pages.set(id, {
      pixels: Math.max(previous?.pixels ?? 0, Math.min(wholePixels(pixels), limit)),
      visible: visible || previous?.visible === true,
    });
  }

  const allocations = new Map<string, number>();
  let remaining = wholePixels(budget);
  for (const visible of [true, false]) {
    const group = [...pages].filter(([, page]) => page.visible === visible);
    const demand = group.reduce((sum, [, page]) => sum + page.pixels, 0);
    const available = Math.min(remaining, demand);
    // 对累计份额取整，避免逐页向下取整丢失余量。
    let cumulative = 0;
    let allocated = 0;
    for (const [id, { pixels }] of group) {
      cumulative += pixels;
      const target = demand <= available ? cumulative : Math.floor(available * cumulative / demand);
      allocations.set(id, target - allocated);
      allocated = target;
    }
    remaining -= allocated;
  }
  return allocations;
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
