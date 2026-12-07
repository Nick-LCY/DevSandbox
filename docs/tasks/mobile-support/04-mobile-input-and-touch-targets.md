---
prd: prds/mobile-support.md
status: done
---
# 任务：手机输入属性与触控目标

## 目标

让手机连接配置与设置中的地址、令牌和语音凭据输入不被系统输入法改写，并统一补齐手机关键操作的至少 32px 触控目标；桌面尺寸与行为保持不变。本任务不实现功能键条。

## 前置依赖

- 依赖 [[tasks/mobile-support/03-mobile-fullscreen-pages.md|03 两个手机全屏页与设置内容抽取]]。
- 手机骨架与标签尺寸来自 [[tasks/mobile-support/02-mobile-shell-and-viewport.md|02 手机工作台骨架与视口]]。

## 改动文件清单

工作目录：`apps/web/frontend`

- 修改 `src/components/workbench/ConnectionSetup.tsx`
- 修改 `src/components/workbench/SettingsContent.tsx`
- 修改 `src/components/workbench/TerminalTabs.tsx`
- 修改 `src/components/TerminalPanel.tsx`
- 必要时修改 `src/styles/globals.css`
- 修改对应组件测试；如新增测试则在上述组件目录下新增对应 `.test.tsx`

## 实现要点

- 连接引导页与设置页的后端地址、访问令牌、语音 Account ID、API Token 输入框增加 `autoCapitalize="none"`、`autoCorrect="off"`、`spellCheck={false}`。
- 手机可点击目标全部至少 32px：汉堡、关闭、设置、主题切换、标签关闭 / 新建 / 全屏、设置页各按钮。
- 桌面尺寸不变，使用手机条件样式或现有尺寸分支，不把 32px 要求扩散为桌面 UI 改版。
- 本任务不增加功能键条，不改变终端输入编码或剪贴板行为。
- 设置页仍按四个实际区块处理：general / proxy / templates / voice；语音 Account ID / API Token 输入不可遗漏。

## 本轮硬约束

- 产品代码只改 `apps/web/frontend/`；不得改 `apps/web/backend/` 与 `apps/core/`。
- 真机范围只做 Android Chrome；iOS Safari 的合成滚轮、中文输入法组合态、Safari 工具栏抖动本轮不做，登记为遗留。
- 剪贴板保持已知缺口：不实现，不加长按菜单或补偿按钮。
- 功能键条固定八键 `Esc` `Ctrl` `Shift` `Tab` `↑` `↓` `←` `→`，不得增加 `Ctrl+C` 等直键；本任务不加功能键条。
- 手机设置页必须堆叠四个区块：general / proxy / templates / voice；语音区不得因 PRD 清单只列前三个 tab 而缺失。功能保留，宽表格横向滚动，不为手机另造控件。
- 中间任务只跑本任务相关单测 / 定向 e2e；不跑全量回归。全量单测、typecheck、build 与桌面 e2e 全量只在 08 跑一次。
- 不改后端 API、终端协议，不引入路由库、原生 App 或 PWA。

## 验证方式

工作目录：`apps/web/frontend`

```bash
pnpm exec vitest run \
  src/components/workbench/ConnectionSetup.test.tsx \
  src/components/workbench/SettingsContent.test.tsx \
  src/components/workbench/TerminalTabs.test.tsx \
  src/components/TerminalPanel.test.tsx
```

本任务无 e2e、无真机验证；测试需检查四类凭据输入属性、手机目标尺寸 / aria 属性和桌面尺寸不变。本任务不运行功能键条测试。

## 完成标准

- [x] 指定输入框均关闭自动大写、自动纠错和拼写检查。
- [x] 手机关键操作目标均至少 32px，且不依赖 hover。
- [x] 桌面端尺寸与交互基线不变。
- [x] 设置四区块与语音凭据输入仍完整存在。
- [x] 定向单测通过，未执行全量回归与 e2e，且没有新增功能键条。

## 风险

- 组件可能使用共享 class 或隐式尺寸，直接放大按钮可能影响桌面布局；必须把手机条件和桌面基线分开验证。
- `spellCheck` / `autoCorrect` 属性在 React 类型与渲染断言中的写法可能不同，需要同时检查 DOM 属性和组件行为。

## 完成记录

- 日期：2026-12-07
- 实现提交：`c0a35e2cf633366971e71689cc5f994262abbad8`（`feat(web): 手机输入属性与触控目标`）。
- 改动文件：
  - `apps/web/frontend/src/components/workbench/ConnectionSetup.tsx`
  - `apps/web/frontend/src/components/workbench/ConnectionSetup.test.tsx`
  - `apps/web/frontend/src/components/workbench/SettingsContent.tsx`
  - `apps/web/frontend/src/components/workbench/SettingsContent.test.tsx`
  - `apps/web/frontend/src/components/workbench/TerminalTabs.test.tsx`（新增）
  - `apps/web/frontend/src/components/workbench/TemplateManager.tsx`
  - `apps/web/frontend/src/components/workbench/CacheImagesTable.tsx`
  - `apps/web/frontend/src/components/workbench/ModalShell.tsx`
