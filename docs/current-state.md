# 当前状态

> 高频变更的工作看板。**开始任何任务前先读这里。** 由团队维护，保持轻量；历史过程与验收证据见各轮留档。

## 活跃需求

- 无。最近两轮 **syntax-highlight** 与 **file-row-action-swap** 已随 `v0.3.0` 发布；Actions run `46151835072` 已 completed / `success`，Cloudflare 前端 Worker 与 GitHub Release 均已成功。详见 [[tasks/syntax-highlight/RESULTS.md|语法高亮收口留档]] 与 [[tasks/file-row-action-swap/README.md|文件行交互反转任务集]]。

## 历史交付

| 轮次 | 收口日期 | 一句话结论 | 留档指针 |
|---|---|---|---|
| 沙箱平台一期 | 2026-10-29 | 本地闭环与一期验收通过。 | [[tasks/sandbox-platform/RESULTS.md]] |
| 二期控制台 | 2026-10-30 | 控制面服务化、网页控制台与一期回归验收通过。 | [[tasks/phase2-console/README.md]] |
| 控制台模板 | 2026-10-31 | 基础镜像 0.3.0、启动模板与真机验收交付。 | [[tasks/console-templates/README.md]] |
| 文件注入 | 2026-11-02（按文档提交日期） | 创建时文件复制、改属主、只读注入与控制台接入交付。 | [[tasks/file-injection/README.md]] |
| 三期桌面 | 2026-11-04（主体）；2026-11-25（首次发布） | 桌面端与端口转发主体、发布自动化及 `v0.1.0` 均已交付；`v0.2.0` 手工安装验证已通过（用户确认，2026-11-28）；安装包未签名，SmartScreen 告警仍是已知限制。 | [[tasks/phase3-desktop/RESULTS.md]] |
| 运行期文件传输 | 2026-11-11 | 运行中沙箱单文件上传 / 下载的 web 与桌面通路收口，Windows 真机清单 15 条通过。 | [[tasks/runtime-file-transfer/RESULTS.md]] |
| 控制台托管 Cloudflare | 2026-11-12 | 前端托管到 Cloudflare Workers、后端纯 API 化与公网真机验收完成。 | [[tasks/console-cloudflare/RESULTS.md]] |
| 文件窗格与 Obsidian | 2026-11-14 | 终端伴生文件窗格、Obsidian 阅读器与 wikilink 跳转交付。 | [[tasks/file-pane-obsidian/RESULTS.md]] |
| 镜像缓存清单 | 2026-11-15 | 缓存清单、缓存优先拉取引导与方案 C / 180 天口径收口。 | [[tasks/registry-cache-manifest/RESULTS.md]] |
| 控制台终端模拟器 | 2026-11-19 | 终端 ①② 已由服务端模拟器与前端实例常驻根治；17 个提交已在 `origin/main`，前端随 2026-11-25 `v0.1.0` 发布部署到 Cloudflare Worker；e2e 75 条均至少通过一次，单次全量受宿主内存 OOM 未取得 75/75；宿主后端状态已确认正常（用户确认，2026-11-28）。 | [[tasks/console-terminal-emulator/RESULTS.md]] |
| 文件注入副本刷新 | 2026-11-23 | 01~05 全部 done，10 个提交已在 `origin/main`；单次全量 77 = 76 通过 / 1 失败，唯一失败为 spec16 首行脆化断言，已由独立 test-only 提交修复但未跑第二次全量；自动化验收与留档完成。 | [[tasks/file-injection-refresh/RESULTS.md]] |
| 终端交互增强 | 2026-11-26 | 用户手工验收通过（网页 + 桌面）、桌面右键菜单与剪贴板确认无问题；收口后修正 Shift+Enter 为 kitty CSI-u（`f3d7f14`），用户 pi 实测通过；已随 `v0.2.0` 发布（run `45832306595` 成功，Release 与前端线上产物已更新）。 | [[tasks/terminal-ux/RESULTS.md]] |
| 语法高亮 | 2026-11-28 | 文件窗格与 Obsidian 代码块接入 Shiki 高亮，用户验收通过，已随 `v0.3.0` 发布；`v0.3.0` 桌面端安装包手工安装 / 启动 / 连接验证通过（用户确认，2026-11-28），安装包未签名、SmartScreen 告警仍是已知限制。 | [[tasks/syntax-highlight/RESULTS.md]] |
| 文件行交互反转 | 2026-11-28 | 文件行单击预览、hover 下载，用户验收通过，已随 `v0.3.0` 发布。 | [[tasks/file-row-action-swap/README.md]] |

