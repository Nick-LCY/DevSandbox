# 沙箱启动复用已有主容器任务集

2026-12-14，事故修复，无独立 PRD。用户在停止再启动后丢失未挂载的 `/workspace` 文件。按 [[architecture/decisions/0030-沙箱启动复用已有主容器.md|ADR 0030]] 复用主容器，维持原挂载与数据归属约定。

## 任务清单

| 编号 | 任务 | 状态 | 交付 |
|---|---|---|---|
| [[tasks/start-reuse-container/01-start-reuse-container.md\|01]] | 主容器复用、状态校验与停止提示 | `done` | 按完整 ID 启停并复查，保留原容器与文件 |
| [[tasks/start-reuse-container/02-documentation.md\|02]] | 后端 API、基础镜像和前端文档 | `done` | 已同步三个模块的启停、缓存凭据与文件保留说明 |

## 交付记录

[[tasks/start-reuse-container/RESULTS.md|事故、提交链与定向测试结果]]。全量 e2e 未运行。历史缓存清单任务中的启停补齐凭据和令牌刷新结论仅适用于旧实现。
