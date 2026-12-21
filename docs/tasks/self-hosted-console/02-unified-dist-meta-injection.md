---
prd: prds/self-hosted-console.md
status: done
---
# 任务：统一 dist 与后端注入运行期 meta

> 需求见 [[prds/self-hosted-console.md|自托管控制台形态 PRD]]；口径见 [[architecture/decisions/0034-自托管形态采用同端口静态前端与纯API模式并存.md|ADR 0034]]。

## 目标

前端**只有一份产物**。自托管形态由后端在返回入口页时注入运行期 meta，前端以 meta 为运行期配置的唯一来源；官方 Worker 形态继续用构建期常量，两侧取值口径一致。

## 完成标准

- [x] 后端入口注入运行期 meta：前端模式、同源基址、语音模式与平台版本。
- [x] 深链 / 刷新生效，静态资源路径与哈希路由正常。
- [x] 前端以 meta 为自托管运行期配置来源；桌面与 Worker 保持既有构建期常量路径。
- [x] meta 缺失时按既定降级行为处理，不白屏。
- [x] meta 有无两态测试覆盖；入口 meta 与静态资源缓存头实测见 [[tasks/linux-installer/RESULTS.md#自托管接入|自托管接入]]。

## 进展

统一 dist 与后端注入 meta 已实现并验收；入口 meta、缓存头及自托管入口 Playwright 证据见 [[tasks/linux-installer/RESULTS.md#自托管接入|自托管接入]]。真实 tag / Release 待执行。

## 依赖

- [[tasks/self-hosted-console/01-backend-static-hosting.md|01 后端可选静态托管]]（注入点依赖入口页由后端返回）。
