# 同宿主多实例隔离与控制台权限任务集

本任务集覆盖 [[architecture/decisions/0031-同宿主多实例资源隔离.md|ADR 0031]] 与 [[architecture/decisions/0032-控制台运行权限收紧.md|ADR 0032]] 的实现与验收。

## 清单

| 文件 | 内容 | 状态 |
|---|---|---|
| [[tasks/instance-isolation/RESULTS.md]] | 真实双实例宿主验收留档：验收环境、通过项、真实缺陷与修复、测试规模、收尾核对、未覆盖范围与已知限制 | 验收结论已记录 |

## 说明

- 真实双实例核心验收已在真实 Linux 宿主（Ubuntu 26.04）上通过：两个部署者账号各自独立运行低权限服务账号、systemd 服务与受限 sudo helper，并各自使用真实 Rootless Docker，代理、缓存与 CA 分离。门禁为 719 项 core 与 490 项 backend 非 root 测试通过，29 项旧 root 测试未跑。
- 宿主验收暴露 3 项产品缺陷，由修复提交 `9acea4c`、`bef0ed6` 覆盖，修复后复验通过。
- 实现侧进度与验收状态见 [[current-state.md|当前状态]] 与两份 ADR 的「实施进度」小节。
- 本任务集不涉及安装器、升级与回退、桌面 UI，相关发布口径见 [[current-state.md|当前状态]] 的公开试用待办。
