# 任务

需求拆分出的开发任务。**按 PRD 分组**：`tasks/<feature>/<NN>-<短名>.md`。每个 task 是一个可独立领取、独立完成的单元。

## Task 文件格式

```
---
prd: prds/<feature>.md
status: todo        # todo | doing | done | blocked
---
# 任务：<标题>

## 目标
（来自 PRD 的拆分项）

## 完成标准
- [ ] ...

## 依赖
- 无 / 或依赖其他 task
```

## 状态约定
- `todo` — 待领取
- `doing` — 正在执行中
- `done` — 完成
- `blocked` — 阻塞

## 清单
- [[tasks/sandbox-platform/README.md]] — 沙箱平台一期（本地闭环）任务集索引，含依赖顺序
- [[tasks/sandbox-platform/01-rootless-probe.md]] — 免 root 沙箱模式打样验证（02、04 的前置）
- [[tasks/sandbox-platform/02-base-image.md]] — 平台基础镜像
- [[tasks/sandbox-platform/03-sandbox-image.md]] — 默认全栈沙箱镜像
- [[tasks/sandbox-platform/04-lifecycle-core-cli.md]] — 生命周期核心模块与 CLI
- [[tasks/sandbox-platform/05-e2e-harness.md]] — 端到端测试基建
- [[tasks/sandbox-platform/06-sample-app-acceptance.md]] — 示例全栈项目与一期验收演练
- [[tasks/sandbox-platform/RESULTS.md]] — 平台侧总验收结论留档（一期总验收与分项、二期分项与已知边界）
- [[tasks/phase2-console/README.md]] — 沙箱平台二期（控制面服务化与网页控制台）任务集索引，含依赖顺序
- [[tasks/phase2-console/01-service-core-api.md]] — 控制面服务骨架与沙箱管理 HTTP 接口
- [[tasks/phase2-console/02-image-proxy-api.md]] — 宿主镜像枚举与代理状态管理接口
- [[tasks/phase2-console/03-web-terminal.md]] — 网页终端：伪终端会话管理与 WebSocket 桥接
- [[tasks/phase2-console/04-console-frontend.md]] — 网页控制台前端（React + Vite）
- [[tasks/phase2-console/05-acceptance-regression.md]] — 二期端到端验收与一期回归复验
- [[tasks/phase2-console/07-console-ui-overhaul.md]] — 控制台 UI 全面改造（单页工作台 + 新视觉底座）
- [[tasks/phase2-console/08-console-drawer-migration.md]] — 控制台弹窗抽屉化（大面板改右侧抽屉 + 确认类弹窗精简）
- [[tasks/console-templates/README.md]] — 控制台模板轮（基础镜像 0.3.0 工具层 + 启动模板）任务集索引，含依赖顺序
- [[tasks/console-templates/01-base-image-0.3.0.md]] — 平台基础镜像 0.3.0：apt 装 9 个通用工具包、构建转联网、判定扩到 42 项
- [[tasks/console-templates/02-template-server.md]] — 启动模板服务端：模板库落盘、四条接口、`~` 展开、内置模板种子机制
- [[tasks/console-templates/03-template-console.md]] — 启动模板前端与字体：新建抽屉加载 / 保存、设置抽屉模板管理区、字体子集重生成
- [[tasks/console-templates/04-acceptance-and-docs.md]] — 控制台模板轮真机验收与文档收口：三套测试全绿、两篇架构决策记录、看板与约定同步
- [[tasks/file-injection/README.md]] — 文件注入轮（创建沙箱时把宿主文件复制进沙箱）任务集索引，含四个工作包完成状态、验收数字与提交链
- [[tasks/phase3-desktop/README.md]] — 三期（桌面端打包 + 端口转发）任务集索引，含 11 个任务、依赖顺序与关键前置风险（**done：01~09 三期主体已收口；10 发布工作流已交付；11 首次真实 tag 发布已于 2026-11-25 UTC 完成**）
- [[tasks/phase3-desktop/01-prototype-and-spike.md]] — 打样轮：免 root 端口发布 / Tauri 壳 / WebView2 三项冒烟 / Windows 出包路径（done：本机 P1 / P3 已实测通过；P1 结论仍成立但按 2026-11-03 决策 C **不采用** `-p` 路径；**2026-11-04 Windows 11 真机复验全通过**——P2 三项全过、P4 路径②正式可交付、P5 无提装）
- [[tasks/phase3-desktop/02-backend-token-and-cors.md]] — 连接层后端改造：令牌 + 一次性票据鉴权 / CORS 任意来源（done：后端侧已落地，准入边界 = 令牌 + 票据；按部署口径须与 03 同批发布）
- [[tasks/phase3-desktop/03-frontend-connection-layer.md]] — 连接层前端改造：请求基址抽象 / 连接配置 / WebSocket 地址推导 / 未配置态（done：前端侧已落地，CSP 闸门闭合；**远端形态已于 2026-11-04 真机实测通过**，**本机形态按用户拍板的「偏离记录」口径闭合**——本平台后端在 Linux 宿主、桌面端在 Windows，本机形态在目标部署中不存在，远端形态约束更强且机制上覆盖本机形态，留待该场景实际出现时再验证；**2026-11-03 决策 D「基址不可空」已落地（2026-11-03，前端改造完成）**）
- [[tasks/phase3-desktop/04-port-forward-core.md]] — 端口转发核心包能力：转发容器编排（**不发布端口**）/ exec 字节泵 / 转发记录原子读写 / 生命周期与清理（**无宿主端口分配**）（done：`forwarding.py` 已落地并通过审查修复轮；门禁 pytest 288 passed / ruff 0 / CLI 零改动；两处既定偏差见任务文件文末「进展」）
- [[tasks/phase3-desktop/05-port-forward-server-api.md]] — 端口转发服务端接口：转发管理 REST + 隧道 WebSocket（**exec 字节泵**，done：三条 REST + 隧道 WS 已落地并通过审查修复轮——Bearer 鉴权、固定中文文案错误帧、关闭码 1000/1001/1008/1011、字节泵专用线程池；门禁 pytest 289 passed / 核心包 292 passed / ruff 0 / 分层契约 10 passed / CLI·前端·桌面零改动）
- [[tasks/phase3-desktop/06-port-forward-desktop.md]] — 端口转发桌面侧：Rust 本机 TCP 监听 + 隧道桥接 + 端口转发界面（done：已实现并通过审查修复轮——**每转发一个本机监听、每条连接各开一条隧道 WS（Bearer）**；**正式口径：单条隧道断开只关该连接，监听器保留到用户显式 `stop_forward`**；web 形态说明卡 + Releases 新标签入口、桌面形态完整管理；Rust 侧不落盘令牌。门禁 vitest 527 / typecheck 双零错 / build 过、cargo check 0 警告 / cargo test 20；**2026-11-04 真机连通通过、整体验收由用户实际使用确认**）
- [[tasks/phase3-desktop/07-acceptance-tokenization.md]] — 既有验收套件 token 化改造（done：测试令牌单一来源 `helpers/auth.ts`、页面侧 `storageState` 预置 + 运行期注入、新增 `10-auth-connection.spec.ts` 10 条认证用例含 401 负向、无票据 WS 被拒与带票正向对照；门禁：全量套件 **46 passed / 0 failed**（约 8.6 分钟；**09 收口轮后全量为 48 passed / 0 failed**），**产品源码零改动**；「验收套件为红」的过渡态到此结束）
- [[tasks/phase3-desktop/08-windows-package.md]] — Windows 打包产物与冒烟（done：NSIS `setup.exe` 约 3.7 MB，**默认路径**、**不入库**；**构建耗时未统计**，用户明确接受不再待补；**冒烟通过**——用户确认安装 / 启动 / 连接 / 使用均无问题；冒烟环境为用户自有 Windows 11，是否全新未另行记录；未签名告警属预期；README 构建说明齐备，**未签名 / SmartScreen 与仅 Windows 承诺两条限制说明已由并行改动补齐**）
- [[tasks/phase3-desktop/09-acceptance-and-docs.md]] — 验收回归与文档收口（done：全量回归 **48 passed / 0 failed / 0 flaky**，约 **9.3 分钟**，**连续两轮全绿**；新增 `11-forward-web-notice.spec.ts` **2 条** web 形态端口转发用例——桌面形态的完整管理 Playwright 覆盖不到，已由 Windows 真机验收替代；三篇 ADR 0013 / 0014 / 0015 期中已落档；看板 / 词汇 / 总览 / 约定 / API.md 核对同步完成；**三期主体收口**）
- [[tasks/phase3-desktop/10-release-workflow.md]] — 同版本 tag 发布工作流与桌面端下载入口（**done：无 Cloudflare 密钥构建并传递已校验前端 dist artifact、最终 wrangler 步骤才注入 token、production Environment 仅作部署记录分类、Worker 并发串行、固定 SHA actions / Rust 1.90；真实发布由任务 11 完成**）
- [[tasks/phase3-desktop/11-first-tag-release.md]] — 首次真实 tag 发布（**done：2026-11-25 UTC 推送 `v0.1.0` annotated tag；Actions run `45567316929` 成功，Worker 部署与正式 GitHub Release 均成功；安装包可下载但未签名，手工安装验证待执行**）
- [[tasks/phase3-desktop/RESULTS.md]] — 三期打样与实测结论及发布工作流交付留档（P1~P5 全部有结论：P1 / P3 本机实测；P2 / P4 / P5 于 2026-11-04 Windows 11 真机实测闭合；**另含 2026-11-09 收口后 wss 隧道缺陷修复、第十一节发布安全口径与 2026-11-25 首次真实 `v0.1.0` 发布实证**）
- [[tasks/runtime-file-transfer/README.md]] - 运行期文件传输轮(运行中沙箱的单文件上传 / 下载,类 `docker cp`)任务集索引,含 6 个任务、依赖顺序与硬前置说明(**01 打样与机制验证是硬前置,不通过不进 02**;**01~06 已于 2026-11-09 全部收口（done）**，主通道成立、零新增依赖，机制落 [[architecture/decisions/0018-运行期文件传输机制选型.md|ADR 0018]]（**06 轮复核通过、无口径变更**）；**05 的 Windows 真机清单 15 条于 2026-11-11 由用户执行、全部通过 ⇒ 05 亦已 done，全轮无遗留开口**)
- [[tasks/runtime-file-transfer/01-prototype-and-mechanism.md]] — 打样与机制验证：真沙箱 exec 命令实测（临时名 + `mv` / `cat` / 分层探测 / 只读目标报错归类）、反代缓冲与超时核对、200MB 级内存曲线与耗时、容器内 `sh` / `cat` / `wc` / `stat` / `find` 存在性、**ADR 0018 落档（已接受）**（done：2026-11-09 收口——主通道成立、**10 条实测修正口径**、反代 `readTimeout=60s` 硬约束已定位）
- [[tasks/runtime-file-transfer/02-core-transfer.md]] — 核心包传输能力：`transfer.py`（路径校验 / upload / probe / 下载泵 / list）+ `TransferError` 与固定中文文案常量 + 单测（**done：2026-11-09 收口**——`transfer.py` 落地、**93 项单测**全绿、**审查修复一轮**（结论「需修复后合入」的 **7 项必修全部完成**，含 `set -C` + 16 位十六进制临时名防写穿的真机实测验证）；门禁核心包非 root **362 passed**（基线 292 → +70）/ root **23 passed**（11m38s）/ **ruff rc=0**，服务端基线 **287 passed** 未动；**`forwarding.py` 零改动**）
- [[tasks/runtime-file-transfer/03-server-file-endpoints.md]] — 服务端文件传输接口：三个端点（upload / download / list）+ 流式装配（专用线程池）+ 错误文案表 + `API.md` 第 16 章 + 单测（**done：2026-11-09 收口**——服务端 **329 passed**（基线 287 → +42，`test_server_files.py` **42 项**）/ 核心包非 root **370 passed**（+8）/ root **23 passed**（11m20s）/ **ruff rc=0**；审查一轮「需修复后合入」的 **7 项必修全部完成**；**核心包回修**上传字节数核对 + **服务端计数兜底**（双保险）；**Traefik 读超时以「入口点级」落地**——v3 无 service 级 `respondingTimeouts` ⇒ 只动 `websecure` 入口点 `readTimeout=0`（infra 提交 `529ac29`），真机 A/B：改前 60.53 s 被 502 掐断 → 改后 83.13 s 200 成功）
- [[tasks/runtime-file-transfer/04-frontend-file-panel.md]] — 前端文件浏览面板：入口按钮 + 独立抽屉 + 面包屑 + 三列列表 + 上传 / 下载 / 进度 / 覆盖确认框 + 图标资产 vendor（**done：2026-11-09 收口**——「文件」入口与抽屉落地，上传队列 / XHR 进度 / 取消 / 同名覆盖确认（列表不可信先重读、同名目录走 400）、点行下载 + `Content-Length` 流式进度 + 多文件并行、关闭 / 切沙箱全量收口；图标 **113 个 SVG** 本地 vendor（v5.40.0 的 111 个 + 兜底 `folder.svg` / `file.svg`，运行时零 CDN）；后端配套 CORS `expose_headers`；用户八条硬约束逐条核验成立，审查修复一轮（2 Critical + **12 项清单**全部落地）；门禁：前端 **633 passed**（基线 584 → +49）/ typecheck 双零错 / build 成功，后端 **330 passed**（+1）/ **ruff rc=0**；桌面下载留桩 `TODO(05)`）
- [[tasks/runtime-file-transfer/05-desktop-download.md]] - 桌面端下载落盘:`reqwest` 0.12(rustls-tls,**不引 OpenSSL / aws-lc-rs**)+ `tauri-plugin-dialog` 原生「保存为」+ Rust 流式下载(同目录临时名 + `rename` 原子写)+ 进度事件(100 ms 节流)+ `cancel_download` 幂等取消 + 前端 `desktop-ipc.ts` 公共层与形态分支 + Windows 真机验证清单（**done：2026-11-11 收口**——审查修复一轮 **9 项**；门禁 `cargo test` **47 passed**（基线 25 → +22）/ 前端 **651 passed**（基线 633 → +18）/ typecheck 双零错 / build 成功；**后端 / 核心包零改动**；**Windows 真机清单 15 条已于 2026-11-11 由用户逐条执行、全部通过**，用户确认日常持续在用、使用正常）
- [[tasks/runtime-file-transfer/06-acceptance-and-docs.md]] — 验收与文档收口（**done：2026-11-09 收口**——e2e 真机 spec `12-file-transfer.spec.ts`（903 行 / 2 用例：主链路 + 负例），证据链 = **宿主侧 `docker exec` 容器内取证（sha256 / 字节数 / 属主，**不经过被测接口**）+ 下载回环 + list 元数据三方对账**，负例钉死 400 / 409 / 401 固定中文文案原文，进度断言用 `MutationObserver` 与速度解耦、负向断言必配正向对照；审查一轮（1 Critical + 3 Warning + 低成本项）→ **修复一轮 10 项**落地、复跑全绿（`expect` 102 处、用例数不变）；e2e 全量 **50 passed / 0 failed / 0 flaky / 0 skipped（9.9 分钟，基线 48+2）**、**e2e gate 通过**；文档全库同步 + **ADR 0018 复核通过**（状态不变）+ 全轮留档写完）
- [[tasks/runtime-file-transfer/RESULTS.md]] - 运行期文件传输**全轮收口留档**(01~06):各轮交付与门禁数字表、e2e 证据链、**大文件真机证据**(250 MiB 经域名 83.13 s 成功 / 控制台 RSS 平坦;01 轮 200 MiB 与 1 GiB 峰值均 ≈23 MiB)、**部署动作**(Traefik `websecure` 入口点级 `readTimeout=0`,infra `529ac29`)、**环境事件**(宿主丢失 `base:0.2.0` → 离线重建)、**已知边界与留白**（chunked 残余风险 / Windows 清单已于 2026-11-11 验过 / Slowloris 敞口 / 符号链接双口径）、提交链（含**第十二节：2026-11-11 Windows 真机验证通过、全轮收口**）
- [[tasks/console-cloudflare/README.md]] - 控制台前端托管到 Cloudflare 任务集索引，含 5 个任务、依赖顺序与关键前置风险（**2026-11-11 立项**，**2026-11-12 收口：01~05 全部 done**——01 门禁全绿、四轮 e2e 全绿；02 底座落地、门禁全绿、审查零 Critical；03 真实部署完成（Worker `dev-sandbox`、123 资产、版本 id `9e12fa39-d92b-48ed-8e8a-ea6978fbb4f7`）；04 域名绑定 + HTTP 层验收 + **用户真机八步全过**（2026-11-12）；05 文档收口 + PRD 核销 27/27；01 与 02 **可并行**，03 依赖 02、04 依赖 03、05 依赖 01/03/04；决策见 [[architecture/decisions/0019-控制台前端托管到CloudflareWorkers.md|ADR 0019]]；**全轮留档见 [[tasks/console-cloudflare/RESULTS.md|RESULTS.md]]**）
- [[tasks/console-cloudflare/01-backend-api-only-and-acceptance-migration.md]] — 后端纯 API 化 + 验收套件迁独立静态源（**done**：2026-11-11 收口——删干净后端「托管前端」能力链（`StaticFiles` 挂载链 / `SANDBOX_CONSOLE_DIST` / `console_mounted`）+ 前端删降级分支 + **51 条验收用例迁到独立本地静态源**（页面 origin ≠ 后端 origin，**与生产同构**）+ 代码区文档同步；门禁全绿：服务端 **332 passed**、核心包 **370 / 23**、前端 vitest **665 passed** / typecheck 双零错 / build 成功、桌面 `cargo test` **47 passed**、**e2e 全量四轮全绿**（53 passed / 0 failed / 0 flaky / 0 skipped）；审查一轮**零 Critical**、6 条 Warning 全部修复后合入）
- [[tasks/console-cloudflare/02-terraform-base.md]] — Terraform 底座：`infra/` 目录骨架 + provider 精确 pin + lock 入库 + `backend "s3"` 占位齐全（**2026-11-11 改定：真实 AWS S3**——**不设** `endpoint` / `use_path_style` / 五个 `skip_*`，MinIO 变体留注释块）+ **单一所有者原则**（TF 不声明 `workers_script`）（**done**：2026-11-11 收口——provider **精确 pin `5.28.1`** + `.terraform.lock.hcl` **入库**、**零凭据入库**；门禁 `init -backend=false` / `providers lock` / **`fmt -check -recursive` 无输出** / **`validate` 通过**（审查修复轮复跑仍全绿）；审查一轮**零 Critical**、**4 条 Warning 全部修复后合入**；**增量**：提交 `f6ab90c` 切 AWS 原生，**跨账号 403 已由方案 c 解除**（见 03 轮「部署完成」）**（2026-11-12 起标识改定 `dev-sandbox`，见 RESULTS）**
- [[tasks/console-cloudflare/03-cloudflare-workers-deploy.md]] — Cloudflare Workers 项目与手动部署链：`infra/worker/` 的 `wrangler.toml` + 极简 passthrough 脚本 + `deploy` 脚本（**先 build 再 deploy，一条命令**）+ **首次 `wrangler deploy` 成功**（**done**：2026-11-11 收口——**真实部署链四步全通**（`init` → `plan` → `pnpm run deploy` → `terraform apply`）；Worker **`sandbox-console-web`**、地址 **`https://sandbox-console-web.nucbox.workers.dev`**、**123 资产**、版本 id `2d8b29ba-c5c7-49f3-8a06-2ede41fa9613`；`terraform state list` **恰 2 项**、**无 `workers_script`**；提交链 `43b0bba` → `b779dba`）**（2026-11-12 起标识改定 `dev-sandbox`，见 RESULTS）**
- [[tasks/console-cloudflare/04-domain-and-live-acceptance.md]] — 域名绑定与公网真机验收：`workers_custom_domain` 落 `dev.sankabox.com` + `state list`/`plan` 核对资源清单（**恰为** zone data + custom_domain、**无 `workers_script`**）+ **公网真机浏览器全功能验收**（八步）+ `RESULTS.md` 留档（**done**：2026-11-12 收口——**域名绑定 + HTTP 层验收已过**（首探即 200 / 内容 byte 级一致 / 资产直出 200 / 非资产路径 404）；**用户于 2026-11-12 在真实浏览器逐条执行八步、全部通过**，**无 CORS 预检失败、无混合内容告警**；**本轮零代码改动、零提交**）
- [[tasks/console-cloudflare/05-docs-and-adr.md]] — 文档收口与 PRD 验收逐条核销：**复核** ADR 0019 与实际交付一致（取代关系与 0013 标注无误）+ 决策清单/总览/词汇表/看板复核 + 代码区文档同步 + **PRD 验收逐条挂证据** + 历史不改写清单复核（**done**：2026-11-12 收口——**PRD 验收 27 条逐条核销（27 / 27）**，证据分**门禁数字 / 部署实证 / 用户验收 / RESULTS 指针**四类；词汇表补三条词条、总览控制台条目补「纯 API 服务」、看板与两份清单同步、根 `README.md` 补 `infra/` 行与前端部署命令口径、**全轮留档 `RESULTS.md` 落库**；历史不改写清单**零改动**）
- [[tasks/console-cloudflare/RESULTS.md]] — 控制台前端托管到 Cloudflare **全轮收口留档**（01~05）：轮次总表与提交链、全轮门禁数字表（后端 332 + ruff 0 / 核心包 370·23 / 前端 vitest 665 + typecheck 双零 + build / cargo 47 / e2e 四轮 53 全绿 / terraform fmt·validate）、**部署实证**（Worker `dev-sandbox`、**123 资产**、状态恒 2 项无 `workers_script`、**原生锁 `.tflock` 实测**）、**用户真机验收记录（2026-11-12 八步全过）**、**已知边界与留白 5 条**
- [[tasks/file-pane-obsidian/README.md]] — 文件窗格与 Obsidian 阅读器任务集索引，含 8 个任务、依赖顺序与关键前置风险（**2026-11-12 立项，2026-11-14 收口：01~08 全部 done**——01~06 于 2026-11-13，07 / 08 于 2026-11-14；**01 打样是硬前置**（已通过）；**现有沙箱重建由用户完成**，登记为验收前置；**全轮留档见 [[tasks/file-pane-obsidian/RESULTS.md|RESULTS.md]]**）
- [[tasks/file-pane-obsidian/01-prototype-osc-loop.md]] — 打样轮：真沙箱端到端打通「镜像 PS1 注入 → xterm 注册 OSC 处理器 → 解析 pwd → 窗格定位回跳」，产出三条实测口径结论（**bash 转义实测** / **sh 降级实测** / **断线重连 pwd 恢复方案实测**）
- [[tasks/file-pane-obsidian/02-image-ps1-injection.md]] — 镜像与环境变量注入：base-image `/etc/bash.bashrc` 追加「保留原 PS1 + 追加 OSC 1337 CurrentDir 序列」（tabby 方案）+ 版本 bump + 构建推送 + **locale ENV**（`LANG` / `LC_ALL` = `C.UTF-8`）+ **`SANDBOX_NETWORK` 注入**（核心包创建 / 重启双路径 + 单测，值 = 实际生效网络名、不进 metadata）（**现有沙箱重建由用户完成**——外部依赖，登记为验收前置）
- [[tasks/file-pane-obsidian/03-frontend-pwd-channel.md]] — 前端 pwd 通道：`src/lib` 纯函数模块 + 单测、`term.parser.registerOscHandler(1337, cb)` 接线（**禁手写字节流扫描器、禁逐帧 `TextDecoder`**）、按会话前端内存缓存（**后端会话记录不加字段**）、断线重连提示符刷新恢复 pwd
- [[tasks/file-pane-obsidian/04-file-pane-split.md]] — 文件窗格分屏骨架：全局文件抽屉退役 + 工作区头部「文件」按钮移除、三段式分屏 / 可拖拽分隔条（默认约 340px）/ 36px 纯图标折叠竖条、入口随会话与「没有终端会话」空态、fallback 链（pwd → workdir → `/`）、回跳按钮、**全屏范围改造为整个内容区**
- [[tasks/file-pane-obsidian/05-file-preview.md]] — 文本预览：后端只读端点 `GET /api/sandboxes/{name}/files/read`（服务端 + 核心包 + 单测，复用分层探测与 exec 字节泵、首块 NUL 嗅探、正文流式 + 元信息走响应头、max_bytes 仅为防护上限）+ 前端预览视图（等宽字体 / 行号槽 / 复制对勾 / **大文件二次确认 + 进度条 + 全文渲染** / 二进制空态 / 返回栈 / hover 眼睛按钮）
- [[tasks/file-pane-obsidian/06-obsidian-tab.md]] — Obsidian tab 骨架：tabs 条最左固定 tab（**Obsidian 官方 logo SVG** 本地资产 +「Obsidian」，不可关闭、独立于终端会话）、全宽双栏（无拖拽分隔线）、引导态设 vault 根（两条入口）、vault 树（只列目录与 .md、展开态本地记忆）、与文件窗格的隐藏 / 恢复联动
- [[tasks/file-pane-obsidian/07-markdown-wikilink.md]] — markdown 渲染与 wikilink：渲染库引入（react-markdown，**不放行原始 HTML**）、渲染 / 源码分段切换、frontmatter 渲染态隐藏、wikilink 解析纯函数 + 单测 + 三级兜底（同目录 → vault 根相对 → 全库递归同名，带 exec 看门狗超时）、黑色 tooltip、目标不存在就地浅红错误条
- [[tasks/file-pane-obsidian/08-acceptance-and-docs.md]] — 验收与文档收口：e2e 用例（窗格分屏 / 折叠 / 空态 + Obsidian 双栏 / wikilink 跳转 / 错误条）、门禁全量、**PRD 验收 38 条逐条核销**、文档同步（`API.md` / 标识表 / 词汇表 / 看板 / 两份清单）、全轮留档 `RESULTS.md`（**done：2026-11-14 收口**——e2e 新增 `14-file-pane` 6 条 + `15-obsidian-reader` 4 条、`12-file-transfer` 改写 3 条，**全量 63/63 真沙箱全绿（11.1 分钟）**；门禁全量见 RESULTS；PRD **38 / 38** 核销（证据分真机 e2e / 单测 / 既有落档三档）；词汇表 5 词条、前端约定 4 条、ADR 0004 修订行、看板与两份清单同步、**RESULTS.md 落库**）
- [[tasks/file-pane-obsidian/RESULTS.md]] — 文件窗格与 Obsidian 阅读器**全轮收口留档**（01~08，2026-11-14 收口）：轮次总表、门禁数字表（核心 429 + ruff 0 / 服务端 348 + ruff 0 / vitest 919 + typecheck 双零 + build / cargo 47 / **e2e 63/63（11.1 分钟，真沙箱）**）、真机验收记录（10 条新用例 + spec12 改写 + teardown 清场逐项核验；**用户浏览器端复验待用户执行**，前置 = 存量沙箱重建 `base:0.3.1`）、已知边界与留白（5 处无真机覆盖项等 9 条）、提交链（`b84f11e` → `c885f83`，08 见 git log 最新）

