# 控制台终端语音输入

> 日期：2026-12-06
> 依据：[[architecture/overview.md|系统总览]]、[[architecture/decisions/0019-控制台前端托管到CloudflareWorkers.md|ADR 0019 控制台前端托管到 Cloudflare Workers]]、[[architecture/decisions/0015-桌面壳与连接配置抽象.md|ADR 0015 桌面壳与连接配置抽象]]、[[current-state.md|当前状态]]。

## 1. 背景与目标

在手机与长命令场景下，用户可以免键盘输入，把说出的内容一次性转写后送入当前终端会话。

## 2. 范围与非目标

本轮范围是控制台终端的 BYOK（Bring Your Own Key）语音输入、按住说话后的批量转写、结果插入绑定终端会话，以及承载该能力的 Cloudflare Worker 端点与桌面端跨源访问配置。

本轮明确不做：

- 不做流式转写。
- 不做切句或分段。
- 不做热词或 `initial_prompt`。
- 不做幻觉过滤。
- 不设人为录音时长上限；录音长度只受浏览器、Worker、上游接口、部署套餐和请求体容量等实际边界约束。
- 不做手机端布局改造；手机端布局属于另一轮需求。

## 3. 用户流程

1. 用户首次打开语音输入设置，填写 Account ID 与 API Token。
2. 用户点击「测试密钥」，系统调用 Cloudflare 令牌校验接口，确认 Account ID 与 Token 配对可用。
3. 用户在终端标签栏的麦克风按钮上按住并说话。
4. 用户松开按钮，录音结束；系统批量提交音频转写。
5. 转写完成后，文字插入用户按下按钮那一刻绑定的终端会话，即使转写期间用户切换了标签，也不改变目标会话。

## 4. 功能需求

### 4.1 BYOK 配置

- Account ID 与 API Token 由用户自行提供，配置存在浏览器 `localStorage`。
- 配置不落服务端，不写日志；Worker 只在本次请求中使用凭据代发请求。
- 设置页提供语言参数选择：默认值为 `zh`，可改为 `en` 或「自动检测」。选择「自动检测」时不传 `language` 参数。
- 「测试密钥」必须调用 Cloudflare 的令牌校验接口，确认 Account ID 与 Token 的配对关系和可用性后再提示成功；不能只检查字段非空。

### 4.2 录音与转写

- 交互是「按住说话、松开转写」：按下开始录音，松开停止录音并发起一次批量转写。
- 转写请求在返回前，语音输入按钮保持置灰，不能重复发起转写；返回后恢复可用或进入对应错误态。
- 录音时长短于 0.4 秒时直接丢弃，不发起转写请求，也不向终端插入内容。
- 音频链路固定为 16 kHz、单声道 PCM，封装为 WAV 后编码为 base64，再用于批量请求。
- 采集期间使用 Blob 分段，避免用 JavaScript 数组无限累积原始音频数据。
- 不设置人为录音时长上限；过长录音是否能成功由实际请求体、Worker 内存、上游接口和套餐边界决定，失败时必须按错误文案反馈。

### 4.3 终端会话绑定与插入

- 按下麦克风按钮的瞬间，记录当时激活的终端会话作为本次请求的目标。
- 录音、请求和转写期间切换终端标签、切换工作区标签或切换浏览器标签，不改变已经记录的目标会话。
- 转写结果插入绑定终端会话的终端光标处，不自动回车。
- 插入必须走终端已有的 bracketed paste 路径，不能把结果当作未经粘贴语义处理的普通字节直接注入。

## 5. 错误与固定中文文案

错误文案必须区分凭据问题、Cloudflare 账户侧限制、网络问题和浏览器或系统权限问题。Cloudflare 账户类错误必须明确指向「你的 Cloudflare 账户」，不能泛称为「服务端错误」。至少固定以下文案：

| 场景 | 固定中文文案 |
|---|---|
| Token 无效、已撤销或无权调用 | `Token 无效，请检查你的 Cloudflare 账户中的 API Token。` |
| Account ID 与 Token 不匹配 | `Account ID 与 Token 不匹配，请确认它们属于你的同一个 Cloudflare 账户。` |
| Cloudflare 账户配额或限流用尽 | `你的 Cloudflare 账户的 Workers AI 配额或限流已用尽，请稍后再试或检查账户用量。` |
| 录音过长、请求体超过上游或区域限制，返回 413 | `录音过长，超过了请求体限制（413），请缩短录音后重试。` |
| 网络失败、请求无法发出或连接中断 | `语音转写网络请求失败，请检查网络连接后重试。` |
| 麦克风权限被拒或设备不可用 | `无法访问麦克风，这是浏览器或系统权限问题，请允许本页面使用麦克风后重试。` |
| 上游返回未分类错误 | `语音转写失败，请稍后重试；如问题持续，请检查你的 Cloudflare 账户。` |

