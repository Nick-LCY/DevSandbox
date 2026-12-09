# 当前状态

> 高频变更的工作看板。**开始任何任务前先读这里。** 由团队维护，保持轻量；历史过程与验收证据见各轮留档。

历史轮次的交付结论与留档指针统一在 [[tasks/README.md|任务清单]] 中维护；本文件只描述在途工作。

## 活跃需求

- **控制台终端语音输入（voice-input）**：`v0.4.1` Windows 打包版已由用户实测测试密钥通过、语音链路正常；未完成事项仍为 06：[[tasks/voice-input/06-desktop-verification.md|Windows 桌面自定义协议形态实机验证包]]，麦克风四态、CORS / CSP 证据与 bracketed paste 尚未逐条留证；全轮留档见 [[tasks/voice-input/RESULTS.md|RESULTS.md]]。
- **手机端支持（mobile-support）**：未闭合遗留为：iOS Safari 合成 wheel 与无双倍滚动、iOS 中文输入法组合态与 xterm 5.5、iOS Safari 工具栏 / 软键盘变化下的 visualViewport 抖动，以及剪贴板（手机触屏没有右键，长按被 xterm 文本选择占用；本轮不实现长按菜单或补偿按钮）。详见 [[tasks/mobile-support/RESULTS.md|RESULTS.md]]。

## 规划

- **终端会话顺序与快捷键切换标签**：未立项；标签区基线沿用文件窗格轮与 [[architecture/decisions/0020-控制台终端采用后端模拟器与快照接入.md]] 的终端实例常驻口径。
- **沙箱详情与转发记录接口合并**：未立项；后续需处理现有 REST 契约的保留 / 废弃以及部分失败语义。

## 任务看板

**在途**

- （当前无在途任务。）

**待发布**

- **`v0.4.2` 待发布**：正式包 DevTools（`F12` / `Ctrl+Shift+I`）、终端前景令牌修正、打包版 CSP 修复三项已在当前 HEAD，尚未发布。

## TODO / 阻塞

- [ ] **root 套件依赖宿主 `busybox` 镜像（不阻断代码结论）**：root 专属收尾复跑在 `test_sandbox_without_mounts_only_has_socket` 处停滞并超时；`docker image inspect busybox` 返回 1，宿主缺镜像。
- [ ] **`08-file-injection` 全量并发下终端退出码 137 偶发（不阻断）**：本轮全量 e2e 该项失败，独立复跑通过；疑似并发资源问题，后续可降低并发或补资源隔离。
- [ ] **12-file-transfer 面包屑根 crumb 瞬时断言脆化（不阻断）**：本轮全量再现一次，独立重跑通过；建议后续加固目录响应稳定等待或改用更稳健断言。
- [ ] **文件行嵌套交互控件 ARIA 重构（不阻断）**：文件行现有 `div role="button"` 内嵌原生 `button`，屏幕阅读器语义存在风险；旧眼睛按钮路径同样如此，本轮仅登记，不做结构重构。
- [ ] **文件行键盘路径 e2e 最小用例（视需要）**：单测已覆盖文件行 Enter / Space 与 hover 下载按钮的冒泡隔离；后续按覆盖需要补真机 e2e。
- [ ] **终端不提供 kitty 键盘协议协商应答（已知边界，不阻断）**：前端 xterm.js 5.5 不支持该协议，服务端模拟器不注册应答回调；依赖扩展协议的其他按键仍需前端逐个合成。
- [ ] **方案 C 轮登记待办（不阻断）**：剩 ① blob 层 60d 写死在代理镜像 `nginx.conf`、② W8 lint 词级禁令收窄、④ S2 死常量注记、⑤ S3 锁内多次 inspect 合并、⑥ S5 inactive 生效说明。
- [ ] `sandboxctl` 增加文件注入参数（如 `--file`）——文件注入核心能力已落地，待补命令行入口。
- [ ] **文件注入降级路径收口（不阻断使用）**：预检纳入本次目标沙箱的计划家目录；getent / test -d / readlink 失败时改为可观测错误日志，并在 API.md 写明降级行为。
- [ ] **免密 sudo 规则收窄（不阻断使用）**：收窄现有宽口径 `NOPASSWD: ALL`，只保留平台实际使用的宿主命令；新增宿主命令需同步补规则。
- [ ] **release `panic = "abort"` 处置（待拍板，不阻断使用）**：候选为去掉 `abort` 改回 unwind，或为桥接任务增加 panic 兜底并转失败上报。详见三期留档第十节。
- [ ] **宿主部署单元注释文案对齐（不阻断）**：单元注释文案与新模板对齐（采用合并方式保留本机三行）。
- [ ] **代理 referrers 兜底残留（不阻断）**：① 兜底响应不入缓存；② 每次查询仍先撞上游；③ 缓存扫描器将 referrers 键计入 `skipped`；④ 仅覆盖 502/503/504/超时，其他失败码原样透传。
- [ ] **前端单测固定时长等待**：`TerminalView.test.tsx` 与 `TerminalView.mobile.test.tsx` 中仍有多处 `setTimeout` 固定等待；该等待曾在 Windows runner 上放大为不稳定，后续改为条件等待。
- [ ] **移动端 pointer 传播真实覆盖**：jsdom 无法覆盖真实的「xterm 子节点 → surface capture」传播与 pointer capture；后续需依赖 Playwright 移动用例与真机补齐真实覆盖。
- [ ] **`v0.4.2` Windows 打包版动态样式残留复验**：发布后需在正式包检查终端 ANSI、toast / 拖拽 / 进度 / Shiki / visualViewport 等依赖运行时样式的能力，并优先核对主文档 `content-security-policy`；防回归门禁见 [[architecture/decisions/0025-桌面打包版禁止Tauri修改style-src.md|ADR 0025]]。
- [ ] **语音错误分类缺少诊断维度**：当前无法区分“请求未到达 Worker / CSP 拦截 / 本地 404 / 非 JSON”与真实网络故障，建议补可诊断的错误码。