- 输入法属性覆盖：
  - 连接引导页：后端地址、访问令牌（`ConnectionSetup.tsx:184-212`）。
  - 设置页通用区：后端地址、访问令牌（`SettingsContent.tsx:679-710`）。
  - 设置页语音区：Account ID、API Token（`SettingsContent.tsx:516-544`）。
  - 四类输入均保留 `autoComplete="off"`，并增加 `autoCapitalize="none"`、`autoCorrect="off"`、`spellCheck={false}`。
- 触控目标逐项清单（手机布局；桌面基线列出原尺寸）：

  | 控件 | 修正前尺寸 | 修正后尺寸 | 所在文件:行号 |
  |---|---:|---:|---|
  | 手机顶栏汉堡 | 32px | 32px（核对，原样） | `MobileTopBar.tsx:19` |
  | 沙箱列表页头关闭 × | 32px | 32px（核对，原样） | `MobilePageShell.tsx:40` |
  | 沙箱列表页头深浅切换 | 32px | 32px（核对，原样） | `MobileSandboxesPage.tsx:33` |
  | 沙箱列表页头设置 | 32px | 32px（核对，原样） | `MobileSandboxesPage.tsx:42` |
  | 手机终端标签本体 | 36px | 36px（核对，原样） | `TerminalTabs.tsx:158` |
  | 手机终端标签切换入口 | 至少 32px（`min-h-8`，核对） | 至少 32px | `TerminalTabs.tsx:171` |
  | 手机终端标签关闭 | 32px（`size-8`，核对） | 32px | `TerminalTabs.tsx:186` |
  | 手机终端新建 | 32px（`size-8`，核对） | 32px | `TerminalTabs.tsx:205` |
  | 手机终端全屏 / 退出全屏 | 32px（`size-8`，核对） | 32px | `TerminalTabs.tsx:233` |
  | 设置：测试连接、保存配置 | 32px（`h-8`） | 32px | `SettingsContent.tsx:733,748` |
  | 设置：刷新状态、重启代理 | 32px（`h-8`） | 32px | `SettingsContent.tsx:431,440` |
  | 设置：刷新清单 | 28px（`h-7`） | 手机至少 32px（`max-desktop:min-h-8`；桌面仍 28px） | `CacheImagesTable.tsx:88` |
  | 设置：刷新模板 | 28px（`h-7`） | 手机至少 32px（`max-desktop:min-h-8`；桌面仍 28px） | `TemplateManager.tsx:133` |
  | 设置：重命名、删除 | 28px（`h-7`） | 手机至少 32px（`max-desktop:min-h-8`；桌面仍 28px） | `TemplateManager.tsx:247,256` |
  | 设置：行内重命名保存、取消 | 28px（`h-7`） | 手机至少 32px（`max-desktop:min-h-8`；桌面仍 28px） | `TemplateManager.tsx:208,224` |
  | 设置：删除确认弹窗取消、确认删除 | 32px（`h-8`） | 32px（核对，原样） | `TemplateManager.tsx:296,305` |
  | 设置：语音密钥测试 | 32px（`h-8`） | 32px（核对，原样） | `SettingsContent.tsx:589` |
  | 设置：API Token 显隐 | 约 22px（`p-1` + 14px 图标） | 32px（手机 `size-8`；桌面仍原样） | `SettingsContent.tsx:555` |
  | 设置弹窗关闭 | 28px（`size-7`） | 手机 32px（`max-desktop:size-8`；桌面仍 28px） | `ModalShell.tsx:100` |
  | 终端无会话的新建入口 | 32px（`h-8`，核对） | 32px | `TerminalPanel.tsx:900` |

  各项尺寸类直接落在实际 `<button>` 上；模板/清单按钮没有被父容器裁切，API Token 显隐按钮所在的 `relative` 容器不设 `overflow`，弹窗头也不裁切。终端标签栏虽然保留 `overflow-x-auto`，但 36px 标签和 32px 子按钮在 42px 标签栏内完整可点，横向溢出只负责滚动标签，不压缩按钮热区。
- 自查清单：
  - 桌面侧栏、桌面设置抽屉、桌面标签栏的尺寸与 hover 行为未改；新增样式均为 `max-desktop:` 手机覆盖，输入属性也无视觉副作用。
  - 手机关键路径不依赖 hover：汉堡进入列表、沙箱项切换、进入设置、关闭全屏页、标签切换/关闭、新建和全屏入口均有直接触摸可点的原生按钮。
  - 未增加功能键条，未改终端输入编码或剪贴板行为。
- 验证命令与结果：
  - `cd apps/web/frontend && nvm use 22 && pnpm exec vitest run src/components/workbench/ConnectionSetup.test.tsx src/components/workbench/SettingsContent.test.tsx src/components/workbench/TerminalTabs.test.tsx src/components/TerminalPanel.test.tsx`：4 个文件、82 个测试通过。
  - `cd apps/web/frontend && nvm use 22 && pnpm run typecheck`：通过。
  - `git diff --check`：通过。
  - 未运行全量 Vitest、Playwright、build 或真机验证，符合本任务门禁。
- 遗留与原样放入项：
  - iOS Safari 合成滚轮、中文输入法组合态、Safari 工具栏抖动仍按任务集登记为本轮不做；剪贴板仍是已知缺口。
  - 设置页宽表格继续采用横向滚动；终端交互开关、语音开关、语言选择等已有控件保留共享组件与现有语义，没有另造手机控件。
  - 模板/清单的桌面 28px 视觉尺寸和 hover 行为原样保留；只在手机布局提高实际按钮最小高度。
