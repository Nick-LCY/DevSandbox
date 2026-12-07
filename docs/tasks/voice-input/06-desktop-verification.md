---
prd: prds/voice-input.md
status: todo
---
# 任务：桌面自定义协议形态实机验证包

## 目标

在 Windows 真机上独立验证桌面自定义协议形态的语音输入能力与跨源安全边界，形成可核查的安装、权限、请求、插入和失败留档证据。本任务只负责桌面实机验证，不改变网页侧验收与文档收口的独立结论。

## 完成标准

- [ ] 在 Windows 真机安装语音输入轮安装包，完成安装、启动，并记录安装包版本与启动结果。
- [ ] 在 `tauri://localhost` 下核查安全上下文判定，并分别记录首次授权、重复授权、拒绝授权、无麦克风设备四种表现。
- [ ] 留存 CORS 与 host 级 CSP 放行的可核查证据：桌面请求成功，以及来源被拒时的对照结果均有记录；证据能够区分 CORS 放行、CSP 放行和来源拒绝。
- [ ] 麦克风权限被拒或设备不可用时，错误明确归类为浏览器 / 系统权限问题，不误报为 Cloudflare 账户错误。
- [ ] 在桌面端真机观察 bracketed paste 插入：转写结果写入按下时捕获的目标终端，不自动回车，并确认粘贴语义生效。
- [ ] 验证失败时留档记录现象、复现条件、证据和影响范围；桌面验证失败不回滚网页侧交付，未闭合项必须登记在留档中。

## 依赖

- [[tasks/voice-input/02-worker-endpoint-and-route.md|02 Worker 端点与构建期路由]]。
- [[tasks/voice-input/03-config-and-capture.md|03 BYOK 配置与录音采集]]。
- [[tasks/voice-input/04-terminal-binding-and-lifecycle.md|04 终端绑定与悬浮框生命周期]]。

## 进展（2026-12-07）

- 当前证据：用户在桌面 dev 形态自测通过；未记录操作系统，也未记录是否为打包安装形态。
- 未闭合项：Windows 打包安装形态尚未验证，尚无 Windows 真机上的 `tauri://localhost` 安全上下文、四种权限表现、CORS / CSP 对照与 bracketed paste 证据。
- 当前阻塞：需要 Windows 真机执行安装启动和完整桌面验证；本任务保持 `status: todo`，不把桌面 dev 自测写成打包形态完成。
