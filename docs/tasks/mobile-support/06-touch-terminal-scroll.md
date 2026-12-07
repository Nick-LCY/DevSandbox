---
prd: prds/mobile-support.md
status: done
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

- [x] 只有纵向超过阈值且 `|dy| > |dx|` 的手势被确认并阻断 xterm touch；其它手势放行。
- [x] 功能键条、语音浮层和 `.xterm` 外触摸均不会触发终端滚动。
- [x] 合成 wheel 的 `deltaMode`、整行 `deltaY`、触点坐标、冒泡和可取消字段正确。
- [x] 小数余量跨 move 累计，v1 无惯性，模块不拼转义序列。
- [x] 捕获监听和 `passive: false` 已钉住，定向单测通过，未执行全量回归与 e2e。

## 完成记录

- 完成日期：2026-12-07。
- 实现提交：`0e14678`（`feat(web): 手机终端触摸滚动合成滚轮`）。
- 改动文件：
  - `apps/web/frontend/src/lib/terminal-touch-scroll.ts`：触摸状态机、8px 阈值、浮层 / `.xterm` 路径过滤、像素到行换算、WheelEvent 初始化参数与监听选项常量。
  - `apps/web/frontend/src/lib/terminal-touch-scroll.test.ts`：阈值、横向边界、多指取消、方向、余量累计、浮层排除、字段和监听选项测试。
  - `apps/web/frontend/src/components/TerminalView.tsx`：仅手机终端在外层视觉 surface 捕获监听，确认纵向后阻断并向 `term.element` 派发 wheel，卸载清理。
  - `apps/web/frontend/src/components/TerminalView.mobile.test.tsx`：真实 xterm DOM 的触摸阻断、wheel 字段、卸载清理测试。
  - `apps/web/frontend/src/components/TerminalKeyBar.tsx`：使用实际键条 test id 常量 `terminal-key-bar`。
  - `apps/web/frontend/src/components/workbench/VoiceOverlay.tsx`：使用实际语音浮层 test id 常量 `page-terminal-voice-overlay`。
- 手势状态机：

  | 状态 | 输入 | 动作 |
  | --- | --- | --- |
  | `idle` | 第一指 `touchstart` | 记录 identifier、起点和最近坐标，进入 `pending`；多指进入 `ignored` |
  | `pending` | 未达 8px 的 `touchmove` | 更新最近坐标，放行；继续同一指判断 |
  | `pending` | `|dy| >= 8px` 且 `|dy| > |dx|` | 进入 `scrolling`，本次及后续 move `preventDefault()` + `stopPropagation()`；有整行时派发 wheel |
  | `pending` | 达阈值但横向（`|dy| <= |dx|`） | 进入 `ignored`，全程放行 |
  | `scrolling` | 单指 `touchmove` | 按相邻 `clientY` 差值累计余量，始终阻断；整行时派发 wheel |
  | 任意活动状态 | 多指 / identifier 不匹配 | 进入 `ignored`，放行 |
  | 任意状态 | `touchend` / `touchcancel` | 捕获阶段清理并回到 `idle` |

- 像素到行换算：`total = remainderPx + (lastClientY - currentClientY)`；`rows = total >= 0 ? floor(total / lineHeight) : ceil(total / lineHeight)`；`remainderPx = total - rows * lineHeight`。上滑为正行数、下滑为负行数；行高取 `term.element.clientHeight / term.rows`，未布局时回退 16px。
- 合成 WheelEvent 完整参数：`{ deltaMode: WheelEvent.DOM_DELTA_LINE, deltaX: 0, deltaY: deltaYRows, clientX, clientY, bubbles: true, cancelable: true }`，目标为 `term.element`；模块不拼接终端转义序列。
- 浮层排除：捕获事件的 `composedPath()` 必须经过当前 `term.element`，且路径不得命中 `[data-testid="terminal-key-bar"]` 或 `[data-testid="page-terminal-voice-overlay"]`；因此浮层按钮和 `.xterm` 外触摸都放行。两个 test id 由 `terminal-touch-scroll.ts` 常量统一供组件与过滤器使用。
- 监听选项：`touchstart` / `touchmove` 使用 `{ capture: true, passive: false }`；`touchend` / `touchcancel` 使用 `{ capture: true }`。桌面 `mobile={false}` 不装配。
- 验证结果：定向相关测试 5 个文件、65 条通过；`pnpm run typecheck` 通过；`pnpm run typecheck:tests` 通过。未运行全量 Vitest、Playwright 或全量回归。
- 偏差 / 遗留：任务文档原先示例 test id 与任务 05 实际值不同，采用实际值 `terminal-key-bar` / `page-terminal-voice-overlay`；本轮不做 Android 真机（留给任务 07），也不承诺 iOS Safari 合成 wheel 真机表现。
