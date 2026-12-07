/**
 * 本轮新增手机端全屏路由：`#/sandboxes`（沙箱列表）与 `#/settings`（设置页）；`#/sandboxes/<沙箱名>[/<会话标识>]` 仍是沙箱终端子级路由。设备分叉以视口宽度 `1024px` 为界：`<1024px` 渲染手机全屏页，`≥1024px` 保持桌面组件状态；桌面端解析到这两条新增地址后用 `replaceState` 归一化回 `#/`，桌面抽屉与设置仍不入路由。
 *
 * 为什么用哈希而不是路径路由：路径路由的深链接（如 `/sandboxes/demo`）在
 * 静态托管下没有服务端回退规则，会直接 404。哈希路由不依赖服务端回退规则，
 * 刷新与直接粘贴链接都能落到同一个页面。
 */

import { useCallback, useSyncExternalStore } from 'react';

import { getViewportMode } from './device-branch';

export type ConsoleRoute =
  | { name: 'workbench' }
  | { name: 'sandboxes' }
  | { name: 'settings' }
  | { name: 'workbench-sandbox'; sandboxName: string; sessionId: string | null };

/** 工作台（没选中沙箱）的哈希地址。 */
export const WORKBENCH_HASH = '#/';

/**
 * 把哈希解析成路由。无法识别的地址一律落到工作台。
 *
 * 认识的地址是 `#/`、两条手机全屏页，以及
 * `#/sandboxes/<沙箱名>[/<会话标识>]`。
 * 旧地址和未知地址仍退回工作台；设备分叉不在这里发生。
 */
export function parseRoute(hash: string): ConsoleRoute {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash;
  const path = raw.startsWith('/') ? raw : `/${raw}`;
  const segments = path.split('/').filter((segment) => segment.length > 0);

  if (segments.length === 1 && segments[0] === 'sandboxes') {
    return { name: 'sandboxes' };
  }
  if (segments.length === 1 && segments[0] === 'settings') {
    return { name: 'settings' };
  }
  if (segments.length < 2 || segments.length > 3 || segments[0] !== 'sandboxes') {
    return { name: 'workbench' };
  }

  let sandboxName: string;
  let sessionId: string | null = null;
  try {
    sandboxName = decodeURIComponent(segments[1]);
    if (segments.length === 3) {
      sessionId = decodeURIComponent(segments[2]);
    }
  } catch {
    // 畸形百分号编码（如 `#/sandboxes/%`）会让 decodeURIComponent 抛 URIError。
    // 解析路由的调用栈直通 React 渲染，一个坏地址就会把整站打成白屏，
    // 这里一律退回工作台。
    return { name: 'workbench' };
  }
  return { name: 'workbench-sandbox', sandboxName, sessionId };
}

/** 路由对应的哈希地址。 */
export function routeToHash(route: ConsoleRoute): string {
  if (route.name === 'workbench') {
    return WORKBENCH_HASH;
  }
  if (route.name === 'sandboxes') {
    return '#/sandboxes';
  }
  if (route.name === 'settings') {
    return '#/settings';
  }
  const base = `#/sandboxes/${encodeURIComponent(route.sandboxName)}`;
  if (route.sessionId === null || route.sessionId === '') {
    return base;
  }
  return `${base}/${encodeURIComponent(route.sessionId)}`;
}

/**
 * 沙箱地址（页面内跳转用）。
 *
 * `sessionId` 传 null / undefined / 空串都等价于「不选终端标签」，
 * 地址就是 `#/sandboxes/<沙箱名>`。
 */
export function sandboxHash(name: string, sessionId?: string | null): string {
  return routeToHash({
    name: 'workbench-sandbox',
    sandboxName: name,
    sessionId: sessionId ?? null,
  });
}

const FULLSCREEN_ROUTE_NAMES = new Set<ConsoleRoute['name']>(['sandboxes', 'settings']);

function isFullscreenRoute(route: ConsoleRoute): boolean {
  return FULLSCREEN_ROUTE_NAMES.has(route.name);
}

function isKnownRouteHash(hash: string): boolean {
  const route = parseRoute(hash);
  return routeToHash(route) === hash;
}

let cachedHash: string | null = null;
let cachedRoute: ConsoleRoute = { name: 'workbench' };
let cachedViewportMode: ReturnType<typeof getViewportMode> | null = null;
let recentRouteStack: string[] = [];
let pendingNavigationHashes = new Set<string>();
let pendingHistoryHash: string | null = null;
let lastObservedHash: string | null = null;
let routeStackListenerInstalled = false;

