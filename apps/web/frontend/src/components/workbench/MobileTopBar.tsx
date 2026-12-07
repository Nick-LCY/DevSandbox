import { Menu } from 'lucide-react';

interface MobileTopBarProps {
  onMenuClick: () => void;
}

/** 手机工作台常驻顶栏。标题固定，菜单入口由外层决定打开哪条手机路由。 */
export function MobileTopBar({ onMenuClick }: MobileTopBarProps) {
  return (
    <header
      className="max-desktop:flex max-desktop:h-11 max-desktop:shrink-0 max-desktop:items-center max-desktop:border-b max-desktop:border-border max-desktop:bg-card max-desktop:px-1"
      data-testid="mobile-top-bar"
    >
      <button
        type="button"
        onClick={onMenuClick}
        aria-label="打开沙箱列表"
        data-testid="mobile-top-bar-menu"
        className="max-desktop:grid max-desktop:size-8 max-desktop:shrink-0 max-desktop:place-items-center max-desktop:rounded-md max-desktop:text-foreground max-desktop:focus-visible:ring-3 max-desktop:focus-visible:ring-ring/50 max-desktop:focus-visible:outline-none"
      >
        <Menu className="size-5" aria-hidden="true" />
      </button>
      <h1 className="max-desktop:flex max-desktop:min-w-0 max-desktop:flex-1 max-desktop:items-center max-desktop:justify-center max-desktop:pr-8 max-desktop:text-[14px] max-desktop:font-medium">
        沙箱控制台
      </h1>
    </header>
  );
}
