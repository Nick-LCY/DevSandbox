/**
 * 客户端版本与构建信息，以及与服务端的接口版本兼容判定。
 *
 * **版本号与构建短哈希由构建期注入**（`vite.config.ts` 的 `define`）：版本号
 * 取 `package.json` 的 `version`（与发布 tag 同版本统一更新），构建短哈希取
 * 环境变量 `SANDBOX_BUILD`（与后端同一个变量名）。单元测试不经过 vite 的
 * `define`，此时落到兜底占位值（不报错）。
 *
 * **兼容判定只认接口版本**（服务端的 `api_version`）：不按构建号、发布时间或
 * 版本号字符串猜。三种结论：
 *
 * - `compatible`：接口版本在客户端支持集合里；
 * - `unknown`：服务端没给 `api_version`（历史后端，含 0.1.0）——**信息缺失，
 *   降级展示，不据此报错**，但结论照样明确写在界面上（本客户端不为历史
 *   0.1.0 后端提供专门兼容）；
 * - `incompatible`：接口版本不在客户端支持集合里——明确提示，不静默通过。
 */
import type { HealthResponse } from '../api/types';
import { normalizeBaseUrl } from './connection';

/** 客户端支持的接口版本（与服务端 `api_version` 口径一致）。 */
export const CLIENT_API_VERSION = 1;

/** 客户端支持的接口版本集合（兼容判定按这个集合判，不按版本号字符串）。 */
export const SUPPORTED_API_VERSIONS: readonly number[] = [CLIENT_API_VERSION];

/** 构建期没注入版本号时的占位值。 */
export const FALLBACK_CLIENT_VERSION = '0.0.0-dev';

/** 构建期没注入构建短哈希时的占位值。 */
export const FALLBACK_CLIENT_BUILD = 'dev';

/** 一份版本信息（客户端与服务端同形）。 */
export interface VersionInfo {
  /** 版本号（不含 `v` 前缀）；没有时为空串。 */
  version: string;
  /** 构建短哈希；没有时为空串。 */
  build: string;
}

/** 服务端报上来的版本信息（字段缺失时降级，不报错）。 */
export interface ServerVersionInfo extends VersionInfo {
  /** 服务端接口版本；缺失或不是整数时为 null（= 未知）。 */
  apiVersion: number | null;
}

/**
 * 进程内最近一次拿到的服务端版本信息。
 *
 * **为什么缓存**：健康检查本来就在跑（工作台侧栏常驻轮询），设置页要展示的
 * 服务端版本直接读这份缓存——不必为开一次设置再打一次健康检查。与
 * `src/lib/connection.ts` 的连接配置缓存同一套口径（进程内共享，不落盘）。
 */
let lastServerVersionInfo: ServerVersionInfo | null = null;
let lastServerVersionBackendBaseUrl: string | null = null;

/** 缓存变化的订阅者（设置页的版本展示靠它跟着更新）。 */
const serverVersionListeners = new Set<() => void>();

/** 两份服务端版本信息是否相同（相同就不通知订阅者，避免无谓重渲染）。 */
function sameServerVersionInfo(a: ServerVersionInfo | null, b: ServerVersionInfo | null): boolean {
  if (a === b) {
    return true;
  }
  if (!a || !b) {
    return false;
  }
  return a.version === b.version && a.build === b.build && a.apiVersion === b.apiVersion;
}

/** 记下最近一次拿到的服务端版本信息（健康检查成功后调用）。 */
export function recordServerVersionInfo(
  info: ServerVersionInfo | null,
  backendBaseUrl: string | null = null,
): void {
  const normalizedBaseUrl = backendBaseUrl === null ? null : normalizeBaseUrl(backendBaseUrl);
  if (
    sameServerVersionInfo(lastServerVersionInfo, info) &&
    lastServerVersionBackendBaseUrl === normalizedBaseUrl
  ) {
    return;
  }
  lastServerVersionInfo = info;
  lastServerVersionBackendBaseUrl = normalizedBaseUrl;
  for (const listener of [...serverVersionListeners]) {
    listener();
  }
}

/** 最近一次版本；传入当前后端基址时，只返回来自该后端的信息。 */
export function lastKnownServerVersionInfo(
  backendBaseUrl?: string,
): ServerVersionInfo | null {
  if (
    backendBaseUrl !== undefined &&
    (lastServerVersionBackendBaseUrl === null ||
      normalizeBaseUrl(backendBaseUrl) !== lastServerVersionBackendBaseUrl)
  ) {
    return null;
  }
  return lastServerVersionInfo;
}

