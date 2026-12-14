# 沙箱启动复用已有主容器任务集

2026-12-14，事故修复，无独立 PRD。用户在停止再启动后丢失未挂载的 `/workspace` 文件。按 [[architecture/decisions/0030-沙箱启动复用已有主容器.md|ADR 0030]] 复用主容器，维持原挂载与数据归属约定。

## 任务清单

| 编号 | 任务 | 状态 | 交付 |
|---|---|---|---|
| [[tasks/start-reuse-container/01-start-reuse-container.md\|01]] | 主容器复用、状态校验与停止提示 | `done` | 按完整 ID 启停并复查，保留原容器与文件，创建时核验同名容器归属 |
| [[tasks/start-reuse-container/02-documentation.md\|02]] | 后端 API、基础镜像和前端文档 | `done` | 已同步三个模块的启停、缓存凭据与文件保留说明 |

## 交付记录

`main` 截至 `5e262d0`，代码、测试和模块文档均已完成。核心包、前端弹窗、Ruff、差异检查与真机定向 root 用例通过。真机确认非平台容器占用同名时拒绝创建，原容器 ID 和标签不变。已有账号回滚后需恢复访问的问题已列入 [[current-state.md#待办|待办]]。

全量 e2e 仅运行一次，112 条中 108 passed / 4 failed / 0 skipped。4 条失败均判定为既有问题，本轮未修复，未发现新增回归。详见 [[tasks/start-reuse-container/RESULTS.md|事故、提交链与最终回归证据]]。

历史缓存清单任务中的启停补齐凭据和令牌刷新结论仅适用于旧实现。
