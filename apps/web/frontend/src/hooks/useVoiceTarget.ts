import { useMemo } from 'react';

import type { ConnectionConfig } from '../lib/connection';
import { isSecureContextAvailable } from '../lib/browser-capability';
import { isSelfHostedPage, pageOrigin } from '../lib/hosting-mode';
import { resolveVoiceTarget, type VoiceTarget } from '../lib/voice-target';

/**
 * 当前生效连接配置下的**语音目标**（含停用原因）。
 *
 * 判定口径与请求层（`src/api/voice.ts` → `currentVoiceTarget()`）完全一致：
 * 同一份 `resolveVoiceTarget`，同一组输入 —— 界面显示的停用原因就是请求层
 * 会拒绝的原因，不会出现「界面说能用、请求却被拒」的两套口径。
 */
export function useVoiceTarget(connection: ConnectionConfig): VoiceTarget {
  return useMemo(
    () =>
      resolveVoiceTarget({
        selfHosted: isSelfHostedPage(),
        pageOrigin: pageOrigin(),
        backendBaseUrl: connection.backendBaseUrl,
        platformToken: connection.token,
        secureContext: isSecureContextAvailable(),
      }),
    [connection.backendBaseUrl, connection.token],
  );
}
