# 文件行交互反转任务集

本目录是文件窗格文件行交互反转小轮的轻量任务集，需求来源见 [[prds/file-row-action-swap.md|文件行交互反转 PRD]]。

**状态：01 已于 2026-11-28 收口为 done，自动化验收与用户验收均通过；已随 `v0.3.0` 发布。** 交付提交为 `833b2d2`（feat(web): 文件行单击预览、hover 按钮下载）。自动化验收：`typecheck:tests` 通过，单测 **64 个测试文件，1142 / 1142 通过**，e2e 维持 **90 / 90**。用户已测试确认交互反转无问题。发布实证：Actions run `46151835072` 已成功，GitHub 正式 Release 已创建（<https://github.com/Nick-LCY/DevSandbox/releases/tag/v0.3.0>），资产 `DevSandbox-0.3.0-windows-x64-setup.exe` 为 4,764,958 字节（约 4.54 MB），未签名；Cloudflare 前端 Worker 部署成功。本轮为纯前端改动，宿主侧后端无更新。

## 口径

| 项目 | 新口径 |
|---|---|
| 文件行单击 | 预览；复用原 hover 眼睛按钮路径，含大于 2 MB 二次确认 |
| 文件行 hover 按钮 | 下载；lucide `Download`、`aria-label="下载"`、约 150ms 淡入、可聚焦、阻止冒泡 |
| 目录行 | 保持原有目录导航行为 |
| 形态 | 网页与桌面共用组件，两端一致 |
| 历史口径 | 「单击下载、hover 眼睛预览」自 2026-11-28 起作废，仅保留作历史记录 |

## 任务清单

| 编号 | 任务 | 状态 | 交付 |
|---|---|---|---|
| [[tasks/file-row-action-swap/01-file-row-action-swap.md\|01]] | 文件行交互语义反转与验收留档 | **done** | 实现口径、改动文件、自动化与用户验收、`833b2d2` 提交及 `v0.3.0` 发布实证 |

## 相关文档

- [[prds/file-row-action-swap.md|文件行交互反转 PRD]]
- [[tasks/file-pane-obsidian/README.md|文件窗格与 Obsidian 阅读器任务集]] — 历史旧语义留档
- [[current-state.md|当前状态]]
