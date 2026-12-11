# 手机端功能增强轮任务集

本任务集是 [[tasks/mobile-support/README.md|手机端支持任务集]] 的后续演进，不改写初轮已完成的 01～08 任务和历史验收证据。需求来源仍为 [[prds/mobile-support.md|手机端支持 PRD]]；初始范围收口语音交互简化、终端输入增强、文件视图与 Obsidian 导航，后续用户实测反馈修补另列 04。

> 收口日期：2026-12-11
>
> 开发状态：01～04 全部 `done`；本轮用户实测反馈修补与本地门禁已收口，真实设备回归仍按清单记录。相关提交已推送：`7b9ef6b` feat(console): 手机端功能增强（语音立即录音、十键键条、工作区视图与笔记）；`071ef51` docs: 收口手机端功能增强轮；`cca24a4` fix(console): 按真机反馈调整手机端文件、笔记与顶栏；`4d304ee` docs: 收口手机端真机反馈修补并修正下载入口口径。

## 任务清单

| 编号 | 标题 | 状态 | 依赖 | 说明 |
|---|---|---|---|---|
| [[tasks/mobile-enhancement/01-voice-interaction.md\|01]] | 语音输入交互简化 | done | 无 | 立即录音、拖动不中断、`pointercancel` 收口、整段静音门控 |
| [[tasks/mobile-enhancement/02-mobile-terminal.md\|02]] | 手机端终端输入增强 | done | 无 | 十键两行、小键盘开关、软键盘与焦点、修饰键回归修复 |
| [[tasks/mobile-enhancement/03-workspace-navigation.md\|03]] | 手机端工作区视图与 Obsidian 导航 | done | 01、02 | 四区 tabs、浮层、哈希视图、文件视图、Obsidian 预览 / 文件树 |
| [[tasks/mobile-enhancement/04-user-feedback-fixes.md\|04]] | 用户实测反馈修补 | done | 03 | 功能键居中、文件窗格布局与下载入口、返回上一级、Obsidian logo / 换根取消路径 |

## 交付与验收

- 开发实现、前端单测、双类型检查、构建和后端会话测试已收口；用户实测反馈修补的最新门禁数字与未执行项见 [[tasks/mobile-enhancement/RESULTS.md\|RESULTS.md]]。
- 本轮没有执行 Playwright 全量；`22-mobile-support.spec.ts` 只做了源码同步与类型检查，相关源码没有自动化执行证据，不能写成 e2e 通过。
- 用户下一步执行 [[tasks/mobile-enhancement/MANUAL-CHECKLIST.md\|手机端功能增强轮手工检查清单]]，覆盖手机终端、语音、标签浮层、文件视图、Obsidian 和桌面回归抽查。
- 工作区导航模型及其 push / replace、桌面归一化、`obsidian` 保留段和终端常驻规则见 [[architecture/decisions/0027-手机工作区导航模型与终端常驻.md\|ADR 0027]]。

## 本轮范围摘要

- **语音**：解除拖动与丢弃录音的绑定；保留整段静音门控，不做片段级静音裁剪，不新增取消入口。
- **终端**：功能键条由八键变为固定十键；退格长按连发、回车不连发，统一走既有编码路径；小键盘开关不覆盖终端最后一行。
- **工作区**：手机四区 tabs 与会话浮层；文件 / Obsidian 视图入哈希路由，默认终端地址兼容；终端和语音组件跨视图保持生命周期。后续用户实测反馈修补收口于文件窗格布局、下载入口、返回上一级、手机 Obsidian 标识与换根取消路径。

## 相关记录

- [[tasks/mobile-enhancement/RESULTS.md|本轮交付留档]]
- [[tasks/mobile-enhancement/MANUAL-CHECKLIST.md|本轮手工检查清单]]
- [[tasks/mobile-support/README.md|初轮手机端支持任务集]]
- [[prds/mobile-support.md|手机端支持 PRD]]
- [[current-state.md|当前状态]]
