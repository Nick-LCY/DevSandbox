---
prd: prds/voice-input.md
status: todo
---
# 任务：Worker 端点与构建期路由

## 目标

落地官方控制台构建所使用的绝对语音端点：由 Worker 代发 Workers AI Batch 转写，完成两次调用组合的密钥测试、桌面跨源访问、静态资产路由与 CSP / CORS 配置；自托管或换域名构建不提供语音能力。

## 完成标准

- [ ] 新增 `POST /edge/stt` Worker 端点，与后端 `/api` 前缀分离；Worker 使用请求中的 Account ID 与 API Token 代发到固定的 Workers AI Whisper 模型，并采用 Batch 转写。
- [ ] 前端语音请求地址落实为构建期注入的绝对 HTTPS 域名常量 `VOICE_INPUT_EDGE_STT_URL`，值包含 `/edge/stt`；运行时不从 `window.location` 推导，也不使用相对路径。
- [ ] 「测试密钥」由 Worker 侧两次调用组合完成：先做 Cloudflare Token 校验，再做目标 Account 的 Workers AI 可用性校验；只有两次调用都成功才提示成功，并能分别映射 Token、Account ID / 权限、配额或限流、网络失败文案。
- [ ] Worker CORS 明确允许现有桌面运行形态的 `tauri://localhost` 与 `http://tauri.localhost` 来源，并保持网页官方域名可用；不再以“网页同源请求也必须走 CORS 白名单”作为实现要求。
- [ ] 桌面端 host 级 CSP 的 `connect-src` 加入该构建期 Worker 绝对来源，同时保留既有 host 级收敛，不使用任意 scheme 通配。
- [ ] `wrangler.toml` 的 `assets.run_worker_first` 只拦截 `/edge/stt` 与 `/edge/verify` 两条具体路径；静态资产、哈希路由与页面加载分发路径不回归。
- [ ] Terraform 继续不声明 `workers_script`，Worker 脚本与静态资产仍由 `wrangler` 单一所有者管理。
- [ ] 明确官方域名构建与自托管 / 换域名构建的边界：后者因绝对端点常量不随部署域名改写而不提供语音能力，不增加运行时猜测或降级代理。

## 依赖

- [[tasks/voice-input/01-prototype-and-contract.md|01 语音链路打样与平台前置验证]]；01 未通过前不得按假设实现上游音频体与桌面权限路径。
