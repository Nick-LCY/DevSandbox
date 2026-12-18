# 架构

本目录存放系统设计与架构决策（稳定层，很少变更）。

## 内容
- [[architecture/overview.md]] — 系统总览（代码布局、分层结构、运行链路、控制台能力、托管部署与边界约束）
- [[architecture/decisions/README.md]] — 架构决策记录（ADR）清单与模板

## 清单

| 编号 | 决策 | 状态 |
|---|---|---|
| 0001 | [[architecture/decisions/0001-项目定位与三期路线.md\|项目定位与三期路线]] | 已接受 |
| 0002 | [[architecture/decisions/0002-依赖容器化策略.md\|依赖容器化策略]] | 已接受 |
| 0003 | [[architecture/decisions/0003-每沙箱专属用户与免root守护进程.md\|每沙箱专属用户与免 root 守护进程]] | 已接受 |
| 0004 | [[architecture/decisions/0004-镜像契约与默认沙箱镜像.md\|镜像契约与默认沙箱镜像]] | 已接受 |
| 0005 | [[architecture/decisions/0005-挂载契约与数据归属.md\|挂载契约与数据归属]] | 已接受 |
| 0006 | [[architecture/decisions/0006-端到端测试基建策略.md\|端到端测试基建策略]] | 已接受 |
| 0007 | [[architecture/decisions/0007-范围边界与云边形态.md\|范围边界与云边形态]] | 已接受 |
| 0008 | [[architecture/decisions/0008-统一镜像代理与离线包废弃.md\|统一镜像代理与离线包废弃]] | 已接受 |
| 0009 | [[architecture/decisions/0009-二期控制台服务化与范围裁剪.md\|二期控制台服务化与范围裁剪]] | 已接受 |
| 0010 | [[architecture/decisions/0010-启动模板收敛为控制台私有功能.md\|启动模板收敛为控制台私有功能]] | 已接受 |
| 0011 | [[architecture/decisions/0011-基础镜像增加通用工具层并转联网构建.md\|基础镜像增加通用工具层并转联网构建]] | 已接受 |
| 0012 | [[architecture/decisions/0012-文件注入采用复制加改属主而非改造挂载预检.md\|文件注入采用复制加改属主而非改造挂载预检]] | 已接受 |
| 0013 | [[architecture/decisions/0013-三期定位改定与认证重启.md\|三期定位改定与认证重启]] | 已接受 |
| 0014 | [[architecture/decisions/0014-端口转发机制选型.md\|端口转发机制选型]] | 已接受 |
| 0015 | [[architecture/decisions/0015-桌面壳与连接配置抽象.md\|桌面壳与连接配置抽象]] | 已接受 |
| 0016 | [[architecture/decisions/0016-控制台默认运行用户改为非root.md\|控制台默认运行用户改为非 root]] | 已接受 |
| 0017 | [[architecture/decisions/0017-移除终端空闲回收.md\|移除终端空闲回收]] | 已接受 |
| 0018 | [[architecture/decisions/0018-运行期文件传输机制选型.md\|运行期文件传输机制选型]] | 已接受 |
| 0019 | [[architecture/decisions/0019-控制台前端托管到CloudflareWorkers.md\|控制台前端托管到 Cloudflare Workers]] | 已接受 |
| 0020 | [[architecture/decisions/0020-控制台终端采用后端模拟器与快照接入.md\|控制台终端采用后端模拟器与快照接入]] | 已接受 |
| 0021 | [[architecture/decisions/0021-文件注入副本刷新采用显式触发与原位写.md\|文件注入副本刷新采用显式触发与原位写]] | 已接受 |
| 0022 | [[architecture/decisions/0022-控制台语音输入采用构建期绝对端点与BYOK代发.md\|控制台语音输入采用构建期绝对端点与 BYOK 代发]] | 已接受 |
| 0023 | [[architecture/decisions/0023-控制台语音插入采用捕获粘贴句柄与转写期钉住.md\|控制台语音插入采用捕获粘贴句柄与转写期钉住]] | 已接受 |
| 0024 | [[architecture/decisions/0024-手机端视觉口径-绿色顶栏与列表卡片.md\|手机端视觉口径：绿色顶栏 + 列表卡片 + 外环选中]] | 已接受 |
| 0025 | [[architecture/decisions/0025-桌面打包版禁止Tauri修改style-src.md\|桌面打包版禁止 Tauri 修改 `style-src`]] | 已接受 |
| 0026 | [[architecture/decisions/0026-基础镜像公开发布与命名-tag契约.md\|基础镜像公开发布与命名、tag 契约]] | 已接受 |
| 0027 | [[architecture/decisions/0027-手机工作区导航模型与终端常驻.md\|手机工作区导航模型与终端常驻]] | 已接受 |
| 0028 | [[architecture/decisions/0028-图片与PDF预览复用鉴权读取与按需渲染.md\|图片与 PDF 预览复用鉴权读取与按需渲染]] | 已接受 |
| 0029 | [[architecture/decisions/0029-PDF连续滚动的有界渲染与内存预算.md\|PDF 连续滚动的有界渲染与内存预算]] | 已接受 |
| 0030 | [[architecture/decisions/0030-沙箱启动复用已有主容器.md\|沙箱启动复用已有主容器]] | 已接受 |
| 0031 | [[architecture/decisions/0031-同宿主多实例资源隔离.md\|同宿主多实例资源隔离]] | 已接受 |
| 0032 | [[architecture/decisions/0032-控制台运行权限收紧.md\|控制台运行权限收紧]] | 已接受 |
| 0033 | [[architecture/decisions/0033-Linux安装器采用脚本内置版本与只预检不代装口径.md\|Linux 安装器采用脚本内置版本与「只预检不代装」口径]] | 已接受 |

架构决策清单见 [[architecture/decisions/README.md]]。

## ADR 格式
见 [[architecture/decisions/README.md]]。
