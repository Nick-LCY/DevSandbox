---
prd: prds/mobile-support.md
status: done
---
# 任务：终端功能键条与统一按键编码

## 目标

提供只在触屏且软键盘弹起时出现的八键虚拟功能键条，并把真实键盘、软键盘字符和虚拟按键统一接入纯编码模块，保证粘滞 Ctrl / Shift、kitty CSI-u、普通 / 应用光标键模式与长按方向键行为一致。

## 前置依赖

- 依赖 [[tasks/mobile-support/04-mobile-input-and-touch-targets.md|04 手机输入属性与触控目标]]。
- 终端手机容器与 `keyboardOpen` 所需视口基础来自 [[tasks/mobile-support/02-mobile-shell-and-viewport.md|02 手机工作台骨架与视口]]。

## 改动文件清单

工作目录：`apps/web/frontend`

- 修改 `src/components/TerminalView.tsx`
- 修改 `src/components/TerminalPanel.tsx`
- 必要时修改 `src/components/TerminalStack.tsx`
- 新建 `src/lib/terminal-key-encoding.ts`
- 新建 `src/lib/terminal-key-encoding.test.ts`
- 新建 `src/components/TerminalKeyBar.tsx`
- 新建 `src/components/TerminalKeyBar.test.tsx`
- 修改 `TerminalView` 相关测试

## 实现要点

- 新增纯编码模块，集中所有控制序列；组件内不得出现散落的 `\x1b` 拼接。
- 函数至少覆盖：虚拟键编码（Esc / Tab / 四方向键，带 ctrl / shift / `applicationCursorKeysMode` 参数）、可打印字符的粘滞修饰编码、Shift+Enter 的 kitty CSI-u `\x1b[13;2u`，不得回退为 `ESC+CR`。
- 方向键普通模式发送 `ESC [ A/B/C/D`，应用光标键模式发送 `ESC O A/B/C/D`。
- 真实键盘继续走 `attachCustomKeyEventHandler`，只接收真实 `KeyboardEvent`，不伪造事件；粘滞修饰键激活时由处理器调用统一编码模块发送并返回 `false`。
- 虚拟键不伪造 `KeyboardEvent`，通过 prop 回调直接调用同一编码模块与现有 `sendInput()`；发送时实时读取 `term.modes.applicationCursorKeysMode`，不缓存。
- Ctrl / Shift 点击一次激活并高亮，再次点击取消，支持 Ctrl+Shift；一次输入后自动复位。输入可来自软键盘字符、功能键条按键或真实键盘。软键盘字符经 `term.onData` 时，粘滞生效则编码发送并复位。
- 方向键长按约 100ms 连发；`pointerup` / `pointercancel` / `lostpointercapture` 清理定时器。`pointerdown` 必须 `preventDefault()`，避免 helper textarea 失焦导致软键盘收起。
- 仅触屏且 `keyboardOpen` 时显示；使用 `fixed`，`top: var(--console-keyboard-top)` + `translateY(-100%)`，不占终端文档流；375px 为两行四列（第一行 Esc Ctrl Shift Tab，第二行四方向），宽视口允许一行；每键至少 32px。使用 portal 渲染到 body 或等价方案，避免被 `overflow-hidden` 裁剪。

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
pnpm exec vitest run \
  src/lib/terminal-key-encoding.test.ts \
  src/components/TerminalKeyBar.test.tsx \
  src/components/TerminalView.test.tsx
