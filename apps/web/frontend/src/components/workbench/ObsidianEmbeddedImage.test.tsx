// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { api, MediaTooLargeError } from '../../api/client';
import { cacheConnectionConfig } from '../../lib/connection';
import { IMAGE_PREVIEW_MAX_BYTES } from '../../lib/file-preview';
import { MediaFormatError } from '../../lib/media-preview';
import { createObsidianImageLoader } from '../../lib/obsidian-image-loader';
import { ToastProvider } from '../Toast';
import { ObsidianEmbeddedImage } from './ObsidianEmbeddedImage';
import { ObsidianPreview } from './ObsidianPreview';

const note = { sandbox: 'demo', vaultRoot: '/vault', notePath: '/vault/notes/today.md' };
const backendBaseUrl = 'https://backend.example';
const token = 'fictional-image-token';
const fetchMock = vi.fn();
const create = vi.fn();
const revoke = vi.fn();
const image = { kind: 'image', blob: new Blob(['png']), bytes: 3 } as const;

beforeEach(() => {
  cacheConnectionConfig({ backendBaseUrl, token });
  vi.stubGlobal('fetch', fetchMock.mockReset());
  vi.stubGlobal('IntersectionObserver', undefined);
  let serial = 0;
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = create.mockReset().mockImplementation(() => `blob:test-${++serial}`);
    static revokeObjectURL = revoke.mockReset();
  });
});

afterEach(() => {
  cleanup();
  cacheConnectionConfig({ backendBaseUrl, token: '' });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function installObserver() {
  const observe = vi.fn();
  const disconnect = vi.fn();
  let notify: (entries: { isIntersecting: boolean }[]) => void;
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: typeof notify) { notify = callback; }
    observe = observe;
    disconnect = disconnect;
  });
  return {
    observe, disconnect,
    visible: (isIntersecting: boolean) => act(() => notify([{ isIntersecting }])),
  };
}

function renderImage(src: string, onDownload?: (path: string) => void) {
  const loader = createObsidianImageLoader(note);
  const props = { ...note, loader, alt: '示例', onDownload };
  return { ...render(<ObsidianEmbeddedImage {...props} src={src} />), props };
}

