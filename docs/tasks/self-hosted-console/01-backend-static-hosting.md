---
prd: prds/self-hosted-console.md
status: done
---
# 任务：后端可选静态托管与 `--web-ui on|off`

> 需求见 [[prds/self-hosted-console.md|自托管控制台形态 PRD]]；口径见 [[architecture/decisions/0034-自托管形态采用同端口静态前端与纯API模式并存.md|ADR 0034]]。

## 目标

后端恢复**可选**的静态托管能力，并由安装器参数 `--web-ui on|off` 控制（默认 `on`）。这是自托管形态的地基：同一监听端口同时提供前端入口页与 `/api`。

## 完成标准

- [x] 后端可选静态托管：`on` 同端口返回入口页与静态资源，`off` 根路径 404、只提供 `/api`。
- [x] Linux 包默认 `on`；官方后端与纯 API 部署保持 `off`，健康契约不变。
- [x] 安装器支持 `--web-ui on|off`，默认 `on`，设置随配置保留。
- [x] 静态产物不可用不影响 API；有日志与前端降级提示。
- [x] `/api/health` 字段集合不变，未恢复 `console_mounted`。
- [x] 两态及产物缺失分支有测试；本轮后端门禁 563 项通过。隔离 VM 同端口安装及 `--web-ui off/on` 实测见 [[tasks/linux-installer/RESULTS.md#自托管接入|自托管接入]]。

## 进展

实现与测试完成，已随 `v0.7.0` 正式发布。隔离 VM 验证默认同端口安装及 `--web-ui off/on`；证据见 [[tasks/linux-installer/RESULTS.md#自托管接入|自托管接入]]。

## 依赖

- 无（本任务集的地基，可与 [[tasks/self-hosted-console/02-unified-dist-meta-injection.md|02 统一 dist 与 meta 注入]] 并行）。
