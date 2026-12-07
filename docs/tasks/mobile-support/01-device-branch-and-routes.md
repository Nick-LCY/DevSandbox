---
prd: prds/mobile-support.md
status: todo
---
# 任务：设备分叉与路由地基

## 目标

在不改变桌面既有行为的前提下，补齐手机全屏页需要的两条哈希路由、视口设备分叉和可预测的返回链基础。设备判断只依据视口宽度，触屏能力另行判断，不把 UA、机型或触控能力混入宽度分支。

## 前置依赖

- 无。本任务是手机端支持的路由与设备判断前置。
- 需求全文见 [[prds/mobile-support.md|手机端支持 PRD]]。

## 改动文件清单

工作目录：`apps/web/frontend`

- 修改 `src/lib/router.ts`
- 修改 `src/lib/router.test.ts`
- 新建 `src/lib/device-branch.ts`
- 新建 `src/lib/device-branch.test.ts`
- 新建 `src/hooks/useViewportMode.ts`
- 新建 `src/hooks/useViewportMode.test.tsx`（jsdom）

## 实现要点

- `ConsoleRoute` 增加 `{ name: 'sandboxes' }` 与 `{ name: 'settings' }`。
- `parseRoute()` 先识别单段 `#/sandboxes`、`#/settings`，再走现有沙箱两级解析；畸形编码仍回退 `workbench`。
- `routeToHash()` 支持两条新路由；`sandboxHash()` 语义保持不变。
- 设备分叉使用 `window.matchMedia('(width < 1024px)')` 并订阅 `change`；`1023px` 是手机，`1024px` 是桌面。不判断 UA / 机型。
- 触屏能力另用 `pointer: coarse` / `maxTouchPoints` 判断，与宽度解耦。
- 返回链优先采用最小改法：继续用现有 `location.hash` 写入产生历史项，由 `hashchange` 驱动 `useRoute()`；模块内维护最近路由栈以判断是否有应用内可退项。关闭手机全屏页时，有可退项调用 `history.back()`，没有则 `replaceState` 到 `#/`。不引入 pushState/popstate 大改；若实现中发现必须改，必须在本任务记录理由。
- 桌面端解析到 `#/sandboxes` / `#/settings` 时，用 `replaceState` 归一化回 `#/`。
- 按 PRD「必须同步的路由注释」一节的原句替换 `router.ts` 文件头注释：

  > 本轮新增手机端全屏路由：`#/sandboxes`（沙箱列表）与 `#/settings`（设置页）；`#/sandboxes/<沙箱名>[/<会话标识>]` 仍是沙箱终端子级路由。设备分叉以视口宽度 `1024px` 为界：`<1024px` 渲染手机全屏页，`≥1024px` 保持桌面组件状态；桌面端解析到这两条新增地址后用 `replaceState` 归一化回 `#/`，桌面抽屉与设置仍不入路由。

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
pnpm exec vitest run src/lib/router.test.ts src/lib/device-branch.test.ts src/hooks/useViewportMode.test.tsx
```

本任务无 e2e、无真机验证；测试需覆盖新路由、畸形编码回退、桌面归一化、`1023px` / `1024px` 边界、matchMedia `change` 订阅和触屏能力解耦。

## 完成标准

- [ ] 两条单段路由可解析、可反向生成，现有沙箱两级路由与畸形编码回退不回归。
- [ ] 视口判断在 `1023px` 与 `1024px` 边界符合约定，并能响应 `matchMedia` 变化。
- [ ] 触屏能力判断与宽度判断分离。
- [ ] 手机全屏页关闭具备“优先历史返回、无历史回 `#/`”的基础能力。
- [ ] 桌面访问两条新地址后以 `replaceState` 回到 `#/`，不改变桌面抽屉 / 设置状态路径。
- [ ] 指定定向单测通过，未执行全量回归与 e2e。

## 风险

- 哈希写入与最近路由栈的同步时序可能造成返回链误判；需要覆盖首次直达、列表进入、设置进入和连续关闭场景。
- `matchMedia` 在 jsdom 中的 mock 若不完整，可能掩盖真实浏览器的 `change` 订阅问题。
- 桌面归一化若在错误层级执行，可能改变既有 `useRoute()` 初始化时序；必须保持桌面组件状态控制不入路由。

## 完成记录

- 日期：2026-12-07
- 本轮收口修补：返回链改为最多 20 项的解析路由栈；导航前记录当前路由，返回消费一次 `hashchange`，无事件时 800ms 兜底归一化到 `#/`；桌面全屏地址改由 `useRoute()` effect 归一化，`getSnapshot()` 保持纯读。
- 测试补齐：覆盖直达关闭、沙箱 → 列表 → 设置链式返回、连续关闭、非规范 `%2f` 编码、桌面后续导航、返回兜底及 reset 隔离。
- 本轮验证：`src/lib/router.test.ts` 27 个测试通过；`pnpm run typecheck` 通过。
