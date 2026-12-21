# 自托管控制台形态任务集

本任务集覆盖 [[prds/self-hosted-console.md|自托管控制台形态 PRD]]（目标版本 **v0.7.0**）的落地与验收：Linux 包默认在**同一端口**同时提供前端与 API（`--web-ui on|off`），首次打开**只填令牌**即可工作，语音在自托管形态下**不依赖官方网页域名**。口径见 [[architecture/decisions/0034-自托管形态采用同端口静态前端与纯API模式并存.md|ADR 0034]] 与 [[architecture/decisions/0035-自托管语音改走同源后端端点并直发Cloudflare官方API.md|ADR 0035]]。

**状态：实现与测试完成，发布待执行。** 01~06 均 `done`；本轮统一验收已通过。真实 `v0.7.0` tag 与 Release 尚未执行，本文不代表已发布。

## 清单

| 文件 | 内容 | 状态 |
|---|---|---|
| [[tasks/self-hosted-console/01-backend-static-hosting.md]] | 后端可选静态托管与 `--web-ui on|off`：同端口返回前端与 `/api`，产物缺失不拖垮 API，健康契约不变 | done |
| [[tasks/self-hosted-console/02-unified-dist-meta-injection.md]] | 统一 dist 与后端注入运行期 meta：一份产物、meta 为运行期配置唯一来源 | done |
| [[tasks/self-hosted-console/03-frontend-connection-default.md]] | 前端连接默认同源、首次只填令牌；仍可改其它后端地址 | done |
| [[tasks/self-hosted-console/04-voice-same-origin-platform-proxy.md]] | 语音同源端点 `/api/voice/stt`、`/api/voice/verify`：平台 Bearer 认证，BYOK 只发往 Cloudflare 官方 API | done |
| [[tasks/self-hosted-console/05-cross-backend-credential-guard.md]] | 跨后端形态阻断语音凭据误发：不发请求、无带凭据出站 | done |
| [[tasks/self-hosted-console/06-acceptance-release-and-docs.md]] | 统一测试、v0.7.0 正式发布与文档收口 | done（实现与测试完成，发布待执行） |

## 依赖顺序

`01`（地基，可与 `02` 并行）→ `02` → `03`；`04` 依赖 `01`；`05` 依赖 `03` 与 `04`；`06` 收口依赖前五项。

```text
01 ─┬─▶ 02 ─▶ 03 ─┐
    │             ├─▶ 05 ─▶ 06
    └─▶ 04 ──────┘
```

## 说明

- **官方形态不变**：官方网页与桌面继续走 Worker 的 `/edge/stt`（ADR 0022），官方后端仍是纯 API（ADR 0019）；本轮只**新增**自托管路径，不改官方链路。
- **纯 API 模式保留**：`--web-ui off` 时后端行为与 ADR 0019 完全一致（根 404、只提供 `/api`）；`/api/health` 字段集合不变，不恢复 `console_mounted`。
- **不依赖官方域名**：自托管语音由本机后端代发 BYOK，出站只到 Cloudflare 官方 API；跨后端形态直接禁用语音，不代转发。
- **发布**：v0.7.0 统一测试通过后正式发布，沿用同一 tag 出 Windows 包、Worker 产物、Linux 后端包、`install.sh`、`SHA256SUMS`；**用户指南与发布流程文档的改动另委派**，本轮不改。
- 需求原文见 [[prds/self-hosted-console.md|PRD]]；看板见 [[current-state.md|当前状态]]。
