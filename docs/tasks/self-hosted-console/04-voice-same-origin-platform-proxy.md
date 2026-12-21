---
prd: prds/self-hosted-console.md
status: done
---
# 任务：语音同源端点与 BYOK 直发 Cloudflare 官方 API

> 需求见 [[prds/self-hosted-console.md|自托管控制台形态 PRD]]；口径见 [[architecture/decisions/0035-自托管语音改走同源后端端点并直发Cloudflare官方API.md|ADR 0035]]。

## 目标

自托管形态的语音端点改为**同源** `POST /api/voice/stt` 与 `POST /api/voice/verify`，用**平台 Bearer** 认证；后端拿 BYOK 凭据**只发往 Cloudflare 官方 API**，不依赖官方网页域名。

## 完成标准

- [x] `/api/voice/stt` 与 `/api/voice/verify` 同源并由平台 Bearer 保护。
- [x] BYOK Account ID 与 Token 只用于请求 Cloudflare 官方 API。
- [x] 测试密钥执行 Token 与目标 Account Workers AI 两次校验。
- [x] BYOK 不落盘、不写日志，错误分类沿用既有固定文案。
- [x] 官方网页与桌面继续走 Worker 端点。
- [x] 鉴权与上游错误测试通过；真实 VM 语音端点 401 / 400 实测见 [[tasks/linux-installer/RESULTS.md#自托管接入|自托管接入]]。

## 进展

语音同源端点与后端代理实现完成；401 / 400 负例及无官方网页域名依赖的调用路径已验收，证据见 [[tasks/linux-installer/RESULTS.md#自托管接入|自托管接入]]。

## 依赖

- [[tasks/self-hosted-console/01-backend-static-hosting.md|01 后端可选静态托管]]（端点与前端同源）。
