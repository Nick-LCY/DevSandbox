import { api, MediaTooLargeError } from '../api/client';
import { createManagedBlobUrl } from './blob-url';
import { decidePreview, IMAGE_PREVIEW_MAX_BYTES } from './file-preview';
import { normalizeContainerPath } from './file-transfer';
import { MediaFormatError, resolveImageMime } from './media-preview';
import { isPathWithinVaultRoot } from './obsidian-vault';

interface LoaderOptions {
  sandbox: string;
  vaultRoot: string;
  notePath: string;
  getFileSize?: (path: string) => number | undefined;
  fetchImage?: typeof api.readMediaFile;
  maxConcurrent?: number;
  maxBytes?: number;
}

export interface ObsidianImageLoader {
  acquire(containerPath: string): { promise: Promise<string>; release: () => void };
  release(containerPath: string): void;
  dispose(): void;
}

interface Entry {
  path: string;
  key: string;
  subscribers: Set<symbol>;
  controller: AbortController;
  promise: Promise<string>;
  resolve: (url: string) => void;
  reject: (error: unknown) => void;
  blobUrl?: ReturnType<typeof createManagedBlobUrl>;
}

function createEntry(path: string, key: string): Entry {
  // 排队时先向所有订阅者返回同一个 Promise，真正开始读取后才会有结果。
  let resolve!: Entry['resolve'];
  let reject!: Entry['reject'];
  const promise = new Promise<string>((accept, fail) => {
    resolve = accept;
    reject = fail;
  });
  return { path, key, subscribers: new Set(), controller: new AbortController(), promise, resolve, reject };
}

function abortError() {
  return new DOMException('图片读取已取消', 'AbortError');
}

/** 每篇笔记独占队列和缓存，订阅仅在可见期间持有。 */
export function createObsidianImageLoader({
  sandbox, vaultRoot, notePath, getFileSize, fetchImage = api.readMediaFile,
  maxConcurrent = 3, maxBytes = IMAGE_PREVIEW_MAX_BYTES,
}: LoaderOptions): ObsidianImageLoader {
  const root = normalizeContainerPath(vaultRoot);
  const limit = Math.min(3, Math.max(1, Math.floor(maxConcurrent) || 1));
  const byteLimit = Math.min(maxBytes, IMAGE_PREVIEW_MAX_BYTES);
  const entries = new Map<string, Entry>();
  const queue = new Set<Entry>();
  let active = 0;
  let disposed = false;

  function keyFor(path: string) {
    return JSON.stringify([sandbox, root, notePath, path]);
  }

  function exceedsLimit(path: string) {
    const size = getFileSize?.(path);
    if (size === undefined || !Number.isSafeInteger(size) || size < 0) return false;
    return decidePreview({ fileName: path, size }).tooLarge || size > byteLimit;
  }

  async function run(entry: Entry) {
    active++;
    try {
      const result = await fetchImage(sandbox, entry.path, {
        kind: 'image',
        signal: entry.controller.signal,
        maxBytes: byteLimit,
      });
      // 请求可能忽略 abort，且同一路径可能已重新订阅。迟到结果不能分配 URL。
      if (entries.get(entry.key) !== entry) return;
      if (result.kind !== 'image') throw new MediaFormatError();
      entry.blobUrl = createManagedBlobUrl(result.blob);
      entry.resolve(entry.blobUrl.url);
    } catch (error) {
      if (entries.get(entry.key) === entry) entries.delete(entry.key);
      entry.reject(error);
    } finally {
      active--;
      pump();
    }
  }

  function pump() {
    for (const entry of queue) {
      if (disposed || active >= limit) break;
      queue.delete(entry);
      // 排队期间可能刚好列举了图片所在目录。
      if (exceedsLimit(entry.path)) {
        entries.delete(entry.key);
        entry.reject(new MediaTooLargeError(byteLimit));
        continue;
      }
      void run(entry);
    }
  }

  function remove(entry: Entry) {
    entries.delete(entry.key);
    queue.delete(entry);
    if (entry.blobUrl) {
      entry.blobUrl.release();
    } else {
      entry.controller.abort();
      entry.reject(abortError());
    }
  }

  function unsubscribe(entry: Entry, id: symbol) {
    if (entries.get(entry.key) !== entry || !entry.subscribers.delete(id)) return;
    if (!entry.subscribers.size) remove(entry);
  }

  return {
    acquire(containerPath) {
      const path = normalizeContainerPath(containerPath);
      if (
        disposed || !root || !path || !isPathWithinVaultRoot(root, path) ||
        path.includes('\\') || !resolveImageMime(path)
      ) {
        const error = disposed ? abortError() : new MediaFormatError();
        return { promise: Promise.reject(error), release() {} };
      }
      if (exceedsLimit(path)) {
        return { promise: Promise.reject(new MediaTooLargeError(byteLimit)), release() {} };
      }
      const key = keyFor(path);
      let entry = entries.get(key);
      if (!entry) {
        entry = createEntry(path, key);
        entries.set(key, entry);
        queue.add(entry);
      }
      // 独立订阅标识保证重复 release 或旧文档的清理不会误减其他引用。
      const id = Symbol();
      entry.subscribers.add(id);
      pump();
      return { promise: entry.promise, release: () => unsubscribe(entry, id) };
    },
    release(containerPath) {
      const path = normalizeContainerPath(containerPath);
      if (!path) return;
      const entry = entries.get(keyFor(path));
      const id = entry?.subscribers.values().next().value;
      if (entry && id) unsubscribe(entry, id);
    },
    dispose() {
      disposed = true;
      for (const entry of entries.values()) remove(entry);
    },
  };
}
