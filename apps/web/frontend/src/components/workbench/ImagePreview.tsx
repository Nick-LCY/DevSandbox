import { useEffect, useRef, useState, type PointerEvent } from 'react';

import { createManagedBlobUrl } from '../../lib/blob-url';
import { cn } from '../../lib/cn';
import {
  IMAGE_MAX_SCALE,
  IMAGE_MIN_SCALE,
  calculateRotatedFitScale,
  calculateRotatedPinchView,
  clampImageOffset,
  getRotatedImageSize,
  measurePinch,
  nextImageRotation,
  scaleImageOffsetForRotation,
  stepImageScale,
  type ImageDimensions,
  type ImageFitMode,
  type ImagePoint,
  type ImageRotation,
} from '../../lib/image-preview';
import { PreviewLoading } from './PreviewLoading';
import { PreviewZoomToolbar } from './PreviewZoomToolbar';

export interface ImagePreviewProps {
  blob: Blob;
  mime: string;
  fileName: string;
  mobile: boolean;
  onError?: (message: string) => void;
}

type ImageSource = ReturnType<typeof createManagedBlobUrl> & { blob: Blob; fileName: string };

export function ImagePreview({ blob, fileName, ...props }: ImagePreviewProps) {
  const [source, setSource] = useState<ImageSource | null>(null);
  useEffect(() => {
    const managed = createManagedBlobUrl(blob);
    setSource({ ...managed, blob, fileName });
    return managed.release;
  }, [blob, fileName]);

  // 换图时立即移除旧节点。每个 URL 拥有独立的解码、视图和手势状态。
  if (source?.blob !== blob || source.fileName !== fileName) return <ImageLoading name={fileName} />;
  return <ImageViewer key={source.url} source={source} {...props} />;
}

function ImageLoading({ name }: { name: string }) {
  return (
    <PreviewLoading
      name={name}
      large={false}
      loaded={0}
      total={null}
      loadingTestId="page-file-preview-image-loading"
    />
  );
}

interface View extends ImageDimensions {
  mode: ImageFitMode;
  rotation: ImageRotation;
  scale: number;
  offsetX: number;
  offsetY: number;
}

function scaledImageSize(view: View, scale = view.scale) {
  const { width, height } = getRotatedImageSize(view.naturalWidth, view.naturalHeight, view.rotation);
  return { scaledWidth: width * scale, scaledHeight: height * scale };
}

function constrain(view: View): View {
  const scale = view.mode === 'fit' ? calculateRotatedFitScale(view) : view.scale;
  const offset = clampImageOffset({ ...view, ...scaledImageSize(view, scale) });
  return { ...view, scale, ...offset };
}

function resetView(view: View, mode: 'actual' | 'fit'): View {
  return constrain({ ...view, mode, scale: 1, offsetX: 0, offsetY: 0 });
}

const TAP_MAX_MOVEMENT = 10;
const TAP_MAX_MS = 300;
const DOUBLE_TAP_RADIUS = 24;

type Pointer = PointerEvent<HTMLDivElement>;
type Tap = ImagePoint & { time: number };
interface Gesture {
  points: Map<number, ImagePoint>;
  pinch?: View & ReturnType<typeof measurePinch>;
  tap?: Tap;
  previousTap?: Tap;
}

function releasePointers(element: HTMLDivElement, gesture: Gesture) {
  for (const id of gesture.points.keys()) {
    if (element.hasPointerCapture?.(id)) element.releasePointerCapture(id);
  }
  gesture.points.clear();
  gesture.pinch = gesture.tap = gesture.previousTap = undefined;
}

function point(event: Pointer, view: View): ImagePoint {
  const rect = event.currentTarget.getBoundingClientRect();
  return {
    x: event.clientX - rect.left - view.containerWidth / 2,
    y: event.clientY - rect.top - view.containerHeight / 2,
  };
}

const DECODE_ERROR = '图片解码失败，文件可能已损坏或浏览器不支持该格式。';

