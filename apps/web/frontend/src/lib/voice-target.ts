/**
 * 语音请求的**目标**判定：官方 Worker vs 自托管实例 vs 明确停用。
 *
 * - **官方网页 / 桌面壳**（页面没有 `sandbox-hosting` 标记）：走构建期绝对端点
 *   （官方 Worker），请求体与鉴权口径与既有实现完全一致（**老行为不变**）。
 * - **自托管**（页面带 `sandbox-hosting=self` 标记）：语音由**当前页面所属的
 *   那个后端实例**代发（`/api/voice/stt` 与 `/api/voice/verify`），请求带
 *   **平台 Bearer**（该实例的访问令牌）+ **既有 JSON 请求体**。绝不走官方
 *   Worker，也绝不把令牌发到外域。
 * - **停用**：两种情形 —— 明文 HTTP（非安全上下文，浏览器不提供麦克风能力，
 *   语音密钥还会明文过网），或用户手动切到了**别的**后端实例（语音密钥不能
 *   发给别的实例，平台令牌也会用错）。这两种都**明确停用**并给出原因。
 *
 * 判定口径全部收在这里（纯函数，便于单测）；调用方只负责按结论发请求。
 */

import { getConnectionConfig } from './connection';
import { isSecureContextAvailable } from './browser-capability';
import { isSelfHostedPage, pageOrigin } from './hosting-mode';
import { VOICE_INPUT_EDGE_STT_URL, VOICE_INPUT_EDGE_VERIFY_URL } from './voice-endpoint';

/** 自托管实例上的语音接口路径（与平台 `/api` 前缀下的路由一致）。 */
export const SELF_HOSTED_VOICE_STT_PATH = '/api/voice/stt';
export const SELF_HOSTED_VOICE_VERIFY_PATH = '/api/voice/verify';

/** 语音请求目标。 */
export type VoiceTarget =
  /** 官方 Worker（构建期绝对端点）。 */
  | { kind: 'official'; sttUrl: string; verifyUrl: string }
  /** 自托管实例（当前页面所属的那个后端）。 */
  | {
      kind: 'self-hosted';
      sttUrl: string;
      verifyUrl: string;
      /** 平台访问令牌：作为 `Authorization: Bearer` 发给该实例。 */
      platformToken: string;
    }
  /** 明确停用：附带中文原因（就地展示，不发任何请求）。 */
  | { kind: 'disabled'; reason: string };

/** 判定输入（纯数据，便于单测）。 */
export interface VoiceTargetInput {
  /** 页面是否自托管（`sandbox-hosting=self` 标记）。 */
  selfHosted: boolean;
  /** 页面自身 origin；取不到时为 null。 */
  pageOrigin: string | null;
  /** 当前生效连接配置的后端基址。 */
  backendBaseUrl: string;
  /** 当前生效连接配置的访问令牌。 */
  platformToken: string;
  /** 页面是否处于安全上下文（HTTPS 或回环地址）。 */
  secureContext: boolean;
}

/** 非安全上下文时的停用原因（录音能力不存在，语音密钥还会明文过网）。 */
export const VOICE_INSECURE_CONTEXT_REASON =
  '当前页面不是安全上下文（HTTP），浏览器不提供麦克风能力，语音输入已停用。';

/** 手动切到别的后端实例时的停用原因。 */
export const VOICE_FOREIGN_INSTANCE_REASON =
  '当前连接的后端与本页所在实例不一致，语音输入已停用（语音密钥只发给本页所在的实例）。';

/** 页面 origin 取不到时的停用原因。 */
export const VOICE_UNKNOWN_INSTANCE_REASON =
  '无法确定当前页面所属的后端实例，语音输入已停用。';

/** 尚未配置访问令牌时的停用原因。 */
export const VOICE_MISSING_TOKEN_REASON = '尚未配置访问令牌，语音输入不可用。';

/** 取一个地址的 origin（解析失败返回 null）。 */
export function originOf(baseUrl: string): string | null {
  try {
    const url = new URL(baseUrl);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return null;
    }
    return url.origin;
  } catch {
    return null;
  }
}

/**
 * 按当前形态与当前连接配置判定语音请求目标。
 *
 * **老行为不变**：非自托管形态一律走官方 Worker 的构建期绝对端点，请求体、
 * 鉴权与失败语义都不动。
 */
export function resolveVoiceTarget(input: VoiceTargetInput): VoiceTarget {
  if (!input.selfHosted) {
    return {
      kind: 'official',
      sttUrl: VOICE_INPUT_EDGE_STT_URL,
      verifyUrl: VOICE_INPUT_EDGE_VERIFY_URL,
    };
  }

  if (!input.secureContext) {
    return { kind: 'disabled', reason: VOICE_INSECURE_CONTEXT_REASON };
  }
  if (input.pageOrigin === null) {
    return { kind: 'disabled', reason: VOICE_UNKNOWN_INSTANCE_REASON };
  }
  const backendOrigin = originOf(input.backendBaseUrl);
  if (backendOrigin === null || backendOrigin !== input.pageOrigin) {
    return { kind: 'disabled', reason: VOICE_FOREIGN_INSTANCE_REASON };
  }
  const token = input.platformToken.trim();
  if (token === '') {
    return { kind: 'disabled', reason: VOICE_MISSING_TOKEN_REASON };
  }
  return {
    kind: 'self-hosted',
    sttUrl: `${input.pageOrigin}${SELF_HOSTED_VOICE_STT_PATH}`,
    verifyUrl: `${input.pageOrigin}${SELF_HOSTED_VOICE_VERIFY_PATH}`,
    platformToken: token,
  };
}

/**
 * 按**运行期真实状态**判定语音请求目标（自托管标记 + 当前连接配置）。
 *
 * 连接配置取**进程内生效的那份**（`getConnectionConfig()`）：那是界面真正在
 * 用的后端与令牌，用草稿值会把令牌发到错的实例上。
 */
export function currentVoiceTarget(): VoiceTarget {
  const config = getConnectionConfig();
  return resolveVoiceTarget({
    selfHosted: isSelfHostedPage(),
    pageOrigin: pageOrigin(),
    backendBaseUrl: config.backendBaseUrl,
    platformToken: config.token,
    secureContext: isSecureContextAvailable(),
  });
}