- [[tasks/registry-cache-manifest/README.md]] — 镜像缓存清单与缓存优先拉取引导任务集索引，含 6 个任务、依赖顺序与关键前置风险（**2026-11-14 立项，2026-11-15 收口：01~06 全部 done，PRD 验收 32 / 32 逐条核销**；依赖 `01 → 02 → {03, 04, 05 可并行} → 06`；**机制不设打样轮**——前向 md5 验证与反向 `KEY:` 头枚举已双向实证；存量沙箱重建由用户执行，已按 06 收口裁定闭合：21 由真沙箱 `0.4.0` 新建 e2e 钉、26 为文档口径复核勾、30 按「03 真机 + e2e 推演 + API.md 口径」核销，**重建待办其后撤销（2026-11-16 用户拍板：不再重建、沙箱保持现状）**；**全轮留档见 [[tasks/registry-cache-manifest/RESULTS.md|RESULTS.md]]**）
- [[tasks/registry-cache-manifest/01-core-cache-scanner.md]] — 核心包缓存扫描器（`cache_manifest.py`：纯解析函数与特权 IO 分离 + 单测 + 真缓存实测，PRD 验收 1~7；无 GC 入口）（**done：2026-11-15 收口**——真缓存实测 29 条 / 10 仓库 / 630MB、前向公式抽样全命中、过期落榜边界钉住，实测中抓出并修复 `0x7B` 撞「第一个 `{`」启发式的真实解析缺陷；单测 63 passed、核心包 489 passed / 3 既有环境故障）
- [[tasks/registry-cache-manifest/02-server-endpoint-and-token.md]] — 服务端端点与受限令牌（`GET /api/proxy/cache/images`：json|text、422、503、60s TTL + `cache-images-token.json` 凭据文件 + 双凭据限界 + 单测，PRD 验收 8~15）（**done：2026-11-15 收口**——端点 + 凭据文件 + 中间件双凭据落地，五项取舍裁决接受；门禁服务端 pytest 381 passed、ruff 0）
- [[tasks/registry-cache-manifest/03-injection-pipeline.md]] — 注入管线（服务端创建/启动递参 + 核心包平台强制注入 `SANDBOX_IMAGE_CACHE_URL`/`TOKEN` + 可达地址解析兜底 + 单测，PRD 验收 16~20）（**done：2026-11-15 收口**——真机六项全过（临时实例、生产零接触）：env 在场 / 不进 metadata / 平台值优先 / 探测兜底真机可达 / 自愈口径全链 / 令牌轮换；门禁服务端 398 passed、核心包 500 passed / 3 既有环境故障）
- [[tasks/registry-cache-manifest/04-base-image-cached-images.md]] — 基础镜像 `base:0.4.0` 与 `cached-images` 命令（纯 bash 三态 + `--noproxy` + bump + 构建推送，PRD 验收 22~26）（**done：2026-11-15 收口**——镜像 384MB 构建推送、verify.sh 61 项全过、真机三态全过（退出码 0/2/3、超时封顶 10.47s）；存量沙箱重建由用户执行，登记为运维留白；②态退出码口径含未知参数，06 复核对齐）
- [[tasks/registry-cache-manifest/05-console-cache-images-view.md]] — console 缓存镜像清单视图（设置抽屉代理状态区旁 + 空态/失败态 + 手动刷新，PRD 验收 27~28）（**done：2026-11-15 收口**——视图三态齐备、零轮询双保险（整文件静态断言 + 假时钟）、刷新失败保留旧清单回归钉；vitest 953 passed、typecheck 双零错、build 过；真机点验随 06 e2e）
- [[tasks/registry-cache-manifest/06-acceptance-and-docs.md]] — 验收与文档收口（e2e 含端到端 21 + 门禁全量 + PRD 32 条逐条核销 + 文档同步 + RESULTS.md 留档，PRD 验收 21、29~32）（**done：2026-11-15 收口**——e2e 新增 `16-cache-images` 4 条（真沙箱 `base:0.4.0` 新建端到端不依赖存量重建 + 端点两格式/负例固定文案原文 + 视图冒烟），**全量 71 / 71 真沙箱全绿（12.6 分钟）**；门禁后端 398 + ruff 0 / 核心包 500（3 既有环境故障）+ ruff 0 / vitest 953 + typecheck 双零 + build；**PRD 32 / 32 逐条核销挂证据**；`API.md` 第 17 章 + 根 README + base-image 口径 + 词汇表 + 看板与两份清单同步；**RESULTS.md 落库**）
- [[tasks/registry-cache-manifest/RESULTS.md]] — 镜像缓存清单轮**全轮收口留档**（01~06，2026-11-15 收口）：轮次总表与提交链、门禁数字表、真缓存实测与真机记录汇总（01 实测 29 条 / 630MB、03 真机六项、04 真机三态、06 e2e）、**已知边界与留白**（生产部署已落地（2026-11-15），前端已发布（2026-11-16，含 console 视图改版），存量沙箱重建条目已撤销（沙箱保持现状））、硬约束六条复核逐条带证据指针
- [[tasks/console-terminal-emulator/README.md]] — 控制台终端全步方案 + 前端实例常驻任务集索引，含 4 个任务与依赖顺序（**2026-11-19 收口：01~04 全部 done**——后端 461 / 前端 vitest 1041 / 核心包 511·514（3 例既有镜像代理 502 环境故障，本轮 `apps/core` 零改动）/ typecheck 双零 + build + ruff 0；e2e 75 条（基线 71 + 新增 4）每条至少通过一次、无稳定失败，**单次 75/75 受宿主内存 OOM 制约**；**代码 17 个提交 `82b70bf..da45bda` 已在 `origin/main`**；前端已随 2026-11-25 `v0.1.0` 发布部署到 Cloudflare Worker；宿主后端更新状态未记录，待核实）；**根治 pi × 控制台终端四项待办里的 ①②**，③④ 仍待立项；决策见 [[architecture/decisions/0020-控制台终端采用后端模拟器与快照接入.md|ADR 0020]]；**全轮留档见 [[tasks/console-terminal-emulator/RESULTS.md|RESULTS.md]]**
- [[tasks/console-terminal-emulator/01-server-emulator.md]] — 服务端常驻终端模拟器（`emulator.py`：pyghostty 0.1.4 进程内实例、输出并行喂、几何与 PTY 恒一致、快照导出；**两红线**：逐字段显式 ctype / 不注册应答回调；单测 10 条含 ctype 矩阵与快照往返幂等）（**done：2026-11-19**）
- [[tasks/console-terminal-emulator/02-attach-snapshot-protocol.md]] — 接入协议换代（`attach` → 对齐几何 → 静默窗口 0.12 s / 上限 0.8 s → `snapshot` 48 KiB 分片 → 实时流；**迟到 attach 补发快照**、旧客户端 1 s 超时回退；前端恢复三连 resize → reset → write、分片拼不拢即丢、旧后端静默豁免 + 补发 `resize`、降级两步 resize 兜底）（**done：2026-11-19**）
- [[tasks/console-terminal-emulator/03-terminal-residency.md]] — 前端实例常驻（**施工单步骤 8 的增量任务页**：`TerminalStack.tsx` + `terminal-residency.ts`——标签间常驻、只挂载已访问会话、`display:none`、变可见 refit、滚动位置还原、焦点请求序号、隐藏会话状态提示；前端常驻 15 条新用例）（**done：2026-11-19**）
- [[tasks/console-terminal-emulator/04-acceptance-and-docs.md]] — 验收与文档收口（e2e `17-terminal-snapshot` 四条 **reload 强制重挂载取证**：括号粘贴 / 鼠标上报 / 无再应答 / 画面恢复 + 门禁全量 + ADR / 约定 / 看板 / 索引同步）（**done：2026-11-19**）
- [[tasks/console-terminal-emulator/RESULTS.md]] — 控制台终端轮**全轮收口留档**（2026-11-19）：轮次总表与提交链（`82b70bf..da45bda`，17 个提交已在 `origin/main`；前端已随 2026-11-25 `v0.1.0` 发布部署到 Cloudflare Worker；宿主后端更新状态未记录，待核实）、门禁数字表、**根因 → 根治对照（①②）**、测试与取证要点、**已知限制 6 条**（快照只恢复活动屏 / 回滚 1000 vs 5000 / 键盘协议标志不可恢复 / Obsidian 往返 visited 清零 / 隐藏会话持 WS / e2e 单次 75/75 受宿主内存制约）、偏离登记 5 条、**评审遗留 4 条**
- [[tasks/file-injection-refresh/README.md]] — 文件注入副本手动刷新轮（运行中沙箱对**单文件 / 整目录**已保存注入手动刷新托管副本，**不停机**；目录镜像同步含删除）任务集索引，含 5 个任务、依赖顺序与关键前置风险（**2026-11-23 立项、同日收口：01~05 全部 done**——PRD 验收 **23 / 23** 逐条挂证据；门禁 core **578 / 578**、服务端 **482 / 482**、前端 vitest **1058 / 1058**、定向 e2e spec 18 **2 / 2**；**单次**全量 **77 = 76 通过 / 1 失败**（唯一失败为 spec16 首行写死的脆化断言，与本轮代码无关，已由独立 test-only 提交定向修复、**未跑第二次全量**）；10 个提交 `6b694d4..ffcbdf9` 已在 `origin/main`；用户手工验收已于 2026-11-26 通过；决策见 [[architecture/decisions/0021-文件注入副本刷新采用显式触发与原位写.md|ADR 0021]]）
- [[tasks/file-injection-refresh/01-refresh-mechanism-and-probe.md]] — 安全刷新机制与真机探针（随包分发的仅标准库 helper + 预检 / 写入口径 + 单文件原位与目录镜像 + 真机探针 **22 / 22**）（**done：2026-11-23**）
- [[tasks/file-injection-refresh/02-core-persistence-and-mutex.md]] — 核心实例持久化与互斥 / 真沙箱（additive 元数据 + 生命周期 name lock 复用 + 跨进程互斥 **409** + 运行中不停机）（**done：2026-11-23**）
- [[tasks/file-injection-refresh/03-admin-api.md]] — 管理 API（详情 `injections` 新字段 + 按条目标识的刷新端点 **204** + 错误分类 + 三类负例 + `API.md` 第 18 章）（**done：2026-11-23**）
- [[tasks/file-injection-refresh/04-detail-drawer.md]] — 详情抽屉「注入文件」清单（每条一行 + 「刷新副本」按钮 + 读 / 写分离 + 字体子集重生成）（**done：2026-11-23**）
- [[tasks/file-injection-refresh/05-acceptance-and-delivery.md]] — 定向验收与交付（定向 Playwright `18-file-injection-refresh` **2 / 2** + 单次全量 + 留档与文档同步）（**done：2026-11-23**）
- [[tasks/file-injection-refresh/RESULTS.md]] - 文件注入副本手动刷新**全轮收口留档**(提交链 10 个提交已在 `origin/main`；用户手工验收已于 2026-11-26 通过；门禁数字表；**单次全量** 77 = 76 / 1 与那一条失败的归因；已知边界与留白 7 条；本机人工验收方式）
- [[tasks/terminal-ux/RESULTS.md]] — 终端交互增强全轮收口留档（01~05；用户真机验收通过，含 pi 内 Shift+Enter 换行实测；Shift+Enter 收口后修正为 kitty CSI-u（`f3d7f14`）；已随 `v0.2.0` 发布（Actions run `45832306595` 成功，Release 与前端线上产物已更新）；门禁与定向真沙箱 e2e 数字、第二次全量 **88 / 88（14.4 分钟，基线 77 + `19-terminal-interaction` 11）**、回归修复、机制口径及已知边界均有留档）。
- [[tasks/terminal-ux/README.md]] — 终端交互增强任务集（**2026-11-26 已收口：01~05 全部 done**；前端 vitest **1093 passed / 59 files**、typecheck 双零错、字体构建成功、build 成功；定向真沙箱 e2e 首轮 **28 / 28**、修复轮 **15 / 15**、第二次全量 **88 / 88（14.4 分钟）**；用户网页与桌面形态手工验收通过，桌面右键菜单抑制与剪贴板读写确认无问题；Shift+Enter 收口后修正为 kitty CSI-u（`f3d7f14`，pi 内实测换行通过）；已随 `v0.2.0` 发布（Actions run `45832306595` 成功，Release 与前端线上产物已更新）；64 KiB 真机覆盖仍是已知边界；**全轮留档见 [[tasks/terminal-ux/RESULTS.md\|RESULTS]]**）

- [[tasks/syntax-highlight/README.md]] — 文件预览语法高亮轮任务集（**2026-11-28 收口**，01~04 全部 **done**；自动化验收：单测 **64 文件 / 1139 / 1139**、定向 e2e **16 / 16**、最终全量 e2e **90 / 90**；5 个代码提交与 2 个文档提交已在 `origin/main`；用户真机验收通过；已随 `v0.3.0` 发布（Actions run `46151835072`、GitHub Release 与 Cloudflare Worker 均成功）；全轮留档见 [[tasks/syntax-highlight/RESULTS.md|RESULTS]]）
- [[tasks/file-row-action-swap/README.md]] — 文件行交互反转小轮任务集（**2026-11-28 收口**，01 **done**；单击预览、hover 下载；自动化验收通过，用户验收通过；交付提交 `833b2d2`，已随 `v0.3.0` 发布，Actions run `46151835072`、GitHub Release 与 Cloudflare Worker 均成功）。
- [[tasks/console-polish/README.md]] — 控制台首屏加载与连接页打磨任务集（**代码与自动化验收已完成**，01 **done**；主 chunk **440,739** 字节；最终审查零 Critical / 零 Warning；**代码已合入 `origin/main`、用户验收 2026-12-06 通过，已随 `v0.4.0` 发布（Actions run `48029544318`）**）。
- [[tasks/voice-input/README.md|控制台终端语音输入任务集]] — 控制台终端语音输入轮，**01~05 全部 done，任务集已收口；`v0.4.1` 已发布（Actions run `48053067975`），端点修复已上线；打包版终端样式问题已由 [[architecture/decisions/0025-桌面打包版禁止Tauri修改style-src.md|ADR 0025]] / `v0.4.2` 修复；`v0.4.2` 已发布（Actions run `48203153670`）**；桌面自定义协议形态已由用户在 Windows 打包版真机实测通过（`v0.4.1` 测试密钥 + 语音链路），原 06 验证任务于 2026-12-10 由用户决定撤销（不是四态与 bracketed paste 均已逐条留证）；官方构建使用绝对 Worker 端点，自托管 / 换域名语音不可用；全轮留档见 [[tasks/voice-input/RESULTS.md|RESULTS.md]]。
- [[tasks/voice-input/01-prototype-and-contract.md|voice-input 01]] — 语音链路打样与平台前置验证：上游 JSON + base64 WAV 已实测返回 200 与文本；桌面 dev 形态用户自测通过，Windows 打包形态已由用户真机实测通过（**done**）。
- [[tasks/voice-input/02-worker-endpoint-and-route.md|voice-input 02]] — Worker 端点与构建期路由：`/edge/stt`、绝对端点常量、两次调用组合密钥测试、CORS / CSP、静态资产路由与 Terraform 所有权（**done**）。
- [[tasks/voice-input/03-config-and-capture.md|voice-input 03]] — BYOK 配置与录音采集：localStorage、语言参数、Blob 分段、跨块连续重采样、WAV / base64、本地静音过滤与切换语义（**done**）。
- [[tasks/voice-input/04-terminal-binding-and-lifecycle.md|voice-input 04]] — 终端绑定与悬浮框生命周期：56px 圆形按钮、8px / 120ms 拖拽取消、捕获并钉住粘贴句柄、bracketed paste、实例失效静默丢弃（**done**）。
- [[tasks/voice-input/05-acceptance-and-docs.md|voice-input 05]] — 网页验收回归与文档收口：门禁、PRD 核销、RESULTS、看板与 ADR 0022 / 0023 已同步（**done**）。
- [[tasks/file-row-action-swap/01-file-row-action-swap.md]] — 文件行交互语义反转与验收留档（done；含门禁、审查结论与遗留 TODO）。
- [[tasks/syntax-highlight/01-syntax-infrastructure.md]] — 语法基础设施：Shiki 4.6.0 core + JavaScript regex engine、语言映射、Worker 客户端与 Worker、主题订阅、Vite 分包、有界缓存与生命周期控制（**done**）
- [[tasks/syntax-highlight/02-file-pane-preview.md]] — 文件窗格预览高亮：`FileBrowserPanel` + `SyntaxHighlightedLines`、`.md` Markdown grammar 但不渲染 Markdown DOM、统一 `preview-lines.ts` 行语义与主题回归（**done**）
- [[tasks/syntax-highlight/03-obsidian-fenced-preview.md]] — Obsidian fenced 代码高亮：共享 `SyntaxHighlightedCodeBlock`、无语言 fenced 的 `language-text` remark 标记、渲染 / 源码 / inline code 语义（**done**）
- [[tasks/syntax-highlight/04-browser-build-acceptance.md]] — 真浏览器与构建验收：14/15 定向 e2e **16 / 16**、typecheck / 单测 / build / 最终全量 e2e **90 / 90**、主 chunk 与 grammar 分包核查（**done**）
- [[tasks/mobile-support/README.md|手机端支持任务集]] — **初轮已实现，01～08 全部 done；用户手工验收已通过（2026-12-08）**；按详细留档，代码当时尚未合入 `main`、未打 tag / 部署，生产 `/edge/stt` 仍未部署；本轮后续演进见 [[tasks/mobile-enhancement/README.md|手机端功能增强轮任务集]]；全轮留档见 [[tasks/mobile-support/RESULTS.md|RESULTS.md]]。
- [[tasks/mobile-enhancement/README.md|手机端功能增强轮任务集]] — **05 `done`（2026-12-14）**，[[tasks/mobile-enhancement/05-terminal-tap-keyboard.md|手机端终端单击与软键盘修复]] 已随 `v0.6.0` 发布。Android Chrome 与 Windows 验证通过，iOS Safari 三项未验证。前端门禁通过，未跑 Playwright。
  - **01～04 全部 done（2026-12-11）**：语音立即录音与拖动不中断、终端十键 / 小键盘开关、手机四区工作区导航 / 文件视图 / Obsidian 预览与文件树；真机反馈修补：文件窗格布局、列表行无下载按钮、文本预览工具栏下载、不可预览文件走空态下载、返回上一级、Obsidian logo 与换根取消、手机顶栏显示沙箱名、功能键图标居中；前端 **95 个测试文件 / 1389 个用例全通过**、typecheck 双零错、build 成功、后端会话测试 **67 passed**；Playwright 全量及相关移动 / 语音 spec 未执行，源码无自动化证据；相关提交已推送：`7b9ef6b`、`071ef51`、`cca24a4`、`4d304ee`；全轮留档见 [[tasks/mobile-enhancement/RESULTS.md|RESULTS.md]]。
- [[tasks/base-image-publish/README.md|基础镜像公开发布任务集]] — **01~03 全部 done，任务集已收口**：Docker Hub 命名统一、本地六个历史 tag retag、CI-only 多架构发布工作流、版本校验与文档收口已完成；首次真实发布已于 **2026-12-10** 完成，Actions run `48478336821` 成功，Docker Hub 当前只有 `0.4.2` tag、`latest` 不存在；全轮留档见 [[tasks/base-image-publish/RESULTS.md|RESULTS.md]]。
- [[tasks/file-preview-extension/README.md|文件预览扩展任务集]] — 图片与 PDF 预览、Obsidian 内嵌图片鉴权修复，见 [[tasks/file-preview-extension/RESULTS.md|初轮 01～08 留档]]。[[tasks/file-preview-extension/README.md#后续改造（2026-12-13）|PDF 连续滚动、双端工具栏与旋转]] 与初轮功能均已随 `v0.6.0` 发布。**01～08 全部 `done`（2026-12-14）**。Windows 桌面壳与 Android 手机打开图片和 PDF 预览通过，iOS 未验证。前端门禁通过，未跑 Playwright。
- [[tasks/start-reuse-container/README.md|沙箱启动复用已有主容器任务集]] — **01 `done`（2026-12-14）**。停止再启动保留容器 ID 和未挂载文件，见 [[tasks/start-reuse-container/RESULTS.md|事故与定向验收留档]]。[[architecture/decisions/0030-沙箱启动复用已有主容器.md|ADR 0030]] 取代此前镜像缓存清单、文件窗格任务中关于重启重新注入环境变量的约定。[[tasks/start-reuse-container/02-documentation.md|02 模块文档同步]] `done`，三份说明均已更新。
- [[tasks/instance-isolation/README.md|同宿主多实例隔离与控制台权限任务集]] — **真实双实例宿主核心验收已通过**（真实 Linux 宿主，两个部署者账号各自独立低权限服务与受限 sudo helper，两个真实 Rootless Docker 实例，代理/缓存/CA 分离）；宿主验收暴露的 3 项产品缺陷已由 `9acea4c`、`bef0ed6` 修复并复验通过；四类越权创建实测均返回 400 并回滚干净；留档见 [[tasks/instance-isolation/RESULTS.md|RESULTS]]。安装、升级回退、卸载器与重启物理宿主未覆盖。
- [[tasks/self-hosted-console/README.md|自托管控制台形态任务集]] — **实现与测试完成，发布待执行；01~06 全部 `done`**。Linux 同包前端、`--web-ui on|off` / `--frontend-dist`、meta 注入、同源仅填令牌与语音跨后端阻断均已验收；真实 tag / Release 未做。详见 [[tasks/linux-installer/RESULTS.md|验收留档]]。
- [[tasks/self-hosted-console/01-backend-static-hosting.md]] — 后端可选静态托管与 `--web-ui on|off`（done）
- [[tasks/self-hosted-console/02-unified-dist-meta-injection.md]] — 统一 dist 与后端注入运行期 meta（done）
- [[tasks/self-hosted-console/03-frontend-connection-default.md]] — 前端连接默认同源、首次只填令牌（done）
- [[tasks/self-hosted-console/04-voice-same-origin-platform-proxy.md]] — 语音同源端点与 BYOK 直发 Cloudflare 官方 API（done）
- [[tasks/self-hosted-console/05-cross-backend-credential-guard.md]] — 跨后端形态阻断语音凭据误发（done）
- [[tasks/self-hosted-console/06-acceptance-release-and-docs.md]] — 统一测试、v0.7.0 发布与文档收口（done：实现与测试完成，发布待执行）
- [[tasks/linux-installer/README.md|Linux 公开试用安装器任务集]] — 实现与安装、自托管验收完成；06 与 08 保持 `doing`，同包前端、`--frontend-dist` 已验收。真实 tag / Release 与 Windows 打包验证未做；旧 root 技术债与线上网页边界见 [[tasks/linux-installer/RESULTS.md|RESULTS]]。
- [[tasks/linux-installer/01-install-script-and-preflight.md]] — 安装脚本骨架与依赖预检：参数、预检汇总、匿名下载与 `SHA256SUMS` 校验（done）
- [[tasks/linux-installer/02-first-install.md]] — 首次安装：实例目录、服务单元与受限授权、配置与令牌、端口分配与持久化（done；VM 边界复验见任务留档）
- [[tasks/linux-installer/03-versioned-install.md]] — 指定版本安装：版本固定下载来源、校验失败中止、安装后版本一致（done；真实 tag 资产路径待真实 tag 推送后复验）
- [[tasks/linux-installer/04-upgrade-and-rollback.md]] — 升级与回退：数据保留、中断提示、启动失败自动回退（done）
- [[tasks/linux-installer/05-uninstall-and-reinstall.md]] — 卸载与重装恢复：只停本实例、保留恢复数据、重装恢复（done；VM 补做重装请求端口冲突保留原端口并告警、非本实例代理不停）
- [[tasks/linux-installer/06-unified-release.md]] — 统一版本发布：Linux 后端包、`install.sh`、`SHA256SUMS` 与同包前端进同 tag；发布链、自托管前端、`--frontend-dist` 与验收完成，**真实 tag / Release 与 Windows 打包未做（doing）**
- [[tasks/linux-installer/07-version-display-and-compat.md]] — 版本展示与兼容：客户端与服务端版本与构建信息、按接口版本判断兼容（done）
- [[tasks/linux-installer/08-acceptance-and-docs.md]] — 验收与文档收口：隔离 VM、自托管与文档验收完成；真实 tag / Release 与 Windows 打包未做（doing）。
- [[tasks/linux-installer/RESULTS.md]] — Linux 公开试用安装器留档：验证环境、实测矩阵、边界复验、门禁数字、旧 root 套件隔离复跑（技术债）、清理核对、线上网页实测、**宿主事故如实记载**、未覆盖范围

## 看板
当前版本、已知风险、活跃需求、规划与待办见 [[current-state.md|当前状态]]，由人维护。任务状态与历史交付记录见各任务集。
