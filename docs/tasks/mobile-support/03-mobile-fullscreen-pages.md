---
prd: prds/mobile-support.md
status: done
---
# 任务：两个手机全屏页与设置内容抽取

## 目标

实现 `#/sandboxes` 沙箱列表全屏页与 `#/settings` 设置全屏页，并把设置业务内容抽取为可复用的 `SettingsContent`，让桌面继续使用原有抽屉 tab，手机使用四区块垂直堆叠。

## 前置依赖

- 依赖 [[tasks/mobile-support/02-mobile-shell-and-viewport.md|02 手机工作台骨架与视口]]。
- 路由定义与关闭返回规则依赖 [[tasks/mobile-support/01-device-branch-and-routes.md|01 设备分叉与路由地基]]。

## 改动文件清单

工作目录：`apps/web/frontend`

- 修改 `src/components/workbench/Workbench.tsx`
- 修改 `src/components/workbench/SettingsDialog.tsx`
- 修改 `src/components/workbench/SettingsDialog.test.tsx`
- 新建 `src/components/workbench/MobilePageShell.tsx`
- 新建 `src/components/workbench/MobilePageShell.test.tsx`
- 新建 `src/components/workbench/MobileSandboxesPage.tsx`
- 新建 `src/components/workbench/MobileSandboxesPage.test.tsx`
- 新建 `src/components/workbench/MobileSettingsPage.tsx`
- 新建 `src/components/workbench/MobileSettingsPage.test.tsx`
- 新建 `src/components/workbench/SettingsContent.tsx`
- 新建 `src/components/workbench/SettingsContent.test.tsx`

## 实现要点

- `#/sandboxes` 沙箱列表页头部顺序固定为：关闭「×」→ 标题「沙箱控制台」→ 深浅切换 → 设置；主体只有沙箱列表。
- 点击沙箱项直接导航到 `#/sandboxes/<名>` 并激活终端；不得复用桌面 `selectSandbox()` 中“同名直接 return”的短路，否则从列表点回当前沙箱不会重新进终端。不得打开详情抽屉。
- 关闭全屏页遵循 01 的历史返回 / 无历史 `replaceState` 规则。
- `#/settings` 是全屏页，标题为「设置」，不细分路由，整页垂直滚动。
- `SettingsContent` 以 `layout: 'tabs' | 'stacked'` 承载全部业务状态：连接草稿与保存、终端交互、代理状态 / 重启 / 重启结果、缓存镜像表、模板管理、语音设置。
- 桌面继续 `DrawerShell + Tabs + keepMounted` 四 tab；手机按「通用 → 代理 → 启动模板 → 语音」垂直堆叠。设置抽屉当前实际有 general / proxy / templates / voice 四个 tab，语音区不得缺失。
- 缓存镜像表外层横向滚动；不为手机另造控件。既有 test id 不删、不改名。
- 返回链严格为：原沙箱终端 → 列表 → 设置 → 列表 → 原沙箱终端。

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
  src/components/workbench/SettingsDialog.test.tsx \
  src/components/workbench/SettingsContent.test.tsx \
  src/components/workbench/MobilePageShell.test.tsx \
  src/components/workbench/MobileSandboxesPage.test.tsx \
  src/components/workbench/MobileSettingsPage.test.tsx \
  src/lib/router.test.ts
```

本任务无 e2e、无真机验证。单测需覆盖四个设置区块、既有 test id、沙箱列表直接激活当前同名沙箱、详情抽屉不出现以及完整返回链。

## 完成标准

- [x] 两个新路由均渲染独立手机全屏页，列表页与设置页内容边界符合 PRD。
- [x] 沙箱项点击直接进入终端，不打开详情抽屉，当前沙箱重复点击也能重新进入终端。
- [x] 桌面设置仍是四 tab、keepMounted 与既有行为；手机设置是四区块堆叠且包含语音区。
- [x] 缓存镜像表支持外层横向滚动，既有 test id 全部保留。
- [x] 返回链覆盖原沙箱终端、列表、设置、列表、原沙箱终端，且关闭无历史时回 `#/`。
- [x] 定向单测通过，未执行全量回归与 e2e。

## 完成记录

- 提交哈希：`9bdbd39`（`feat(web): 手机沙箱列表与设置全屏页`）及 `7f8d77b`（`test(web): 补齐手机沙箱列表测试数据`）；本记录所在文档提交为后续收尾提交。
- 改动文件：
  - `apps/web/frontend/src/components/workbench/Workbench.tsx`
  - `apps/web/frontend/src/components/workbench/SettingsDialog.tsx`
  - `apps/web/frontend/src/components/workbench/SettingsContent.tsx`
  - `apps/web/frontend/src/components/workbench/SettingsContent.test.tsx`
  - `apps/web/frontend/src/components/workbench/MobilePageShell.tsx`
  - `apps/web/frontend/src/components/workbench/MobilePageShell.test.tsx`
  - `apps/web/frontend/src/components/workbench/MobileSandboxesPage.tsx`
  - `apps/web/frontend/src/components/workbench/MobileSandboxesPage.test.tsx`
  - `apps/web/frontend/src/components/workbench/MobileSettingsPage.tsx`
  - `apps/web/frontend/src/components/workbench/MobileSettingsPage.test.tsx`
- 验证命令与结果：
  - `pnpm exec vitest run src/components/workbench/SettingsDialog.test.tsx src/components/workbench/SettingsContent.test.tsx src/components/workbench/MobilePageShell.test.tsx src/components/workbench/MobileSandboxesPage.test.tsx src/components/workbench/MobileSettingsPage.test.tsx src/lib/router.test.ts src/components/workbench/Workbench.test.tsx`：7 个测试文件、121 个测试通过。
  - `pnpm run typecheck`：通过。
  - `pnpm run typecheck:tests`：通过。
  - 未运行全量单测、Playwright 或全量回归。
- 偏差与遗留：产品代码严格限定在 `apps/web/frontend/`；桌面设置抽屉仍由 `DrawerShell` 包住 `SettingsContent layout="tabs"`，四个 tab 与 keepMounted 行为保持。移动端 Android Chrome 之外的 iOS Safari 合成滚轮、中文输入法组合态、Safari 工具栏抖动，以及剪贴板缺口仍按 PRD 登记。后续任务 04 处理手机输入属性 / 触控尺寸，05 接入终端功能键与统一编码，06 接入触摸终端滚动，07 完成视口 / 语音 / Android 收口，08 执行移动 e2e、最终回归与文档核销。
