# 发布流程约定

桌面端与控制台前端的发布链约定。适用对象：`.github/workflows/release.yml`、`scripts/verify-release-version.mjs`、Cloudflare Worker 部署与 GitHub Release 创建。

## 维护模式与发布触发

- **本仓库由单人维护**：没有多人评审流，也没有第二人把关环节。
- **正式发布 = 推送一个 `vX.Y.Z` tag**：tag 版本与下列五个版本字段逐一一致即可推送，推送该 tag 即视为正式发布触发动作。
- **不配置 `production` Environment 的 required reviewers**。
- **不配置 `v*.*.*` tag 保护 / 部署规则**（不做 tag 限制，也不做 tag 触发限制）。
- 由此，**首次发布的唯一外部前置是「准备好版本号并 push tag」**，不存在「先在 GitHub Settings 配置审批与保护规则」这一步。

## `production` Environment 的定位

- workflow 的 `deploy-worker` job 可声明 `environment: production`，**仅作为 Worker 部署记录的分类标签**——便于在 Actions 列表与部署记录里区分生产发布。
- 它**不是审批门禁、不是安全门禁**：不阻塞发布，不要求人工批准，**不设置 required reviewers**。
- 该 Environment 是**可选**的：若仓库中不保留它，发布链（构建 → Worker 部署 → 创建 Release）同样正常工作。

## 凭据与最小暴露面

- `CLOUDFLARE_API_TOKEN` 存放在目标仓库 secrets 中。
- 该 token **只在最终 `pnpm exec wrangler deploy` 步骤注入**；checkout、artifact 下载与校验、依赖安装等更早步骤不可见。
- 构建侧（`build-windows`）不接触任何 Cloudflare 生产凭据。

## 版本一致性

`scripts/verify-release-version.mjs` 将 tag 版本与五个字段逐一比对，全部一致才放行：

- `apps/desktop/package.json`
- `apps/web/frontend/package.json`
- `infra/worker/package.json`
- `apps/desktop/src-tauri/tauri.conf.json`
- `apps/desktop/src-tauri/Cargo.toml`

## 产物与已知限制

- Windows x64 NSIS 安装包**未签名可接受**；SmartScreen 告警属于已知限制，**不作为发布失败条件**。
- 桌面端 release profile 的 `panic = "abort"` 处置见 [[tasks/phase3-desktop/RESULTS.md|三期留档]] 与 [[current-state.md|当前状态]] 的 TODO 区（与本约定无冲突）。

## 版本发布记录

- `v0.2.0`（2026-11-26）：annotated tag 已推送；推送前 `scripts/verify-release-version.mjs v0.2.0` 校验通过（matches 5 version files）。Actions run `45832306595` 已 completed / `success`（<https://github.com/Nick-LCY/DevSandbox/actions/runs/45832306595>），`build-windows`、`deploy-worker`、`create-release` 三个 job 全部 `success`；GitHub 正式 Release 已创建（<https://github.com/Nick-LCY/DevSandbox/releases/tag/v0.2.0>），资产 `DevSandbox-0.2.0-windows-x64-setup.exe` 为 4,457,358 字节（约 4.25 MB）；Cloudflare 前端 Worker 部署成功。本轮仅前端改动，宿主侧后端服务未重启或更新。
- `v0.3.0`（2026-11-28）：本轮交付提交包括 `833b2d2`（feat(web): 文件行单击预览、hover 按钮下载）、`a6fb3b0`（docs(release): 两轮验收状态与 v0.3.0 发布准备）与 `04e3e71`（chore(release): 版本号 0.3.0）；annotated tag `v0.3.0` 已指向 `04e3e71` 并推送。`scripts/verify-release-version.mjs v0.3.0` 校验通过（matches 5 version files，另含 Cargo.lock 本包条目）。Actions run `46151835072` 已 completed / `success`（<https://github.com/Nick-LCY/DevSandbox/actions/runs/46151835072>），`build-windows`、`deploy-worker`、`create-release` 三个 job 全部 `success`；GitHub 正式 Release 已创建（<https://github.com/Nick-LCY/DevSandbox/releases/tag/v0.3.0>），资产 `DevSandbox-0.3.0-windows-x64-setup.exe` 为 4,764,958 字节（约 4.54 MB），未签名；Cloudflare 前端 Worker 部署成功。本轮为纯前端改动，宿主侧后端无变更。用户手工安装验证通过（2026-11-28）：安装 / 启动 / 连接验证完成；安装包未签名，SmartScreen 告警仍是已知限制。

## 状态口径（不得越界声明）

- **workflow 文件已交付 ≠ 已发布**：只有真实 `vX.Y.Z` tag 触发的 run 才能作为线上部署与 Release 成功的证据。
- 未 push 真实 tag 之前，不得声称 Cloudflare Worker 已线上部署、GitHub 正式 Release 已创建。
- 首次真实 tag 发布的任务与留档见 [[tasks/phase3-desktop/11-first-tag-release.md|首次真实 tag 发布]] 与 [[tasks/phase3-desktop/RESULTS.md|三期留档]]。
