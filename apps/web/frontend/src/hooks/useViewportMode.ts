import { useSyncExternalStore } from 'react';

import { getViewportMode, subscribeToViewportMode, type ViewportMode } from '../lib/device-branch';

/** 响应 `(width < 1024px)` 媒体查询变化的设备分叉 hook。 */
export function useViewportMode(): ViewportMode {
  return useSyncExternalStore(subscribeToViewportMode, getViewportMode, getViewportMode);
}
