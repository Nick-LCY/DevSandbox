export type ImageFitMode = 'fit' | 'actual' | 'custom';

export const IMAGE_MIN_SCALE = 0.1;
export const IMAGE_MAX_SCALE = 8;
const ZOOM_STEP = 1.25;

export interface ImageDimensions {
  naturalWidth: number;
  naturalHeight: number;
  containerWidth: number;
  containerHeight: number;
}

/** 适应窗口可以低于手动下限，保证长图和大图完整可见。 */
export function calculateImageFitScale({
  naturalWidth, naturalHeight, containerWidth, containerHeight,
}: ImageDimensions): number {
  if (![naturalWidth, naturalHeight, containerWidth, containerHeight].every(
    (value) => Number.isFinite(value) && value > 0,
  )) return 1;
  return Math.min(1, containerWidth / naturalWidth, containerHeight / naturalHeight);
}

export function clampImageScale(scale: number): number {
  return Number.isFinite(scale) ? Math.min(IMAGE_MAX_SCALE, Math.max(IMAGE_MIN_SCALE, scale)) : 1;
}

export function stepImageScale(scale: number, direction: 'in' | 'out'): number {
  return clampImageScale(direction === 'in' ? scale * ZOOM_STEP : scale / ZOOM_STEP);
}

export function calculatePinchScale({
  startScale, startDistance, currentDistance,
}: {
  startScale: number;
  startDistance: number;
  currentDistance: number;
}): number {
  if (startDistance <= 0 || !Number.isFinite(startDistance) || !Number.isFinite(currentDistance)) {
    return clampImageScale(startScale);
  }
  return clampImageScale(startScale * (currentDistance / startDistance));
}

/** 以容器中心为原点，每个轴最多移动该轴溢出量的一半。 */
export function clampImageOffset({
  offsetX, offsetY, scaledWidth, scaledHeight, containerWidth, containerHeight,
}: {
  offsetX: number;
  offsetY: number;
  scaledWidth: number;
  scaledHeight: number;
  containerWidth: number;
  containerHeight: number;
}) {
  function clampAxis(offset: number, overflow: number): number {
    if (overflow <= 0) return 0;
    return Math.min(overflow / 2, Math.max(-overflow / 2, offset));
  }
  return {
    offsetX: clampAxis(offsetX, scaledWidth - containerWidth),
    offsetY: clampAxis(offsetY, scaledHeight - containerHeight),
  };
}

export interface ImagePoint {
  x: number;
  y: number;
}

export function measurePinch(first: ImagePoint, second: ImagePoint) {
  return {
    distance: Math.hypot(first.x - second.x, first.y - second.y),
    center: { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 },
  };
}

/** 两次中心都相对容器中心计量。保持起始双指中心下的图像点跟随当前中心。 */
export function calculatePinchView(
  start: { scale: number; offsetX: number; offsetY: number } & ReturnType<typeof measurePinch>,
  current: ReturnType<typeof measurePinch>,
) {
  const scale = calculatePinchScale({
    startScale: start.scale,
    startDistance: start.distance,
    currentDistance: current.distance,
  });
  const ratio = scale / start.scale;
  return {
    scale,
    offsetX: current.center.x - (start.center.x - start.offsetX) * ratio,
    offsetY: current.center.y - (start.center.y - start.offsetY) * ratio,
  };
}
