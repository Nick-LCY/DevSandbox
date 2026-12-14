// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { api } from '../api/client';
import * as desktopFile from './desktop-file';
import { downloadSandboxFile } from './file-download';

vi.mock('./desktop-file', () => ({
  pickDownloadPath: vi.fn(),
  listenDownloadEvents: vi.fn(),
  downloadToDisk: vi.fn(),
  cancelDownload: vi.fn(),
  CANCELLED_MESSAGE: '下载已取消',
}));

const file = { sandbox: 'demo', path: '/vault/pic.png', fileName: 'pic.png', desktop: true };
const targetPath = '/downloads/pic.png';
const unsubscribe = vi.fn();
const pick = vi.mocked(desktopFile.pickDownloadPath);
const listen = vi.mocked(desktopFile.listenDownloadEvents);
const download = vi.mocked(desktopFile.downloadToDisk);

beforeEach(() => {
  pick.mockResolvedValue(targetPath);
  listen.mockResolvedValue(unsubscribe);
  download.mockResolvedValue({ target_path: targetPath, bytes: 5 });
  vi.mocked(desktopFile.cancelDownload).mockResolvedValue(undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

describe('downloadSandboxFile', () => {
  it.each([
    ["attachment; filename*=UTF-8''%E5%9B%BE.png", '图.png'],
    [null, 'pic.png'],
  ])('Web 下载解析 %s，移除锚点并延迟一秒释放 URL', async (contentDisposition, fileName) => {
    vi.useFakeTimers();
    const blob = new Blob(['img']);
    const request = vi.spyOn(api, 'downloadFile').mockResolvedValue({ blob, contentDisposition });
    const revoke = vi.fn();
    vi.stubGlobal('URL', { createObjectURL: vi.fn(() => 'blob:image'), revokeObjectURL: revoke });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      expect(this.isConnected).toBe(true);
      expect(this.href).toBe('blob:image');
      expect(this.download).toBe(fileName);
    });
    const onProgress = vi.fn();
    const { signal } = new AbortController();
    await expect(downloadSandboxFile({ ...file, desktop: false, signal, onProgress })).resolves.toEqual({ fileName });
    expect(request).toHaveBeenCalledWith(file.sandbox, file.path, { signal, onProgress });
    expect(click).toHaveBeenCalledOnce();
    expect(document.querySelector('a[download]')).toBeNull();
    vi.advanceTimersByTime(999);
    expect(revoke).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(revoke).toHaveBeenCalledWith('blob:image');
    expect(pick).not.toHaveBeenCalled();
  });

  it('Web 关闭后丢弃晚到的响应，不触发落盘', async () => {
    const controller = new AbortController();
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click');
    vi.spyOn(api, 'downloadFile').mockResolvedValue({ blob: new Blob(), contentDisposition: null });
    const task = downloadSandboxFile({ ...file, desktop: false, signal: controller.signal });
    controller.abort();
    await expect(task).resolves.toBeNull();
    expect(click).not.toHaveBeenCalled();
  });

  it('原生保存框选定目标后先订阅再落盘，只投递进度和完成，最终退订', async () => {
    const onProgress = vi.fn();
    download.mockImplementationOnce(async ({ downloadId }) => {
      const [sandbox, id, report] = listen.mock.calls[0];
      expect(sandbox).toBe(file.sandbox);
      expect(id).toBe(downloadId);
      for (const phase of ['progress', 'error', 'cancelled', 'done'] as const) {
        report({ sandbox, path: file.path, download_id: id, phase, loaded: 5, total: 5, message: '', target_path: null });
      }
      return { target_path: targetPath, bytes: 5 };
    });
    await expect(downloadSandboxFile({ ...file, onProgress })).resolves.toEqual({ fileName: file.fileName, targetPath });
    expect(pick).toHaveBeenCalledWith('pic.png');
    expect(download).toHaveBeenCalledWith({ sandbox: 'demo', path: file.path, targetPath, downloadId: expect.any(String) });
    expect(onProgress).toHaveBeenCalledTimes(2);
    expect(onProgress).toHaveBeenCalledWith({ loaded: 5, total: 5 });
    expect(unsubscribe).toHaveBeenCalledOnce();
    await downloadSandboxFile(file);
    expect(listen.mock.calls[1][1]).not.toBe(listen.mock.calls[0][1]);
  });

  it('取消保存框静默返回', async () => {
    pick.mockResolvedValue(null);
    await expect(downloadSandboxFile(file)).resolves.toBeNull();
    expect(listen).not.toHaveBeenCalled();
    expect(download).not.toHaveBeenCalled();
  });

  it('订阅期间关闭会退订，不再启动命令', async () => {
    const controller = new AbortController();
    listen.mockImplementationOnce(async () => {
      controller.abort();
      return unsubscribe;
    });
    await expect(downloadSandboxFile({ ...file, signal: controller.signal })).resolves.toBeNull();
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(download).not.toHaveBeenCalled();
  });

  it('关闭时立即退订并取消 Rust 下载，命令结束不重复清理', async () => {
    const controller = new AbortController();
    let reject!: (err: Error) => void;
    download.mockImplementationOnce(() => new Promise((_, fail) => { reject = fail; }));
    const task = downloadSandboxFile({ ...file, signal: controller.signal });
    await vi.waitFor(() => expect(download).toHaveBeenCalledOnce());
    controller.abort();
    expect(desktopFile.cancelDownload).toHaveBeenCalledWith(listen.mock.calls[0][1]);
    expect(unsubscribe).toHaveBeenCalledOnce();
    reject(new Error(desktopFile.CANCELLED_MESSAGE));
    await expect(task).resolves.toBeNull();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it('订阅失败仍执行下载', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    listen.mockRejectedValue(new Error('IPC'));
    await downloadSandboxFile(file);
    expect(warn).toHaveBeenCalledOnce();
    expect(download).toHaveBeenCalledOnce();
  });

  it.each([true, false])('下载失败向调用方抛错，桌面分支仍退订 desktop=%s', async desktop => {
    const error = new Error('下载失败');
    download.mockRejectedValue(error);
    vi.spyOn(api, 'downloadFile').mockRejectedValue(error);
    await expect(downloadSandboxFile({ ...file, desktop })).rejects.toBe(error);
    expect(unsubscribe).toHaveBeenCalledTimes(desktop ? 1 : 0);
  });
});
