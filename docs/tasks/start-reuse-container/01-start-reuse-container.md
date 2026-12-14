---
prd: null
status: done
---
# 任务：修复停止再启动丢失主容器可写层

## 目标

保留沙箱原有主容器与未挂载文件，明确启停失败和删除沙箱时的数据边界。事故根因、实现与验收证据见 [[tasks/start-reuse-container/RESULTS.md|交付留档]]。

## 完成标准

- [x] 已运行则幂等返回，已停止则原地启动，仅确认不存在时新建。任何启动分支都不删除已有主容器。
- [x] 验证停止及再次启动后容器 ID 一致，未挂载的 `/workspace` 文件内容不变，复用时沿用原环境。
- [x] 探测故障与容器不存在分开处理。原地启动或新建前检查注入副本。主容器启停命令与实测结果均需校验。
- [x] 依赖容器停止失败只记错误日志。停止确认弹窗明确启停复用和删除风险。
- [x] 首次创建时按标签核验同名容器归属。真机确认非平台容器占名时拒绝创建，原容器完整 ID 与标签不变。已有账号的回滚问题已列入 [[current-state.md#待办|待办]]。
- [x] 已同步 [[tasks/start-reuse-container/02-documentation.md|三个模块的说明]]，并记录可写层、缓存令牌和宿主代理 CA 缺失时的边界。
- [x] 核心包最终一轮 126 passed，前端弹窗 6 passed，Ruff 与 `git diff --check` 通过。`5e262d0` 真机定向 root 用例 3 passed / 0 failed / 0 skipped。
- [x] 已完成一次全量 e2e 并逐条核查失败。112 条中 108 passed / 4 failed / 0 skipped，4 条均为既有问题，本轮未修复，未发现新增回归。证据见 [[tasks/start-reuse-container/RESULTS.md#最终回归|最终回归]]。

## 依赖

无独立 PRD。决策见 [[architecture/decisions/0030-沙箱启动复用已有主容器.md|ADR 0030]]。
