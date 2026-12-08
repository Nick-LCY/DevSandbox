import { Menu } from 'lucide-react';

interface MobileTopBarProps {
  onMenuClick: () => void;
}

/** 手机工作台常驻顶栏。标题固定，菜单入口由外层决定打开哪条手机路由。 */
export function MobileTopBar({ onMenuClick }: MobileTopBarProps) {
  return (
    <header
      className="max-desktop:relative max-desktop:flex max-desktop:h-11 max-desktop:shrink-0 max-desktop:items-center max-desktop:border-b max-desktop:border-border max-desktop:bg-card/98 max-desktop:px-1 max-desktop:backdrop-blur-sm"
      data-testid="mobile-top-bar"
    >
      <div className="max-desktop:flex max-desktop:h-full max-desktop:w-24 max-desktop:shrink-0 max-desktop:items-center">
        <button
          type="button"
          onClick={onMenuClick}
          aria-label="打开沙箱列表"
          data-testid="mobile-top-bar-menu"
          className="max-desktop:grid max-desktop:size-8 max-desktop:shrink-0 max-desktop:place-items-center max-desktop:rounded-md max-desktop:text-foreground max-desktop:transition-[transform,background-color] max-desktop:duration-100 max-desktop:ease-out max-desktop:active:scale-[0.97] max-desktop:active:bg-accent max-desktop:focus-visible:ring-3 max-desktop:focus-visible:ring-ring/50 max-desktop:focus-visible:outline-none"
        >
          <Menu className="size-5" aria-hidden="true" />
        </button>
      </div>
      <h1 className="max-desktop:absolute max-desktop:left-1/2 max-desktop:-translate-x-1/2 max-desktop:whitespace-nowrap max-desktop:text-[15px] max-desktop:font-semibold max-desktop:tracking-tight">
        沙箱控制台
      </h1>
      <div className="max-desktop:ml-auto max-desktop:h-full max-desktop:w-24 max-desktop:shrink-0" />
    </header>
  );
}
