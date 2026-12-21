---
prd: prds/self-hosted-console.md
status: done
---
# 任务：跨后端形态阻断语音凭据误发

> 需求见 [[prds/self-hosted-console.md|自托管控制台形态 PRD]]；口径见 [[architecture/decisions/0035-自托管语音改走同源后端端点并直发Cloudflare官方API.md|ADR 0035]]。

## 目标

自托管前端若把连接指向**其它后端**（连接基址 ≠ 页面 origin），则**不发起**语音请求，避免把 Cloudflare 凭据发到非本机后端。

## 完成标准

- [x] 前端按连接基址与页面 origin 判定跨后端。
- [x] 跨后端时不发语音请求，并提示当前连接不支持语音。
- [x] 跨后端不发送带平台令牌或 BYOK 的请求（包括测试密钥）。
- [x] 切回同源后语音恢复，无需重载。
- [x] 后端没有代转发到其它后端的语音路径。
- [x] 两种连接态有测试覆盖；跨后端阻断与自托管入口 Playwright 验收见 [[tasks/linux-installer/RESULTS.md#自托管接入|自托管接入]]。

## 进展

跨后端语音停用与凭据阻断验收完成；证据见 [[tasks/linux-installer/RESULTS.md#自托管接入|自托管接入]]。

## 依赖

- [[tasks/self-hosted-console/03-frontend-connection-default.md|03 前端连接默认同源]]。
- [[tasks/self-hosted-console/04-voice-same-origin-platform-proxy.md|04 语音同源端点与 BYOK 直发 Cloudflare 官方 API]]。
