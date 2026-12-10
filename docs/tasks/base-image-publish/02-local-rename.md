---
prd:
status: done
---
# 任务：基础镜像本地命名统一

## 目标

将本地基础镜像名与公开 Docker Hub 仓库统一为 `nicklin9907/sandbox-platform-base`，保留 tag 号不变，并完成既有六个 tag 的本地 retag。

## 完成标准

- [x] 当前本地构建、验证和 `FROM` 示例使用 `nicklin9907/sandbox-platform-base`。
- [x] `0.2.0`、`0.3.0`、`0.3.1`、`0.4.0`、`0.4.1`、`0.4.2` 六个历史 tag 已在开发机 retag 到新名字下。
- [x] 旧名 tag 暂时保留，历史文档与各轮留档不改写。
- [x] Docker CLI 版本不进入 tag；当前构建参数固定为 `DOCKER_CLI_VERSION=29.6.2`，不匹配时由使用者自行重建。

## 依赖

- 无

## 备注

- 历史 tag `0.2.0`、`0.3.0`、`0.3.1`、`0.4.0`、`0.4.1` 只存在于开发机，未发布到 Docker Hub；`0.4.2` 已于 2026-12-10 首次发布。需要其它历史版本时由使用者自行 retag。
