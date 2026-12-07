---
prd: prds/mobile-support.md
status: todo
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

- [ ] 指定输入框均关闭自动大写、自动纠错和拼写检查。
- [ ] 手机关键操作目标均至少 32px，且不依赖 hover。
- [ ] 桌面端尺寸与交互基线不变。
- [ ] 设置四区块与语音凭据输入仍完整存在。
- [ ] 定向单测通过，未执行全量回归与 e2e，且没有新增功能键条。

## 风险

- 组件可能使用共享 class 或隐式尺寸，直接放大按钮可能影响桌面布局；必须把手机条件和桌面基线分开验证。
- `spellCheck` / `autoCorrect` 属性在 React 类型与渲染断言中的写法可能不同，需要同时检查 DOM 属性和组件行为。
- 设置内容抽取后的语音区若只沿用旧清单，可能遗漏实际 voice tab；应以当前 SettingsDialog 的四 tab 为准。
