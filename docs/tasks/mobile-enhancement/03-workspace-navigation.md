---
prd: prds/mobile-support.md
status: done
---
# 任务：手机端工作区视图与 Obsidian 导航

## 目标

把手机标签行从单一标签切换为四区工作区导航，加入会话浮层、文件视图和受控 Obsidian 预览 / 文件树视图，并以哈希地址表达非默认视图，同时保持桌面行为不变。

## 完成标准

- [x] 手机标签行分为左侧标签名与会话生命周期指示灯、中间主视图、右侧次视图、最右标签切换按钮；手机连接状态文字移除。
- [x] 标签切换浮层复用 `ModalShell`，列出当前沙箱所有终端会话与 Obsidian；终端可关闭、Obsidian 不可关闭；忙碌或沙箱未运行时禁用新建会话。
- [x] 默认终端地址保持 `#/sandboxes/<名>[/<会话>]`；文件 / Obsidian / Obsidian 树视图使用 `/files`、`/obsidian`、`/obsidian/tree` 保留段，非默认视图入历史，退回默认视图替换；桌面解析后归一化且桌面 tabs 仍由组件状态驱动。
- [x] 文件视图复用动态导入的 `FileBrowserPanel`；文件下载入口常显，目录不显示下载，下载点击不冒泡；终端保持挂载与连接，返回时 refit 并按距底部行数恢复滚动。
- [x] 文件视图与文件树隐藏键条和语音浮层但不卸载语音组件；Obsidian 树与预览共享 `ObsidianWorkspace` 状态，树中点文件进入预览，vault 根未设置时显示引导态并禁用次视图。
- [x] 后端会话 ID 格式为 16 位小写十六进制的前后端守护断言已补齐；后端生产代码未改。

## 证据与边界

新增移动 e2e 断言已按新行为同步源码，但本轮没有真实控制面、宿主 Docker 和真实沙箱，未执行 Playwright 全量或相关移动 / 语音 spec；因此这些断言没有自动化执行证据。文件下载落盘、Obsidian 导航和桌面回归需按 [[tasks/mobile-enhancement/MANUAL-CHECKLIST.md|手工检查清单]] 实测。
