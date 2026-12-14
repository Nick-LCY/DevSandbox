import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ReadMediaFileOptions, ReadMediaFileResult } from '../api/client';
import { IMAGE_PREVIEW_MAX_BYTES } from './file-preview';
import { createObsidianImageLoader } from './obsidian-image-loader';

const note = { sandbox: 'demo', vaultRoot: '/vault', notePath: '/vault/today.md' };
const path = '/vault/a.png';
const image = { kind: 'image', blob: new Blob(['a']), bytes: 1 } as const;

/** 故意忽略 abort，手动控制迟到的成功和失败。 */
function setup(options = {}) {
  let serial = 0;
  const create = vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:${++serial}`);
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  const requests: {
    path: string;
    signal: AbortSignal;
    complete: () => void;
    fail: (error: Error) => void;
  }[] = [];
  const fetchImage = vi.fn((_sandbox: string, path: string, options: ReadMediaFileOptions) =>
    new Promise<ReadMediaFileResult>((resolve, reject) => {
      requests.push({ path, signal: options.signal!, complete: () => resolve(image), fail: reject });
    }),
  );
  const loader = createObsidianImageLoader({ ...note, fetchImage, ...options });
  return { loader, requests, fetchImage, create, revoke };
}

afterEach(() => { vi.restoreAllMocks(); });

describe('Obsidian 文档图片队列', () => {
  it('默认只并发 3 张，空出名额时依次启动下一项', async () => {
    const { loader, requests, fetchImage } = setup();
    const paths = ['a', 'b', 'c', 'd', 'e'].map((name) => `/vault/${name}.png`);
    const handles = paths.map(loader.acquire);
    expect(requests.map((request) => request.path)).toEqual(paths.slice(0, 3));
    expect(fetchImage).toHaveBeenCalledWith('demo', path, {
      kind: 'image', maxBytes: IMAGE_PREVIEW_MAX_BYTES, signal: requests[0].signal,
    });
    requests[1].complete();
    await handles[1].promise;
    expect(requests.map((request) => request.path)).toEqual(paths.slice(0, 4));
    requests[0].fail(new Error('读取失败'));
    await expect(handles[0].promise).rejects.toThrow('读取失败');
    expect(requests.map((request) => request.path)).toEqual(paths);
    requests.slice(2).forEach((request) => request.complete());
    await Promise.all(handles.slice(2).map((handle) => handle.promise));
    loader.dispose();
  });

  it('规范化路径后共享同一请求和 URL，最后一份订阅释放时才回收', async () => {
    const { loader, requests, create, revoke } = setup();
    const a = loader.acquire(path);
    const b = loader.acquire('/vault//a.png');
    expect(a.promise).toBe(b.promise);
    a.release();
    a.release();
    expect(requests[0].signal.aborted).toBe(false);
    requests[0].complete();
    expect(await b.promise).toBe('blob:1');
    const c = loader.acquire(path);
    expect(await c.promise).toBe('blob:1');
    expect(requests).toHaveLength(1);
    expect(create).toHaveBeenCalledExactlyOnceWith(image.blob);
    loader.release(path);
    b.release();
    expect(revoke).not.toHaveBeenCalled();
    c.release();
    loader.dispose();
    expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:1');
  });

  it('排队期间查到规范化路径的大小超限，出队不发请求', async () => {
    const sizes = new Map<string, number>();
    const { loader, requests, fetchImage } = setup({
      getFileSize: (key: string) => sizes.get(key), maxConcurrent: 1,
    });
    const active = loader.acquire('/vault/first.png');
    const queued = loader.acquire('/vault//a.png');
    sizes.set(path, IMAGE_PREVIEW_MAX_BYTES + 1);
    requests[0].complete();
    await active.promise;
    await expect(queued.promise).rejects.toMatchObject({ name: 'MediaTooLargeError' });
    expect(fetchImage).toHaveBeenCalledOnce();
    loader.dispose();
  });

  it('排队时离开视口不会启动读取，最后一份在途引用离开即取消', async () => {
    const { loader, requests, create } = setup({ maxConcurrent: 1 });
    const active = loader.acquire(path);
    const queued = loader.acquire('/vault/q.png');
    queued.release();
    active.release();
    expect(requests[0].signal.aborted).toBe(true);
    requests[0].complete();
    await expect(active.promise).rejects.toMatchObject({ name: 'AbortError' });
    await expect(queued.promise).rejects.toMatchObject({ name: 'AbortError' });
    expect(requests).toHaveLength(1);
    expect(create).not.toHaveBeenCalled();
  });

  it('失败可重试，旧订阅清理不会取消新请求', async () => {
    const { loader, requests } = setup();
    const first = loader.acquire(path);
    requests[0].fail(new Error('失败'));
    await expect(first.promise).rejects.toThrow('失败');
    const second = loader.acquire(path);
    first.release();
    expect(requests[1].signal.aborted).toBe(false);
    requests[1].complete();
    await expect(second.promise).resolves.toBe('blob:1');
    second.release();
  });

  it('dispose 撤销 URL、清空队列、终止读取，迟到响应不能创建 URL', async () => {
    const { loader, requests, create, revoke } = setup({ maxConcurrent: 1 });
    const done = loader.acquire(path);
    requests[0].complete();
    await done.promise;
    const active = loader.acquire('/vault/b.png');
    const queued = loader.acquire('/vault/c.png');
    loader.dispose();
    loader.dispose();
    expect(requests[1].signal.aborted).toBe(true);
    requests[1].complete();
    for (const handle of [active, queued, loader.acquire(path)]) {
      await expect(handle.promise).rejects.toMatchObject({ name: 'AbortError' });
    }
    expect(requests).toHaveLength(2);
    expect(create).toHaveBeenCalledTimes(1);
    expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:1');
  });

  it('同一路径重新进入视口，迟到失败不能移除新订阅', async () => {
    const { loader, requests } = setup();
    const old = loader.acquire(path);
    old.release();
    const current = loader.acquire(path);
    requests[0].fail(new Error('迟到'));
    await expect(old.promise).rejects.toMatchObject({ name: 'AbortError' });
    expect(loader.acquire(path).promise).toBe(current.promise);
    requests[1].complete();
    expect(await current.promise).toBe('blob:1');
    loader.dispose();
  });

  it('不同沙箱、文档和 vault 互不共享，限额只能收紧', async () => {
    const { loader, fetchImage, requests, revoke } = setup({ maxBytes: 100 });
    const loaders = [loader, ...[{ sandbox: 'other' }, { notePath: '/vault/b.md' }, { vaultRoot: '/' }]
      .map((options) => createObsidianImageLoader({ ...note, ...options, fetchImage, maxBytes: 1e9 }))];
    const handles = loaders.map((item) => item.acquire(path));
    expect(fetchImage.mock.calls.map(([sandbox, , options]) => [sandbox, options.maxBytes])).toEqual([
      ['demo', 100], ['other', IMAGE_PREVIEW_MAX_BYTES], ['demo', IMAGE_PREVIEW_MAX_BYTES],
      ['demo', IMAGE_PREVIEW_MAX_BYTES],
    ]);
    requests.forEach((request) => request.complete());
    expect(new Set(await Promise.all(handles.map((handle) => handle.promise))).size).toBe(4);
    loaders.forEach((item) => item.dispose());
    expect(revoke).toHaveBeenCalledTimes(4);
  });

  it('直接调用也拒绝根外、未规范化的父目录和非图片', async () => {
    const { loader, fetchImage } = setup();
    for (const src of ['/vault2/a.png', '/vault/../a.png', '/vault/a.md']) {
      await expect(loader.acquire(src).promise).rejects.toThrow();
    }
    expect(fetchImage).not.toHaveBeenCalled();
  });
});