/**
 * 订阅服务端版本信息的变化。
 *
 * 返回退订函数。设置页用 `useSyncExternalStore` 订阅它：工作台的健康轮询
 * 拿到新版本时，设置页的版本展示跟着更新，不必重开设置。
 */
export function subscribeServerVersionInfo(listener: () => void): () => void {
  serverVersionListeners.add(listener);
  return () => {
    serverVersionListeners.delete(listener);
  };
}

/** 兼容判定结论。 */
export type Compatibility =
  /** 接口版本对得上。 */
  | { state: 'compatible'; apiVersion: number }
  /** 服务端没给接口版本：无法确认（降级展示，不报错）。 */
  | { state: 'unknown'; message: string }
  /** 接口版本对不上：明确提示。 */
  | { state: 'incompatible'; apiVersion: number; message: string };

/** 客户端自身的版本与构建信息。 */
export function readClientVersionInfo(): VersionInfo {
  const injectedVersion =
    typeof __CONSOLE_VERSION__ === 'string' ? __CONSOLE_VERSION__.trim() : '';
  const injectedBuild = typeof __CONSOLE_BUILD__ === 'string' ? __CONSOLE_BUILD__.trim() : '';
  return {
    version: injectedVersion === '' ? FALLBACK_CLIENT_VERSION : injectedVersion,
    build: injectedBuild === '' ? FALLBACK_CLIENT_BUILD : injectedBuild,
  };
}

/**
 * 从健康检查响应里读出服务端的版本信息。
 *
 * **字段缺失一律降级**：版本号 / 构建短哈希缺失取空串，接口版本缺失取
 * null（= 未知）。缺字段不是错误，是「服务端没这些信息」。
 */
export function readServerVersionInfo(
  health: HealthResponse | null | undefined,
): ServerVersionInfo {
  const version = typeof health?.version === 'string' ? health.version.trim() : '';
  const build = typeof health?.build === 'string' ? health.build.trim() : '';
  const apiVersion =
    typeof health?.api_version === 'number' && Number.isInteger(health.api_version)
      ? health.api_version
      : null;
  return { version, build, apiVersion };
}

/**
 * 按接口版本判定兼容。
 *
 * **只认接口版本**：不按构建号、发布时间或版本号字符串猜兼容——那些口径在
 * 跨版本组合下没有稳定含义。
 */
export function evaluateCompatibility(server: ServerVersionInfo): Compatibility {
  if (server.apiVersion === null) {
    return {
      state: 'unknown',
      message:
        '服务端未提供接口版本（api_version），无法确认兼容性；本客户端不为 0.1.0 等历史后端提供专门兼容。',
    };
  }
  if (!SUPPORTED_API_VERSIONS.includes(server.apiVersion)) {
    return {
      state: 'incompatible',
      apiVersion: server.apiVersion,
      message: `接口版本不兼容：客户端支持接口版本 ${SUPPORTED_API_VERSIONS.join('、')}，服务端为 ${server.apiVersion}。请升级客户端以支持该服务端接口，或升级服务端以匹配当前客户端。`,
    };
  }
  return { state: 'compatible', apiVersion: server.apiVersion };
}

/** 版本号展示：`v0.7.0`；没有版本号时 `未知版本`。 */
export function formatVersion(version: string): string {
  const text = version.trim();
  return text === '' ? '未知版本' : `v${text}`;
}

/** 构建短哈希展示：`构建 abc1234`；没有构建信息时 `构建未知`。 */
export function formatBuild(build: string): string {
  const text = build.trim();
  return text === '' ? '构建未知' : `构建 ${text}`;
}

/** 版本 + 构建的一行展示：`v0.7.0（构建 abc1234）`；没有构建信息时只给版本。 */
export function formatVersionInfo(info: VersionInfo): string {
  const version = formatVersion(info.version);
  const build = info.build.trim();
  return build === '' ? version : `${version}（${formatBuild(build)}）`;
}

/**
 * 侧栏健康自检的一行文案（版本与接口版本都在里头）。
 *
 * - 兼容：`服务正常（v0.7.0 · 构建 abc1234 · 接口 1）`
 * - 未知：`服务正常（v0.7.0 · 接口版本未知）`
 *
 * 不兼容时**不用这行**：那条路径直接给兼容结论（见 `evaluateCompatibility`）。
 */
export function describeServiceVersion(
  server: ServerVersionInfo,
  compatibility: Compatibility,
): string {
  const parts: string[] = [formatVersion(server.version)];
  const build = server.build.trim();
  if (build !== '') {
    parts.push(formatBuild(build));
  }
  if (compatibility.state === 'compatible') {
    parts.push(`接口 ${compatibility.apiVersion}`);
  } else {
    parts.push('接口版本未知');
  }
  return `服务正常（${parts.join(' · ')}）`;
}
