/**
 * 接口层：请求基址拼接、`Authorization` 头、票据获取与「未配置不发请求」。
 *
 * 这是连接层的硬要求所在：每个请求都带 Bearer；令牌缺失时一个请求都不发。
 * **请求恒为绝对地址**（决策 D：基址恒非空，不再有「同源 = 相对路径」的分支）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  DEFAULT_BACKEND_BASE_URL,
  cacheConnectionConfig,
  setConnectionConfig,
} from '../lib/connection';
import { IMAGE_PREVIEW_MAX_BYTES, PDF_PREVIEW_MAX_BYTES } from '../lib/file-preview';
import { MediaFormatError } from '../lib/media-preview';
import {
  ApiError,
  ConnectionNotConfiguredError,
  IncompleteReadError,
  MediaTooLargeError,
  api,
  fetchAuthTicket,
} from './client';

/** fetch 的替身。 */
const fetchMock = vi.fn();

/** 一个够用的响应。 */
function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    headers: new Headers(),
    status,
    json: async () => body,
  } as unknown as Response;
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  // 默认：默认后端地址 + 有令牌。
  setConnectionConfig({ backendBaseUrl: DEFAULT_BACKEND_BASE_URL, token: 'sbx_test' });
});

afterEach(() => {
  cacheConnectionConfig({ backendBaseUrl: DEFAULT_BACKEND_BASE_URL, token: '' });
  vi.unstubAllGlobals();
});

describe('请求基址与凭据', () => {
  it('每个请求都带 Authorization: Bearer <token>', async () => {
    fetchMock.mockResolvedValue(jsonResponse([]));

    await api.listSandboxes();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${DEFAULT_BACKEND_BASE_URL}/api/sandboxes`);
    const headers = init.headers as Headers;
    expect(headers.get('Authorization')).toBe('Bearer sbx_test');
  });

  it('基址为空：归一为默认地址，请求走绝对地址（不再拼相对路径）', async () => {
    setConnectionConfig({ backendBaseUrl: '', token: 'sbx_test' });
    fetchMock.mockResolvedValue(jsonResponse({ version: '0.2.0' }));

    await api.health();

    expect(fetchMock.mock.calls[0][0]).toBe(`${DEFAULT_BACKEND_BASE_URL}/api/health`);
  });

  it('基址非空：请求走绝对地址（连远端后端）', async () => {
    setConnectionConfig({ backendBaseUrl: 'http://10.0.0.5:8000', token: 'sbx_test' });
    fetchMock.mockResolvedValue(jsonResponse({ version: '0.2.0' }));

    await api.health();

    expect(fetchMock.mock.calls[0][0]).toBe('http://10.0.0.5:8000/api/health');
    const headers = (fetchMock.mock.calls[0][1] as RequestInit).headers as Headers;
    expect(headers.get('Authorization')).toBe('Bearer sbx_test');
  });

  it('基址可配：网页形态填了远端地址也走绝对地址（两种形态一个口径）', async () => {
    // 连接层不再按形态收敛：网页端也能指向远端后端。
    setConnectionConfig({ backendBaseUrl: 'https://sandbox.example:8443', token: 'sbx_test' });
    fetchMock.mockResolvedValue(jsonResponse({ version: '0.2.0' }));

    await api.health();

    expect(fetchMock.mock.calls[0][0]).toBe('https://sandbox.example:8443/api/health');
  });

  it('令牌缺失：一个请求都不发，抛「未配置」错误', async () => {
    setConnectionConfig({ backendBaseUrl: '', token: '' });

    await expect(api.health()).rejects.toBeInstanceOf(ConnectionNotConfiguredError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(['detail', 'message'])('鉴权 HTTP 错误清洗 %s 中的裸令牌和 Bearer 片段', async field => {
    const token = 'fictional.+token-42';
    const connection = { backendBaseUrl: DEFAULT_BACKEND_BASE_URL, token };
    cacheConnectionConfig(connection);
    fetchMock.mockResolvedValue(jsonResponse({
      [field]: `权限不足 (${token})，Authorization: Bearer ${token}, bEaReR other-fictional-token`,
    }, 403));
    for (const request of [
      () => api.health(connection),
      () => api.readFile('demo', '/a.txt'),
      () => api.readMediaFile('demo', '/a.png', { kind: 'image' }),
      () => api.downloadFile('demo', '/a.png'),
    ]) {
      const pending = request();
      // 令牌可能在响应到达前切换，清洗应以请求时的配置为准。
      cacheConnectionConfig({ ...connection, token: 'replacement' });
      const error = await pending.catch((reason: unknown) => reason);
      if (!(error instanceof ApiError)) throw new Error('预期鉴权请求抛出 ApiError');
      expect(error).toMatchObject({ name: 'ApiError', status: 403, message: expect.stringContaining('权限不足') });
      const output = [String(error), error.stack, JSON.stringify(error)].join(' ');
      expect(output).not.toContain(token);
      expect(output).not.toMatch(/bearer|other-fictional-token/i);
      cacheConnectionConfig(connection);
    }
  });

  it('后端报错：保留安全的 detail 文案', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ detail: '访问令牌无效或缺失' }, 401));

    await expect(api.health()).rejects.toMatchObject({
      name: 'ApiError',
      message: '访问令牌无效或缺失',
      status: 401,
    });
  });

  it('网络不可达：报「无法连接后端服务」', async () => {
    fetchMock.mockRejectedValue(new Error('network down'));

    await expect(api.health()).rejects.toBeInstanceOf(ApiError);
  });

  it('健康检查超时：报「连接后端超时」，不把加载态挂死', async () => {
    vi.useFakeTimers();
    // 后端不回应也不断开：请求一直挂着。
    fetchMock.mockImplementation(
      (_url: string, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('aborted', 'AbortError'));
          });
        }),
    );

    const pending = api.health();
    // 先挂上拒绝断言再推进计时器：否则拒绝发生时还没有处理器，会报未处理的 rejections。
    const assertion = expect(pending).rejects.toThrow('连接后端超时');
    await vi.advanceTimersByTimeAsync(10000);

    await assertion;
    vi.useRealTimers();
  });
});

describe('一次性票据', () => {
  it('换票：POST /api/auth/ticket，带 Bearer，返回票据本体', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ ticket: 'sbxt_abc', expires_in: 30 }));

    const ticket = await fetchAuthTicket();

    expect(ticket).toBe('sbxt_abc');
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${DEFAULT_BACKEND_BASE_URL}/api/auth/ticket`);
    expect(init.method).toBe('POST');
    expect((init.headers as Headers).get('Authorization')).toBe('Bearer sbx_test');
  });

  it('每次现取，不缓存：连着取两次就是两个请求', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ ticket: 'sbxt_abc', expires_in: 30 }));

    await api.fetchAuthTicket();
    await api.fetchAuthTicket();

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

