---
prd: prds/voice-input.md
status: done
---
# 任务：语音链路打样与平台前置验证

## 目标

在真实目标形态下验证本轮最不确定的两条硬前置：Worker 代发时上游是否接受二进制音频体，以及桌面 WebView2 自定义协议下麦克风权限与安全上下文是否成立。产出可供后续任务直接施工的事实口径，不提前把长录音能力或桌面权限行为当作假设闭合。

## 完成标准

- [x] 在目标 Cloudflare Workers AI 模型调用链上验证音频体形态、鉴权方式、Batch 参数形态与返回结构；实测 JSON `{ audio: <base64 WAV> }` 可直接代发，返回 200 与文本，Worker 不需要为音频体形态做整体缓冲改造。
- [x] 记录上游验证对 Worker 内存、请求体大小与 413 风险边界的影响；不把任何录音时长写成产品能力承诺。
- [x] 当前桌面 dev 形态用户自测通过；完整的 Windows WebView2 打包安装形态、首次 / 重复授权、拒绝授权与无设备四态验证转由 [[tasks/voice-input/06-desktop-verification.md|06 桌面自定义协议形态实机验证包]] 在 Windows 真机完成，未提前写成闭合。
- [x] 网页形态与当前桌面 dev 形态可进入录音前置检查；麦克风拒绝或设备不可用按浏览器或系统权限问题归类，不误报为 Cloudflare 账户错误。
- [x] 已形成供 02 / 03 / 04 使用的打样结论：上游请求体实现方式、当前桌面权限证据、失败分类与不能承诺的容量边界。
- [x] 打样不引入正式产品 UI、不会把真实 Token、真实音频或敏感响应写入仓库、日志或任务产物。

## 依赖

- 无；本任务是硬前置，已形成后续实现所需结论；后续实现见 [[tasks/voice-input/02-worker-endpoint-and-route.md|02 Worker 端点与构建期路由]]、[[tasks/voice-input/03-config-and-capture.md|03 BYOK 配置与录音采集]] 和 [[tasks/voice-input/04-terminal-binding-and-lifecycle.md|04 终端绑定与悬浮框生命周期]]。

## 进展（2026-12-07 收口）

- 上游音频体已闭合：Worker 以 JSON `{ audio: <base64 WAV> }` 调用 `@cf/openai/whisper-large-v3-turbo`，实测返回 200 与文本；不需要为音频体形态改造整体缓冲策略。长录音仍受请求体、Worker、上游接口与套餐边界约束。
- 桌面权限当前证据是用户在桌面 dev 形态自测通过；未记录操作系统，也未记录是否为打包安装形态。Windows 打包安装形态与 WebView2 四种权限表现尚待 06 在 Windows 真机验证，不能写成完全闭合。
