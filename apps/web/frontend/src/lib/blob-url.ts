/** 在 effect 或事件回调中创建，清理时调用 release。不要在 React 渲染期间调用。 */
export function createManagedBlobUrl(blob: Blob): { url: string; release: () => void } {
  const url = URL.createObjectURL(blob);
  let released = false;
  return {
    url,
    release() {
      if (released) return;
      released = true;
      URL.revokeObjectURL(url);
    },
  };
}