「测试密钥」也必须复用凭据相关的 Token 无效、Account ID 与 Token 不匹配、配额或限流文案；测试请求自身的网络失败使用网络失败文案。浏览器或系统拒绝麦克风时，不得误报为 Cloudflare 账户错误。

## 6. 隐私与安全

- `localStorage` 明文保存 Account ID 与 API Token，存在被同源脚本读取、浏览器配置文件暴露或共享设备泄露的风险；设置页应明确提示用户这一风险。
- 建议用户创建只含 Workers AI 权限的专用 Token，避免复用权限过大的 Cloudflare Token。
- 音频会发送到 Cloudflare Workers AI；模型标注为零数据留存。
- Worker 不把音频、Account ID、API Token 或转写结果落盘，也不写日志。
- Worker 只代发请求，不取得平台服务端凭据；用户的 Account ID 与 Token 只作为本次 BYOK 请求的凭据使用。

## 7. 技术方案要点

### 7.1 Worker 端点与静态资产

- 新增 Worker 端点 `/edge/stt`，与后端既有 `/api` 前缀区分；前端语音请求走该端点，不把 Cloudflare API 当作浏览器直连后端。
- `wrangler.toml` 的 `assets.run_worker_first` 改为只拦截 `/edge/stt` 的路径数组；静态资产继续由 Workers assets 直出，不能因为新增端点而改变静态资产分发路径。
- Worker 使用用户提供的 Account ID 与 Token，代发到 `https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/run/@cf/openai/whisper-large-v3-turbo`。
- 模型固定为 `@cf/openai/whisper-large-v3-turbo`，采用 Batch 转写。
- Worker 的 CORS 必须覆盖网页同源请求，也必须覆盖网页同源以外的桌面自定义协议来源，包括现有桌面运行形态涉及的 `tauri://localhost` 与 `http://tauri.localhost` 来源；不得只允许网页域名。
- 桌面端 CSP 需追加 Cloudflare 请求来源。当前运行期 host 级 CSP 的 `connect-src` 只允许后端主机，本轮要在保持既有 host 级收敛的前提下加入 Worker 的请求来源；不得用任意 scheme 通配替代具体来源。
- Terraform 遵守单一所有者原则：Terraform 不声明 `workers_script`，Worker 脚本与静态资产仍由 `wrangler` 管理。

### 7.2 服务端代发的必要性

- 已实测浏览器直连 `api.cloudflare.com` 时，CORS 预检返回 405，且响应没有 `Access-Control-Allow-Origin`。
- 因此浏览器不能可靠地直接调用 Cloudflare API，必须由 `/edge/stt` 服务端代发；该实测事实是本轮采用 Worker 端点的前置依据。

### 7.3 容量风险边界

以下是容量风险边界，不是能力承诺：

- Worker 单隔离的内存为 128 MB。
- 入站请求体上限按 Cloudflare zone 套餐决定；Free 套餐通常为 100 MB。
- 16 kHz、单声道、16-bit PCM 约为 1.9 MB/分钟，base64 后约为 2.6 MB/分钟。
- 按这些数值估算，约 30 分钟已经接近请求体上限，约 35 分钟以上在 Free 套餐下必然触发 413；实际安全线还取决于 WAV 封装、请求包装、Worker 处理方式、上游接口和部署链路。
- 「不设人为录音时长上限」不等于承诺长录音可成功；超过实际边界应返回固定 413 文案。

### 7.4 上游音频体形态

打样前必须确认 Worker 代发时，上游模型是否接受二进制音频体，以及请求鉴权和参数形态是否与该调用方式一致。这个事实会决定 Worker 是否必须整体缓冲音频，进而决定长录音的实际安全线；在确认前，不把任何长录音时长写成产品能力。

本 PRD 的设计基础与约束分别见 [[architecture/overview.md|系统总览]]、[[architecture/decisions/0019-控制台前端托管到CloudflareWorkers.md|ADR 0019]] 和 [[architecture/decisions/0015-桌面壳与连接配置抽象.md|ADR 0015]]；当前在途工作看 [[current-state.md|当前状态]]。

## 8. 交互落点

已实地查看 `apps/web/frontend/src/components/TerminalPanel.tsx` 与 `apps/web/frontend/src/components/workbench/TerminalTabs.tsx`：终端标签栏右侧已有当前状态文案和全屏按钮控制组，终端标签与新建按钮位于左侧。

