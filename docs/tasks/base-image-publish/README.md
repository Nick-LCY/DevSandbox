# 基础镜像公开发布任务集

本任务集收口本轮「基础镜像公开发布到 Docker Hub」工作：公开仓库为 `nicklin9907/sandbox-platform-base`，本地镜像名同步统一，正式构建与推送只在 GitHub Actions 进行；只发布平台基础镜像，不发布已退役的官方默认全栈沙箱镜像。

本轮自动化、命名同步与文档工作已完成，3 个任务均为 `done`。**首次真实发布尚未执行**：唯一未完成项是用户在 Actions 页面从所选 ref（默认 `main`）手动触发一次，输入 `release_tag=v0.4.2` 仅用于版本校验，并核对 Docker Hub 上 `linux/amd64` + `linux/arm64` 的 manifest。

## 任务清单

| 编号 | 任务 | 状态 | 交付物与门禁 |
|---|---|---|---|
| [[tasks/base-image-publish/01-ci-publish.md\|01]] | GitHub Actions 发布链 | **done** | `publish-base-image.yml`、版本一致性脚本、amd64 预检、多架构推送、仓库级 Docker Hub secrets、串行并发与 Actions cache |
| [[tasks/base-image-publish/02-local-rename.md\|02]] | 本地命名统一 | **done** | 本地名与 Docker Hub 名统一；六个历史 tag 已 retag；旧名 tag 暂留，历史留档不改写 |
| [[tasks/base-image-publish/03-docs-and-closure.md\|03]] | 文档与收口 | **done** | ADR、发布约定、两份 README、current-state、架构与任务索引同步；门禁实况如实留档 |

依赖关系：

```text
01（CI 发布链） ─┐
02（本地命名） ──┼──▶ 03（文档与收口）
```

## 门禁实况

已跑：

- `apps/core` ruff，rc=0；
- `apps/core` `tests/test_images.py`，17 passed；
- 前端 typecheck，通过；
- 6 个前端单测文件，194 passed；
- `scripts/verify-base-image-release.mjs` 正例与负例自测，通过；
- workflow YAML 语法校验，通过；
- 代码侧 `sandbox-platform/base` 零命中。

未跑：

- 全量 e2e；
- core 全量 pytest；
- root 级测试；
- 真实 Docker Hub 发布。

## 长期口径

- 决策见 [[architecture/decisions/0026-基础镜像公开发布与命名-tag契约.md|ADR 0026]]。
- 发布流程见 [[conventions/release-process.md|发布流程约定]]。
- 当前看板见 [[current-state.md|当前状态]]。
