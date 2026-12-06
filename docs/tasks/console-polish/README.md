# 控制台首屏加载与连接页打磨任务集

本目录是 `console-polish` 小轮的轻量任务集，范围来自 `current-state` TODO 板中的首屏加载优化、连接页 Enter 保存连接、连接页与设置页桌面端下载 URL 三项工作。本轮无 PRD，不新增 `docs/prds/` 文件。

**状态：doing。** 代码与自动化验收已完成，最终审查通过；代码 7 个提交（+ 归档提交）已在 `origin/main`；**用户手工验收已于 2026-12-06 通过，未打 tag、未发布**。任务页中的实现与自动化完成标准已标为 `done`，剩余事项属于交付收口，不虚列为代码任务。

## 口径

| 范围 | 收口内容 |
|---|---|
| 首屏加载 | 静态 HTML 内联 SVG 环形动画 + React `AppLoadingScreen`，主题 / reduced-motion / 无障碍 / `inert` 口径对齐；主 chunk **440,739** 字节；懒加载与错误边界完成 |
| 连接保存 | `ConnectionSetup` 与 `SettingsDialog` 连接区改原生 `form onSubmit`，Enter 保存，防重入与既有桌面连接顺序保持 |
| 下载入口 | `DESKTOP_RELEASES_URL` 共享，连接页、设置抽屉连接区、端口转发面板三处引用 |
| 桌面同步 | 结果返回与 reload effect 解耦，加入取消 / 超时、in-flight、代次、请求身份守卫 |

## 任务清单

| 编号 | 任务 | 状态 | 交付 |
|---|---|---|---|
| [[tasks/console-polish/01-console-polish.md\|01]] | 首屏加载、连接保存、下载入口与桌面同步竞态收口 | **done** | 实现口径、改动范围、门禁数字、审查结论与待执行交付事项 |

## 验收摘要

- vitest 全量 **67 个文件 / 1164 passed / 0 failed**。
- `typecheck` 与 `typecheck:tests` 双零错；build 成功，主 chunk **440,739** 字节。
- 全量真沙箱 e2e **92 = 91 passed / 1 failed / 0 flaky / 0 skipped**（约 **14.5 分钟**）；唯一失败是已登记的 `12-file-transfer` 面包屑根 crumb 脆化断言，独立重跑 **1 passed**，报告保留于 `apps/web/frontend/tests/artifacts/preserved-full-20261130-120746/`（gitignored）。
- 最终审查零 Critical、零 Warning，可合入。
- 7 个提交已推送至 `origin/main`；用户手工验收已于 2026-12-06 通过，未打 tag、未发布。

## 相关文档

- [[current-state.md|当前状态]]
- [[tasks/console-terminal-emulator/RESULTS.md|控制台终端轮留档]] — 终端常驻与快照基线