/* ---------------------------------------------------------------- 文件传输 */

/** XHR 的替身：只实现文件上传用到的接口。 */
class FakeEventTarget {
  private listeners = new Map<string, Set<(event: unknown) => void>>();

  addEventListener(type: string, listener: (event: unknown) => void): void {
    const set = this.listeners.get(type) ?? new Set();
    set.add(listener);
    this.listeners.set(type, set);
  }

  removeEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  emit(type: string, event: unknown = {}): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }
}

class FakeXhr extends FakeEventTarget {
  static instances: FakeXhr[] = [];

  upload = new FakeEventTarget();
  status = 0;
  responseText = '';
  aborted = false;
  method = '';
  url = '';
  headers: Record<string, string> = {};
  body: unknown = null;

  constructor() {
    super();
    FakeXhr.instances.push(this);
  }

  open(method: string, url: string): void {
    this.method = method;
    this.url = url;
  }

  setRequestHeader(name: string, value: string): void {
    this.headers[name] = value;
  }

  send(body: unknown): void {
    this.body = body;
  }

  abort(): void {
    this.aborted = true;
    this.emit('abort');
  }
}

describe('文件传输接口', () => {
  it('目录列表走既有 JSON 通道：路径放在 query 里并百分号编码', async () => {
    fetchMock.mockResolvedValue(jsonResponse([]));

    await api.listFiles('demo-01', '/home/中文 dir');

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      `${DEFAULT_BACKEND_BASE_URL}/api/sandboxes/demo-01/files/list?path=${encodeURIComponent(
        '/home/中文 dir',
      )}`,
    );
    expect((init.headers as Headers).get('Authorization')).toBe('Bearer sbx_test');
  });

  it('上传走 XHR：显式 octet-stream、Bearer、raw File body、进度事件', async () => {
    FakeXhr.instances = [];
    vi.stubGlobal('XMLHttpRequest', FakeXhr as unknown as typeof XMLHttpRequest);
    const file = new File(['abc'], 'a.txt', { type: 'text/plain' });
    const progress: Array<{ loaded: number; total: number | null }> = [];

    const pending = api.uploadFile('demo-01', '/home/acc-demo/a.txt', file, {
      onProgress: (event) => progress.push(event),
    });
    const xhr = FakeXhr.instances[0];
    expect(xhr.method).toBe('POST');
    expect(xhr.url).toBe(
      `${DEFAULT_BACKEND_BASE_URL}/api/sandboxes/demo-01/files/upload?path=${encodeURIComponent(
        '/home/acc-demo/a.txt',
      )}`,
    );
    expect(xhr.headers['Authorization']).toBe('Bearer sbx_test');
    expect(xhr.headers['Content-Type']).toBe('application/octet-stream');
    expect(xhr.body).toBe(file);

    xhr.upload.emit('progress', { lengthComputable: true, loaded: 5, total: 10 });
    expect(progress).toEqual([{ loaded: 5, total: 10 }]);

    xhr.status = 200;
    xhr.responseText = JSON.stringify({ path: '/home/acc-demo/a.txt', bytes: 3 });
    xhr.emit('load');

    await expect(pending).resolves.toEqual({ path: '/home/acc-demo/a.txt', bytes: 3 });
  });

  it('上传失败：保留安全的 detail 文案', async () => {
    FakeXhr.instances = [];
    vi.stubGlobal('XMLHttpRequest', FakeXhr as unknown as typeof XMLHttpRequest);

    const pending = api.uploadFile('demo-01', '/x', new File(['abc'], 'a.txt'));
    const xhr = FakeXhr.instances[0];
    xhr.status = 400;
    xhr.responseText = JSON.stringify({ detail: '目标是一个目录，不能作为上传目标' });
    xhr.emit('load');

    await expect(pending).rejects.toMatchObject({
      name: 'ApiError',
      message: '目标是一个目录，不能作为上传目标',
      status: 400,
    });
  });

  it('上传 XHR 错误同样清洗令牌和 Bearer 片段', async () => {
    FakeXhr.instances = [];
    vi.stubGlobal('XMLHttpRequest', FakeXhr);
    const pending = api.uploadFile('demo', '/x', new File(['abc'], 'a.txt'));
    const xhr = FakeXhr.instances[0];
    xhr.status = 403;
    xhr.responseText = JSON.stringify({ message: '拒绝 sbx_test, Bearer sbx_test' });
    xhr.emit('load');
    await expect(pending).rejects.toMatchObject({
      name: 'ApiError', status: 403, message: '拒绝 [已隐藏], [已隐藏]',
    });
  });

  it('上传停滞看门狗：连续 120 秒没有任何 progress 就 abort 并报可读文案', async () => {
    vi.useFakeTimers();
    FakeXhr.instances = [];
    vi.stubGlobal('XMLHttpRequest', FakeXhr as unknown as typeof XMLHttpRequest);

    const pending = api.uploadFile('demo-01', '/x', new File(['abc'], 'a.txt'));
    const assertion = expect(pending).rejects.toThrow('上传停滞，已取消');
    const xhr = FakeXhr.instances[0];

    await vi.advanceTimersByTimeAsync(119_000);
    expect(xhr.aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(xhr.aborted).toBe(true);
    await assertion;
    vi.useRealTimers();
  });

  it('慢速但持续有进度的上传：看门狗随 progress 重置，不会被误杀', async () => {
    vi.useFakeTimers();
    FakeXhr.instances = [];
    vi.stubGlobal('XMLHttpRequest', FakeXhr as unknown as typeof XMLHttpRequest);

    const pending = api.uploadFile('demo-01', '/x', new File(['abc'], 'a.txt'));
    const xhr = FakeXhr.instances[0];

    // 每 100 秒才来一次进度：总时长超过 120 秒，但两次进度间隔没超过阈值。
    await vi.advanceTimersByTimeAsync(100_000);
    xhr.upload.emit('progress', { lengthComputable: true, loaded: 1, total: 3 });
    await vi.advanceTimersByTimeAsync(100_000);
    expect(xhr.aborted).toBe(false);

    xhr.status = 200;
    xhr.responseText = JSON.stringify({ path: '/x', bytes: 3 });
    xhr.emit('load');
    await expect(pending).resolves.toEqual({ path: '/x', bytes: 3 });
    vi.useRealTimers();
  });

  it('令牌缺失：上传不发 XHR', async () => {
    FakeXhr.instances = [];
    vi.stubGlobal('XMLHttpRequest', FakeXhr as unknown as typeof XMLHttpRequest);
    setConnectionConfig({ backendBaseUrl: DEFAULT_BACKEND_BASE_URL, token: '' });

    await expect(
      api.uploadFile('demo-01', '/x', new File(['abc'], 'a.txt')),
    ).rejects.toBeInstanceOf(ConnectionNotConfiguredError);
    expect(FakeXhr.instances).toHaveLength(0);
  });

  it('下载走 fetch 流式读：按 Content-Length 报进度，返回 Blob 与原始 Content-Disposition', async () => {
    fetchMock.mockResolvedValue(
      new Response('hello world', {
        status: 200,
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Length': '11',
          'Content-Disposition': 'attachment; filename="a.txt"',
        },
      }),
    );
    const progress: Array<{ loaded: number; total: number | null }> = [];

    const result = await api.downloadFile('demo-01', '/home/acc-demo/a.txt', {
      onProgress: (event) => progress.push(event),
    });

    expect(await result.blob.text()).toBe('hello world');
    expect(result.contentDisposition).toBe('attachment; filename="a.txt"');
    expect(progress.at(-1)).toEqual({ loaded: 11, total: 11 });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      `${DEFAULT_BACKEND_BASE_URL}/api/sandboxes/demo-01/files/download?path=${encodeURIComponent(
        '/home/acc-demo/a.txt',
      )}`,
    );
    expect((init.headers as Headers).get('Authorization')).toBe('Bearer sbx_test');
  });

  it('进度回调抛错：先 cancel reader 释放连接，再抛原始错误', async () => {
    const cancel = vi.fn(async () => {});
    const reader = {
      read: vi
        .fn()
        .mockResolvedValueOnce({ done: false, value: new Uint8Array([1]) })
        .mockResolvedValueOnce({ done: true, value: undefined }),
      cancel,
    };
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers({ 'Content-Length': '1' }),
      body: { getReader: () => reader },
    } as unknown as Response);

    await expect(
      api.downloadFile('demo-01', '/x', {
        onProgress: () => {
          throw new Error('进度回调炸了');
        },
      }),
    ).rejects.toThrow('进度回调炸了');
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('下载失败：保留安全的 detail 文案', async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ detail: '文件不存在' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    await expect(api.downloadFile('demo-01', '/nope')).rejects.toMatchObject({
      name: 'ApiError',
      message: '文件不存在',
      status: 404,
    });
  });
});

