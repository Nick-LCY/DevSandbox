import { Menu } from 'lucide-react';

interface MobileTopBarProps {
  onMenuClick: () => void;
  sandboxName?: string | null;
}

/** 手机工作台常驻顶栏。标题取当前沙箱，菜单入口由外层决定打开哪条手机路由。 */
export function MobileTopBar({ onMenuClick, sandboxName = null }: MobileTopBarProps) {
  const title = sandboxName || '沙箱控制台';

  return (
    <header
      className="max-desktop:flex max-desktop:h-11 max-desktop:shrink-0 max-desktop:items-center max-desktop:border-b max-desktop:border-primary-hover max-desktop:bg-primary max-desktop:px-1 max-desktop:text-primary-foreground"
      data-testid="mobile-top-bar"
    >
      <button
        type="button"
        onClick={onMenuClick}
        aria-label="打开沙箱列表"
        data-testid="mobile-top-bar-menu"
        className="max-desktop:grid max-desktop:size-8 max-desktop:shrink-0 max-desktop:place-items-center max-desktop:rounded-md max-desktop:text-primary-foreground max-desktop:transition-[transform,background-color] max-desktop:duration-100 max-desktop:ease-out max-desktop:active:scale-[0.97] max-desktop:active:bg-primary-foreground/15 max-desktop:focus-visible:ring-3 max-desktop:focus-visible:ring-primary-foreground/50 max-desktop:focus-visible:outline-none"
      >
        <Menu className="size-5" aria-hidden="true" />
      </button>
      <h1
        title={title}
        aria-label={title}
        className="max-desktop:min-w-0 max-desktop:flex-1 max-desktop:truncate max-desktop:text-center max-desktop:text-[14px] max-desktop:font-medium"
      >
        {title}
      </h1>
      <div aria-hidden="true" className="max-desktop:size-8 max-desktop:shrink-0" />
    </header>
  );
}
