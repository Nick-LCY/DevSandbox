---
prd: prds/voice-input.md
status: done
---
# 任务：Worker 端点与构建期路由

## 目标

落地官方控制台构建所使用的绝对语音端点：由 Worker 代发 Workers AI Batch 转写，完成两次调用组合的密钥测试、桌面跨源访问、静态资产路由与 CSP / CORS 配置；自托管或换域名构建不提供语音能力。

## 完成标准

- [x] 新增 `POST /edge/stt` Worker 端点，与后端 `/api` 前缀分离；Worker 使用请求中的 Account ID 与 API Token 代发到固定的 Workers AI Whisper 模型，并采用 Batch 转写。
- [x] 前端语音请求地址落实为构建期注入的绝对 HTTPS 域名常量 `VOICE_INPUT_EDGE_STT_URL`，官方值为 `https://dev.sankabox.com/edge/stt`；运行时不从 `window.location` 推导，也不使用相对路径。
- [x] 「测试密钥」由 Worker 侧两次调用组合完成：`GET /user/tokens/verify` + `GET /accounts/{id}/ai/models/search`；两次调用均成功才提示成功，并分别映射 Token、Account ID / 权限、配额或限流、网络失败文案。
- [x] Worker CORS 明确允许现有桌面运行形态的 `tauri://localhost` 与 `http://tauri.localhost` 来源，并保持网页官方域名可用；不再以“网页同源请求也必须走 CORS 白名单”作为实现要求。
- [x] 桌面端 host 级 CSP 的 `connect-src` 加入该构建期 Worker 绝对来源，同时保留既有 host 级收敛，不使用任意 scheme 通配。
- [x] `wrangler.toml` 的 `assets.run_worker_first` 只拦截 `/edge/stt` 与 `/edge/verify` 两条具体路径；静态资产、哈希路由与页面加载分发路径不回归。
- [x] Terraform 继续不声明 `workers_script`，Worker 脚本与静态资产仍由 `wrangler` 单一所有者管理。
- [x] 明确官方域名构建与自托管 / 换域名构建的边界：后者因绝对端点常量不随部署域名改写而不提供语音能力，不增加运行时猜测或降级代理。

## 依赖

- [[tasks/voice-input/01-prototype-and-contract.md|01 语音链路打样与平台前置验证]]；上游音频体结论已闭合，桌面完整 Windows 打包验证仍由 [[tasks/voice-input/06-desktop-verification.md|06 桌面自定义协议形态实机验证包]] 独立收口。

## 进展（2026-12-07 收口）

- `/edge/stt`、`/edge/verify` 与构建期绝对 `VOICE_INPUT_EDGE_STT_URL` 已落地；Worker 只拦截两条具体路径，静态资产路由与 Terraform 不声明 `workers_script` 的所有权边界保持。
- 「测试密钥」已固定为 Worker 代发 `GET /user/tokens/verify` 与 `GET /accounts/{id}/ai/models/search`；原先误用要求 Account Settings 读权限的 `GET /accounts/{id}` 已移除。
- CORS 覆盖 `tauri://localhost` 与 `http://tauri.localhost`，host 级 CSP 加入官方 Worker 来源；自托管 / 换域名构建不提供语音能力。