describe('只读读取（预览）接口', () => {
  it('请求带 path 与 max_bytes：进度回调给已接收字节，返回文本与元信息', async () => {
    fetchMock.mockResolvedValue(
      new Response('中文内容', {
        status: 200,
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Length': '12',
          'X-File-Binary': 'false',
          'X-File-Size': '12',
        },
      }),
    );
    const progress: number[] = [];

    const result = await api.readFile('demo-01', '/home/acc-demo/笔记.md', {
      maxBytes: 12,
      onProgress: (loaded) => progress.push(loaded),
    });

    expect(result).toEqual({
      text: '中文内容',
      binary: false,
      size: 12,
      bytes: 12,
      truncated: false,
    });
    expect(progress.at(-1)).toBe(12);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      `${DEFAULT_BACKEND_BASE_URL}/api/sandboxes/demo-01/files/read?path=${encodeURIComponent(
        '/home/acc-demo/笔记.md',
      )}&max_bytes=12`,
    );
    expect((init.headers as Headers).get('Authorization')).toBe('Bearer sbx_test');
  });

  it('不传 maxBytes：查询参数里不出现 max_bytes（服务端缺省 = 不截断）', async () => {
    fetchMock.mockResolvedValue(new Response('abc', { status: 200 }));

    await api.readFile('demo-01', '/x.txt');

    const url = fetchMock.mock.calls[0][0] as string;
    expect(url).not.toContain('max_bytes');
  });

  it('二进制早退：拿到响应头就掐掉正文（不读 reader），text 为空', async () => {
    const read = vi.fn();
    const cancel = vi.fn(async () => {});
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers({
        'X-File-Binary': 'true',
        'X-File-Size': '81920',
      }),
      body: { getReader: () => ({ read, cancel }), cancel },
    } as unknown as Response);

    const result = await api.readFile('demo-01', '/home/acc-demo/a.bin');

    expect(result).toEqual({
      text: '',
      binary: true,
      size: 81920,
      bytes: 0,
      truncated: false,
    });
    // 正文**一个字节都没读**，连接被取消
    expect(read).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('流提前结束（收到字节数 < X-File-Size）：抛 IncompleteReadError，不当空文件', async () => {
    fetchMock.mockResolvedValue(
      new Response('ab', {
        status: 200,
        headers: {
          'Content-Length': '2',
          'X-File-Binary': 'false',
          'X-File-Size': '10',
        },
      }),
    );

    await expect(api.readFile('demo-01', '/a.txt')).rejects.toMatchObject({
      name: 'IncompleteReadError',
      message: '读取中断，文件不完整',
    });
  });

  it('主动截断（truncated=true）不算读取中断：如实返回已收到的字节', async () => {
    fetchMock.mockResolvedValue(
      new Response('0123', {
        status: 200,
        headers: {
          'Content-Length': '4',
          'X-File-Binary': 'false',
          'X-File-Size': '10',
          'X-File-Truncated': 'true',
        },
      }),
    );

    const result = await api.readFile('demo-01', '/a.txt', { maxBytes: 4 });

    expect(result.truncated).toBe(true);
    expect(result.text).toBe('0123');
    expect(result.size).toBe(10);
  });

  it('非 UTF-8：抛 TextNotPreviewableError（不当成乱码文本展示）', async () => {
    fetchMock.mockResolvedValue(
      new Response(new Uint8Array([0xff, 0xfe, 0x00, 0x41]), {
        status: 200,
        headers: { 'X-File-Binary': 'false' },
      }),
    );

    await expect(api.readFile('demo-01', '/a.txt')).rejects.toMatchObject({
      name: 'TextNotPreviewableError',
    });
  });

  it('令牌缺失：一个请求都不发', async () => {
    setConnectionConfig({ backendBaseUrl: DEFAULT_BACKEND_BASE_URL, token: '' });

    await expect(api.readFile('demo-01', '/a.txt')).rejects.toBeInstanceOf(
      ConnectionNotConfiguredError,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('读取失败：保留安全的 detail 文案与状态码', async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ detail: '目标不是普通文件，无法预览：/a' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    await expect(api.readFile('demo-01', '/a')).rejects.toMatchObject({
      name: 'ApiError',
      message: '目标不是普通文件，无法预览：/a',
      status: 400,
    });
  });
});

