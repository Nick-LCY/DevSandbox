import { useEffect, useRef, useState } from 'react';

import { MediaTooLargeError } from '../../api/client';
import { resolveObsidianImageSource } from '../../lib/obsidian-image';
import type { ObsidianImageLoader } from '../../lib/obsidian-image-loader';

export interface ObsidianEmbeddedImageProps {
  src: string;
  alt?: string;
  notePath: string;
  vaultRoot: string;
  sandbox: string;
  loader: ObsidianImageLoader;
  onDownload?: (containerPath: string) => void;
}

const imageClass = 'my-3 max-w-full rounded-lg';

function Placeholder({ alt, message, download }: {
  alt: string;
  message: string;
  download?: () => void;
}) {
  return (
    <span className="text-[13px] text-muted-foreground">
      {alt && <span className="mr-2">{alt}</span>}
      <span>{message}</span>
      {download && (
        <button type="button" className="ml-2 text-primary underline" onClick={download}>
          下载图片
        </button>
      )}
    </span>
  );
}

function ExternalImage({ url, alt }: { url: string; alt: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <Placeholder alt={alt} message="图片加载失败" />;
  return <img src={url} alt={alt} className={imageClass} onError={() => setFailed(true)} />;
}

type ImageState =
  | { kind: 'waiting'; height?: number }
  | { kind: 'ready'; url: string }
  | { kind: 'error' | 'too-large' };

function LocalImage({ path, alt, loader, onDownload }: {
  path: string;
  alt: string;
  loader: ObsidianImageLoader;
  onDownload?: (path: string) => void;
}) {
  const host = useRef<HTMLSpanElement>(null);
  const subscriptionRef = useRef<ReturnType<ObsidianImageLoader['acquire']> | null>(null);
  const [state, setState] = useState<ImageState>({ kind: 'waiting' });

  useEffect(() => {
    const element = host.current!;
    let disposed = false;

    function setVisible(visible: boolean) {
      if (disposed) return;
      if (!visible) {
        if (subscriptionRef.current) {
          // 离开缓冲区后保留排版高度，避免撤销 URL 使后续段落突然上移。
          setState({ kind: 'waiting', height: element.getBoundingClientRect().height });
          subscriptionRef.current.release();
          subscriptionRef.current = null;
        }
        return;
      }
      if (subscriptionRef.current) return;
      const subscription = loader.acquire(path);
      subscriptionRef.current = subscription;
      void subscription.promise.then(
        (url) => {
          if (subscriptionRef.current === subscription) setState({ kind: 'ready', url });
        },
        (error: unknown) => {
          if (subscriptionRef.current !== subscription) return;
          setState({ kind: error instanceof MediaTooLargeError ? 'too-large' : 'error' });
        },
      );
    }

    let observer: IntersectionObserver | undefined;
    if (typeof IntersectionObserver !== 'function') {
      setVisible(true);
    } else {
      observer = new IntersectionObserver((entries) => {
        for (const entry of entries) setVisible(entry.isIntersecting);
      }, { rootMargin: '300px 0px' });
      observer.observe(element);
    }
    return () => {
      disposed = true;
      observer?.disconnect();
      subscriptionRef.current?.release();
      subscriptionRef.current = null;
    };
  }, [loader, path]);

  return (
    <span
      ref={host}
      className="block min-h-6"
      style={{ height: state.kind === 'waiting' ? state.height : undefined }}
    >
      {state.kind === 'ready' && (
        <img
          src={state.url}
          alt={alt}
          className={imageClass}
          onError={() => {
            subscriptionRef.current?.release();
            subscriptionRef.current = null;
            setState({ kind: 'error' });
          }}
        />
      )}
      {state.kind === 'waiting' && <span className="text-muted-foreground">{alt}</span>}
      {state.kind === 'error' && <Placeholder alt={alt} message="图片加载失败" />}
      {state.kind === 'too-large' && (
        <Placeholder
          alt={alt}
          message="图片超过 20 MiB，无法内嵌预览"
          download={onDownload && (() => onDownload(path))}
        />
      )}
    </span>
  );
}

export function ObsidianEmbeddedImage({
  src, alt = '', notePath, vaultRoot, sandbox, loader, onDownload,
}: ObsidianEmbeddedImageProps) {
  const source = resolveObsidianImageSource({ src, notePath, vaultRoot });
  if (source.kind === 'external') {
    return <ExternalImage key={source.url} url={source.url} alt={alt} />;
  }
  if (source.kind === 'rejected') {
    return <Placeholder alt={alt} message="图片地址无效或格式不支持" />;
  }
  return (
    <LocalImage
      key={JSON.stringify([sandbox, vaultRoot, notePath, source.path])}
      path={source.path}
      alt={alt}
      loader={loader}
      onDownload={onDownload}
    />
  );
}
