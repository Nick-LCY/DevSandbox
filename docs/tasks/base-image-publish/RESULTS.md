# 基础镜像公开发布全轮结果

> 收口日期：2026-12-10。本文只记录本轮已提供的真实发布、失败与验证实证；历史 tag 与历史任务留档不改写。

## 结论

基础镜像首次真实公开发布已于 **2026-12-10** 完成。GitHub Actions run `48478336821` 使用 workflow `Publish Base Image`，通过 `workflow_dispatch` 手动触发，输入 `release_tag=v0.4.2`，未推送 `latest`。Docker Hub 当前公开内容只有 `0.4.2` 这一个 tag。

本轮任务集 01~03 均为 `done`；全轮没有在途开发任务。相关任务见 [[tasks/base-image-publish/01-ci-publish.md]]、[[tasks/base-image-publish/02-local-rename.md]]、[[tasks/base-image-publish/03-docs-and-closure.md]]。

## 轮次总表

| 轮次 | 结果 | 实证 |
|---|---|---|
| 01：CI 发布链 | done | `Publish Base Image` 的成功 run 为 `48478336821`；多架构推送与平台核对完成 |
| 02：本地命名统一 | done | 开发机完成六个历史 tag 的新仓库名 retag；这些历史 tag 未发布到 Docker Hub |
| 03：文档与收口 | done | 本 RESULTS、任务索引、看板与使用说明已同步 |

## 发布实证

### GitHub Actions

- Run：`48478336821`
- Workflow：`Publish Base Image`
- 触发方式：`workflow_dispatch` 手动触发
- `release_tag`：`v0.4.2`
- `latest`：本次未推送
- 以下步骤全部 success：
  - `Build and verify amd64 image before push`
  - `Build and push multi-architecture base image`
  - `Verify pushed image platforms`

### Docker Hub

仓库：`nicklin9907/sandbox-platform-base`

- 当前 tag 列表只有：`0.4.2`
- OCI image index digest：`sha256:58b88cc3eda3f4a6885e93600026132c4879932edac3eb7125068bf2810f2d7e`
- `linux/amd64` 子 manifest digest：`sha256:3e01dd1f861403f669811b0c16938450c5ca49e5bc0e12682f789ef42003b9f1`；压缩体积 `98,492,841` 字节（约 `98.5 MB`）
- `linux/arm64` 子 manifest digest：`sha256:a94713c0f37819f0d07773ff1218fc1cdd5353bfe62d02fdebd02cc7cb000ac4`；压缩体积约 `96.9 MB`
- `latest` 当前不存在；本次按用户要求未推送。

### 推送前本地自检

修复轮在本机以与 CI 相同的 `base-image` 构建上下文单独构建一份 amd64 镜像，然后运行 `base-image/verify.sh`，**65 项全部通过**。这是推送前本地验证，不是 CI 日志中的测试项数字。

## 首轮失败与修复

第一次运行为 run `48477739043`，失败原因是构建上下文错误地传成了仓库根目录；因此 `COPY entrypoint.sh` 和 `COPY cached-images` 找不到。

随后提交 `ab47f7e` 将构建上下文修复为 `base-image` 目录，之后以 `workflow_dispatch` 重跑并得到成功 run `48478336821`。因此本轮真实发布是**首轮失败、修复后重跑成功**，不是一次通过。

## 提交链

- `9489dc1`：文档提交，收口基础镜像发布文档。
- `ab47f7e`：`fix(ci)`，将基础镜像构建上下文改为 `base-image` 目录，修复首轮 `COPY` 找不到的问题。

## 已知边界

1. `arm64` 只经过构建与 manifest 存在性核对，**没有运行时验证**。
2. 推送前校验跑的是**另外单独构建的一份 amd64 镜像**（同 Dockerfile、同参数、同上下文），不是推上去的那一份字节；两者等价性靠构建确定性保证，**没有回拉校验**。
3. 历史 tag `0.2.0`、`0.3.0`、`0.3.1`、`0.4.0`、`0.4.1` 只存在于开发机，**没有发布到 Docker Hub**。
4. `latest` 目前**不存在**，按用户要求未推；后续需要时手动触发并勾选 `promote_latest`。

## 当前使用口径

> **2026-12-11 修订注记：** 基础镜像发布已改为**仅 `workflow_dispatch` 手动触发**，`v*.*.*` tag 不再触发该工作流、也不再自动更新 `latest`；`latest` 只由 `promote_latest` 决定；输入参数名由 `release_tag` 改为 `version`；版本校验改为与 `ARG BASE_VERSION` 三段完全相等。下方原文保留为 2026-12-10 当时的发布实证。

当前公开可拉取的版本是 `nicklin9907/sandbox-platform-base:0.4.2`。工作流仍保留 tag 触发自动 promote `latest`、手动触发由 `promote_latest` 控制的通用契约；本次手动发布未执行 promote。当前看板见 [[current-state.md]]，架构契约见 [[architecture/decisions/0026-基础镜像公开发布与命名-tag契约.md]]。
