import { api, type TransferOptions } from '../api/client';
import { createManagedBlobUrl } from './blob-url';
import {
  CANCELLED_MESSAGE,
  cancelDownload,
  downloadToDisk,
  listenDownloadEvents,
  pickDownloadPath,
} from './desktop-file';
import { parseContentDispositionFilename } from './file-transfer';

// 页面前缀隔离刷新前仍在收尾的 Rust 任务，模块计数器跨窗格和组件重挂载共享。
const desktopDownloadSessionPrefix = Math.random().toString(36).slice(2, 8);
let desktopDownloadSeq = 0;

export function nextDesktopDownloadId(): string {
  return `dl-${desktopDownloadSessionPrefix}-${++desktopDownloadSeq}`;
}

export function saveBlob(blob: Blob, filename: string): void {
  const anchor = document.createElement('a');
  const { url, release } = createManagedBlobUrl(blob);
  try {
    anchor.href = url;
    anchor.download = filename;
    anchor.rel = 'noopener';
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
  } finally {
    anchor.remove();
    // Firefox / Safari 在点击后的下一个任务里仍可能读取 URL。
    window.setTimeout(release, 1000);
  }
}

interface DownloadOptions extends TransferOptions {
  sandbox: string;
  path: string;
  fileName: string;
  desktop: boolean;
  /** 桌面壳选好路径并完成事件订阅后才开始显示行内进度。 */
  onStart?: () => void;
}

/** 返回实际文件名与落盘路径。取消（包括关闭原生保存框）返回 null。 */
export async function downloadSandboxFile({
  sandbox, path, fileName, desktop, signal, onStart, onProgress,
}: DownloadOptions): Promise<{ fileName: string; targetPath?: string } | null> {
  if (signal?.aborted) return null;
  try {
    if (!desktop) {
      onStart?.();
      const { blob, contentDisposition } = await api.downloadFile(sandbox, path, { signal, onProgress });
      if (signal?.aborted) return null;
      const filename = parseContentDispositionFilename(contentDisposition) ?? fileName;
      saveBlob(blob, filename);
      return { fileName: filename };
    }

    const targetPath = await pickDownloadPath(fileName);
    if (targetPath === null || signal?.aborted) return null;
    const downloadId = nextDesktopDownloadId();
    let unsubscribe: (() => void) | undefined;
    try {
      unsubscribe = await listenDownloadEvents(sandbox, downloadId, ({ phase, loaded, total }) => {
        if (!signal?.aborted && (phase === 'progress' || phase === 'done')) {
          onProgress?.({ loaded, total });
        }
      });
    } catch (error) {
      console.warn('[file-browser] 订阅桌面下载进度失败，进度显示降级（下载仍会执行）。', error);
    }

    const cancel = () => {
      unsubscribe?.();
      unsubscribe = undefined;
      void cancelDownload(downloadId).catch(() => {});
    };
    try {
      // 订阅需要一次 IPC 往返，期间可能已经关闭窗格。
      if (signal?.aborted) return null;
      onStart?.();
      if (signal?.aborted) return null;
      signal?.addEventListener('abort', cancel, { once: true });
      const result = await downloadToDisk({ sandbox, path, targetPath, downloadId });
      return signal?.aborted ? null : { fileName, targetPath: result.target_path || targetPath };
    } finally {
      signal?.removeEventListener('abort', cancel);
      unsubscribe?.();
    }
  } catch (error) {
    if (signal?.aborted || (error instanceof DOMException && error.name === 'AbortError')) return null;
    if (desktop && (error instanceof Error ? error.message : error) === CANCELLED_MESSAGE) return null;
    throw error;
  }
}