```

本任务无 e2e、无真机验证。单测必须覆盖普通 / 应用光标键两种模式、粘滞状态机、长按定时器、`pointerdown` 阻止默认、不构造 `KeyboardEvent`、Shift+Enter 仍为 CSI-u，以及八键布局 / 显示条件。

## 完成标准

- [x] 八键顺序、显示条件、portal 定位、32px 触控目标和 375px 两行四列布局成立，未增加额外直键。
- [x] 真实键盘与虚拟键复用同一编码模块；组件无散落转义序列、不伪造 `KeyboardEvent`。
- [x] Ctrl / Shift 粘滞激活、取消、组合与一次输入后复位成立。
- [x] 方向键普通 / 应用模式编码与约 100ms 长按清理成立。
- [x] `pointerdown` 阻止默认，虚拟按键不会导致 helper textarea 失焦收键盘。
- [x] 定向单测通过，未执行全量回归与 e2e。

## 风险

- xterm 的 `modes.applicationCursorKeysMode` 是实时状态，若被错误缓存，终端程序切换模式后方向键会发错序列。
- `term.onData`、真实键盘 handler 和虚拟键回调可能存在重复发送或粘滞复位时序冲突，需要用发送 spy 钉住“一次输入一次复位”。
- `pointerdown` 的默认行为与 portal / helper textarea 焦点关系是阻塞级风险，单测之外必须由 07 在 Android Chrome 真机逐键确认。
- 375px 布局在安全区和字体变化下可能挤压按键；不能以增加第三行或新增快捷键解决。

## 完成记录

- 日期：2026-12-07（提交前已用 `date` 核对）。
- 实现提交：`c72ce80`（`feat(web): 手机终端功能键条与统一按键编码`）。
- 后续修复提交：`34ac3b4`（`fix(web): 收紧手机终端按键与快捷键路径`，修正 pointerdown/click 按键级去重并避免粘滞键误触发浏览器保留快捷键）。
- 改动文件：
  - `apps/web/frontend/src/components/TerminalView.tsx`
  - `apps/web/frontend/src/components/TerminalPanel.tsx`
  - `apps/web/frontend/src/components/TerminalStack.tsx`
  - `apps/web/frontend/src/components/TerminalKeyBar.tsx`
  - `apps/web/frontend/src/components/TerminalKeyBar.test.tsx`
  - `apps/web/frontend/src/components/TerminalView.mobile.test.tsx`
  - `apps/web/frontend/src/lib/terminal-key-encoding.ts`
  - `apps/web/frontend/src/lib/terminal-key-encoding.test.ts`
  - `apps/web/frontend/src/lib/terminal-sticky-modifiers.ts`
  - `apps/web/frontend/src/lib/terminal-sticky-modifiers.test.ts`
  - `apps/web/frontend/src/lib/mobile-keyboard.ts`
  - `apps/web/frontend/src/lib/mobile-keyboard.test.ts`
- 编码矩阵：

  | 模式 | 修饰 | ↑ | ↓ | ← | → |
  |---|---|---|---|---|---|
  | 普通 | 无 | `ESC[A` | `ESC[B` | `ESC[D` | `ESC[C` |
  | 应用光标 | 无 | `ESCOA` | `ESCOB` | `ESCOD` | `ESCOC` |
  | 普通 / 应用光标 | Shift | `ESC[1;2A` | `ESC[1;2B` | `ESC[1;2D` | `ESC[1;2C` |
  | 普通 / 应用光标 | Ctrl | `ESC[1;5A` | `ESC[1;5B` | `ESC[1;5D` | `ESC[1;5C` |
  | 普通 / 应用光标 | Ctrl+Shift | `ESC[1;6A` | `ESC[1;6B` | `ESC[1;6D` | `ESC[1;6C` |

  Esc 无修饰为 `ESC`，带 Shift / Ctrl / Ctrl+Shift 分别为 `ESC[27;2~` / `ESC[27;5~` / `ESC[27;6~`；Tab 无修饰与 Ctrl 为 HT，Shift（含 Ctrl+Shift）为 `ESC[Z`。打印字符采用 Shift 大写与 Ctrl C0 映射；Shift+Enter 固定为 `ESC[13;2u`。
- 验证结果：
  - `cd apps/web/frontend && nvm use 22 && pnpm exec vitest run src/lib/terminal-key-encoding.test.ts src/lib/terminal-sticky-modifiers.test.ts src/lib/mobile-keyboard.test.ts src/components/TerminalKeyBar.test.tsx src/components/TerminalView.mobile.test.tsx src/components/TerminalView.test.tsx src/components/TerminalStack.test.tsx src/components/TerminalPanel.test.tsx`：8 个文件、131 个测试通过。
  - `cd apps/web/frontend && nvm use 22 && pnpm run typecheck`：通过。
  - `cd apps/web/frontend && nvm use 22 && pnpm run typecheck:tests`：通过。
  - `git diff --check`：通过。
  - 未运行全量 Vitest、Playwright 或 build，符合本任务门禁；未提交 `scratch/`。
- 偏差：无设计偏差。为保持任务 02 `useVisualViewport` 语义不变，新增 `mobile-keyboard.ts` 从 `visualViewport` 派生键盘状态（遮挡达到 100px 判定为弹起），并将粘滞状态机抽成纯模块；二者均有单测。Android Chrome 真机逐键、长按和软键盘不收起仍留给任务 07 / 真机收口验证。
