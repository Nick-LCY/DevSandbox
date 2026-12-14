---
prd: null
status: done
---
# 任务：同步后端 API、基础镜像与前端说明

## 已应用的改动摘要

三份模块文档已按 [[architecture/decisions/0030-沙箱启动复用已有主容器.md|ADR 0030]] 和审查后的实现更新。

- `apps/web/backend/API.md` 第 11.2 节列出三个启动分支。已运行时幂等返回，另外两条路径先校验注入副本，再准备代理。启停按完整 ID 操作并按名称复查，创建失败只按本次成功返回的完整 ID 回滚容器。第 11.5 节同步代理检查的适用范围，第 17 章说明缓存凭据的注入时机，第 18 章区分启停与显式刷新。
- `base-image/README.md` 说明只有新建主容器时才注入缓存地址与令牌。启停原容器不补齐凭据，也不更新已轮换的令牌。未挂载的 `/workspace` 随原容器跨启停保留，删除沙箱或外部删除容器后无法恢复。
- `apps/web/frontend/README.md` 的停止确认说明与 `StopSandboxDialog` 逐字一致。

> 停止沙箱会保留原容器。只要原容器仍在，再次启动就会继续使用它。删除沙箱，或在平台之外删除容器，容器内未挂载的文件将无法恢复。

## 验收

- [x] 三份差异通过 `git apply --check --unidiff-zero` 并已应用。同步校正代理检查顺序和停止弹窗文案，保留共享代理、转发容器各自的重建规则。
- [x] 下列复检无匹配，`grep` 退出码为 1。弹窗定向测试 6 项通过，详见 [[tasks/start-reuse-container/RESULTS.md|交付记录]]。

```bash
grep -nE '即自愈|重新注入新值|那会重建容器|重启一次|再次启动时会继续使用原容器|在代理和守护进程就绪后' apps/web/backend/API.md base-image/README.md apps/web/frontend/README.md
```
