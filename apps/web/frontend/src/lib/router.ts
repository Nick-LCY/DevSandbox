/**
 * 本轮新增手机端全屏路由：`#/sandboxes`（沙箱列表）与 `#/settings`（设置页）；`#/sandboxes/<沙箱名>[/<会话标识>]` 仍是沙箱终端子级路由。设备分叉以视口宽度 `1024px` 为界：`<1024px` 渲染手机全屏页，`≥1024px` 保持桌面组件状态；桌面端解析到这两条新增地址后用 `replaceState` 归一化回 `#/`，桌面抽屉与设置仍不入路由。
 *
 * 为什么用哈希而不是路径路由：路径路由的深链接（如 `/sandboxes/demo`）在
 * 静态托管下没有服务端回退规则，会直接 404。哈希路由不依赖服务端回退规则，
 * 刷新与直接粘贴链接都能落到同一个页面。
 */

import { useCallback, useEffect, useSyncExternalStore } from 'react';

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
const MAX_ROUTE_STACK_SIZE = 20;
const RETURN_FALLBACK_DELAY_MS = 800;

function isFullscreenRoute(route: ConsoleRoute): boolean {
  return FULLSCREEN_ROUTE_NAMES.has(route.name);
}

/**
 * 解析后的路由才是返回链的身份。非规范百分号编码（例如 `%2fb`）仍是
 * 合法的沙箱地址；只有确实无法识别的地址才被当作未知地址忽略。
 */
function isKnownRouteHash(hash: string): boolean {
  const route = parseRoute(hash);
  if (route.name === 'workbench') {
    return hash === WORKBENCH_HASH;
  }
  return routeToHash(route) !== WORKBENCH_HASH;
}

function sameRoute(left: ConsoleRoute, right: ConsoleRoute): boolean {
  return routeToHash(left) === routeToHash(right);
}

let cachedHash: string | null = null;
let cachedRoute: ConsoleRoute = { name: 'workbench' };
let cachedViewportMode: ReturnType<typeof getViewportMode> | null = null;
let recentRouteStack: ConsoleRoute[] = [];
let consumeNextHashAsReturn = false;
let returnFallbackTimer: number | null = null;
let lastObservedHash: string | null = null;
let routeStackListenerInstalled = false;
const routeSubscribers = new Set<() => void>();

function clearReturnFallbackTimer(): void {
  if (returnFallbackTimer !== null) {
    window.clearTimeout(returnFallbackTimer);
    returnFallbackTimer = null;
  }
}

function clearRouteCache(): void {
  cachedHash = null;
  cachedRoute = { name: 'workbench' };
  cachedViewportMode = null;
}

function notifyRouteSubscribers(): void {
  for (const subscriber of routeSubscribers) {
    subscriber();
  }
}

function pushRoute(route: ConsoleRoute): void {
  const top = recentRouteStack.at(-1);
  if (top !== undefined && sameRoute(top, route)) {
    return;
  }
  recentRouteStack.push(route);
  if (recentRouteStack.length > MAX_ROUTE_STACK_SIZE) {
    recentRouteStack.splice(0, recentRouteStack.length - MAX_ROUTE_STACK_SIZE);
  }
}

function currentHashFromEvent(event?: HashChangeEvent): string {
  return event?.newURL !== undefined && event.newURL.length > 0
    ? new URL(event.newURL, window.location.href).hash
    : window.location.hash;
}

