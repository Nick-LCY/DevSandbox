import { RetryableLazy } from '../LazyLoadBoundary';

const LazyFileBrowserPanel = () =>
  import('./FileBrowserPanel').then(({ FileBrowserPanel }) => ({ default: FileBrowserPanel }));

interface MobileFileBrowserViewProps {
  sandbox: string;
  sessionId: string | null;
  workdir: string;
  desktop: boolean;
}

/** 手机文件视图：文件浏览器占满内容区，不保留桌面折叠竖条或分屏。 */
export function MobileFileBrowserView({
  sandbox,
  sessionId,
  workdir,
  desktop,
}: MobileFileBrowserViewProps) {
  return (
    <div className="flex min-h-0 min-w-0 flex-1" data-testid="page-mobile-file-browser-view">
      <RetryableLazy
        load={LazyFileBrowserPanel}
        fallback={
          <div
            className="flex min-h-0 min-w-0 flex-1 items-center justify-center border border-border bg-card"
            role="status"
            aria-busy="true"
          />
        }
        props={{
          sandbox,
          sessionId,
          workdir,
          collapsed: false,
          onToggleCollapsed: () => {},
          desktop,
          mobile: true,
        }}
      />
    </div>
  );
}
