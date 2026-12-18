# Linux 公开试用安装器任务集

本任务集覆盖 [[prds/linux-installer.md|Linux 公开试用安装器 PRD]]（目标版本 v0.7.0）的落地与验收，权限与实例隔离口径沿用 [[architecture/decisions/0031-同宿主多实例资源隔离.md|ADR 0031]] 与 [[architecture/decisions/0032-控制台运行权限收紧.md|ADR 0032]]，安装器自身的版本选择与依赖口径见 [[architecture/decisions/0033-Linux安装器采用脚本内置版本与只预检不代装口径.md|ADR 0033]]。

## 清单

| 文件 | 内容 | 状态 |
|---|---|---|
| [[tasks/linux-installer/01-install-script-and-preflight.md]] | 安装脚本骨架与依赖预检：无交互入口、参数口径、预检汇总与官方链接、下载与 `SHA256SUMS` 校验 | done |
| [[tasks/linux-installer/02-first-install.md]] | 首次安装：实例目录、服务单元与受限授权、配置与令牌、端口分配与持久化、服务启动与连接信息输出 | done |
| [[tasks/linux-installer/03-versioned-install.md]] | 指定版本安装：版本固定下载来源、校验失败中止、安装后版本一致 | done（真实 tag 资产路径待真实 tag 推送后复验） |
| [[tasks/linux-installer/04-upgrade-and-rollback.md]] | 升级与回退：数据保留、中断提示、启动失败自动回退 | done |
| [[tasks/linux-installer/05-uninstall-and-reinstall.md]] | 卸载与重装恢复：只停本实例、保留恢复数据、重装恢复 | done |
| [[tasks/linux-installer/06-unified-release.md]] | 统一版本发布：Linux 后端包、`install.sh`、`SHA256SUMS` 进同 tag Release，版本一致性校验扩容 | doing（发布链与统一版本命令已交付，出包与版本门禁已实测；**真实 tag 发布与 Windows 打包验证未做**） |
| [[tasks/linux-installer/07-version-display-and-compat.md]] | 版本展示与兼容：客户端与服务端版本与构建信息、按接口版本判断兼容 | done |
| [[tasks/linux-installer/08-acceptance-and-docs.md]] | 验收与文档收口：隔离环境全链路验证、清理核对、PRD 核销、对外文档与留档 | doing（隔离 VM 验收、边界复验、清理核对、PRD 核销、对外文档与留档已完成；**真实 tag、Windows 打包、RFC1918 局域网 HTTP 未做**） |
| [[tasks/linux-installer/RESULTS.md]] | 本任务集留档：验证环境、实测矩阵、边界复验、门禁数字、旧 root 套件隔离复跑（技术债）、清理核对、线上网页实测、宿主事故、未覆盖范围 | — |

## 依赖顺序

`01 → 02 → 03 → 04 → 05` 为串行主线；`06` 与 `07` 可在 `02` 之后并行；`08` 收口依赖前七项。

`01` 是硬前置：预检与下载校验口径不成立时，后续安装类任务没有可信起点。

## 说明

- **实现已完成，未发版**：01、02、03、04、05、07 为 `done`；06 与 08 仍为 `doing`。源码版本 `0.7.0`，**最新正式版为 `v0.6.0`**；真实 GitHub tag、Release、Windows 打包验证与 RFC1918 局域网 HTTP 后端连接均未做。全轮留档见 [[tasks/linux-installer/RESULTS.md|RESULTS]]。
- **验证数字与清理证据**：集中记录于 [[tasks/linux-installer/RESULTS.md|RESULTS]]，索引页不重复罗列。
- **口径修订（2026-12-18）**：PRD 已按实际实现收敛——默认版本取**安装脚本内置固定版本**、**不代装**系统级 uv 等宿主依赖、**无**「安装后不启动」开关、**无**自定义实例 UID、令牌**只落盘不打印明文**、`SHA256SUMS` 覆盖脚本与包两个摘要。决策依据见 [[architecture/decisions/0033-Linux安装器采用脚本内置版本与只预检不代装口径.md|ADR 0033]]。
- **验收环境**：Ubuntu 24.04.5 隔离 VM（真 systemd、Docker CE、Rootless 工具、`/usr/local/bin/uv`）；正式下载暂以 VM 内 HTTPS 等价资产替代，**只替换脚本下载基址**。旧 root 套件另在**隔离 Ubuntu 24.04.5 KVM** 显式重跑（补 busybox、自建旧标签、`HOME_MODE` 0755、custom-net 调整）。宿主既有实例与服务未被验证触碰（主服务 PID 未变），但**本轮宿主曾发生 root 测试误跑事故**，**不宣称全程主机未动**。
- **清理**：临时 VM 已关机删除，临时 SSH 密钥与镜像已删，测试账号及子映射已清理。
- **线上网页实测**：`GET` 200；Chromium 156 对 `172.17.0.1` 临时模拟应答器在授权后可读 CORS、401 / 200 与 WS 101 消息；未连生产后端、未用真实令牌、未做网络拦截。公网 HTTP 被混合内容阻止；私网服务建议 HTTPS 或 SSH。
- **权限边界**：安装、升级、卸载由部署者显式使用 sudo 执行；服务以独立低权限账号运行，不加入宿主 Docker 组、不访问宿主 Docker 套接字、无宽泛免密 sudo；特权操作只经受限辅助程序完成。安装器不设计新的权限模型。
- **实例隔离**：安装器只创建本实例资源；归属不明的既有账号或容器拒绝接管，不静默认领。
- **统一版本发布**沿用既有发布链，不另起一条：同一 tag 产出 Windows 安装包、前端 Worker 产物、Linux 后端包、`install.sh`、`SHA256SUMS`；基础镜像仍独立发布。详见 [[conventions/release-process.md|发布流程与版本记录]]。
- 多实例核心部分已在真实宿主通过，证据见 [[tasks/instance-isolation/RESULTS.md|真实双实例验收留档]]；本轮在隔离 VM 补齐了安装、升级、回退、卸载与重装路径。