function ImageViewer({ source, mime, mobile, onError }: Omit<ImagePreviewProps, 'blob' | 'fileName'> & {
  source: ImageSource;
}) {
  const container = useRef<HTMLDivElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const gesture = useRef<Gesture>({ points: new Map() });
  const [failed, setFailed] = useState(false);
  const [view, setView] = useState<View>({
    naturalWidth: 0, naturalHeight: 0, containerWidth: 0, containerHeight: 0,
    mode: 'fit', rotation: 0, scale: 1, offsetX: 0, offsetY: 0,
  });
  const ready = view.naturalWidth > 0;
  const { scaledWidth, scaledHeight } = scaledImageSize(view);
  const canPan = scaledWidth > view.containerWidth || scaledHeight > view.containerHeight;

  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const resize = (containerWidth: number, containerHeight: number) => {
      setView((prev) => constrain({ ...prev, containerWidth, containerHeight }));
    };
    const rect = element.getBoundingClientRect();
    resize(rect.width || element.clientWidth, rect.height || element.clientHeight);
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      resize(entry.contentRect.width, entry.contentRect.height);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [failed]);

  useEffect(() => {
    const element = container.current;
    const current = gesture.current;
    if (element) return () => releasePointers(element, current);
  }, [mobile, failed]);

  function fail(element: HTMLImageElement) {
    if (image.current !== element) return;
    source.release();
    setFailed(true);
    onError?.(DECODE_ERROR);
  }

  async function load(element: HTMLImageElement) {
    try {
      if (element.decode) await element.decode();
    } catch {
      fail(element);
      return;
    }
    if (image.current !== element) return;
    const { naturalWidth, naturalHeight } = element;
    if (!naturalWidth || !naturalHeight) {
      fail(element);
      return;
    }
    setView((prev) => resetView({ ...prev, naturalWidth, naturalHeight }, 'fit'));
  }

  function pointerDown(event: Pointer) {
    const state = gesture.current;
    if (!ready || event.button !== 0 || state.points.size >= 2) return;
    if (!mobile && (event.pointerType !== 'mouse' || !canPan || state.points.size)) return;
    const position = point(event, view);
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch {
      releasePointers(event.currentTarget, state);
      return;
    }
    state.points.set(event.pointerId, position);
    if (state.points.size === 2) {
      const [first, second] = state.points.values();
      state.pinch = { ...view, ...measurePinch(first, second) };
      state.tap = state.previousTap = undefined;
    } else if (mobile) {
      state.tap = { ...position, time: event.timeStamp };
    }
  }

  function pointerMove(event: Pointer) {
    const state = gesture.current;
    const last = state.points.get(event.pointerId);
    if (!last) return;
    const position = point(event, view);
    state.points.set(event.pointerId, position);
    if (state.pinch) {
      const [first, second] = state.points.values();
      const next = calculateRotatedPinchView({
        start: state.pinch, current: measurePinch(first, second), rotation: view.rotation,
      });
      setView((prev) => constrain({ ...prev, ...next, mode: 'custom' }));
      return;
    }
    if (state.tap && Math.hypot(position.x - state.tap.x, position.y - state.tap.y) > TAP_MAX_MOVEMENT) {
      state.tap = state.previousTap = undefined;
    }
    if (canPan) {
      setView((prev) => constrain({
        ...prev,
        offsetX: prev.offsetX + position.x - last.x,
        offsetY: prev.offsetY + position.y - last.y,
      }));
    }
  }

  function pointerUp(event: Pointer) {
    const state = gesture.current;
    if (!state.points.delete(event.pointerId)) return;
    state.pinch = undefined;
    const { tap, previousTap } = state;
    state.tap = state.previousTap = undefined;
    if (!tap || event.timeStamp - tap.time > TAP_MAX_MS) return;
    const end = point(event, view);
    if (Math.hypot(end.x - tap.x, end.y - tap.y) > TAP_MAX_MOVEMENT) return;
    if (
      previousTap && event.timeStamp - previousTap.time <= TAP_MAX_MS &&
      Math.hypot(end.x - previousTap.x, end.y - previousTap.y) <= DOUBLE_TAP_RADIUS
    ) {
      setView((prev) => resetView(prev, prev.mode === 'fit' ? 'actual' : 'fit'));
    } else {
      state.previousTap = { ...end, time: event.timeStamp };
    }
  }

  function cancel(event: Pointer) {
    // 正常抬手后的 lostpointercapture 不应取消另一根手指或刚完成的轻触。
    if (gesture.current.points.has(event.pointerId)) releasePointers(event.currentTarget, gesture.current);
  }

  function zoom(direction: 'in' | 'out') {
    setView((prev) => constrain({ ...prev, mode: 'custom', scale: stepImageScale(prev.scale, direction) }));
  }

  function rotate() {
    if (container.current) releasePointers(container.current, gesture.current);
    setView((prev) => {
      const rotation = nextImageRotation(prev.rotation);
      if (prev.mode === 'fit') return resetView({ ...prev, rotation }, 'fit');
      // 偏移已经在屏幕坐标系中，每次只旋转本次增加的 90°。
      const { x, y } = scaleImageOffsetForRotation({ x: prev.offsetX, y: prev.offsetY }, 90);
      return constrain({ ...prev, rotation, offsetX: x, offsetY: y });
    });
  }

  if (failed) {
    return <div role="alert" className="px-3 py-4 text-[12.5px] text-destructive">{DECODE_ERROR}</div>;
  }

  return (
    <section
      aria-label={`图片预览 ${source.fileName}`}
      data-testid="page-file-preview-image"
      className="flex min-h-0 min-w-0 flex-1 flex-col gap-2"
    >
      <PreviewZoomToolbar
        kind="image"
        testIdPrefix="page-file-preview-image"
        scaleText={ready ? (view.scale < 0.01 ? '<1%' : `${Math.round(view.scale * 100)}%`) : '—'}
        fitActive={view.mode === 'fit'}
        actualActive={view.mode === 'actual'}
        disabled={!ready}
        canZoomIn={view.scale < IMAGE_MAX_SCALE}
        canZoomOut={view.scale > IMAGE_MIN_SCALE}
        onZoomIn={() => zoom('in')}
        onZoomOut={() => zoom('out')}
        onFit={() => setView((prev) => resetView(prev, 'fit'))}
        onActualSize={() => setView((prev) => resetView(prev, 'actual'))}
        onRotate={rotate}
      />
      <div
        ref={container}
        role="group"
        aria-label="图片查看区域"
        data-testid="page-file-preview-image-viewport"
        className={cn(
          'relative flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-lg bg-muted/40 select-none',
          mobile && 'touch-none',
          canPan && 'cursor-grab active:cursor-grabbing',
        )}
        onPointerDown={pointerDown}
        onPointerMove={pointerMove}
        onPointerUp={pointerUp}
        onPointerCancel={cancel}
        onLostPointerCapture={cancel}
      >
        {!ready && <ImageLoading name={source.fileName} />}
        <img
          ref={image}
          src={source.url}
          alt={source.fileName}
          data-mime={mime}
          draggable={false}
          onLoad={(event) => void load(event.currentTarget)}
          onError={(event) => fail(event.currentTarget)}
          className={cn('pointer-events-none absolute max-w-none', !ready && 'invisible')}
          style={{
            transformOrigin: 'center',
            transform: `translate(${view.offsetX}px, ${view.offsetY}px) scale(${view.scale}) rotate(${view.rotation}deg)`,
          }}
        />
      </div>
    </section>
  );
}