function reconcileRouteStack(event?: HashChangeEvent): void {
  const hash = currentHashFromEvent(event);
  // jsdom / browsers may deliver an already queued event after reset or after a
  // manual test event. It describes no new route and must not consume a return.
  if (hash === lastObservedHash) {
    return;
  }
  clearReturnFallbackTimer();
  if (consumeNextHashAsReturn) {
    consumeNextHashAsReturn = false;
    lastObservedHash = hash;
    return;
  }
  if (isKnownRouteHash(hash)) {
    pushRoute(parseRoute(hash));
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

function normalizeDesktopFullscreenRoute(route: ConsoleRoute): ConsoleRoute {
  if (!isFullscreenRoute(route) || getViewportMode() !== 'desktop') {
    return route;
  }
  window.history.replaceState(window.history.state, '', WORKBENCH_HASH);
  recentRouteStack = [];
  consumeNextHashAsReturn = false;
  clearReturnFallbackTimer();
  lastObservedHash = WORKBENCH_HASH;
  clearRouteCache();
  return { name: 'workbench' };
}

function getSnapshot(): ConsoleRoute {
  const hash = window.location.hash;
  const viewportMode = getViewportMode();
  if (hash !== cachedHash || viewportMode !== cachedViewportMode) {
    cachedHash = hash;
    cachedViewportMode = viewportMode;
    const parsedRoute = parseRoute(hash);
    // Snapshot 只读 URL；桌面归一化由 useRoute 的 effect 完成，手机必须保留
    // 两条全屏路由，不能在这里吞掉它们。
    cachedRoute =
      viewportMode === 'desktop' && isFullscreenRoute(parsedRoute)
        ? { name: 'workbench' }
        : parsedRoute;
  }
  return cachedRoute;
}

function subscribe(onChange: () => void): () => void {
  ensureRouteStackListener();
  routeSubscribers.add(onChange);
  window.addEventListener('hashchange', onChange);
  return () => {
    routeSubscribers.delete(onChange);
    window.removeEventListener('hashchange', onChange);
  };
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

function armReturnFallback(): void {
  clearReturnFallbackTimer();
  returnFallbackTimer = window.setTimeout(() => {
    returnFallbackTimer = null;
    if (!consumeNextHashAsReturn) {
      return;
    }
    const route = parseRoute(window.location.hash);
    consumeNextHashAsReturn = false;
    if (isFullscreenRoute(route)) {
      recentRouteStack = [];
      window.history.replaceState(window.history.state, '', WORKBENCH_HASH);
      lastObservedHash = WORKBENCH_HASH;
      clearRouteCache();
      notifyRouteSubscribers();
    }
  }, RETURN_FALLBACK_DELAY_MS);
}

export function resetRouteHistory(): void {
  recentRouteStack = [];
  consumeNextHashAsReturn = false;
  clearReturnFallbackTimer();
  clearRouteCache();
  lastObservedHash = typeof window === 'undefined' ? null : window.location.hash;
}

/** 当前手机全屏页是否有已由应用写入的可退路由。 */
export function canGoBackFromMobileFullscreen(): boolean {
  return recentRouteStack.length > 0;
}

/**
 * 关闭手机全屏页：栈顶是当前应用内路由，弹出后消费下一次 history.back 的
 * hashchange。没有栈时用 replaceState 回首页，避免直达全屏页再回到站外页面。
 */
export function closeMobileFullscreenRoute(): void {
  ensureRouteStackListener();
  if (recentRouteStack.length > 0) {
    recentRouteStack.pop();
    consumeNextHashAsReturn = true;
    armReturnFallback();
    window.history.back();
    return;
  }
  recentRouteStack = [];
  consumeNextHashAsReturn = false;
  clearReturnFallbackTimer();
  window.history.replaceState(window.history.state, '', WORKBENCH_HASH);
  lastObservedHash = WORKBENCH_HASH;
  clearRouteCache();
  notifyRouteSubscribers();
}

/** 当前路由。哈希变化时组件重渲染。 */
export function useRoute(): ConsoleRoute {
  const route = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  useEffect(() => {
    // getSnapshot 保持纯读；真正的桌面 URL 归一化发生在订阅后的 effect 中。
    const normalize = (): void => {
      normalizeDesktopRoute();
    };
    normalize();
    window.addEventListener('hashchange', normalize);
    return () => window.removeEventListener('hashchange', normalize);
  }, [route]);
  return route;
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
    const next = routeToHash(route);
    if (window.location.hash === next) {
      return;
    }
    const currentHash = window.location.hash;
    if (isKnownRouteHash(currentHash)) {
      pushRoute(parseRoute(currentHash));
    }
    window.location.hash = next;
  }, []);
}
