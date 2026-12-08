---
prd: prds/mobile-support.md
status: done
---
# 任务：手机工作台骨架与视口

## 目标

建立手机工作台的顶栏、终端标签栏和可视视口骨架，使 `<1024px` 工作台不挂载桌面侧栏、文件窗格或 Obsidian，同时让软键盘引起的可视高度变化不遮挡终端底部；桌面路径保持零变化。

## 前置依赖

- 依赖 [[tasks/mobile-support/01-device-branch-and-routes.md|01 设备分叉与路由地基]]。
- 设备分叉必须可由 `useViewportMode()` 稳定提供，路由基础不在本任务重新设计。

## 改动文件清单

工作目录：`apps/web/frontend`

- 修改 `src/components/workbench/Workbench.tsx`
- 修改 `src/components/workbench/AppShell.tsx`
- 修改 `src/components/TerminalPanel.tsx`
- 修改 `src/components/workbench/TerminalTabs.tsx`
- 修改 `src/styles/globals.css`
- 新建 `src/components/workbench/MobileWorkbenchShell.tsx`
- 新建 `src/components/workbench/MobileWorkbenchShell.test.tsx`
- 新建 `src/components/workbench/MobileTopBar.tsx`
- 新建 `src/components/workbench/MobileTopBar.test.tsx`
- 新建 `src/hooks/useVisualViewport.ts`
- 新建 `src/hooks/useVisualViewport.test.tsx`
- 新建 `src/lib/mobile-viewport.ts`
- 新建 `src/lib/mobile-viewport.test.ts`

## 实现要点

- `MobileWorkbenchShell` 添加 `data-console-shell`，高度使用 CSS 变量 `--console-viewport-height`，回退为 `100dvh`；布局为 `flex flex-col min-h-0 overflow-hidden`。
- 手机骨架固定为顶栏 44px、标签栏 42px、终端 `flex-1 min-h-0`。
- `MobileTopBar` 左侧汉堡按钮至少 32px，标题固定为「沙箱控制台」。
- `WorkbenchView` 按 `useViewportMode()` 分叉：桌面继续走 `AppShell` 且零变化；手机不挂 `Sidebar`、文件窗格或 Obsidian。
- `TerminalPanel` 增加显式 `mobile?: boolean`，默认 `false`；桌面路径行为不变。
- 手机 `TerminalTabs` 的标签高度为 36px；关闭 / 新建控件至少 32px，且不依赖 hover。手机端不渲染终端全屏按钮（见 PRD 文首「口径变更」第 3 条）。
- `useVisualViewport()` 监听 `visualViewport.resize` / `scroll` 与 `window.resize`，以 rAF 合并，写入 `--console-viewport-height`、`--console-keyboard-top`；像素整数化，变化小于 1px 忽略，尾随一次 settle 更新（约 100～150ms）。不加 CSS transition，不直接发终端 resize 帧，交给现有 fit / ResizeObserver。
- `globals.css` 的 `@theme` 增加 `--breakpoint-desktop: 1024px`，手机样式统一用 `max-desktop:` 变体。

## 本轮硬约束

- 产品代码只改 `apps/web/frontend/`；不得改 `apps/web/backend/` 与 `apps/core/`。
- 真机范围只做 Android Chrome；iOS Safari 的合成滚轮、中文输入法组合态、Safari 工具栏抖动本轮不做，登记为遗留。
- 剪贴板保持已知缺口：不实现，不加长按菜单或补偿按钮。
- 功能键条固定八键 `Esc` `Ctrl` `Shift` `Tab` `←` `↓` `↑` `→`，不得增加 `Ctrl+C` 等直键。
- 手机设置页必须堆叠四个区块：general / proxy / templates / voice；语音区不得因 PRD 清单只列前三个 tab 而缺失。功能保留，宽表格横向滚动，不为手机另造控件。
- 中间任务只跑本任务相关单测 / 定向 e2e；不跑全量回归。全量单测、typecheck、build 与桌面 e2e 全量只在 08 跑一次。
- 不改后端 API、终端协议，不引入路由库、原生 App 或 PWA。

## 验证方式

工作目录：`apps/web/frontend`

```bash
pnpm exec vitest run \
  src/components/workbench/MobileWorkbenchShell.test.tsx \
  src/components/workbench/MobileTopBar.test.tsx \
  src/hooks/useVisualViewport.test.tsx \
  src/lib/mobile-viewport.test.ts
```

本任务无 e2e、无真机验证；测试需覆盖 CSS 变量写入、rAF 合并、`resize` / `scroll` 监听、整数像素化、小于 1px 忽略、尾随 settle 与清理。

