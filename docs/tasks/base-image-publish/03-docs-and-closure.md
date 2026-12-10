---
prd:
status: done
---
# 任务：基础镜像公开发布文档与收口

## 目标

同步基础镜像公开发布的架构决策、发布流程约定、基础镜像使用说明、根 README 使用路径、任务索引与当前状态，并如实登记本轮门禁与未执行项目。

## 完成标准

- [x] 新增并登记 ADR 0026，记录命名、tag、CLI 版本、CI-only、多架构、只发 base、MinIO 边界与历史留档口径。
- [x] 更新架构索引、发布流程约定、`base-image/README.md`、根 `README.md`、任务索引与 `docs/current-state.md`。
- [x] 新建任务集索引与 3 个 `done` 任务文件，明确交付物、门禁实况和首次真实发布尚未执行。
- [x] 如实记录已跑门禁：apps/core ruff rc=0、`tests/test_images.py` 17 passed、前端 typecheck、6 个前端单测文件 194 passed、版本校验脚本正负例、workflow YAML 语法校验、代码侧 `sandbox-platform/base` 零命中。
- [x] 如实记录未跑项目：全量 e2e、core 全量 pytest、root 级测试、真实 Docker Hub 发布。

## 依赖

- [[tasks/base-image-publish/01-ci-publish.md|01 基础镜像 GitHub Actions 发布链]]
- [[tasks/base-image-publish/02-local-rename.md|02 基础镜像本地命名统一]]

## 备注

- 文档与自动化已收口；唯一未完成项是用户首次在 Actions 页面对 `v0.4.2` 手动触发真实发布并核对双架构 manifest。
