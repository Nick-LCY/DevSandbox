export type ImageFitMode = 'fit' | 'actual' | 'custom';
export type ImageRotation = 0 | 90 | 180 | 270;

export const IMAGE_MIN_SCALE = 0.1;
export const IMAGE_MAX_SCALE = 8;
const ZOOM_STEP = 1.25;

export interface ImageDimensions {
  naturalWidth: number;
  naturalHeight: number;
  containerWidth: number;
  containerHeight: number;
}

/** 归一化到最近的直角，非有限值按未旋转处理。 */
export function normalizeImageRotation(value: number): ImageRotation {
  if (!Number.isFinite(value)) return 0;
  const turns = Math.round((value % 360) / 90);
  return ([0, 90, 180, 270] as const)[(turns + 4) % 4];
}

export function nextImageRotation(rotation: ImageRotation): ImageRotation {
  return normalizeImageRotation(rotation + 90);
}

export function isQuarterTurnImage(rotation: ImageRotation): boolean {
  return rotation === 90 || rotation === 270;
}

export function getRotatedImageSize(width: number, height: number, rotation: ImageRotation) {
  return isQuarterTurnImage(rotation) ? { width: height, height: width } : { width, height };
}

export function calculateRotatedFitScale({
  naturalWidth, naturalHeight, rotation, containerWidth, containerHeight,
}: ImageDimensions & { rotation: ImageRotation }): number {
  const { width, height } = getRotatedImageSize(naturalWidth, naturalHeight, rotation);
  return calculateImageFitScale({ naturalWidth: width, naturalHeight: height, containerWidth, containerHeight });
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

function clampScale(scale: number, minimum: number): number {
  return Number.isFinite(scale) ? Math.min(IMAGE_MAX_SCALE, Math.max(minimum, scale)) : 1;
}

export function clampImageScale(scale: number): number {
  return clampScale(scale, IMAGE_MIN_SCALE);
}

export function stepImageScale(scale: number, direction: 'in' | 'out'): number {
  return clampImageScale(direction === 'in' ? scale * ZOOM_STEP : scale / ZOOM_STEP);
}

export function calculatePinchScale({
  startScale, startDistance, currentDistance, lowerBound,
}: {
  startScale: number;
  startDistance: number;
  currentDistance: number;
  lowerBound?: number;
}): number {
  const minimum = Math.min(IMAGE_MIN_SCALE, lowerBound ?? IMAGE_MIN_SCALE);
  if (startDistance <= 0 || !Number.isFinite(startDistance) || !Number.isFinite(currentDistance)) {
    return clampScale(startScale, minimum);
  }
  return clampScale(startScale * (currentDistance / startDistance), minimum);
}

/** scaledWidth 和 scaledHeight 为旋转并缩放后的屏幕尺寸，每轴最多移动溢出量的一半。 */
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

export function rotateImagePoint(point: ImagePoint, rotation: ImageRotation): ImagePoint {
  const { x, y } = point;
  switch (rotation) {
    case 0: return point;
    case 90: return { x: -y, y: x };
    case 180: return { x: -x, y: -y };
    case 270: return { x: y, y: -x };
  }
}

export function scaleImageOffsetForRotation(offset: ImagePoint, rotation: ImageRotation): ImagePoint {
  return rotateImagePoint(offset, rotation);
}

export function measurePinch(first: ImagePoint, second: ImagePoint) {
  return {
    distance: Math.hypot(first.x - second.x, first.y - second.y),
    center: { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 },
  };
}

type PinchMeasurement = ReturnType<typeof measurePinch>;
type PinchStart = { scale: number; offsetX: number; offsetY: number } & PinchMeasurement;

export function calculatePinchView(start: PinchStart, current: PinchMeasurement) {
  return calculateRotatedPinchView({ start, current, rotation: 0 });
}

/** 两次中心都相对容器中心计量。保持起始双指中心下的图像点跟随当前中心。 */
export function calculateRotatedPinchView({ start, current, rotation }: {
  start: PinchStart;
  current: PinchMeasurement;
  rotation: ImageRotation;
}) {
  const scale = calculatePinchScale({
    startScale: start.scale,
    startDistance: start.distance,
    currentDistance: current.distance,
    lowerBound: start.scale,
  });
  // 锚点暂留起始缩放倍数，将除以起始比例和乘以新比例合并，保持原有运算顺序。
  const scaledAnchor = rotateImagePoint({
    x: start.center.x - start.offsetX,
    y: start.center.y - start.offsetY,
  }, normalizeImageRotation(-rotation));
  const screenAnchor = rotateImagePoint(scaledAnchor, rotation);
  const ratio = scale / start.scale;
  return {
    scale,
    offsetX: current.center.x - screenAnchor.x * ratio,
    offsetY: current.center.y - screenAnchor.y * ratio,
  };
}
