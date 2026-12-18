---
prd: prds/linux-installer.md
status: done
---
# 任务：安装脚本骨架与依赖预检

> 本任务属 [[tasks/linux-installer/README.md|Linux 公开试用安装器任务集]]。

## 目标

建立 `install.sh` 的对外入口与依赖预检口径：一条命令进入、固定参数覆盖、一次性预检并汇总输出、下载与 `SHA256SUMS` 校验。本任务不负责安装实例资源，也不负责发布链改造。

## 完成标准

- [x] `install.sh` 入口无交互：不提问、不等待输入，缺参数时用默认值继续；全部可调项有默认值并写入 `--help`。
- [x] 参数覆盖至少覆盖版本、监听地址、监听端口、数据根；参数名与默认值定稿并与对外文档一致。**没有「安装后不启动」开关，没有自定义实例标识参数**（见 [[architecture/decisions/0033-Linux安装器采用脚本内置版本与只预检不代装口径.md|ADR 0033]]）。
- [x] 预检一次性执行并汇总输出，逐项给出通过或缺失结论，缺失项各附官方文档链接。
- [x] 预检覆盖发行版与版本（Ubuntu 24.04 及以上）、CPU 架构、固定可信系统 PATH 下的系统命令、`/usr/bin/python3` 3.12+、systemd、Docker 引擎、Docker CE Rootless 工具、系统级 uv、sudo。
- [x] 预检不代装、不改动宿主级依赖（含系统级 uv）；平台自身依赖走 uv `sync`，不计入外部依赖清单。
- [x] 默认目标版本取**安装脚本内置版本**（`RELEASE_TAG`），不解析 latest；指定版本时下载来源固定到该版本 tag 的资产地址。
- [x] 下载产物按 `SHA256SUMS` 校验；校验不通过时中止，不写入任何实例文件、不改动既有服务。
- [x] 下载失败、404 与校验失败都给出可定位结论（目标 URL、期望值、实际值），且零副作用。
- [x] 预检与校验相关逻辑有可复跑的自动化覆盖。

## 依赖

- 无。本任务是后续安装类任务的硬前置。
- 口径依据 [[prds/linux-installer.md|Linux 公开试用安装器 PRD]]、[[architecture/decisions/0031-同宿主多实例资源隔离.md|ADR 0031]]、[[architecture/decisions/0032-控制台运行权限收紧.md|ADR 0032]]、[[architecture/decisions/0033-Linux安装器采用脚本内置版本与只预检不代装口径.md|ADR 0033]]。

## 进展

**done（2026-12-18）**

- 交付 `scripts/linux/install.sh`（对外入口）与 `scripts/linux/install.py`（安装器入口），模块说明见 `scripts/linux/README.md`，对外口径见 [[conventions/linux-install-guide.md|Linux 安装与运维指南]]。
- 预检九项：系统命令、发行版与版本、CPU 架构、Python 运行时、systemd、Docker 引擎、Docker CE Rootless 工具、系统级 uv、sudo；缺失项各附官方链接，**不代装**。
- 固定可信系统 PATH 与 `/usr/bin/python3`，不使用用户可写目录里的二进制；`SUDO_UID` 缺失或为 0 时明确拒绝。
- 下载 → 校验 → 安全解包（只接受普通文件与目录、拒绝绝对路径与 `..`）→ 校验包内 `VERSION` 与目标版本一致。
- **实测**：Ubuntu 24.04.5 隔离 VM（真 systemd、Docker CE、Rootless 工具、`/usr/local/bin/uv`）预检全过；正式下载以 VM 内 HTTPS 等价资产替代并**只替换下载基址**；资产 404 与校验失败均给出可定位结论且**零副作用**。详见 [[tasks/linux-installer/RESULTS.md|本任务集留档]]。
- 安装与打包测试 **112 项通过**（安装 **95** + 打包 **17**）。
