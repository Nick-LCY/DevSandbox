# `scripts/linux/` —— Linux 安装器

面向外部使用者的安装与运维口径见 [`docs/conventions/linux-install-guide.md`](../../docs/conventions/linux-install-guide.md)；本文件是**开发者视角**的模块说明。

## 文件

| 文件 | 职责 |
|---|---|
| `install.sh` | 对外入口：参数解析、依赖预检、下载与 `SHA256SUMS` 校验、安全解包，调用包内 `install.py`。以 `sudo bash install.sh [install\|upgrade\|rollback\|uninstall] [--version vX.Y.Z] [--host IP] [--port PORT] [--data-root PATH] [--web-ui on\|off]` 调用 |
| `install.py` | 安装器命令行入口（`/usr/bin/python3 -I` 调用）：参数落地到 `Options`，调用 `lifecycle.Installer`，打印安装摘要 |
| `lifecycle.py` | 生命周期编排：实例注册、版本目录、systemd 单元、sudoers 片段、令牌、配置与状态文件、升级 / 回退 / 卸载 |
| `sysops.py` | 宿主操作封装（用户、systemd、容器、文件）：受限 helper 调用、路径与属主校验 |
| `health.py` | 带令牌的 `GET /api/health` 探测：授权、版本与构建号一致性 |

`tests/` 是本模块的单元测试（`-m 'not root'`）。

## 关键口径

- **实例身份只取 `SUDO_UID`**（执行 sudo 的那个普通用户）；直接以 root 跑会被拒绝。实例目录按 UID 分片：`/opt/sandbox-platform/<uid>`。
- **下载固定到具体 tag**：`https://github.com/Nick-LCY/DevSandbox/releases/download/<tag>/{install.sh,devsandbox-linux-x86_64.tar.gz,SHA256SUMS}`；`RELEASE_TAG` 是安装脚本里唯一的版本行，必须与发布 tag 一致（发布门禁见 `scripts/verify-release-version.mjs`）。v0.7.0 已于 2026-12-21 发布（tag `5bb8e77`，Actions run `50783270375`）；v0.7.1 已于 2026-12-22 发布（tag 指向 commit `14b969d68ab3`，Actions run `51018551652`），GitHub Release `v0.7.1` 为 Latest。两版的公开 Release 资产均可匿名下载。发布与验收细节见 `docs/conventions/release-process.md` 和 `docs/tasks/linux-installer/RESULTS.md`。
- **校验后再落地**：按同 tag 的 `SHA256SUMS` 校验后端包，不通过即中止且不写入任何实例文件；解包只接受普通文件与目录。`SHA256SUMS` 同时覆盖 `install.sh` 与发布包，但安装器**只强制校验发布包那一行**。
- **外部依赖只预检**：Docker、Rootless Docker、uv、systemd 等缺失项附官方链接，不代装；平台自身依赖由 `uv sync` 处理。
- **参数口径**：`--port` 取值 1–65535（与核心包 `MIN_PORT`/`MAX_PORT` 一致）；服务以非 root 账号运行，低于 1024 的端口实际绑不上。`--host` 收字面 IP。`--data-root` 必须是非根绝对路径，其**父路径链要 root 所有且组/其他用户不可写**（核心包 `register_instance` 的 `_ensure_root_parent_chain` 会校验）。
- **端口分配**：首次注册由核心包选定端口；端口被占用时回退到 1024–65535 扫描可用端口并持久化，重启后沿用。改端口走 `core.update_console_port`，注册表与 `config.json` 一起更新。
- **同端口网页与纯 API**：从 `v0.7.0` 起，安装默认 `--web-ui on`，同一端口提供网页与 `/api`；`--web-ui off` 仅提供 API。开关写入 `etc/config.json`，重跑 install、upgrade 或 rollback 不带开关时沿用已有值；显式切换会重启服务，升级失败回退会恢复旧值。默认安装的同源页面可先只填本实例令牌，之后可在连接设置改连其它后端。
- **配置持久化**：重跑 `install` 应用 `--host` / `--port` / `--web-ui` 时写回 `etc/config.json` 并同步更新实例注册表；**不要让使用者手改 `config.json`**，否则两者不一致。`--data-root` 只在首次安装时有效，之后固定，重跑传不同值直接被拒。
- **语音与安全上下文**：自托管页面从同源 `/api/voice/stt`、`/api/voice/verify` 发请求，由当前实例后端代发至 Cloudflare 官方 API。页面切换到其他后端时语音停用，不发送语音密钥或令牌。语音需 HTTPS 或回环安全上下文；远程访问建议 HTTPS 反代或 SSH 端口转发。官方网页与 Windows 桌面继续使用 Worker。
- **权限模型**：服务以独立低权限账号运行，不进宿主 Docker 组、不访问宿主 Docker 套接字；宿主 Docker 访问只经固定路径、不接受参数的受限 helper（`bin/sandbox-helper`），helper 本身是 root，因此**镜像枚举与宿主导出注入不需要服务账号有 Docker 组权限**。
- **执行权限（`umask 077` 口径）**：安装脚本以 `umask 077` 运行，uv 托管的解释器与 venv 入口脚本落地即 `0700`；只放开读权限会停在 `0744`（服务账号读得到、exec 不了）。安装器只对**受信运行时**（共享的 `install_root/python` 与指定版本的 `apps/.venv`）给「属主本来带执行位的普通文件」补执行位；数据与凭据仍不可执行，组/其他写位一律不给，setuid/setgid/sticky 一律收敛，符号链接只校验可信度，遍历或校验出错一律上抛（不静默跳过）。**该修复自 `v0.7.1` 起在正式版中生效**（`v0.7.0` 全新安装仍会重现 `0744`）。
- **同版本升级**：同版本 `upgrade` 不是「没事可做」——补执行权限、服务没在跑就拉起、**不重跑 uv sync**、健康同配置**不重启**，健康检查失败**不报成功**。升级失败自动回退会**重启**回旧版本（旧版本目录已被回滚删除，只 `start` 不换版本）并核对旧服务健康，核对不过就报回退失败、**不报「已自动回退」**。
- **旧脚本边界**：`rollback --version v0.7.0` 跑的是 `v0.7.0` 自带的安装逻辑，旧脚本不补执行位；新版修好的共享运行时不会因回退退回 `0744`，所以旧版本仍能起来，但旧脚本自身没有补权限的入口。
- **卸载保留数据**：停止本实例的沙箱与服务、删除 systemd 单元与 sudoers 片段，保留数据根、版本目录（程序版本）与沙箱账号的 rootless 守护进程数据，重装后可恢复配置、令牌与沙箱数据。

## 退出码

`install.sh`：`2` 用法错误、`3` 依赖预检未过、`4` 下载或校验失败、`5` 路径信任校验失败、`6` 环境问题。
`install.py`：`0` 成功、`1` 安装失败（可定位错误）、`2` 未预期错误。
