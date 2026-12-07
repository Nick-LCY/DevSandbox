---
prd: prds/mobile-support.md
status: todo
---
# 任务：视口、语音与 Android 收口

## 目标

收口手机键盘状态、语音悬浮框降级和 Android Chrome 真机行为：以触屏与可视视口缩减判定 `keyboardOpen`，保持顶栏 / 标签栏常驻，键盘弹起时隐藏语音浮层，并完成八键、滚动、视口和语音两步操作的真机核验。

## 前置依赖

- 依赖 [[tasks/mobile-support/06-touch-terminal-scroll.md|06 触摸终端滚动]]。
- 依赖 [[tasks/mobile-support/05-virtual-terminal-keys.md|05 终端功能键条与统一按键编码]]。
- 视口基础来自 [[tasks/mobile-support/02-mobile-shell-and-viewport.md|02 手机工作台骨架与视口]]。

## 改动文件清单

工作目录：`apps/web/frontend`

- 修改 `src/hooks/useVisualViewport.ts`
- 修改 `src/lib/mobile-viewport.ts`
- 修改 `src/components/TerminalView.tsx`
- 修改 `src/components/TerminalPanel.tsx`
- 修改 `src/components/workbench/VoiceOverlay.tsx`
- 修改上述文件对应测试
- 新增或更新 Android 真机记录（最终证据由用户执行并回填本任务 / 08 的结果留档）

## 实现要点

- `keyboardOpen` 由「触屏 + 可视视口高度相对布局视口缩减超过阈值」判定，不用 activeElement 猜测。
- 键盘弹起时只隐藏语音悬浮框，顶栏与标签栏始终常驻。
- 手机语音保持两步：先收键盘，再按悬浮框；键盘收起后语音浮层恢复。
- Android Chrome 真机逐项核验：八个功能键逐个点击键盘不收起、Ctrl / Shift 粘滞与取消与组合、Tab / Esc / 四方向、长按连发、普通与应用光标键两种模式、纵向 / 横向 / 短距离滑动、终端底部不被遮挡、顶栏标签栏常驻、键盘弹起语音浮层隐藏后恢复、浏览器工具栏变化无阻塞级跳动。
- iOS Safari 的合成滚轮、中文输入法组合态、Safari 工具栏抖动三项明确写为「本轮不做，登记为遗留」，不把 iOS 结论冒充 Android 证据。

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
  src/hooks/useVisualViewport.test.tsx \
  src/lib/mobile-viewport.test.ts \
  src/components/TerminalView.test.tsx \
  src/components/TerminalPanel.test.tsx \
  src/components/workbench/VoiceOverlay.test.tsx
```

本任务不跑全量单测、typecheck、build 或全量桌面 e2e；这些只在 08 执行一次。Android 真机由用户执行并记录逐项结果，至少保留设备 / Chrome 版本、日期、通过项、失败项与截图或录屏指针。真机只做 Android Chrome。

## 完成标准

- [ ] `keyboardOpen` 使用触屏与可视视口缩减阈值判定，不依赖 activeElement 猜测。
- [ ] 键盘弹起时只隐藏语音浮层，顶栏和标签栏常驻，终端底部不被遮挡；收键盘后语音浮层恢复。
- [ ] Android Chrome 清单逐项通过或有明确阻塞记录；功能键点击不收键盘是阻塞级验收点。
- [ ] 普通 / 应用光标键模式、滚动方向与短距离放行均有真机结论。
- [ ] iOS 三项明确登记为遗留，不作为本轮完成证据。
- [ ] 定向单测通过；全量门禁未提前执行。

## 风险

- 仅用 activeElement 会把普通焦点误判为键盘打开；视口缩减阈值需在 Android Chrome 的地址栏变化与键盘变化下区分。
- Android 浏览器工具栏变化可能与键盘缩减同时发生，若阈值或 settle 策略不稳会造成阻塞级跳动。
- 真机由用户执行，自动化无法证明软键盘是否因 pointerdown 收起；必须把逐键核验结果写入证据。
- iOS 三项是明确遗留，不能因 Android 通过而标记为已验证。
