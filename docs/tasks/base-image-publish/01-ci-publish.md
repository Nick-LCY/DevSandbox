---
prd:
status: done
---
# 任务：基础镜像 GitHub Actions 发布链

## 目标

建立基础镜像的 CI-only 构建与推送流程：校验 release tag 与 `BASE_VERSION` 契约，在多架构推送前完成 amd64 镜像验证，并将 Docker Hub 凭据限制在仓库级 secrets。

## 完成标准

- [x] 新增 `.github/workflows/publish-base-image.yml`，支持 `v*.*.*` tag 触发和 `workflow_dispatch`。
- [x] release tag 与 `base-image/Dockerfile` 的 `ARG BASE_VERSION` 均只接受稳定版本 `v?MAJOR.MINOR.PATCH`，拒绝预发布后缀与 `+` 构建元数据，且主次版本一致，修订号可独立递增；push tag 从该 tag 构建，手动触发从用户选择的 ref（默认 `main`）构建，`release_tag` 仅作版本校验；tag 触发成功时更新 `latest`，手动触发需显式勾选。
- [x] 固定 `DOCKER_CLI_VERSION=29.6.2`，先构建并验证 `linux/amd64`，通过 `base-image/verify.sh` 与冒烟自检后再推送 `linux/amd64` + `linux/arm64`。
- [x] 使用仓库级 `DOCKERHUB_USERNAME` / `DOCKERHUB_TOKEN`，基础镜像发布并发串行、使用 GitHub Actions cache。
- [x] 新增 `scripts/verify-base-image-release.mjs`，正例与负例自测通过；workflow YAML 语法校验通过。

> **2026-12-11 修订注记：** 上述“tag 触发、主次版本一致、修订号独立递增、tag 自动更新 `latest`”等完成标准已被 2026-12-11 的解耦决定取代。新口径为：仅 `workflow_dispatch` 手动触发，`v*.*.*` tag 不再触发该工作流或自动更新 `latest`，输入参数使用 `version` 与 `promote_latest`，`latest` 只由 `promote_latest` 决定，版本校验与 `ARG BASE_VERSION` 三段完全相等；原完成标准保留为历史记录。

## 依赖

- 无

## 2026-12-10 审查修复轮

本轮发布链在实现完成后经审查发现 4 个 Critical，以下记录问题与修复结果，不将它们追溯表述为初始即正确：

- **旧 tag checkout 导致首发布失败**：手动触发原先按输入的 `release_tag` checkout；首次发布要对已存在的 `v0.4.2` 手动触发，而该 tag 早于本轮 workflow 与校验脚本，因而找不到脚本。现改为手动触发从用户在 Actions 页面选择的 ref 构建，默认 `main`；push tag 触发仍从该 tag 构建。
- **输入可控制 ref**：`release_tag` 原先会影响 checkout，存在把无关源码送进带 Docker Hub 凭据发布流程的风险。现 `release_tag` 只传给版本校验，不参与 checkout；源码 ref 由触发事件（tag）或用户选择的 `workflow_dispatch` ref 决定。
- **`docker build --load` 参数不存在**：原先使用不存在的 `docker build --load` 形式。现改为 `docker buildx build --platform linux/amd64 --load`，先在本地产出 amd64 镜像，再运行 `base-image/verify.sh` 与冒烟检查，通过后才进行多架构推送。
- **脚本接受 prerelease**：原先版本脚本接受预发布版本。现 release tag 与 `ARG BASE_VERSION` 均严格限制为稳定版本 `v?MAJOR.MINOR.PATCH`，拒绝 `-beta` 等预发布后缀和 `+` 构建元数据，并校验主次版本一致。

审查修复后的架构边界也已钉明：amd64 执行运行时验证；arm64 只经过构建与发布后 manifest 存在性核对，不做运行时验证。