describe('ObsidianEmbeddedImage', () => {
  it('没有观察器时经真实媒体 API 带 Bearer 读取二进制，DOM 只有 Blob URL', async () => {
    const bytes = new Uint8Array([0x89, 80, 78, 71, 13, 10, 26, 10]);
    fetchMock.mockResolvedValue(new Response(bytes, {
      headers: { 'X-File-Binary': 'true', 'X-File-Size': String(bytes.length) },
    }));
    const { container, unmount } = renderImage('../图%20片.png?version=2#top');
    const img = await screen.findByRole('img', { name: '示例' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(new URL(url).pathname).toBe('/api/sandboxes/demo/files/read');
    expect(new URL(url).searchParams.get('path')).toBe('/vault/图 片.png');
    expect(new Headers(init.headers).get('Authorization')).toBe(`Bearer ${token}`);
    expect(url).not.toContain(token);
    expect(img.getAttribute('src')).toBe('blob:test-1');
    expect(img.classList.contains('max-w-full')).toBe(true);
    expect(img.classList.contains('rounded-lg')).toBe(true);
    expect(container.innerHTML).not.toContain(token);
    expect(container.innerHTML).not.toContain('/files/read');
    expect(container.innerHTML).not.toContain(backendBaseUrl);
    unmount();
    expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:test-1');
  });

  it('外部图片直出，不经过鉴权客户端', () => {
    const read = vi.spyOn(api, 'readMediaFile');
    const src = 'https://example.com/a.png?size=1';
    const { container } = renderImage(src);
    expect(screen.getByAltText('示例').getAttribute('src')).toBe(src);
    expect(container.innerHTML).not.toContain(token);
    fireEvent.error(screen.getByAltText('示例'));
    expect(screen.getByText('示例')).toBeTruthy();
    expect(screen.getByText('图片加载失败')).toBeTruthy();
    expect(read).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(['../../outside.png', '%2e%2e/a.png', '//host/a.png', 'javascript:x', 'data:,x', 'a.svg'])(
    '非法地址 %s 不读取也不提供下载', (src) => {
      const read = vi.spyOn(api, 'readMediaFile');
      renderImage(src, vi.fn());
      expect(screen.getByText('示例')).toBeTruthy();
      expect(screen.getByText('图片地址无效或格式不支持')).toBeTruthy();
      expect(screen.queryByRole('button')).toBeNull();
      expect(screen.queryByRole('img')).toBeNull();
      expect(read).not.toHaveBeenCalled();
    },
  );

  it('仅在可视范围订阅，离开释放，再进入重读，卸载清理观察器', async () => {
    const observer = installObserver();
    const read = vi.spyOn(api, 'readMediaFile').mockResolvedValue(image);
    const { unmount } = renderImage('a.png');
    expect(observer.observe).toHaveBeenCalledOnce();
    observer.visible(false);
    expect(read).not.toHaveBeenCalled();
    observer.visible(true);
    observer.visible(true);
    await screen.findByRole('img');
    expect(read).toHaveBeenCalledTimes(1);
    observer.visible(false);
    expect(revoke).toHaveBeenCalledWith('blob:test-1');
    expect(screen.queryByRole('img')).toBeNull();
    observer.visible(true);
    await screen.findByRole('img');
    unmount();
    expect(revoke).toHaveBeenCalledWith('blob:test-2');
    expect(observer.disconnect).toHaveBeenCalledOnce();
    observer.visible(true);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('更换地址先取消旧读取，迟到不覆盖新图片', async () => {
    let complete!: () => void;
    const read = vi.spyOn(api, 'readMediaFile')
      .mockImplementationOnce(() => new Promise((resolve) => { complete = () => resolve(image); }))
      .mockImplementationOnce(async () => {
        expect(read.mock.calls[0][2].signal?.aborted).toBe(true);
        return image;
      });
    const { props, rerender } = renderImage('a.png');
    rerender(<ObsidianEmbeddedImage {...props} src="b.png" />);
    await screen.findByRole('img');
    await act(async () => complete());
    expect(create).toHaveBeenCalledOnce();
    expect(screen.getByRole('img').getAttribute('src')).toBe('blob:test-1');
  });

  it.each(['响应头', '流式'])('大小未知时由%s检查拦截超限，取消正文并保留下载', async stage => {
    const cancel = vi.fn();
    const body = new ReadableStream({
      start(controller) {
        if (stage === '流式') controller.enqueue(new Uint8Array(IMAGE_PREVIEW_MAX_BYTES + 1));
      },
      cancel,
    });
    const headers = new Headers();
    if (stage === '响应头') headers.set('X-File-Size', String(IMAGE_PREVIEW_MAX_BYTES + 1));
    fetchMock.mockResolvedValue(new Response(body, { headers }));
    renderImage('big.png', vi.fn());
    await screen.findByText('图片超过 20 MiB，无法内嵌预览');
    expect(screen.getByRole('button', { name: '下载图片' })).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(cancel).toHaveBeenCalledOnce();
    expect(create).not.toHaveBeenCalled();
  });

  it('单引用解码失败立即撤销 URL，卸载不重复撤销', async () => {
    vi.spyOn(api, 'readMediaFile').mockResolvedValue(image);
    const { unmount } = renderImage('a.png');
    fireEvent.error(await screen.findByRole('img'));
    expect(screen.getByText('图片加载失败')).toBeTruthy();
    expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:test-1');
    unmount();
    expect(revoke).toHaveBeenCalledOnce();
  });

  it('共享图片一处解码失败，最后一个正常引用退出才撤销 URL', async () => {
    vi.spyOn(api, 'readMediaFile').mockResolvedValue(image);
    const props = { ...note, src: 'a.png', loader: createObsidianImageLoader(note) };
    const failed = render(<ObsidianEmbeddedImage {...props} alt="甲" />);
    const other = render(<ObsidianEmbeddedImage {...props} alt="乙" />);
    fireEvent.error(await screen.findByAltText('甲'));
    expect(screen.getByAltText('乙').getAttribute('src')).toBe('blob:test-1');
    expect(revoke).not.toHaveBeenCalled();
    other.unmount();
    expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:test-1');
    failed.unmount();
    expect(revoke).toHaveBeenCalledOnce();
  });

  it('超限提示上限，下载回调只接收规范化的容器路径', async () => {
    vi.spyOn(api, 'readMediaFile').mockRejectedValue(new MediaTooLargeError(IMAGE_PREVIEW_MAX_BYTES));
    const download = vi.fn();
    const { props, rerender } = renderImage('../图%20片.png', download);
    await screen.findByText('图片超过 20 MiB，无法内嵌预览');
    expect(screen.getByText('示例')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '下载图片' }));
    expect(download).toHaveBeenCalledExactlyOnceWith('/vault/图 片.png');
    rerender(<ObsidianEmbeddedImage {...props} src="../图%20片.png" onDownload={undefined} />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('读取、格式和浏览器解码失败均保留替代文字，不泄露错误详情或影响其他内容', async () => {
    vi.spyOn(api, 'readMediaFile')
      .mockRejectedValueOnce(new Error(`404 ${token}`))
      .mockRejectedValueOnce(new MediaFormatError())
      .mockResolvedValue(image);
    const loader = createObsidianImageLoader(note);
    const { container } = render(<p>
      正文
      {['缺失', '格式', '解码', '正常'].map((alt) => (
        <ObsidianEmbeddedImage key={alt} {...note} loader={loader} src={`${alt}.png`} alt={alt} />
      ))}
    </p>);
    fireEvent.error(await screen.findByAltText('解码'));
    expect(screen.getAllByText('图片加载失败')).toHaveLength(3);
    for (const text of ['缺失', '格式', '解码', '正文']) expect(screen.getByText(text)).toBeTruthy();
    expect(screen.getByAltText('正常').getAttribute('src')).toMatch(/^blob:/);
    expect(container.innerHTML).not.toContain(token);
  });
});

function preview(notePath: string, root = '/vault') {
  return (
    <ToastProvider>
      <ObsidianPreview
        sandbox="demo" root={root} target={{ path: notePath, name: 'note.md', size: 256 }}
        canGoBack={false} onBack={vi.fn()} onOpenTarget={vi.fn()}
      />
    </ToastProvider>
  );
}

describe('ObsidianPreview 文档生命周期', () => {
  it('Markdown 原文的非法百分号不能被自动转义成可读取的本地地址', async () => {
    const text = '![非法](bad%.png) ![引用][bad] ![合法](ok%25.png)\n\n[bad]: bad%3.png';
    vi.spyOn(api, 'readFile').mockResolvedValue({
      text, binary: false, size: text.length, bytes: text.length, truncated: false,
    });
    const read = vi.spyOn(api, 'readMediaFile').mockResolvedValue(image);
    render(preview(note.notePath));
    await screen.findByAltText('合法');
    expect(read.mock.calls.map(([, path]) => path)).toEqual(['/vault/notes/ok%.png']);
    expect(screen.getAllByText('图片地址无效或格式不支持')).toHaveLength(2);
  });

  it('Markdown 重复图片共享 URL，切源码、返回、换笔记、换根、卸载均隔离', async () => {
    const text = '![甲](/a.png) ![乙](/a.png) ![外链](https://example.com/x.png) ![越界](../../bad.png)';
    vi.spyOn(api, 'readFile').mockResolvedValue({
      text, binary: false, size: text.length, bytes: text.length, truncated: false,
    });
    const read = vi.spyOn(api, 'readMediaFile').mockResolvedValue(image);
    const { rerender, unmount } = render(preview(note.notePath));
    const check = async (serial: number, path: string) => {
      await waitFor(() => expect(screen.getByAltText('甲').getAttribute('src')).toBe(`blob:test-${serial}`));
      expect(screen.getByAltText('乙').getAttribute('src')).toBe(`blob:test-${serial}`);
      expect(screen.getByAltText('外链').getAttribute('src')).toBe('https://example.com/x.png');
      expect(read).toHaveBeenCalledTimes(serial);
      expect(read.mock.calls[serial - 1][1]).toBe(path);
      expect(revoke).toHaveBeenCalledTimes(serial - 1);
    };
    await check(1, '/vault/a.png');
    fireEvent.click(screen.getByTestId('page-sandbox-detail-obsidian-preview-mode-source'));
    expect(screen.queryByRole('img')).toBeNull();
    expect(revoke).toHaveBeenCalledWith('blob:test-1');
    expect(read).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByTestId('page-sandbox-detail-obsidian-preview-mode-render'));
    await check(2, '/vault/a.png');
    rerender(preview('/vault/notes/other.md'));
    await check(3, '/vault/a.png');
    rerender(preview('/vault/notes/other.md', '/vault/notes'));
    await check(4, '/vault/notes/a.png');
    unmount();
    expect(revoke).toHaveBeenCalledTimes(4);
  });
});
