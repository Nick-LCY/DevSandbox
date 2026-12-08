import { Moon, Settings, Sun } from 'lucide-react';

import type { SandboxSummary } from '../../api/types';
import { closeMobileFullscreenRoute, useNavigate } from '../../lib/router';
import { useTheme } from '../../lib/theme';
import { MobilePageShell } from './MobilePageShell';
import { SandboxList } from './SandboxList';

interface MobileSandboxesPageProps {
  sandboxes: SandboxSummary[];
  loading: boolean;
  selectedName?: string | null;
  sessionId?: string | null;
}

/** `#/sandboxes` 手机全屏页：只展示复用的沙箱列表，不打开桌面详情抽屉。 */
export function MobileSandboxesPage({
  sandboxes,
  loading,
  selectedName = null,
  sessionId = null,
}: MobileSandboxesPageProps) {
  const navigate = useNavigate();
  const { theme, toggle } = useTheme();
  const dark = theme === 'dark';

  return (
    <MobilePageShell
      title="沙箱控制台"
      onClose={closeMobileFullscreenRoute}
      testId="mobile-sandboxes-page"
      actions={
        <>
          <button
            type="button"
            onClick={toggle}
            title={dark ? '切换到浅色模式' : '切换到深色模式'}
            aria-label={dark ? '切换到浅色模式' : '切换到深色模式'}
            data-testid="mobile-sandboxes-theme-toggle"
            className="grid size-8 place-items-center rounded-md text-primary-foreground transition-[transform,background-color] duration-100 ease-out active:scale-[0.97] active:bg-primary-foreground/15 focus-visible:ring-3 focus-visible:ring-primary-foreground/50 focus-visible:outline-none"
          >
            {dark ? <Moon className="size-4" aria-hidden="true" /> : <Sun className="size-4" aria-hidden="true" />}
          </button>
          <button
            type="button"
            onClick={() => navigate({ name: 'settings' })}
            aria-label="打开设置"
            data-testid="mobile-sandboxes-settings"
            className="grid size-8 place-items-center rounded-md text-primary-foreground transition-[transform,background-color] duration-100 ease-out active:scale-[0.97] active:bg-primary-foreground/15 focus-visible:ring-3 focus-visible:ring-primary-foreground/50 focus-visible:outline-none"
          >
            <Settings className="size-4" aria-hidden="true" />
          </button>
        </>
      }
    >
      <nav
        aria-label="沙箱列表"
        data-testid="mobile-sandboxes-list"
        className="min-h-0 p-3"
      >
        {loading && sandboxes.length === 0 && (
          <p className="px-2 py-3 text-[12px] text-muted-foreground" data-testid="mobile-sandboxes-loading">
            正在读取沙箱列表…
          </p>
        )}
        <SandboxList
          sandboxes={sandboxes}
          selectedName={selectedName}
          onSelect={(name) =>
            navigate({
              name: 'workbench-sandbox',
              sandboxName: name,
              sessionId: name === selectedName ? sessionId : null,
            })
          }
          mobile
        />
      </nav>
    </MobilePageShell>
  );
}
