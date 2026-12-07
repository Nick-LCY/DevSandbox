---
prd: prds/mobile-support.md
status: done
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
  src/lib/mobile-keyboard.test.ts \
  src/lib/mobile-viewport.test.ts \
  src/hooks/useVisualViewport.test.tsx \
  src/components/TerminalView.mobile.test.tsx \
  src/components/TerminalPanel.test.tsx \
  src/components/workbench/VoiceOverlay.test.tsx \
  src/components/workbench/MobileWorkbenchShell.test.tsx \
  src/components/workbench/TerminalTabs.test.tsx \
  src/components/TerminalKeyBar.test.tsx
pnpm run typecheck
```

本任务不跑全量单测、build 或全量桌面 e2e；Android 真机由用户执行并记录逐项结果，至少保留设备 / Chrome 版本、日期、通过项、失败项与截图或录屏指针。真机只做 Android Chrome。

## 完成标准

- [x] `keyboardOpen` 使用触屏与可视视口缩减阈值判定，不依赖 activeElement 猜测。
- [x] 键盘弹起时只隐藏语音浮层，顶栏和标签栏常驻，终端底部不被遮挡；收键盘后语音浮层恢复。
- [ ] 待用户核验：Android Chrome 清单逐项通过或有明确阻塞记录；功能键点击不收键盘是阻塞级验收点。
- [ ] 待用户核验：普通 / 应用光标键模式、滚动方向与短距离放行均有真机结论。
- [x] iOS 三项明确登记为遗留，不作为本轮完成证据。
- [x] 定向单测与 typecheck 通过；未执行全量回归。

## 风险

- 仅用 activeElement 会把普通焦点误判为键盘打开；视口缩减阈值需在 Android Chrome 的地址栏变化与键盘变化下区分。
- Android 浏览器工具栏变化可能与键盘缩减同时发生，若阈值或 settle 策略不稳会造成阻塞级跳动。
- 真机由用户执行，自动化无法证明软键盘是否因 pointerdown 收起；必须把逐键核验结果写入证据。
- iOS 三项是明确遗留，不能因 Android 通过而标记为已验证。

## 完成记录

- 2026-12-07：键盘态统一收口到 `apps/web/frontend/src/lib/mobile-keyboard.ts` 的 `isKeyboardOpen` + `useKeyboardOpen`。判定条件为触屏设备且 `innerHeight - visualViewport.height >= 100px`；不读取 `document.activeElement`，`offsetTop` 只用于视口底边定位。`TerminalKeyBar` 与手机 `VoiceOverlay` 共用该 hook，未保留第二套键盘判定。
- 2026-12-07：手机键盘弹起时只让语音浮层返回 `null`，语音 hook、录音 / 转写状态、会话绑定和偏好均保持挂载与原语义；键盘收起自动恢复。桌面调用传入 `mobile=false`，不受键盘态影响。
- 2026-12-07：手机根容器继续使用 `height: var(--console-viewport-height, 100dvh)`；顶栏与标签栏保持 shrink-0 / 常驻。终端手机实例补充 `visualViewport` resize / scroll 后的 rAF refit 兜底，确保键盘动画期间 fit 与可视高度同步；未增加视口高度或键条位置 transition。
- 相关单测与 `pnpm run typecheck` 已通过；未运行全量 Vitest、Playwright 或全量回归。
- Android Chrome 真机项尚未由开发环境执行，以下清单状态为「待用户核验」。

## Android 待核验清单（待用户核验）

设备 / Android 版本：待填写；Chrome 版本：待填写；核验日期：待填写。

- [ ] 待用户核验：八个功能键 `Esc`、`Ctrl`、`Shift`、`Tab`、`↑`、`↓`、`←`、`→` 逐个点击，软键盘不收起。
- [ ] 待用户核验：`Ctrl` 单独粘滞与取消。
- [ ] 待用户核验：`Shift` 单独粘滞与取消。
- [ ] 待用户核验：`Ctrl+Shift` 组合修饰键有效，并在下一次输入后复位。
- [ ] 待用户核验：`Tab` / `Esc` 输入路径。
- [ ] 待用户核验：四方向键输入路径。
- [ ] 待用户核验：方向键长按约 100ms 间隔连发。
- [ ] 待用户核验：普通 shell 与应用光标键模式程序分别验证两种编码。
- [ ] 待用户核验：纵向滑动、横向滑动、短距离滑动行为正确，且无双倍滚动。
- [ ] 待用户核验：功能键条覆盖区与语音浮层覆盖区内的触摸不触发终端滚动。
- [ ] 待用户核验：终端底部输入行不被软键盘遮挡。
- [ ] 待用户核验：顶栏 44px 与标签栏 42px 在键盘态常驻、不隐藏。
- [ ] 待用户核验：键盘弹起时语音浮层隐藏，键盘收起后自动恢复。
- [ ] 待用户核验：浏览器工具栏收起 / 展开变化无阻塞级跳动。

## iOS 遗留（本轮不做）

以下项目明确登记为遗留，不作为本轮 Android 完成证据：

- iOS Safari 合成滚轮的实际表现与无双倍滚动。
- iOS 中文输入法组合态与 xterm 5.5 的兼容性。
- iOS Safari 工具栏收起 / 展开时的抖动与 `visualViewport` 稳定性。
