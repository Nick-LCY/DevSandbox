# 手机端功能增强轮任务集

本任务集是 [[tasks/mobile-support/README.md|手机端支持任务集]] 的后续演进，不改写初轮已完成的 01～08 任务和历史验收证据。需求来源仍为 [[prds/mobile-support.md|手机端支持 PRD]]；01～03 覆盖语音交互、终端输入、文件视图与 Obsidian 导航。04 记录用户实测反馈修补，05 跟进终端单击与软键盘。

> **2026-12-14**　05 `done`，手机端终端单击与软键盘修复已随 `v0.6.0` 发布。Android Chrome 与 Windows 验证通过，iOS Safari 三项未验证，不阻塞本轮。前端门禁通过，未执行 Playwright。
>
> **2026-12-11**　01～04 全部 `done`，已推送 `7b9ef6b`、`071ef51`、`cca24a4`、`4d304ee`。

## 任务清单

| 编号 | 标题 | 状态 | 依赖 | 说明 |
|---|---|---|---|---|
| [[tasks/mobile-enhancement/01-voice-interaction.md\|01]] | 语音输入交互简化 | done | 无 | 立即录音、拖动不中断、`pointercancel` 收口、整段静音门控 |
| [[tasks/mobile-enhancement/02-mobile-terminal.md\|02]] | 手机端终端输入增强 | done | 无 | 十键两行、仅四个方向键连发、小键盘开关、修饰键回归修复 |
| [[tasks/mobile-enhancement/03-workspace-navigation.md\|03]] | 手机端工作区视图与 Obsidian 导航 | done | 01、02 | 四区 tabs、浮层、哈希视图、文件视图、Obsidian 预览 / 文件树 |
| [[tasks/mobile-enhancement/04-user-feedback-fixes.md\|04]] | 用户实测反馈修补 | done | 03 | 功能键居中、文件窗格布局与下载入口、返回上一级、Obsidian logo / 换根取消路径 |
| [[tasks/mobile-enhancement/05-terminal-tap-keyboard.md\|05]] | 手机端终端单击与软键盘修复 | done | 02 | 单击透传、键盘状态同步、开关独占一行、方向键图标与键条长按处理 |

## 交付与验收

- **05** 已通过前端 110 个测试文件 / 1,886 个用例、双类型检查和构建。缺少真实后端与沙箱镜像，未执行 Playwright。方向键长按、系统手势收键盘后的焦点与中文输入法组合态、真实 PTY 单击鼠标上报均通过，见 [[tasks/mobile-enhancement/05-terminal-tap-keyboard.md#真机验收清单|05 真机验收清单]]。
- **01～04** 已完成开发、前端单测、双类型检查、构建和后端会话测试。Playwright 全量未执行，移动与语音用例缺执行证据。详见 [[tasks/mobile-enhancement/RESULTS.md|01～04 门禁与证据边界]]。
- [[tasks/mobile-enhancement/MANUAL-CHECKLIST.md|通用手工回归清单]]覆盖手机终端、语音、标签浮层、文件视图、Obsidian 和桌面回归抽查。
- 工作区导航模型及其 push / replace、桌面归一化、`obsidian` 保留段和终端常驻规则见 [[architecture/decisions/0027-手机工作区导航模型与终端常驻.md\|ADR 0027]]。

## 本轮范围摘要

- **语音**：解除拖动与丢弃录音的绑定；保留整段静音门控，不做片段级静音裁剪，不新增取消入口。
- **终端功能键条**固定 5 列 × 2 行，仅四个方向键支持长按连发，退格和回车均单发。05 将软键盘开关移入键条首行，保留 xterm 单击事件，以 `inputmode` 控制软键盘。
- **工作区**：手机四区 tabs 与会话浮层；文件 / Obsidian 视图入哈希路由，默认终端地址兼容；终端和语音组件跨视图保持生命周期。后续用户实测反馈修补收口于文件窗格布局、下载入口、返回上一级、手机 Obsidian 标识与换根取消路径。

## 相关记录

- [[tasks/mobile-enhancement/RESULTS.md|01～04 交付留档]]
- [[tasks/mobile-enhancement/MANUAL-CHECKLIST.md|本轮手工检查清单]]
- [[tasks/mobile-support/README.md|初轮手机端支持任务集]]
- [[prds/mobile-support.md|手机端支持 PRD]]
- [[current-state.md|当前状态]]
