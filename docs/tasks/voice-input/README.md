# 控制台终端语音输入任务集

本轮定位：把控制台终端的 BYOK 按住说话能力落成“官方域名构建 + Worker 代发 + 批量转写 + 捕获粘贴句柄绑定”的可执行任务链；自托管 / 换域名部署不提供语音能力。`v0.4.1` Windows 打包版已由用户实测测试密钥通过、语音链路正常，但 06 的麦克风四态、CORS / CSP 与 bracketed paste 尚未逐条留证。

需求来源见 [[prds/voice-input.md|控制台终端语音输入 PRD]]。本任务集于 **2026-12-07** 拆分，当前 **01~05 已完成，06 保持 todo**；本轮留档见 [[tasks/voice-input/RESULTS.md|RESULTS.md]]，看板见 [[current-state.md|当前状态]]。

## 任务清单与依赖顺序

| 编号 | 任务 | 状态 | 交付内容 |
|---|---|---|---|
| [[tasks/voice-input/01-prototype-and-contract.md\|01]] | 语音链路打样与平台前置验证 | **done** | 上游 JSON + base64 WAV 音频体已实测接受并返回 200 与文本；桌面 dev 形态用户自测通过，Windows 打包权限验证留给 06 |
| [[tasks/voice-input/02-worker-endpoint-and-route.md\|02]] | Worker 端点与构建期路由 | **done** | `/edge/stt`、构建期绝对端点契约（`v0.4.0` 发布产物曾发生实现漂移，已由 `946a09f` 修复并随 `v0.4.1` 发布）、两次调用组合密钥测试、CORS / CSP、静态资产路由与 Terraform 所有权边界已落地 |
| [[tasks/voice-input/03-config-and-capture.md\|03]] | BYOK 配置与录音采集 | **done** | localStorage 配置、语言参数、Blob 分段、跨块连续重采样、WAV / base64、本地静音过滤、按住说话与切换语义已落地 |
| [[tasks/voice-input/04-terminal-binding-and-lifecycle.md\|04]] | 终端绑定与悬浮框生命周期 | **done** | 56px 圆形控件、位置持久化与钳制、8px / 120ms 拖拽取消、水波录音态、捕获粘贴句柄、bracketed paste 与实例失效静默丢弃已落地 |
| [[tasks/voice-input/05-acceptance-and-docs.md\|05]] | 验收回归与文档收口 | **done** | 网页回归、PRD 核销、RESULTS、current-state、任务清单与 ADR 0022 / 0023 已同步；全量 e2e 差异与环境限制如实留档 |
| [[tasks/voice-input/06-desktop-verification.md\|06]] | 桌面自定义协议形态实机验证包 | **todo** | Windows 安装启动、`tauri://localhost` 安全上下文、四种权限表现、CORS / CSP、bracketed paste 真机验证；当前卡在 Windows 真机 |

```text
01（硬前置，已闭合上游音频体） ──▶ 02（Worker / route） ──▶ 03（配置 / 采集） ──▶ 04（绑定 / 生命周期） ──▶ 05（网页验收 / 文档，已收口）
02（Worker / route） / 03（配置 / 采集） / 04（绑定 / 生命周期） ──▶ 06（桌面实机验证，todo）
```

05 与 06 并列收口：05 负责网页侧验收与文档收口，06 负责桌面自定义协议形态实机验证；网页侧已收口，06 仍需 Windows 真机证据后才能把桌面形态写成闭合。

- **01 的上游硬前置已闭合**：实测 Worker 以 JSON `{ audio: <base64 WAV> }` 调用 `@cf/openai/whisper-large-v3-turbo` 返回 200 与文本，不需要为音频体形态改造整体缓冲策略。
- **桌面权限仍分层记录**：用户桌面 dev 形态自测通过，但未记录操作系统与是否为打包形态；Windows 打包安装形态及 WebView2 四种权限表现由 06 在 Windows 真机验证。
- **02~05 已收口**：官方构建的目标契约是绝对 Worker 端点；`v0.4.0` 发布产物曾实际退化为相对路径 + origin 解析，导致 Windows 打包版测试密钥失败。`946a09f` 已通过 `.env.production` 单点定义与构建产物门禁修复，并随 `v0.4.1` 发布；录音跨块连续重采样与本地静音过滤已落地；圆形拖拽控件与捕获粘贴句柄已落地；全量门禁差异见 [[tasks/voice-input/RESULTS.md|本轮收口留档]]。

