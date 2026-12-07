// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  canGoBackFromMobileFullscreen,
  closeMobileFullscreenRoute,
  normalizeDesktopRoute,
  parseRoute,
  resetRouteHistory,
  routeToHash,
  sandboxHash,
  useNavigate,
  useRoute,
} from './router';

beforeEach(() => {
  window.history.replaceState({}, '', '#/');
  resetRouteHistory();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('parseRoute', () => {
  it('空地址落到工作台', () => {
    expect(parseRoute('')).toEqual({ name: 'workbench' });
    expect(parseRoute('#/')).toEqual({ name: 'workbench' });
  });

  it('两条手机全屏地址是单段路由，沙箱子级仍继续解析', () => {
    expect(parseRoute('#/sandboxes')).toEqual({ name: 'sandboxes' });
    expect(parseRoute('#/settings')).toEqual({ name: 'settings' });
    expect(parseRoute('#/sandboxes/demo-01/extra/parts')).toEqual({ name: 'workbench' });
  });

  it('未知地址与旧地址仍落到工作台', () => {
    expect(parseRoute('#/new')).toEqual({ name: 'workbench' });
    expect(parseRoute('#/unknown/path')).toEqual({ name: 'workbench' });
  });

  it('带沙箱名：没有终端标签', () => {
    expect(parseRoute('#/sandboxes/demo-01')).toEqual({
      name: 'workbench-sandbox',
      sandboxName: 'demo-01',
      sessionId: null,
    });
  });

  it('带沙箱名与终端会话标识', () => {
    expect(parseRoute('#/sandboxes/demo-01/sess-42')).toEqual({
      name: 'workbench-sandbox',
      sandboxName: 'demo-01',
      sessionId: 'sess-42',
    });
  });

  it('名字与会话标识里的百分号编码会被解开', () => {
    expect(parseRoute('#/sandboxes/a%2Fb')).toEqual({
      name: 'workbench-sandbox',
      sandboxName: 'a/b',
      sessionId: null,
    });
    expect(parseRoute('#/sandboxes/demo/ses%2F1')).toEqual({
      name: 'workbench-sandbox',
      sandboxName: 'demo',
      sessionId: 'ses/1',
    });
  });

  it('畸形百分号编码不会抛异常，退回工作台', () => {
    // decodeURIComponent('%') 抛 URIError；解析路由的调用栈直通 React 渲染，
    // 抛出去就是整站白屏。
    expect(() => parseRoute('#/sandboxes/%')).not.toThrow();
    expect(parseRoute('#/sandboxes/%')).toEqual({ name: 'workbench' });
    expect(parseRoute('#/sandboxes/%E4%B8%AD%E6%96')).toEqual({ name: 'workbench' });
    expect(parseRoute('#/sandboxes/a%zz')).toEqual({ name: 'workbench' });
    expect(parseRoute('#/sandboxes/demo/%')).toEqual({ name: 'workbench' });
    expect(parseRoute('#/sandboxes/demo/a%zz')).toEqual({ name: 'workbench' });
  });
});

describe('routeToHash', () => {
  it('路由与哈希一一对应', () => {
    expect(routeToHash({ name: 'workbench' })).toBe('#/');
    expect(routeToHash({ name: 'sandboxes' })).toBe('#/sandboxes');
    expect(routeToHash({ name: 'settings' })).toBe('#/settings');
    expect(
      routeToHash({ name: 'workbench-sandbox', sandboxName: 'demo-01', sessionId: null }),
    ).toBe('#/sandboxes/demo-01');
    expect(
      routeToHash({ name: 'workbench-sandbox', sandboxName: 'demo-01', sessionId: 's1' }),
    ).toBe('#/sandboxes/demo-01/s1');
  });

  it('会话标识为空串时按「没有标签」处理', () => {
    expect(
      routeToHash({ name: 'workbench-sandbox', sandboxName: 'demo-01', sessionId: '' }),
    ).toBe('#/sandboxes/demo-01');
  });
});

describe('sandboxHash', () => {
  it('不带会话标识时就是沙箱地址', () => {
    expect(sandboxHash('demo_01')).toBe('#/sandboxes/demo_01');
  });

  it('传 null 与不传等价', () => {
    expect(sandboxHash('demo_01', null)).toBe(sandboxHash('demo_01'));
    expect(sandboxHash('demo_01', null)).toBe('#/sandboxes/demo_01');
  });

  it('带会话标识时拼上第三段', () => {
    expect(sandboxHash('demo_01', 'sess-1')).toBe('#/sandboxes/demo_01/sess-1');
  });

  it('与 parseRoute 互为逆运算', () => {
    expect(parseRoute(sandboxHash('demo_01'))).toEqual({
      name: 'workbench-sandbox',
      sandboxName: 'demo_01',
      sessionId: null,
    });
    expect(parseRoute(sandboxHash('demo_01', 'sess-1'))).toEqual({
      name: 'workbench-sandbox',
      sandboxName: 'demo_01',
      sessionId: 'sess-1',
    });
  });

  it('名字里的特殊字符会被编码后再解析回来', () => {
    const hash = sandboxHash('a/b c');
    expect(hash).toBe('#/sandboxes/a%2Fb%20c');
    expect(parseRoute(hash)).toEqual({
      name: 'workbench-sandbox',
      sandboxName: 'a/b c',
      sessionId: null,
    });
  });
});

describe('useNavigate', () => {
  it('把路由写进地址栏哈希', () => {
    window.location.hash = '#/';
    const { result } = renderHook(() => useNavigate());

    act(() => {
      result.current({
        name: 'workbench-sandbox',
        sandboxName: 'demo-01',
        sessionId: 'sess-42',
      });
    });

    expect(window.location.hash).toBe('#/sandboxes/demo-01/sess-42');
  });

  it('写进去的哈希是合法地址，能原样解析回同一个路由', () => {
    window.location.hash = '#/';
    const { result } = renderHook(() => useNavigate());
    const route = {
      name: 'workbench-sandbox' as const,
      sandboxName: 'a/b c',
      sessionId: 'ses/1',
    };

    act(() => {
      result.current(route);
    });

    // 名字里的斜杠被编码成一个路径段，不会把地址拆成三段。
    expect(window.location.hash).toBe('#/sandboxes/a%2Fb%20c/ses%2F1');
    expect(parseRoute(window.location.hash)).toEqual(route);
  });

  it('跳到工作台首页：哈希回到 #/', () => {
    window.location.hash = '#/sandboxes/demo-01';
    const { result } = renderHook(() => useNavigate());

    act(() => {
      result.current({ name: 'workbench' });
    });

    expect(window.location.hash).toBe('#/');
  });
});

describe('desktop normalization and mobile fullscreen close', () => {
  it('桌面解析新增全屏地址时 replaceState 回到工作台', () => {
    vi.stubGlobal('matchMedia', (query: string) =>
      ({ matches: query === '(width < 1024px)' ? false : false }) as MediaQueryList,
    );
    window.history.replaceState({}, '', '#/settings');
    const replaceState = vi.spyOn(window.history, 'replaceState');

    expect(normalizeDesktopRoute()).toEqual({ name: 'workbench' });
    expect(window.location.hash).toBe('#/');
    expect(replaceState).toHaveBeenCalledWith(expect.anything(), '', '#/');
    replaceState.mockRestore();
  });

  it('useRoute 在桌面读取全屏地址时也只返回工作台', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }) as MediaQueryList);
    window.history.replaceState({}, '', '#/sandboxes');
    const { result } = renderHook(() => useRoute());

    expect(result.current).toEqual({ name: 'workbench' });
    expect(window.location.hash).toBe('#/');
  });

  it('手机应用导航保留前驱，关闭时优先 history.back', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }) as MediaQueryList);
    window.history.replaceState({}, '', '#/sandboxes/demo-01/sess-1');
    const { result } = renderHook(() => useNavigate());
    act(() => {
      result.current({ name: 'sandboxes' });
      result.current({ name: 'settings' });
    });

    expect(canGoBackFromMobileFullscreen()).toBe(true);
    const back = vi.spyOn(window.history, 'back').mockImplementation(() => {});
    closeMobileFullscreenRoute();
    expect(back).toHaveBeenCalledTimes(1);
    expect(window.location.hash).toBe('#/settings');
    back.mockRestore();
  });

  it('手机全屏直达且没有应用前驱时 replaceState 到首页', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }) as MediaQueryList);
    window.history.replaceState({}, '', '#/settings');
    const replaceState = vi.spyOn(window.history, 'replaceState');

    closeMobileFullscreenRoute();

    expect(replaceState).toHaveBeenCalledWith(expect.anything(), '', '#/');
    expect(window.location.hash).toBe('#/');
    replaceState.mockRestore();
  });
});
