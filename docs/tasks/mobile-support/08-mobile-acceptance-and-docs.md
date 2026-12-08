---
prd: prds/mobile-support.md
status: done
---
# 任务：移动 e2e、最终回归与文档收口

## 目标

新增手机主验收套件，在真实沙箱上覆盖手机布局、全屏路由、返回链、设置四区块、功能键条静态布局和触摸滚动；随后只在本任务执行一次全量门禁、桌面 e2e 全量和文档收口，并按四类证据逐条核销 PRD。

## 前置依赖

- 依赖 [[tasks/mobile-support/07-viewport-voice-and-android-closeout.md|07 视口、语音与 Android 收口]]。
- 需要 01～07 的实现、定向测试和 Android 真机记录均已可供最终核对。
- 主验收套件沿用现有 `apps/web/frontend/tests/` globalSetup：真后端、真沙箱与静态源。

## 改动文件清单

- 新建 `apps/web/frontend/tests/specs/22-mobile-support.spec.ts`
- 新建 `docs/tasks/mobile-support/RESULTS.md`
- 更新本任务状态与本任务集任务状态
- 更新 `docs/tasks/README.md`
- 更新 `docs/current-state.md`
- 更新 `docs/prds/README.md`（如 PRD 索引状态仍未反映任务拆分 / 收口）

## 实现要点

- 移动 spec 属于主验收套件 `apps/web/frontend/tests/`，不是 `apps/web/e2e/` 的静态 smoke。
- 不新增全局 Playwright project，避免现有 21 个 spec 整体重跑和真沙箱成本翻倍；在 spec 文件内用 `test.use({ ...devices['Pixel 7'], hasTouch: true })` 做局部覆盖。
- 移动 spec 运行方式：`pnpm exec playwright test --config=tests/playwright.config.ts tests/specs/22-mobile-support.spec.ts`，仍走既有 globalSetup。
- 用例控制在 4～6 条，复用同一个真实沙箱：
  - 手机工作台布局：顶栏 44、标签栏 42、终端占满、无侧栏 / 文件窗格 / Obsidian、标签 36 与触控目标至少 32。
  - 沙箱列表页：汉堡进入、头部顺序、点击沙箱直接进终端、无详情抽屉。
  - 返回链：终端 → 列表 → 设置 → 列表 → 终端；无历史直开时关闭回 `#/`。
  - 设置页：无 tablist、四个区块都在、缓存表格可横向滚动。
  - 功能键条静态布局：375px 两行四列、八键顺序、无额外直键、至少 32px；用视口模拟触发键盘态，不把真实软键盘当自动化证据。
  - 触摸滚动：Playwright 触摸手势覆盖纵向与横向且无异常。
- 收尾只跑一次：全量单测、`typecheck`、`typecheck:tests`、`build`、新增移动 spec，以及现有桌面 e2e 全量。记录命令、耗时、通过数、已知环境问题到 `RESULTS.md`。
- `RESULTS.md` 逐条核销 PRD 验收标准，证据分为「单测 / 移动 e2e / 用户手工验收 / 遗留」四档；iOS 三项只进入遗留档。

## 本轮硬约束

- 产品代码只改 `apps/web/frontend/`；不得改 `apps/web/backend/` 与 `apps/core/`。本任务允许更新 `docs/` 下的任务、结果、索引和看板文件。
- 真机范围只做 Android Chrome；iOS Safari 的合成滚轮、中文输入法组合态、Safari 工具栏抖动本轮不做，登记为遗留。
- 剪贴板保持已知缺口：不实现，不加长按菜单或补偿按钮。
- 功能键条固定八键 `Esc` `Ctrl` `Shift` `Tab` `←` `↓` `↑` `→`，不得增加 `Ctrl+C` 等直键。
- 手机设置页必须堆叠四个区块：general / proxy / templates / voice；语音区不得因 PRD 清单只列前三个 tab 而缺失。功能保留，宽表格横向滚动，不为手机另造控件。
- 中间任务只跑本任务相关单测 / 定向 e2e；不跑全量回归。全量单测、typecheck、build 与桌面 e2e 全量只在本任务跑一次。
- 不改后端 API、终端协议，不引入路由库、原生 App 或 PWA。

## 验证方式

工作目录：`apps/web/frontend`

移动定向 e2e：

```bash
pnpm exec playwright test --config=tests/playwright.config.ts tests/specs/22-mobile-support.spec.ts
```

最终一次性门禁：

```bash
pnpm exec vitest run
pnpm run typecheck
pnpm run typecheck:tests
pnpm run build
pnpm exec playwright test --config=tests/playwright.config.ts tests/specs/22-mobile-support.spec.ts
pnpm exec playwright test --config=tests/playwright.config.ts
```

最后一条桌面 e2e 命令只在本任务执行一次；不得在 01～07 提前执行全量单测、typecheck、build 或桌面 e2e。Android 真机证据由用户执行并回填，不以 Playwright 模拟软键盘代替。

## 完成标准

- [x] 新增移动 spec 使用局部 Pixel 7 + touch 覆盖，未新增全局 Playwright project，4～6 条用例复用同一真实沙箱。
- [x] 手机工作台、沙箱列表、返回链、设置四区块、功能键条静态布局和触摸滚动均有自动化证据。
- [x] 真实软键盘相关结论只来自 Android Chrome 真机；功能键不收键盘、视口、语音浮层恢复等阻塞项已记录。
- [x] 全量单测、两个 typecheck、build、新移动 spec 和桌面 e2e 全量各执行一次并记录命令、耗时、通过数和环境问题。
- [x] `RESULTS.md` 按「单测 / 移动 e2e / 用户手工验收 / 遗留」四档逐条核销 PRD 验收标准。
- [x] 任务状态、任务索引、current-state 和需要同步的 PRD 索引均已更新。

## 风险

- 主验收套件的 globalSetup 依赖真实后端与沙箱，移动用例必须复用已有 fixture / 沙箱，不能通过新 project 或重复 setup 放大成本。
- Playwright 不能证明真实软键盘行为；若把模拟键盘态当作真机证据，会错误核销阻塞级验收。
- 全量 e2e 可能受宿主资源与既有环境问题影响，`RESULTS.md` 必须记录实际通过数、失败归因和独立复跑，不改写成理想结果。
- 文档收口必须区分本轮未做的 iOS 三项、剪贴板缺口和真正失败项，避免把遗留写成通过。

## 完成记录

- 日期：2026-12-08。
- 移动 spec 提交：`9813708`；最终定向结果 **6 passed / 0 failed**，共 6 条，复用一个真实沙箱，局部 Pixel 7 + touch，无新增 project。
- 修补轮最终回归：Vitest **91 files / 1314 tests passed**；`typecheck`、`typecheck:tests`、`build` 通过；桌面验收 **105 passed / 4 failed（109 total）**。4 条失败经定向复跑确认属于既有 `01-lifecycle`、`08-file-injection`、`12-file-transfer` 问题，详见 [[tasks/mobile-support/RESULTS.md|RESULTS.md]]。
- 用户于 2026-12-08 完成桌面 Chrome 设备模式与真机交互验收并通过；代码未合并、未打 tag、未部署。
