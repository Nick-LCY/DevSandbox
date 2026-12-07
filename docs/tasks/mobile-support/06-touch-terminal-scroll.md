---
prd: prds/mobile-support.md
status: todo
---
# 任务：触摸终端滚动

## 目标

把手机终端的纵向触摸手势转换为 xterm 可处理的逐行 `WheelEvent`，在捕获阶段阻断 xterm 自带 touch 监听导致的双倍滚动，同时放行阈值前、横向和浮层区域内的触摸。

## 前置依赖

- 依赖 [[tasks/mobile-support/05-virtual-terminal-keys.md|05 终端功能键条与统一按键编码]]。
- 终端外层与功能键条 / 语音浮层的 DOM 边界来自 [[tasks/mobile-support/02-mobile-shell-and-viewport.md|02 手机工作台骨架与视口]]。

## 改动文件清单

工作目录：`apps/web/frontend`

- 修改 `src/components/TerminalView.tsx`
- 修改 `src/components/TerminalKeyBar.tsx`
- 修改 `src/components/workbench/VoiceOverlay.tsx`
- 必要时修改 `src/components/TerminalPanel.tsx`
- 新建 `src/lib/terminal-touch-scroll.ts`
- 新建 `src/lib/terminal-touch-scroll.test.ts`

## 实现要点

- 监听挂在 `data-testid="page-sandbox-detail-terminal-surface"` 外层，`touchstart` / `touchmove` 使用 `{ capture: true, passive: false }`。
- 仅在阈值 8～10px 且 `|dy| > |dx|` 时确认纵向手势；确认后 `preventDefault()` + `stopPropagation()` 阻断 xterm 内部 touch 监听。阈值前与横向手势全部放行。
- 排除浮层：功能键条 `mobile-terminal-keybar`、语音浮层 `page-voice-overlay`，通过 `composedPath()` 判断；`.xterm` 外的触摸也排除。
- 合成 `new WheelEvent('wheel', {...})` 并派发给 `term.element`：`deltaMode: DOM_DELTA_LINE`、`deltaY` 为整行数、`clientX/clientY` 取当前触点、`bubbles/cancelable` 为真。
- 像素到行按相邻 move 的 `clientY` 差值加小数余量累计；v1 不做惯性。
- 本模块不拼任何转义序列，滚动必须通过 xterm 的 wheel 入口复用既有回溯、鼠标上报和无回溯分支。

## 本轮硬约束

- 产品代码只改 `apps/web/frontend/`；不得改 `apps/web/backend/` 与 `apps/core/`。
- 真机范围只做 Android Chrome；iOS Safari 的合成滚轮、中文输入法组合态、Safari 工具栏抖动本轮不做，登记为遗留。
- 剪贴板保持已知缺口：不实现，不加长按菜单或补偿按钮。
- 功能键条固定八键 `Esc` `Ctrl` `Shift` `Tab` `↑` `↓` `←` `→`，不得增加 `Ctrl+C` 等直键。
- 手机设置页必须堆叠四个区块：general / proxy / templates / voice；语音区不得因 PRD 清单只列前三个 tab 而缺失。功能保留，宽表格横向滚动，不为手机另造控件。
- 中间任务只跑本任务相关单测 / 定向 e2e；不跑全量回归。全量单测、typecheck、build 与桌面 e2e 全量只在 08 跑一次。
- 不改后端 API、终端协议，不引入路由库、原生 App 或 PWA。

## 验证方式

工作目录：`apps/web/frontend`

```bash
pnpm exec vitest run src/lib/terminal-touch-scroll.test.ts
```

本任务无 e2e、无真机验证。纯函数单测必须覆盖阈值、方向、余量累计、浮层排除、`.xterm` 外排除、事件字段以及监听的 `passive: false` 配置。

## 完成标准

- [ ] 只有纵向超过阈值且 `|dy| > |dx|` 的手势被确认并阻断 xterm touch；其它手势放行。
- [ ] 功能键条、语音浮层和 `.xterm` 外触摸均不会触发终端滚动。
- [ ] 合成 wheel 的 `deltaMode`、整行 `deltaY`、触点坐标、冒泡和可取消字段正确。
- [ ] 小数余量跨 move 累计，v1 无惯性，模块不拼转义序列。
- [ ] 捕获监听和 `passive: false` 已钉住，定向单测通过，未执行全量回归与 e2e。

## 风险

- `composedPath()` 在 portal 浮层与 Shadow DOM / 测试 mock 中的路径形态可能不同，需同时覆盖浮层根节点和其子节点。
- 过早 `preventDefault()` 会破坏横向手势或文本选择，手势确认只能发生在阈值之后。
- 行高与终端滚动速度不应由前端拼协议猜测；必须把合成 wheel 交给 xterm，以免回溯、鼠标上报和无回溯分支分叉。
