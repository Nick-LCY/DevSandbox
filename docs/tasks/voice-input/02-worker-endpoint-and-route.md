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

- [[tasks/voice-input/01-prototype-and-contract.md|01 语音链路打样与平台前置验证]]；上游音频体结论已闭合，桌面完整 Windows 打包验证原由 06 桌面自定义协议形态实机验证包独立收口，该验证任务已于 2026-12-10 由用户决定撤销。

## 进展（2026-12-07 收口）

- `/edge/stt`、`/edge/verify` 与构建期绝对 `VOICE_INPUT_EDGE_STT_URL` 已落地；Worker 只拦截两条具体路径，静态资产路由与 Terraform 不声明 `workers_script` 的所有权边界保持。
- 「测试密钥」已固定为 Worker 代发 `GET /user/tokens/verify` 与 `GET /accounts/{id}/ai/models/search`；原先误用要求 Account Settings 读权限的 `GET /accounts/{id}` 已移除。
- CORS 覆盖 `tauri://localhost` 与 `http://tauri.localhost`，host 级 CSP 加入官方 Worker 来源；自托管 / 换域名构建不提供语音能力。

## 实现漂移与订正（2026-12-08）

本任务的目标契约仍是“构建期注入绝对 HTTPS 端点”，但 `v0.4.0` 期间的实际前端实现曾退化为 `apps/web/frontend/src/lib/voice-endpoint.ts` 默认相对路径 `/edge/stt`，并用 `window.location.origin` 解析请求地址。网页 origin 恰好是 Worker 域名 `https://dev.sankabox.com`，因此网页端碰巧正常；Windows 打包版的 origin 是 `http://tauri.localhost`，请求被送到 Tauri 本地资源服务，拿不到 JSON，最终被界面归类为“语音转写网络请求失败，请检查网络连接后重试”。桌面 dev 形态的 `http://localhost:5173` 则经 Vite 代理到 `127.0.0.1:8787`，不能证明打包产物访问生产 Worker 的路径正确。

`946a09f` 将该契约落实为 `apps/web/frontend/.env.production` 单点定义的 `VITE_VOICE_ENDPOINT=https://dev.sankabox.com/edge/stt`；网页构建与 Tauri `beforeBuildCommand` 共同执行 `vite build`，因此自动继承同一绝对端点，显式配置时不再参与 origin 解析。同时新增 `scripts/verify-voice-endpoint.mjs` 的三项断言（环境变量必须是绝对 HTTPS、Rust 默认来源同源、构建产物 JS 必须实际包含该绝对地址），并接入 release workflow 的 Tauri 构建后、artifact 上传前门禁；注释掉 `.env.production` 后构建按预期被门禁拒绝。该修复已随 `v0.4.1` 发布；Windows 打包版实机复验及其证据仍由 06 桌面自定义协议形态实机验证包独立负责。

维护约束：改官方语音端点时，必须同步修改 `apps/web/frontend/.env.production` 与 `csp.rs` 中的 `DEFAULT_VOICE_ENDPOINT` 两处；前端 `VITE_VOICE_ENDPOINT` 与 Rust `VOICE_ENDPOINT` / CSP 来源不可再各自漂移。错误分类的诊断缺口（CSP 拦截、请求未发出、本地 404、非 JSON 响应与真实网络故障被压成同一句文案）另列为未完成 TODO。

## 追加订正（2026-12-10）

- 用户已在 Windows 打包版实测 `v0.4.1` 测试密钥通过、语音链路正常，桌面自定义协议形态视为可用。
- 据此，原 06 桌面自定义协议形态实机验证任务已于 2026-12-10 由用户决定撤销；上文「仍由 06 独立负责」为 2026-12-08 的历史记录。
- 该撤销不等于麦克风四态、CORS / CSP 与 bracketed paste 已逐条留证，这两类逐条留证不再要求。
