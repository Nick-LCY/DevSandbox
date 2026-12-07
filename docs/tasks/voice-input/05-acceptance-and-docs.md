---
prd: prds/voice-input.md
status: todo
---
# 任务：验收回归与文档收口

## 目标

完成语音输入轮的网页自动化验收与文档同步，逐条核销 PRD 验收标准，覆盖官方域名网页与自托管 / 换域名不可用边界；桌面自定义协议形态实机验证由独立工作包收口；本轮只登记待沉淀项，不新增架构 ADR。

## 完成标准

- [ ] Chromium e2e 使用假音频设备与可替换的假上游，稳定覆盖配置成功、两次调用组合的密钥测试、按住说话、批量转写、空结果、短录音、错误文案、语言参数与插入结果；不依赖真实 Cloudflare Token、真实麦克风或真实模型结果。
- [ ] 前端单测 mock 录音采集与请求，覆盖 Blob 分段、16 kHz 单声道 WAV / base64、短录音丢弃、按钮忙状态、切换终端会话或沙箱时录音中断并静默丢弃、切换 Obsidian 全宽标签或浏览器标签 / 窗口时录音不中断、按下瞬间钉住目标、实例失效静默丢弃、语言参数、错误文案与 bracketed paste 插入。
- [ ] Worker / route 验收核对构建期绝对域名常量、`/edge/stt` 路径、CORS 桌面来源、CSP host 级限制、`run_worker_first` 静态资产回归与 Terraform 无 `workers_script`。
- [ ] 桌面自定义协议形态的 WebView2 麦克风权限、安全上下文、CORS、CSP、权限拒绝与无设备验证由 [[tasks/voice-input/06-desktop-verification.md|06 桌面自定义协议形态实机验证包]] 独立收口；桌面验证失败不阻塞网页侧验收与文档收口，但必须在留档中登记未闭合项。
- [ ] 验收明确记录自托管 / 换域名部署时语音不可用，且没有把该边界误报为运行时故障或引入未授权的运行时域名推导。
- [ ] PRD 验收标准逐条核销，新增的端点常量、两次调用组合、捕获粘贴句柄、切终端会话 / 切沙箱才中断、实例失效静默丢弃与自托管边界均挂有对应证据；被取代的旧口径不在任务或 PRD 的现行验收标准中继续生效。
- [ ] 更新任务集、任务清单与当前状态；任务文件 frontmatter 仍全部为 `status: todo`，不把本轮文档落库误写成实现完成。
- [ ] “待沉淀”登记为暂无新增 ADR；本轮不修改 `docs/architecture/` 下任何文件。

## 依赖

- [[tasks/voice-input/01-prototype-and-contract.md|01 语音链路打样与平台前置验证]]、[[tasks/voice-input/02-worker-endpoint-and-route.md|02 Worker 端点与构建期路由]]、[[tasks/voice-input/03-config-and-capture.md|03 BYOK 配置与录音采集]]、[[tasks/voice-input/04-terminal-binding-and-lifecycle.md|04 终端绑定与悬浮框生命周期]]。