- **发布后订正（2026-12-08）**：本页关于“官方构建使用绝对 Worker 端点”的表述保留为目标契约与当前修复方向，不改写 2026-12-07 的历史收口记录。实际 `v0.4.0` 打包产物的相对端点缺陷、网页验收为何未暴露，以及 `946a09f` 的修复和历史收口记录中的 `v0.4.1` 待发状态，统一见 [[tasks/voice-input/RESULTS.md|本轮收口留档]]。`v0.4.1` 已发布后，用户在 Windows 打包版实测测试密钥通过且语音链路正常；06 仍为 `todo`，四态与 bracketed paste 尚未逐条留证。

## 硬前置说明

- 官方构建使用构建期注入的绝对 `VOICE_INPUT_EDGE_STT_URL`；自托管或换域名构建时语音不可用，这是明确边界，不通过运行时读取当前域名补救。
- 转写开始前捕获粘贴句柄；录音期间切换终端会话或切换沙箱才中断并静默丢弃，切换到 Obsidian 全宽标签或浏览器标签 / 窗口不中断；转写已经发起后发生任何切换都不丢弃结果，仍写入按下时捕获的目标；实例失效则静默丢弃，三者不可混为“按 sessionId 延迟查找”。

## 关键前置风险

| 风险 | 影响 | 处置口径 |
|---|---|---|
| WebView2 自定义协议的安全上下文 / 权限行为仍缺 Windows 真机证据 | 桌面端可能无法申请麦克风或拒权表现不同 | 06 在 Windows 真机验证首次、重复、拒绝、无设备四种状态；当前只记录桌面 dev 形态用户自测通过 |
| 构建期绝对端点与自托管部署域名不一致 | 自托管 / 换域名无法调用语音 Worker | 明确列为非目标与验收边界，不做运行时域名推导 |
| 测试密钥只验证 Token 不足以证明账户可用 | Account ID / Workers AI 权限问题被误报为成功 | 已固定为 Token 校验 + 账户 Workers AI 可用性两次调用组合 |
| 录音期切换与转写期切换语义混淆 | 可能把录音写入错误会话，或把转写结果转移到新会话 | 03 固定切终端会话 / 切沙箱才中断并静默丢弃；04 固定按下时捕获并钉住目标 |
| 终端实例在异步转写期间失效 | 结果可能误写入当前新会话或产生无主异常 | 04 以捕获句柄的实例有效性为准，失效时静默丢弃 |
| CORS / CSP / 静态 route 改造回归现有部署 | 桌面请求失败或静态资产路由被 Worker 截获 | 02 已核对来源与静态 route；06 仍需桌面实机核对 host 级 CSP、CORS 放行 / 来源拒绝对照与 bracketed paste |

## 全轮验收口径

- 配置与密钥：Account ID / Token 只存浏览器 localStorage；「测试密钥」两次调用均成功才放行，错误分类准确。
- 录音与转写：按住 / 松开只产生一次 Batch 请求；16 kHz 单声道 16-bit PCM → WAV → base64；跨块连续重采样；RMS 低于 -45 dBFS 且峰值低于 -38 dBFS 才本地静音丢弃；短录音、空结果、权限错误与 413 按 PRD 固定口径处理。
- 绑定与生命周期：按下瞬间捕获并钉住粘贴句柄；录音期间切终端会话 / 切沙箱才中断并静默丢弃，切换 Obsidian 全宽标签或浏览器标签 / 窗口不中断；转写已发起后任何切换仍写入按下时目标；绑定实例失效静默丢弃；成功插入走 bracketed paste 且不自动回车。
- 平台与分发：官方域名绝对端点、`/edge/stt`、桌面 CORS、host 级 CSP、静态资产分发、Terraform 不声明 `workers_script` 全部有网页侧自动化或现有实现证据；桌面真机证据仍由 06 补齐。
- 形态边界：网页侧由 05 收口，桌面自定义协议形态由 06 独立验证；自托管 / 换域名部署时语音不可用被明确记录，不作为未捕获故障。
- 文档门禁：PRD 验收标准已补充本轮四项口径，任务 01~05 为 `done`，06 为 `todo`；完整数字与差异见 [[tasks/voice-input/RESULTS.md|本轮收口留档]]。

## 待沉淀

- 已新增并接受 [[architecture/decisions/0022-控制台语音输入采用构建期绝对端点与BYOK代发.md|ADR 0022]]：构建期绝对端点与 BYOK Worker 代发。
- [[architecture/decisions/0023-控制台语音插入采用捕获粘贴句柄与转写期钉住.md|ADR 0023]]：捕获粘贴句柄与转写期钉住。
- [[architecture/decisions/0025-桌面打包版禁止Tauri修改style-src.md|ADR 0025]]：桌面打包版 `style-src` 例外与动态样式验收规则。

## 相关文档

- [[prds/voice-input.md|控制台终端语音输入 PRD]]
- [[tasks/voice-input/RESULTS.md|本轮收口留档]]
- [[current-state.md|当前状态]]
- [[tasks/README.md|任务清单]]