## 规划

- **终端会话顺序与快捷键切换标签**：未立项；标签区基线沿用文件窗格轮与 [[architecture/decisions/0020-控制台终端采用后端模拟器与快照接入.md]] 的终端实例常驻口径。
- **沙箱详情与转发记录接口合并**：未立项；后续需处理已发布 REST 契约的保留 / 废弃以及部分失败语义。

## 任务看板

**doing 任务集**

- 无。

发布自动化与首次真实 tag 发布已归入「历史交付」中的三期桌面行。

## TODO / 阻塞

- [ ] **首屏加载优化（未立项，不阻断）**：前端主 chunk 存在既有 >500KB 构建告警，可评估代码分割与懒加载；具体方案待立项侦察。
- [ ] **连接页面 Enter 保存连接（未立项，不阻断）**：连接表单支持按 Enter 直接保存连接。
- [ ] **连接页面与设置页面增加桌面端下载 URL（未立项，不阻断）**：两处页面提供桌面安装包下载入口（指向 GitHub Release）。
- [ ] **12-file-transfer 面包屑根 crumb 瞬时断言脆化（不阻断）**：本轮两次全量各出现一次，独立重跑均通过；建议后续加固目录响应稳定等待或改用更稳健断言。
- [ ] **文件行嵌套交互控件 ARIA 重构（不阻断）**：文件行现有 `div role="button"` 内嵌原生 `button`，屏幕阅读器语义存在风险；旧眼睛按钮路径同样如此，本轮仅登记，不做结构重构。
- [ ] **文件行键盘路径 e2e 最小用例（视需要）**：单测已覆盖文件行 Enter / Space 与 hover 下载按钮的冒泡隔离；后续按覆盖需要补真机 e2e。
- [ ] **终端不提供 kitty 键盘协议协商应答（已知边界，不阻断）**：前端 xterm.js 5.5 不支持该协议，服务端模拟器不注册应答回调；依赖扩展协议的其他按键仍需前端逐个合成。
- [ ] **方案 C 轮登记待办（不阻断）**：剩 ① blob 层 60d 写死在代理镜像 `nginx.conf`、② W8 lint 词级禁令收窄、④ S2 死常量注记、⑤ S3 锁内多次 inspect 合并、⑥ S5 inactive 生效说明。
- [ ] `sandboxctl` 增加文件注入参数（如 `--file`）——文件注入核心能力已落地，待补命令行入口。
- [ ] **文件注入降级路径收口（不阻断使用）**：预检纳入本次目标沙箱的计划家目录；getent / test -d / readlink 失败时改为可观测错误日志，并在 API.md 写明降级行为。
- [ ] **免密 sudo 规则收窄（不阻断使用）**：收窄现有宽口径 `NOPASSWD: ALL`，只保留平台实际使用的宿主命令；新增宿主命令需同步补规则。
- [ ] **release `panic = "abort"` 处置（待拍板，不阻断使用）**：候选为去掉 `abort` 改回 unwind，或为桥接任务增加 panic 兜底并转失败上报。详见三期留档第十节。
- [ ] **宿主部署可选小项（不阻断）**：单元注释文案与新模板对齐（采用合并方式保留本机三行）；注入令牌从长度 14 轮换到建议的 16，并同步改单元与前端配置。
- [ ] **代理 referrers 兜底残留（不阻断）**：① 兜底响应不入缓存；② 每次查询仍先撞上游；③ 缓存扫描器将 referrers 键计入 `skipped`；④ 仅覆盖 502/503/504/超时，其他失败码原样透传。
