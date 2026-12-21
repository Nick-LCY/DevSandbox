---
prd: prds/self-hosted-console.md
status: done
---
# 任务：统一测试、v0.7.0 发布与文档收口

> 需求见 [[prds/self-hosted-console.md|自托管控制台形态 PRD]]；发布口径见 [[conventions/release-process.md|发布流程与版本记录]]。

## 目标

本轮实现完成后走**统一测试**，通过后正式发布 **v0.7.0**（用户已决定），并把文档状态同步到真实结论。

## 完成标准

- [x] 统一门禁通过；四条 e2e spec 均全过：01 **8/8**、12 **3/3**、21 **11/11**、22 **9/9**。
- [x] v0.7.0 真实 tag / Release 已完成（2026-12-21，Release 为 Latest，四个发布 job 全绿）。
- [x] 隔离 VM 自托管验收通过：同端口、前端开关、meta/缓存、连接默认、语音及跨后端阻断。
- [x] PRD 验收项逐条核销并挂证据，任务集与看板同步。
- [x] ADR 0034 / 0035 及相关适用范围与实现一致；全轮记录见 [[tasks/linux-installer/RESULTS.md|Linux 安装器留档]]。
- [x] 用户指南与发布流程文档不在本轮范围，按 PRD 留白。

## 进展

实现、统一验收与 v0.7.0 发布均已完成。四条 e2e、门禁与自托管入口 Playwright 证据见 [[tasks/linux-installer/RESULTS.md#自托管接入|自托管接入]] 和 [[tasks/linux-installer/RESULTS.md#v070-发布前门禁|v0.7.0 发布前门禁]]。线上网页已更新，但浏览器只加载页面，未连接后端。

## 依赖

- [[tasks/self-hosted-console/01-backend-static-hosting.md|01]] ~ [[tasks/self-hosted-console/05-cross-backend-credential-guard.md|05]] 全部完成。