**待用户确认**：建议把麦克风按钮放在标签栏右侧控制组，顺序为「当前状态 → 麦克风 → 全屏」。理由是它靠近当前激活终端，同时不挤占会话标签与新建按钮；状态文案仍保持现有位置，麦克风与全屏作为相邻操作按钮。

## 9. 风险与打样项

以下两项明确列为**打样/验证项**，在任务拆分和验收前不能按假设闭合：

1. **桌面端 WebView2 自定义协议下的麦克风权限申请与安全上下文判定**：验证桌面自定义协议页面是否能申请麦克风、浏览器是否把该来源判定为可用的安全上下文，以及拒权、重复授权和无设备时的实际表现。
2. **Worker 代发时上游是否接受二进制音频体**：验证上游模型接口的音频体形态、鉴权和参数要求；该结果决定是否必须整体缓冲，进而决定长录音的实际安全线和 413 风险。

## 10. 验收标准

### 配置与密钥

- [ ] Account ID 与 API Token 可以在设置页填写并保存到浏览器 `localStorage`；凭据不出现在服务端持久化数据和日志中。
- [ ] 初次配置流程要求先填写 Account ID 与 API Token，再点击「测试密钥」；测试成功后才允许使用语音输入。
- [ ] 「测试密钥」确实调用 Cloudflare 令牌校验接口，并能区分 Token 无效、Account ID 与 Token 不匹配、配额或限流用尽、网络失败。
- [ ] 语言默认值为 `zh`；可切换 `en`；选择「自动检测」时请求不包含 `language`。

### 录音、绑定与插入

- [ ] 按住麦克风按钮开始录音，松开后只发起一次批量转写；转写期间按钮置灰，返回后恢复。
- [ ] 短于 0.4 秒的录音被直接丢弃，不发请求、不显示转写结果、不向终端写入内容。
- [ ] 录音按 16 kHz 单声道 PCM → WAV → base64 的链路生成请求数据；采集期间使用 Blob 分段，不出现无限增长的 JavaScript 音频数组。
- [ ] 请求目标固定为按下按钮瞬间激活的终端会话；转写期间切换终端标签或浏览器标签，结果仍进入原会话。
- [ ] 转写文字插入绑定终端会话的光标位置，不自动回车，并可观察到 bracketed paste 语义。

### 错误文案与平台边界

- [ ] Token 无效、Account ID 与 Token 不匹配、配额或限流用尽、413、网络失败、麦克风权限被拒分别呈现本 PRD 第 5 节固定中文文案。
- [ ] Cloudflare 账户类错误文案明确包含「你的 Cloudflare 账户」；麦克风错误明确归类为浏览器或系统权限问题。
- [ ] 录音超过实际容量边界时返回 413 文案，不将「不设人为时长上限」解释为长录音成功承诺。

### Worker、桌面与分发

- [ ] `/edge/stt` 与后端 `/api` 前缀分离；Worker 能用用户 Account ID 与 Token 调用指定 Workers AI 模型，且采用 Batch 转写。
- [ ] Worker CORS 覆盖网页同源和桌面自定义协议来源；桌面端 CSP 的 `connect-src` 允许 Worker 请求来源，同时保持 host 级限制。
- [ ] Chromium e2e 使用假音频设备，并配合可替换的假上游完成稳定验证；测试不依赖真实 Cloudflare Token、真实麦克风或真实模型结果。
- [ ] 前端单测 mock 录音采集与请求，覆盖短录音丢弃、按钮忙状态、会话绑定、语言参数、错误文案和 bracketed paste 插入。
- [ ] 桌面自定义协议形态完成 WebView2 麦克风权限与安全上下文验证；CORS 与 CSP 均有可核查的自动化或实机证据。
- [ ] `wrangler.toml` 的 `assets.run_worker_first` 只拦截 `/edge/stt`，静态资产仍直出；已有静态资产分发、哈希路由和页面加载验收不回归。
- [ ] Terraform 资源中不出现 `workers_script`；Worker 脚本与静态资产继续由 `wrangler` 单一所有者管理。

## 11. 依赖与前置

- Worker 部署形态从纯静态资产变为「静态资产 + 一个端点」：资产仍由 Workers assets 服务，`/edge/stt` 由 Worker 处理。
- 既有部署顺序、Terraform 与 `wrangler` 的所有权约束不变：`wrangler` 管脚本和资产，Terraform 不声明 `workers_script`；域名和其他基础设施资源的管理边界不因本轮改变。
- 前置依赖包括 Cloudflare Workers AI 可用的账户、用户提供的 Account ID 与仅含 Workers AI 权限的 Token、桌面端 CSP 与 CORS 的打样结果，以及上游是否接受二进制音频体的验证结论。
