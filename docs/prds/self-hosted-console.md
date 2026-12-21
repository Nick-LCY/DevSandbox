# 自托管控制台形态（v0.7.0）

> 特性代号：`self-hosted-console`
> 日期：2026-12-21
> 依据：[[current-state.md|当前状态]]、[[architecture/decisions/0019-控制台前端托管到CloudflareWorkers.md|ADR 0019]]、[[architecture/decisions/0022-控制台语音输入采用构建期绝对端点与BYOK代发.md|ADR 0022]]、[[architecture/decisions/0033-Linux安装器采用脚本内置版本与只预检不代装口径.md|ADR 0033]]、[[prds/linux-installer.md|Linux 公开试用安装器 PRD]]。
> 决策依据：[[architecture/decisions/0034-自托管形态采用同端口静态前端与纯API模式并存.md|ADR 0034]]、[[architecture/decisions/0035-自托管语音改走同源后端端点并直发Cloudflare官方API.md|ADR 0035]]。
> 任务集见 [[tasks/self-hosted-console/README.md|任务集]]。
> 状态：**已发布（2026-12-21）**。自托管接入验收见 [[tasks/linux-installer/RESULTS.md#自托管接入|验收记录]]，v0.7.0 发布前门禁见 [[tasks/linux-installer/RESULTS.md#v070-发布前门禁|门禁记录]]；线上网页已更新，但浏览器只加载页面，未连接后端。

## 背景

前端静态产物托管在 Cloudflare Workers，后端被刻意做成**纯 API**（ADR 0019 删掉了后端的静态托管链）。这条链路对官方形态成立，但对外分发的 Linux 包只带后端：自托管使用者拿到包后**没有前端可用**——要么自行取一份前端产物并跨源配置，要么直接只用 API。同时语音在自托管形态下被明确列为非目标（ADR 0022：语音端点是构建期绝对 Worker 常量，自托管不通过运行时域名推导补救）。

本轮目标版本 **v0.7.0**：让 Linux 包**开箱即用**——同一个端口同时提供前端与 API，首屏只填令牌即可工作；并让语音在自托管形态下可用，且**不依赖官方网页域名**。官方网页与桌面形态**保持不变**（继续走 Worker），官方后端保持纯 API。

## 目标

- **同端口同源**：Linux 包默认在同一监听端口同时托管前端产物与 `/api`，自托管开箱即用，不需跨源配置。
- **`--web-ui on|off`**：安装器参数控制是否托管前端；`off` 即**纯 API 模式**，与 ADR 0019 的官方形态完全一致。
- **首次只填令牌**：打开自托管前端时连接配置默认同源，**只需填平台令牌**；用户可在连接设置里改成其它后端地址。
- **统一 dist + 后端注入 meta**：同一份前端产物；自托管由后端在返回入口页时注入运行期 meta，前端以 meta 为运行期配置的唯一来源。
- **语音同源可用**：语音端点为同源 `POST /api/voice/stt` 与 `POST /api/voice/verify`，用**平台 Bearer** 认证；BYOK 的 Account ID 与 Token 由后端**只发往 Cloudflare 官方 API**，不依赖官方网页域名。
- **跨后端不误发凭据**：自托管前端若把连接指向**其它后端**，则不发起语音请求，避免把 Cloudflare 凭据发到非本机后端。
- **官方形态零回归**：官方网页与桌面继续走 Worker（ADR 0019 / 0022 不变）；官方后端仍为纯 API。
- **统一发布**：v0.7.0 统一测试通过后正式发布（用户已决定），沿用同一 tag 出 Windows 包、Worker 产物、Linux 后端包、`install.sh`、`SHA256SUMS`。

## 非目标

- 不改官方托管形态、域名与部署链（`dev.sankabox.com` 仍由 Worker 托管）。
- 不为「跨后端」提供语音转发：指向别的后端即语音不可用，这是明确边界而非待修缺陷。
- 不做 HTTPS、反代、证书与域名管理（由使用者自管，沿用 Linux 安装器口径）。
- 不做多实例前端聚合、前端多租户或按实例切换域名。
- 不改桌面壳的连接配置与打包形态；不改 CLI。
- 不改用户指南与发布流程文档（本轮另委派）。

## 方案

### 托管形态

- 后端具备**可选**静态托管能力：由配置项控制，Linux 包**默认 on**，官方后端与纯 API 部署保持 off。
- 安装器参数 `--web-ui on|off`，默认值 `on`；参数口径写入 `--help`。`off` 时后端行为与 ADR 0019 一致（根路径 404，只提供 `/api`）。
- 静态产物缺失或不可用时**后端 API 仍可用**，只记可定位日志并在前端给降级提示；**不恢复** `/api/health` 的 `console_mounted` 字段（健康契约不变）。
- 同端口同源意味着静态资源与 API 共用一次 TLS 与一个端口；反代场景下由使用者自行决定是否另开端口。

### 统一 dist 与 meta 注入

- 前端**只有一份产物**（同一 `dist`），官方 Worker 与自托管后端托管同一份。
- 自托管形态由后端在返回入口页时注入运行期 meta，内容至少含：前端模式、后端基址（同源即页面 origin）、语音模式、平台版本。
- 注入须对深链与刷新生效（哈希路由下入口页唯一），且**不改动静态资产路径**。
- 前端**优先读 meta**；读不到时回落到构建期绝对常量（桌面形态沿用既有常量）。运行期配置只认这一个来源，不另开第二套推导。

### 连接配置默认值

- 前端读到自托管 meta 时，连接基址默认 = 当前页面 origin，**只要求填令牌**；令牌缺失或无效时给固定文案。
- 用户可在连接设置里改成其它后端地址；改动后即进入「跨后端」形态。
- 令牌与后端地址的持久化口径沿用既有连接层，不在本轮改存储方式。

### 语音

- 自托管形态的语音端点为**同源** `POST /api/voice/stt` 与 `POST /api/voice/verify`，请求带**平台 Bearer**（平台令牌闸，与业务 API 同一准入边界）。
- 后端收到请求后，用 BYOK 的 Account ID 与 Token **直接调用 Cloudflare 官方 API**（`api.cloudflare.com`），**不经过 `dev.sankabox.com`**，因此自托管不依赖官方网页域名。
- BYOK 凭据只在本次请求内使用，不落服务端持久化数据、不写日志；错误分类与固定中文文案沿用 [[prds/voice-input.md|语音输入 PRD]] 第 5 节。
- 官方网页与桌面形态**继续**走 Worker 的 `/edge/stt` 与 `/edge/verify`（ADR 0022 不变）。

### 跨后端阻断

- 当前连接基址 **≠ 页面 origin**（即前端指向别的后端）时，前端**不发起**语音请求，界面给固定文案说明当前连接指向其它后端、语音输入不可用。
- 后端侧不提供「代转发到其它后端」的语音能力；平台 Bearer 与 BYOK 凭据都不会被发往第三方后端。

## 验收标准

### 托管形态

- [x] Linux 包默认同一监听端口提供前端入口页与 `/api/health`；隔离 VM 默认安装实测通过，见 [[tasks/linux-installer/RESULTS.md#自托管接入|验收记录]]。
- [x] `--web-ui on` 托管前端；`--web-ui off` 根路径 404、API 保持可用；两态已实测。
- [x] 静态产物缺失 / 降级路径不改变健康契约；`/api/health` 字段不变。结果与入口 meta、缓存头记录于 [[tasks/linux-installer/RESULTS.md#自托管接入|验收记录]]。

### meta 与连接默认值

- [x] 后端注入运行期 meta；深链与刷新可用，静态资源路径正常。入口 meta 与缓存头已实测。
- [x] 自托管连接默认页面同源，只需填平台令牌；无效凭据反馈明确。真实沙箱、终端与文件预览通过自托管入口 Playwright 验收。
- [x] 可切换后端地址；切换后连接生效，语音按跨后端规则停用。

### 语音

- [x] `/api/voice/stt` 与 `/api/voice/verify` 同源并要求平台 Bearer；401 / 400 负例实测通过。
- [x] BYOK 后端请求仅发往 Cloudflare 官方 API，不依赖官方网页域名；凭据仅用于请求且不落盘、不写日志。
- [x] 跨后端形态不发语音请求或携带凭据的出站请求；切回同源可恢复。
- [x] 官方网页与桌面仍走 Worker。四条 e2e：01 8/8、12 3/3、21 11/11、22 9/9；门禁汇总见 [[tasks/linux-installer/RESULTS.md#v070-发布前门禁|发布前门禁]]。

### 发布

- [x] v0.7.0 真实 tag / Release 已完成（2026-12-21，Release 为 Latest）；Windows 包仅 CI 构建，未做 Windows 真机安装。
- [x] 实现验收与任务状态已同步；最终发布结论仍以真实 tag 触发的 run 为准。


## 依赖与前置

- Linux 安装器能力（下载校验、配置、令牌、端口、生命周期）沿用 [[prds/linux-installer.md|Linux 公开试用安装器 PRD]]，本轮只在其上扩展 `--web-ui` 参数与静态托管开关。
- 实例隔离与权限收紧沿用 [[architecture/decisions/0031-同宿主多实例资源隔离.md|ADR 0031]]、[[architecture/decisions/0032-控制台运行权限收紧.md|ADR 0032]]。
- 官方托管形态与 Worker 代发语音沿用 [[architecture/decisions/0019-控制台前端托管到CloudflareWorkers.md|ADR 0019]]、[[architecture/decisions/0022-控制台语音输入采用构建期绝对端点与BYOK代发.md|ADR 0022]]，本轮不改写其正文。

本需求的当前状态见 [[current-state.md|当前状态]]；任务拆分见 [[tasks/self-hosted-console/README.md|任务集]]。