function reconcileRouteStack(event?: HashChangeEvent): void {
  const hash =
    event?.newURL !== undefined && event.newURL.length > 0
      ? new URL(event.newURL, window.location.href).hash
      : window.location.hash;
  if (pendingNavigationHashes.delete(hash)) {
    lastObservedHash = hash;
    return;
  }
  if (pendingHistoryHash === hash) {
    pendingHistoryHash = null;
    lastObservedHash = hash;
    return;
  }
  if (recentRouteStack.at(-1) === hash) {
    recentRouteStack.pop();
  } else {
    // 用户从地址栏或浏览器历史跳到了应用未记录的地址，旧的应用内栈不再可信。
    recentRouteStack = [];
  }
  lastObservedHash = hash;
}

function ensureRouteStackListener(): void {
  if (routeStackListenerInstalled || typeof window === 'undefined') {
    return;
  }
  window.addEventListener('hashchange', reconcileRouteStack);
  routeStackListenerInstalled = true;
}

function observeCurrentHash(): void {
  const hash = window.location.hash;
  if (lastObservedHash !== null && lastObservedHash !== hash) {
    reconcileRouteStack();
  }
  lastObservedHash = hash;
}

function normalizeDesktopFullscreenRoute(route: ConsoleRoute): ConsoleRoute {
  if (!isFullscreenRoute(route) || getViewportMode() !== 'desktop') {
    return route;
  }
  window.history.replaceState(window.history.state, '', WORKBENCH_HASH);
  recentRouteStack = [];
  pendingNavigationHashes.clear();
  pendingHistoryHash = null;
  lastObservedHash = WORKBENCH_HASH;
  return { name: 'workbench' };
}

function getSnapshot(): ConsoleRoute {
  const hash = window.location.hash;
  const viewportMode = getViewportMode();
  if (hash !== cachedHash || viewportMode !== cachedViewportMode) {
    cachedHash = hash;
    cachedViewportMode = viewportMode;
    cachedRoute = normalizeDesktopFullscreenRoute(parseRoute(hash));
    if (cachedRoute.name === 'workbench' && window.location.hash !== cachedHash) {
      cachedHash = window.location.hash;
    }
  }
  lastObservedHash = window.location.hash;
  return cachedRoute;
}

function subscribe(onChange: () => void): () => void {
  ensureRouteStackListener();
  window.addEventListener('hashchange', onChange);
  return () => window.removeEventListener('hashchange', onChange);
}

/**
 * 桌面端读取手机全屏地址时归一化回工作台。解析函数本身保持设备无关，
 * 便于手机渲染层识别两条全屏路由。
 */
export function normalizeDesktopRoute(hash: string = window.location.hash): ConsoleRoute {
  const route = parseRoute(hash);
  if (getViewportMode() !== 'desktop' || !isFullscreenRoute(route)) {
    return route;
  }
  if (hash === window.location.hash) {
    return normalizeDesktopFullscreenRoute(route);
  }
  return { name: 'workbench' };
}

export function resetRouteHistory(): void {
  recentRouteStack = [];
  pendingNavigationHashes.clear();
  pendingHistoryHash = null;
  lastObservedHash = typeof window === 'undefined' ? null : window.location.hash;
}

/** 当前手机全屏页是否有已由应用写入的可退路由。 */
export function canGoBackFromMobileFullscreen(): boolean {
  return recentRouteStack.length > 0;
}

/**
 * 关闭手机全屏页：优先沿应用写入的哈希历史返回，没有可退项才替换到首页。
 * `location.hash` 仍负责产生历史项，浏览器返回也继续由 `hashchange` 驱动。
 */
export function closeMobileFullscreenRoute(): void {
  ensureRouteStackListener();
  observeCurrentHash();
  if (recentRouteStack.length > 0) {
    const previousHash = recentRouteStack.pop();
    pendingHistoryHash = previousHash ?? null;
    window.history.back();
    return;
  }
  recentRouteStack = [];
  pendingNavigationHashes.clear();
  pendingHistoryHash = null;
  window.history.replaceState(window.history.state, '', WORKBENCH_HASH);
  cachedHash = null;
  cachedViewportMode = null;
  lastObservedHash = WORKBENCH_HASH;
}

/** 当前路由。哈希变化时组件重渲染。 */
export function useRoute(): ConsoleRoute {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * 路由跳转：写 `window.location.hash`。
 *
 * 同名沙箱之间切换靠会话标识区分；会话标识本身来自后端（十六进制串），
 * 不含斜号，编码后仍是安全的路径段。
 */
export function useNavigate(): (route: ConsoleRoute) => void {
  return useCallback((route: ConsoleRoute) => {
    ensureRouteStackListener();
    observeCurrentHash();
    const next = routeToHash(route);
    if (window.location.hash === next) {
      return;
    }
    if (isKnownRouteHash(window.location.hash)) {
      recentRouteStack.push(window.location.hash);
    }
    pendingNavigationHashes.add(next);
    lastObservedHash = next;
    window.location.hash = next;
  }, []);
}