describe('媒体读取接口', () => {
  const pdfOptions = { kind: 'pdf', maxBytes: 8 } as const;
  const readPdf = () => api.readMediaFile('demo', '/a.pdf', pdfOptions);

  /** 只在 read() 时产出下一块，结尾可保持连接，便于断言是否立即取消。 */
  function streamedResponse(parts: string[], headers: HeadersInit = {}, keepOpen = false) {
    const cancel = vi.fn();
    const pull = vi.fn((controller: ReadableStreamDefaultController<Uint8Array>) => {
      const part = parts.shift();
      if (part !== undefined) controller.enqueue(new TextEncoder().encode(part));
      else if (!keepOpen) controller.close();
    });
    const body = new ReadableStream<Uint8Array>({ pull, cancel }, { highWaterMark: 0 });
    fetchMock.mockResolvedValue(new Response(body, { headers }));
    return { pull, cancel };
  }

  it('仅通过 Bearer 鉴权，编码沙箱名和路径，二进制响应生成正确 MIME 的 Blob', async () => {
    const path = '/home/图片 +?#&/a.JFIF';
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0, 1]);
    fetchMock.mockResolvedValue(new Response(jpeg, {
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-File-Binary': 'true',
        'X-File-Size': '5',
      },
    }));
    const { signal } = new AbortController();
    const result = await api.readMediaFile('demo/a', path, { kind: 'image', signal });
    if (result.kind !== 'image') throw new Error('预期图片');
    expect(result.bytes).toBe(5);
    expect(result.blob.type).toBe('image/jpeg');
    expect(new Uint8Array(await result.blob.arrayBuffer())).toEqual(jpeg);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${DEFAULT_BACKEND_BASE_URL}/api/sandboxes/demo%2Fa/files/read?` +
      'path=%2Fhome%2F%E5%9B%BE%E7%89%87+%2B%3F%23%26%2Fa.JFIF&max_bytes=20971521');
    expect(url).not.toContain('sbx_test');
    expect(Object.fromEntries(init.headers as Headers)).toEqual({ authorization: 'Bearer sbx_test' });
    expect(init.signal).toBe(signal);
    expect(init.credentials).toBe('same-origin');
  });

  it.each([
    [206, false], [206, true], [200, true], [201, false],
  ] as const)('HTTP %i，Content-Range=%s 即使 PNG 签名合法也立即取消并报不完整', async (status, range) => {
    const cancel = vi.fn();
    const onProgress = vi.fn();
    const body = new ReadableStream({
      start(controller) { controller.enqueue(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])); },
      cancel,
    });
    const headers = new Headers();
    if (range) headers.set('Content-Range', 'bytes 0-7/42');
    fetchMock.mockResolvedValue(new Response(body, { status, headers }));
    await expect(api.readMediaFile('demo', '/a.png', { kind: 'image', onProgress }))
      .rejects.toBeInstanceOf(IncompleteReadError);
    expect(cancel).toHaveBeenCalledOnce();
    expect(onProgress).not.toHaveBeenCalled();
  });

  it('PDF 直接返回完整 ArrayBuffer，进度为各块累计字节数，列表旧大小不影响结果', async () => {
    streamedResponse(['%P', 'DF-', '1.7'], { 'X-File-Size': '8', 'X-File-Binary': 'true' });
    const progress: number[] = [];
    const result = await api.readMediaFile('demo', '/a.PDF', {
      kind: 'pdf', size: 3, onProgress: (loaded) => progress.push(loaded),
    });
    expect(fetchMock.mock.calls[0][0]).toContain('max_bytes=104857601');
    expect(progress).toEqual([2, 5, 8]);
    if (result.kind !== 'pdf') throw new Error('预期 PDF');
    expect(result.bytes).toBe(8);
    expect(result.buffer).toBeInstanceOf(ArrayBuffer);
    expect(new TextDecoder().decode(result.buffer)).toBe('%PDF-1.7');
  });

  it('令牌缺失不发请求', async () => {
    setConnectionConfig({ backendBaseUrl: DEFAULT_BACKEND_BASE_URL, token: '' });
    await expect(readPdf()).rejects.toBeInstanceOf(ConnectionNotConfiguredError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('已知超限均不发请求，传入更大的上限不能绕过硬上限', async () => {
    await expect(api.readMediaFile('demo', '/a.png', {
      kind: 'image', size: IMAGE_PREVIEW_MAX_BYTES + 1, maxBytes: PDF_PREVIEW_MAX_BYTES,
    })).rejects.toMatchObject({ name: 'MediaTooLargeError', byteLimit: IMAGE_PREVIEW_MAX_BYTES });
    await expect(api.readMediaFile('demo', '/a.pdf', {
      kind: 'pdf', size: PDF_PREVIEW_MAX_BYTES + 1,
    })).rejects.toBeInstanceOf(MediaTooLargeError);
    await expect(api.readMediaFile('demo', '/a.pdf', { ...pdfOptions, size: 9 }))
      .rejects.toBeInstanceOf(MediaTooLargeError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    { 'X-File-Size': '9', 'X-File-Truncated': 'false' },
    { 'X-File-Size': '4', 'X-File-Truncated': 'TRUE' },
  ])(
    '响应头 %o 表示超限或截断时直接取消，不读正文', async (headers) => {
      const { pull, cancel } = streamedResponse(['%PDF'], headers);
      await expect(readPdf()).rejects.toMatchObject({ name: 'MediaTooLargeError', byteLimit: 8 });
      expect(pull).not.toHaveBeenCalled();
      expect(cancel).toHaveBeenCalledTimes(1);
    },
  );

  it('大小未知，恰好达到上限可返回完整内容，max_bytes 多请求一字节', async () => {
    streamedResponse(['%', 'PDF', '-1.7']);
    const result = await readPdf();
    if (result.kind !== 'pdf') throw new Error('预期 PDF');
    expect(result.bytes).toBe(8);
    expect(new TextDecoder().decode(result.buffer)).toBe('%PDF-1.7');
    expect(fetchMock.mock.calls[0][0]).toContain('&max_bytes=9');
  });

  it.each([null, '8', 'invalid'])('流中第 9 字节立即取消，不能返回前 8 字节（声明 %s）', async (size) => {
    const { pull, cancel } = streamedResponse(['%PDF-1.7', 'x', 'more'],
      size === null ? {} : { 'X-File-Size': size });
    await expect(readPdf()).rejects.toBeInstanceOf(MediaTooLargeError);
    expect(pull).toHaveBeenCalledTimes(2);
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it.each(['5', '3', '0'])('完整签名也不能掩盖长度不符（声明 %s，实收 4）', async (size) => {
    streamedResponse(['%PDF'], { 'X-File-Size': size });
    await expect(readPdf()).rejects.toBeInstanceOf(IncompleteReadError);
  });

  it('无正文时仍检查声明长度', async () => {
    fetchMock.mockResolvedValue(new Response(null, { headers: { 'X-File-Size': '4' } }));
    await expect(readPdf()).rejects.toBeInstanceOf(IncompleteReadError);
  });

  it('扩展名与候选类型不符时拒绝请求，图片子类型不符时拒绝返回 Blob', async () => {
    await expect(api.readMediaFile('demo', '/a.svg', { kind: 'image' }))
      .rejects.toBeInstanceOf(MediaFormatError);
    expect(fetchMock).not.toHaveBeenCalled();
    streamedResponse(['GIF89a']);
    await expect(api.readMediaFile('demo', '/a.png', { kind: 'image' }))
      .rejects.toBeInstanceOf(MediaFormatError);
  });

  it('请求前已取消，直接返回 AbortError', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(api.readMediaFile('demo', '/a.pdf', { ...pdfOptions, signal: controller.signal }))
      .rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('等待响应头时取消，保留 AbortError 语义', async () => {
    const controller = new AbortController();
    fetchMock.mockImplementation(() => {
      controller.abort();
      return Promise.reject(new DOMException('cancelled', 'AbortError'));
    });
    await expect(api.readMediaFile('demo', '/a.pdf', { ...pdfOptions, signal: controller.signal }))
      .rejects.toMatchObject({ name: 'AbortError' });
  });

  it('收到有效签名后取消，释放 reader，不交付部分数据或创建 URL', async () => {
    const { cancel } = streamedResponse(['GIF89a'], {}, true);
    const controller = new AbortController();
    const create = vi.spyOn(URL, 'createObjectURL');
    try {
      await expect(api.readMediaFile('demo', '/a.gif', {
        kind: 'image', signal: controller.signal, onProgress: () => controller.abort(),
      })).rejects.toMatchObject({ name: 'AbortError' });
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(create).not.toHaveBeenCalled();
    } finally {
      create.mockRestore();
    }
  });

  it('流读取中断时原样拒绝，不能把已收到的签名当成成功结果', async () => {
    const error = new TypeError('stream interrupted');
    const body = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new TextEncoder().encode('%PDF')); },
      pull(controller) { controller.error(error); },
    });
    fetchMock.mockResolvedValue(new Response(body));
    await expect(readPdf()).rejects.toBe(error);
  });

  it('进度回调抛错会取消 reader，清理失败也保留原错误', async () => {
    const { cancel } = streamedResponse(['%PDF'], {}, true);
    cancel.mockRejectedValue(new Error('连接已关闭'));
    const error = new Error('进度回调失败');
    await expect(api.readMediaFile('demo', '/a.pdf', {
      ...pdfOptions, onProgress: () => { throw error; },
    })).rejects.toBe(error);
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('非法 maxBytes 不能绕过流式限制', async () => {
    for (const maxBytes of [-1, 0.5, NaN, Infinity]) {
      await expect(api.readMediaFile('demo', '/a.pdf', { kind: 'pdf', maxBytes }))
        .rejects.toBeInstanceOf(RangeError);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([401, 403, 404, 500])('HTTP %i 保留 ApiError 状态码和 detail', async (status) => {
    fetchMock.mockResolvedValue(jsonResponse({ detail: '读取失败' }, status));
    await expect(readPdf()).rejects.toMatchObject({ name: 'ApiError', status, message: '读取失败' });
  });

  it('网络异常沿用 ApiError 状态码 0', async () => {
    fetchMock.mockRejectedValue(new TypeError('network error'));
    await expect(readPdf()).rejects.toMatchObject({ name: 'ApiError', status: 0 });
  });
});

describe('镜像缓存清单接口', () => {
  /** 一份够用的清单响应。 */
  function cachePayload(): unknown {
    return {
      generated_at: '2026-11-15T06:00:00+00:00',
      images: [
        {
          repo: 'library/nginx',
          tags: ['1.27', 'latest'],
          digest: 'sha256:aa27bb3390799fefbf6b0ea27ff75b6b44d21beb6f8be93919fedcb0e60b3ea2',
          total_size_bytes: 187432,
          cached_at: '2026-11-15T05:58:00+00:00',
        },
      ],
      total_files: 140,
      blob_files: 135,
      skipped_files: 5,
    };
  }

  it('请求 json 格式端点，带既有 Authorization 头（完整令牌，无新增令牌逻辑）', async () => {
    fetchMock.mockResolvedValue(jsonResponse(cachePayload()));

    const payload = await api.cacheImages();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${DEFAULT_BACKEND_BASE_URL}/api/proxy/cache/images?format=json`);
    expect((init.headers as Headers).get('Authorization')).toBe('Bearer sbx_test');
    // 响应体原样透传（蛇形命名，前端不做转换）。
    expect(payload.generated_at).toBe('2026-11-15T06:00:00+00:00');
    expect(payload.images).toHaveLength(1);
    expect(payload.images[0].tags).toEqual(['1.27', 'latest']);
    expect(payload.total_files).toBe(140);
  });

  it('tags=only 视图：URL 带 tags=only（只取标签列表非空的条目）', async () => {
    fetchMock.mockResolvedValue(jsonResponse(cachePayload()));

    await api.cacheImages({ tagsOnly: true });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      `${DEFAULT_BACKEND_BASE_URL}/api/proxy/cache/images?format=json&tags=only`,
    );
  });

  it('不带参数时不带 tags（缺省视图与既有行为一致）', async () => {
    fetchMock.mockResolvedValue(jsonResponse(cachePayload()));

    await api.cacheImages();

    const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${DEFAULT_BACKEND_BASE_URL}/api/proxy/cache/images?format=json`);
  });

  it('后端 503：取固定中文文案与状态码（不静默回空清单由端点负责）', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(
        { detail: '镜像缓存清单不可用（缓存扫描失败或超时），请稍后重试' },
        503,
      ),
    );

    await expect(api.cacheImages()).rejects.toMatchObject({
      name: 'ApiError',
      message: '镜像缓存清单不可用（缓存扫描失败或超时），请稍后重试',
      status: 503,
    });
  });

  it('令牌缺失：一个请求都不发', async () => {
    setConnectionConfig({ backendBaseUrl: DEFAULT_BACKEND_BASE_URL, token: '' });

    await expect(api.cacheImages()).rejects.toBeInstanceOf(ConnectionNotConfiguredError);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('注入副本刷新接口', () => {
  /**
   * 204 响应：**故意不带 `json`**。
   *
   * 接口层若试图解析正文就会抛异常——成功路径必须**不碰响应体**。
   */
  function noContentResponse(): Response {
    return { ok: true, status: 204 } as unknown as Response;
  }

  it('POST 到刷新端点：路径带条目标识，不带查询参数', async () => {
    fetchMock.mockResolvedValue(noContentResponse());

    await api.refreshInjection('demo-01', 'inj-0-0123456789ab');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      `${DEFAULT_BACKEND_BASE_URL}/api/sandboxes/demo-01/injections/inj-0-0123456789ab/refresh`,
    );
    expect(init.method).toBe('POST');
    expect((init.headers as Headers).get('Authorization')).toBe('Bearer sbx_test');
  });

  it('空请求体：路径里的沙箱名与条目标识都做百分号编码', async () => {
    fetchMock.mockResolvedValue(noContentResponse());

    await api.refreshInjection('demo 01', 'inj 0/abc');

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      `${DEFAULT_BACKEND_BASE_URL}/api/sandboxes/demo%2001/injections/inj%200%2Fabc/refresh`,
    );
    // **不发请求体**（服务端对非空 body 一律 400），也不带任何查询参数。
    expect(init.body).toBeUndefined();
    expect(url).not.toContain('?');
    expect((init.headers as Headers).get('Content-Type')).toBeNull();
  });

  it('成功 204：不解析正文（响应体压根没给 json）', async () => {
    fetchMock.mockResolvedValue(noContentResponse());

    await expect(api.refreshInjection('demo-01', 'inj-0-0123456789ab')).resolves.toBeUndefined();
  });

  it('失败：保留安全的 detail 文案与状态码（含「可能部分更新」）', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ detail: '刷新写入阶段失败，副本可能部分更新，请修正后重试' }, 500),
    );

    await expect(api.refreshInjection('demo-01', 'inj-0-0123456789ab')).rejects.toMatchObject({
      name: 'ApiError',
      message: '刷新写入阶段失败，副本可能部分更新，请修正后重试',
      status: 500,
    });
  });

  it('令牌缺失：一个请求都不发', async () => {
    setConnectionConfig({ backendBaseUrl: DEFAULT_BACKEND_BASE_URL, token: '' });

    await expect(api.refreshInjection('demo-01', 'inj-0-0123456789ab')).rejects.toBeInstanceOf(
      ConnectionNotConfiguredError,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