## 完成标准

- [ ] `<1024px` 只呈现手机顶栏、标签栏和终端，桌面侧栏 / 文件窗格 / Obsidian 未挂载。
- [ ] 手机骨架具备 44px / 42px / 剩余空间的层级与 `min-h-0` 防溢出约束。
- [ ] 顶栏标题、汉堡触控目标和标签控件尺寸符合要求，且不依赖 hover。
- [ ] 可视视口事件合并并正确更新两个 CSS 变量，终端 resize 仍由现有 fit / ResizeObserver 负责。
- [ ] `mobile` 显式 prop 的默认桌面路径无行为变化。
- [ ] `--breakpoint-desktop: 1024px` 与 `max-desktop:` 变体可用，定向单测通过，未执行全量回归与 e2e。

## 风险

- `visualViewport` 不存在或事件模型不完整时需要安全降级到 `100dvh`，不能阻塞桌面或非支持浏览器。
- rAF 与 settle 定时器若清理不完整，可能在组件卸载后写 CSS 变量或产生测试中的悬挂计时器。
- `overflow-hidden` 与终端实例尺寸测量的先后顺序可能造成首次 fit 错误；必须保留现有 ResizeObserver / fit 路径。

## 完成记录

- 日期：2026-12-07
- 实现提交：`f6de59faf379de289ca9f859858203628033d200`（`feat(web): 手机工作台骨架与可视视口`）
- 改动文件：
  - `apps/web/frontend/src/components/workbench/Workbench.tsx`
  - `apps/web/frontend/src/components/workbench/TerminalTabs.tsx`
  - `apps/web/frontend/src/components/workbench/MobileWorkbenchShell.tsx`
  - `apps/web/frontend/src/components/workbench/MobileWorkbenchShell.test.tsx`
  - `apps/web/frontend/src/components/workbench/MobileTopBar.tsx`
  - `apps/web/frontend/src/components/workbench/MobileTopBar.test.tsx`
  - `apps/web/frontend/src/components/TerminalPanel.tsx`
  - `apps/web/frontend/src/hooks/useVisualViewport.ts`
  - `apps/web/frontend/src/hooks/useVisualViewport.test.tsx`
  - `apps/web/frontend/src/lib/mobile-viewport.ts`
  - `apps/web/frontend/src/lib/mobile-viewport.test.ts`
  - `apps/web/frontend/src/styles/globals.css`
- 验证命令与结果：
  - `cd apps/web/frontend && nvm use 22 && pnpm exec vitest run src/components/workbench/MobileWorkbenchShell.test.tsx src/components/workbench/MobileTopBar.test.tsx src/hooks/useVisualViewport.test.tsx src/lib/mobile-viewport.test.ts`：4 个文件、8 个测试通过。
  - `cd apps/web/frontend && nvm use 22 && pnpm exec vitest run src/components/workbench/Workbench.test.tsx src/components/TerminalPanel.test.tsx`：2 个文件、101 个测试通过，用于桌面路径定向回归。
  - `cd apps/web/frontend && nvm use 22 && pnpm run typecheck`：通过。
  - `git diff --check`：通过。
- 偏差与遗留：
  - `AppShell.tsx` 未修改，保留既有 `h-screen overflow-hidden`、Sidebar、抽屉和桌面全屏语义；这是为满足桌面零变化的有意选择。
  - `#/sandboxes` 与 `#/settings` 在本任务只预留 `data-mobile-route-outlet` 出口，页面正文由任务 03 实现。
  - `keyboardOpen` 尚未作为本任务 API 暴露；后续可由任务 07 基于 `visualViewport` 尺寸 / 键盘上沿变量派生并接入语音浮层。
  - `TerminalKeyBar` 尚未实现，挂载位置与 `keyboardOpen` 联动由任务 05 / 07 接手。
  - 未执行全量单测、Playwright、真机验证与 build，符合本任务门禁；iOS Safari、剪贴板缺口按任务集约束保留。

## 本轮收口修补记录

- 日期：2026-12-07
- `TerminalTabs` 恢复桌面零会话占位标签的原始视觉 class，并给手机 42px 标签容器增加 `shrink-0`。
- `useVisualViewport` 采用模块级变量写入者计数：实例只在首次写入后登记，最后一个写入者卸载时删除两个 CSS 变量；覆盖 Strict Mode、多实例、无 `visualViewport` 回退和 rAF 清理。
- 本轮验证：`src/hooks/useVisualViewport.test.tsx` 7 个测试、`src/lib/mobile-viewport.test.ts` 3 个测试通过；`pnpm run typecheck` 通过。
