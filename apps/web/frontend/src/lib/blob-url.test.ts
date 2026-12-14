import { afterEach, describe, expect, it, vi } from 'vitest';

import { createManagedBlobUrl } from './blob-url';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Blob URL 生命周期', () => {
  it('创建一次，重复释放只撤销一次', () => {
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:one');
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const blob = new Blob(['first']);
    const { url, release } = createManagedBlobUrl(blob);
    expect(url).toBe('blob:one');
    expect(create).toHaveBeenCalledExactlyOnceWith(blob);
    expect(revoke).not.toHaveBeenCalled();
    release();
    release();
    expect(revoke).toHaveBeenCalledExactlyOnceWith(url);
  });

  it('同一个 Blob 的多个 URL 独立释放', () => {
    vi.spyOn(URL, 'createObjectURL').mockReturnValueOnce('blob:one').mockReturnValueOnce('blob:two');
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const blob = new Blob();
    const first = createManagedBlobUrl(blob);
    const second = createManagedBlobUrl(blob);
    second.release();
    second.release();
    expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:two');
    first.release();
    expect(revoke.mock.calls).toEqual([['blob:two'], ['blob:one']]);
  });
});
