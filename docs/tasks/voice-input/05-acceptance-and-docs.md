---
prd: prds/voice-input.md
status: done
---
# 任务：验收回归与文档收口

## 目标

完成语音输入轮的网页自动化验收与文档同步，逐条核销 PRD 验收标准，覆盖官方域名网页与自托管 / 换域名不可用边界；桌面自定义协议形态实机验证由独立工作包收口；本轮沉淀 ADR 0022 / 0023，并如实登记桌面验证和环境限制。

## 完成标准

- [x] Chromium e2e 使用假音频设备与可替换的假上游，稳定覆盖配置成功、两次调用组合的密钥测试、按住说话、批量转写、空结果、短录音、错误文案、语言参数与插入结果；不依赖真实 Cloudflare Token、真实麦克风或真实模型结果。
- [x] 前端单测 mock 录音采集与请求，覆盖 Blob 分段、16 kHz 单声道 WAV / base64、跨块连续相位重采样、本地静音过滤、短录音丢弃、按钮忙状态、拖拽取消、切换终端会话或沙箱时录音中断并静默丢弃、切换 Obsidian 全宽标签或浏览器标签 / 窗口时录音不中断、按下瞬间钉住目标、实例失效静默丢弃、语言参数、错误文案与 bracketed paste 插入。
- [x] Worker / route 验收核对构建期绝对域名常量、`/edge/stt` 路径、CORS 桌面来源、CSP host 级限制、`run_worker_first` 静态资产回归与 Terraform 无 `workers_script`。
- [x] 桌面自定义协议形态的 WebView2 麦克风权限、安全上下文、CORS、CSP、权限拒绝与无设备验证原由 06 桌面自定义协议形态实机验证包独立收口；桌面验证当时尚未完成，已在 PRD、任务 06 与 RESULTS 中登记，不阻塞网页侧验收与文档收口。该验证任务已于 2026-12-10 由用户决定撤销。
- [x] 验收明确记录自托管 / 换域名部署时语音不可用，且没有把该边界误报为运行时故障或引入未授权的运行时域名推导。
- [x] PRD 验收标准逐条挂证据，新增的端点常量、两次调用组合、捕获粘贴句柄、切终端会话 / 切沙箱才中断、实例失效静默丢弃、跨块连续重采样、本地静音过滤、圆形控件和上游音频体闭合结论均已登记；被取代的旧口径不在现行验收标准中继续生效。
- [x] 更新任务集、任务清单与当前状态；01~05 frontmatter 更新为 `status: done`，06 保持 `status: todo`，不把桌面 Windows 打包验证写成完成。
- [x] 新增并登记 ADR 0022 与 ADR 0023，分别固化构建期绝对端点 / BYOK 代发和捕获粘贴句柄 / 转写期钉住的长期决策。

## 依赖

- [[tasks/voice-input/01-prototype-and-contract.md|01 语音链路打样与平台前置验证]]、[[tasks/voice-input/02-worker-endpoint-and-route.md|02 Worker 端点与构建期路由]]、[[tasks/voice-input/03-config-and-capture.md|03 BYOK 配置与录音采集]]、[[tasks/voice-input/04-terminal-binding-and-lifecycle.md|04 终端绑定与悬浮框生命周期]]。

## 进展（2026-12-07 收口）

- 网页侧回归已完成：核心包非 root **569 passed / 0 failed / 29 deselected**（收集 **598**），后端 **482 passed / 0 failed**，前端 Vitest **73 文件 / 1212 passed / 0 failed**，typecheck 双零错，build **2939 modules** 成功，Worker **7 passed**，桌面 `cargo test` **49 passed**，ruff `All checks passed`。
- Terraform `fmt -check -recursive` 无输出、`validate` 通过；root 专属首轮 **29 passed / 1051 deselected**，收尾复跑因宿主缺 busybox 镜像在 `test_sandbox_without_mounts_only_has_socket` 处停滞并超时；e2e 全量 **103 → 101 passed / 2 failed / 0 skipped**（18.3 分钟），两条失败独立复跑通过但全量数字仍如实保留。
- PRD 已补齐跨块连续重采样、本地静音过滤、圆形控件与拖拽取消、上游音频体闭合结论；任务状态、RESULTS、current-state、任务清单和 ADR 清单已同步。

## 发布后补充（2026-12-08）

本任务原验收记录中的“构建期绝对域名常量”是当时的目标契约与验收口径；`v0.4.0` 发布后确认实际 Windows 打包产物曾使用相对 `/edge/stt` 并按 origin 解析，导致设置页「测试密钥」失败。该历史验收结论不改写；缺陷现象、网页端为何未暴露、`946a09f` 修复与构建门禁，以及待 `v0.4.1` 实机复验的开口，见 [[tasks/voice-input/RESULTS.md|本轮收口留档]]。

`v0.4.1` 已发布；用户在 Windows 打包版实测测试密钥通过且语音链路正常。该结果不替代 06 对麦克风四态、CORS / CSP 与 bracketed paste 的逐条留证，06 继续保持 `todo`。

## 追加订正（2026-12-10）

- 用户已在 Windows 打包版实测 `v0.4.1` 测试密钥通过、语音链路正常；`v0.4.2` 已修复打包版终端样式问题并发布。
- 据此，原 06 桌面自定义协议形态实机验证任务已于 2026-12-10 由用户决定撤销，本任务集按 01~05 全部 done 收口。上文关于 06 保持 `todo` 的表述为 2026-12-08 的历史记录。
- 该撤销来自用户真机实测后的取舍，不代表麦克风四态、CORS / CSP 与 bracketed paste 已逐条留证；这两类逐条留证不再要求。
