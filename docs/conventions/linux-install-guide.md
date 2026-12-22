# Linux 安装与运维指南（Ubuntu x86_64）

> 面向外部使用者。配套实现见仓库 `scripts/linux/`（安装脚本与安装器），发布口径见 [[conventions/release-process.md|发布流程约定]]。
>
> **v0.7.0 已于 2026-12-21 发布**，Linux 安装资产可从 [GitHub Release](https://github.com/Nick-LCY/DevSandbox/releases/tag/v0.7.0) 下载。安装器默认同端口提供网页与 API。
>
> **v0.7.1 为候选版本，尚未发布。** 下方安装与升级示例仍以已发布的 `v0.7.0` 为准；`v0.7.1` 发布后，把脚本下载 URL 与 `--version` 的 tag 换成 `v0.7.1` 即可。

## 1. 安装前提

安装器先做一次依赖预检：缺什么就报什么并给出官方链接，**不代装、不改动宿主级依赖**。下表是**宿主**要准备的东西；平台自身的 Python 依赖由安装器用 uv 装进实例虚拟环境，不用你另备。

| 项 | 要求 | 官方文档 |
|---|---|---|
| 发行版 | Ubuntu 24.04 及以上 | <https://documentation.ubuntu.com/server/server/how-to/software/upgrade-your-release/> |
| CPU 架构 | x86_64（amd64） | — |
| 系统命令 | `id`、`readlink`、`stat`、`grep`、`sed`、`tr`、`head`、`uname`、`mktemp`、`rm` 等在固定可信系统 PATH 下，且属主 root、组与其他用户不可写 | <https://www.gnu.org/software/coreutils/> |
| systemd | 在跑（本实例的服务由 systemd 托管） | <https://www.freedesktop.org/software/systemd/> |
| Docker 引擎 | Docker CE 已安装且 `docker info` 可用 | <https://docs.docker.com/engine/install/ubuntu/> |
| Rootless Docker 工具 | `dockerd-rootless.sh`、`dockerd-rootless-setuptool.sh`、`rootlesskit`、`slirp4netns`、`newuidmap`、`newgidmap`（`uidmap` 包） | <https://docs.docker.com/engine/security/rootless/> |
| Python | `/usr/bin/python3` 为 3.12 及以上（安装脚本用它跑起来；**实例运行时是安装时另下的实例专属 CPython**，不由系统 Python 提供） | <https://www.python.org/downloads/> |
| uv | **系统级 uv**：root 所有、普通用户不可写，推荐 `/usr/local/bin/uv` | <https://docs.astral.sh/uv/getting-started/installation/> |
| sudo | 安装与运维需要提权 | <https://www.sudo.ws/> |

关于 uv：安装器只信任可信系统 PATH 里的 uv，`~/.local/bin/uv` 这类用户目录里的文件**不认**。uv 官方安装脚本默认装到用户目录，装系统级时用安装目录变量指定：

```bash
curl -LsSf https://astral.sh/uv/install.sh | \
  sudo env UV_INSTALL_DIR=/usr/local/bin sh
```

（具体参数以 uv 官方安装文档为准。）

Rootless Docker 工具装好即可，**不需要你自己跑 rootless 守护进程**：平台会为每个沙箱单独创建。

## 2. 下载安装脚本

安装脚本只支持从公开 GitHub Release **匿名下载**，不支持私有仓库凭据或 `Authorization` 头。v0.7.0 已于 2026-12-21 发布，下载脚本：

```bash
# 固定版本（推荐：版本确定）
curl -fL -o install.sh \
  https://github.com/Nick-LCY/DevSandbox/releases/download/v0.7.0/install.sh

```

（发布 `v0.7.1` 后把上面 URL 里的 `v0.7.0` 换成 `v0.7.1`；脚本内置版本随该 tag 走。）

可选校验：同一 tag 的 `SHA256SUMS` **同时覆盖 `install.sh` 与后端包**。只核验安装脚本时，把这两个文件放在同一目录即可（后端包那行因文件缺失会被跳过）：

```bash
curl -fL -O https://github.com/Nick-LCY/DevSandbox/releases/download/vX.Y.Z/SHA256SUMS
sha256sum --ignore-missing -c SHA256SUMS
```

安装脚本自身还会按同一 tag 的 `SHA256SUMS` **强制校验后端包**，校验不过就中止且不写入任何实例文件。摘要用于发现传输损坏；脚本的可信度仍来自 GitHub Release 的 HTTPS 分发，摘要本身不是独立的信任来源。

## 3. 安装

```bash
sudo bash install.sh install
```

全程无交互。默认行为：

| 项 | 默认值 |
|---|---|
| 监听地址 | `0.0.0.0`（所有网卡） |
| 监听端口 | `28642`；被占用时安装阶段改用可用端口并持久化，重启后继续沿用。本次冲突验收自动选到 `1024`，使用时以安装输出中的实际端口为准 |
| 数据根 | `/var/lib/sandbox-platform/$(id -u)` |
| 实例目录 | `/opt/sandbox-platform/$(id -u)` |
| 目标版本 | 安装脚本内置的版本（与该脚本所属发布一致） |
| 网页控制台 | `on`：同一端口提供网页与 API（从 v0.7.0 起默认） |

安装结束会打印：版本、控制台地址、数据根、服务账号、服务单元，以及查看访问令牌的命令。

指定参数（示例）：

```bash
sudo bash install.sh install --host 127.0.0.1 --port 28642 --data-root /srv/sandbox-data --web-ui on
```

| 参数 | 说明 |
|---|---|
| `--version vX.Y.Z` | 目标版本；不带则用脚本内置版本（v0.7.0）。安装脚本按该版本去下载对应 tag 的 Release 资产 |
| `--host IP` | 监听地址（字面 IP，IPv4/IPv6 均可） |
| `--port PORT` | 监听端口，取值范围 **1–65535**（与核心包的端口校验口径一致）。**但服务以非 root 账号运行，低于 1024 的端口绑不上，实际请用 ≥1024**。本次端口冲突验收自动选到 1024，遇到冲突请按安装输出确认实际端口 |
| `--data-root PATH` | 数据根（非根绝对路径，不含 `..`）。仅首次安装设置；父路径链须 root 所有且组/其他用户不可写 |
| `--web-ui on|off` | 从 v0.7.0 起可用；默认 `on`，同端口提供网页与 API；`off` 为纯 API 形态 |

显式切换 `--web-ui` 会更新持久配置并重启服务。install、upgrade、rollback 未给开关时沿用已保存值；操作失败回滚时恢复原值。`on` 需要当前版本包内带有同版前端产物。

安装脚本还接受 `upgrade` / `rollback` / `uninstall` 三个模式，见第 8 节。`sudo bash install.sh --help` 是完整用法。

**配置怎么持久化**：重跑安装命令会把新值写回 `etc/config.json` 并同步更新实例注册表。未传 `--web-ui` 时保留已保存值；显式切换会重启服务。不要手改该文件。

| 可调项 | 怎么改 |
|---|---|
| 监听地址 / 端口 / 网页开关 | 重跑 `sudo bash install.sh install --host 192.0.2.10 --port 28642 --web-ui on` |
| 数据根 | 首次安装后固定，不支持迁移 |

实例配置里的网页开关由安装器维护：未传开关时沿用已保存值。

## 4. 访问令牌

令牌是平台的**单一凭据**：拿到它就拥有这台实例的全部能力。安装器生成后**只落盘、不打印明文**，日志里也只出现路径。

安全查看：

```bash
sudo cat /var/lib/sandbox-platform/$(id -u)/console/console-token.json
```

文件权限 `0600`，属主是本实例的服务账号。JSON 里的 `token` 字段填到网页控制台的「设置 → 通用设置 → 访问令牌」，或客户端的令牌输入框。

令牌文件不要贴进聊天、工单或截图。安装器只交付**初始令牌**，令牌轮换不在它的职责内。

## 5. 连接网页控制台

v0.7.0 已于 2026-12-21 发布。Linux 默认同端口提供网页与 API（`--web-ui on|off`，默认 `on`）。打开实例地址后，首屏同源连接只需填本实例访问令牌；可在连接设置里改连其他后端。显式使用 `--web-ui off` 时服务只提供 API，需另行提供网页前端。

自托管语音请求由本实例后端通过同源 `/api/voice/stt` 与 `/api/voice/verify` 认证并转发至 Cloudflare 官方 API；连接改为其他后端时语音停用，不会把密钥或平台令牌发送给其他实例。官方网页和 Windows 桌面端的现有 Worker 语音路径保持不变。语音需要安全上下文（HTTPS 或回环地址）。远程访问建议使用 HTTPS 反向代理或 SSH 端口转发。


1. **自备 HTTPS 反向代理（推荐）**：在控制台主机上用 Caddy / nginx 终止 TLS，再转发到控制台端口，控制台里填 `https://console.example.com`。代理要支持 WebSocket 升级（终端走 `wss://`）。nginx 示例：

   ```nginx
   server {
       listen 443 ssl;
       server_name console.example.com;
       ssl_certificate     /etc/ssl/console.crt;
       ssl_certificate_key /etc/ssl/console.key;

       location / {
           proxy_pass http://127.0.0.1:28642;
           proxy_http_version 1.1;
           proxy_set_header Upgrade $http_upgrade;
           proxy_set_header Connection "upgrade";
           proxy_set_header Host $host;
       }
   }
   ```

   安装器**不会**自动配置 HTTPS、不签发证书、不改防火墙规则，这些都由你管理。

2. **本机 SSH 端口转发**：在**你自己的电脑**上执行（这是你本机的一条命令，**不是平台内置的隧道功能**）：

   ```bash
   CONSOLE_HOST=192.0.2.10    # 控制台主机的地址或域名
   CONSOLE_USER=deployer      # 控制台主机上的部署者用户名
   ssh -N -L 28642:127.0.0.1:28642 "$CONSOLE_USER@$CONSOLE_HOST"
   ```

   保持这条连接不断开，控制台里把后端地址填成 `http://127.0.0.1:28642`：转发在本机落在回环地址，按浏览器口径属于安全来源，不受混合内容限制。本机 `28642` 已被占用时换本地端口（如 `-L 15432:127.0.0.1:28642`），控制台里跟着填 `http://127.0.0.1:15432`。

3. **从控制台主机本机的浏览器访问**：使用回环地址。v0.7.0 默认访问同端口自托管网页；关闭网页开关时此方式没有网页入口。

4. **Windows 桌面客户端**：保持现有连接方式；官方桌面端语音继续走 Cloudflare Worker。

HTTP 上令牌与终端内容都是明文，**不要把控制台端口暴露到公网**。


## 6. 服务与日常运维

服务单元名按部署者 UID 生成：`sandbox-console@$(id -u).service`；服务账号 `sandbox-console-$(id -u)`。

```bash
sudo systemctl status  "sandbox-console@$(id -u).service"
sudo systemctl restart "sandbox-console@$(id -u).service"
sudo journalctl -u "sandbox-console@$(id -u).service" -f
```

核对运行版本（`/api/health` 需要令牌）：

```bash
TOKEN=$(sudo cat /var/lib/sandbox-platform/$(id -u)/console/console-token.json \
        | python3 -c 'import json,sys;print(json.load(sys.stdin)["token"])')
curl -s -H "Authorization: Bearer $TOKEN" http://127.0.0.1:28642/api/health
# {"status":"ok","version":"0.7.0","api_version":1,"build":"…","data_root_configured":true}
```

`version` 是软件版本，`api_version` 是接口版本（客户端按它判兼容），`build` 是构建短哈希。端口若被安装器改过，上面的 `28642` 换成 `config.json` 里的 `port`。

## 7. 排障

| 现象 | 结论与处理 |
|---|---|
| 预检报某项缺失 | 按输出的官方链接自行安装后重跑；安装器不代装 |
| 下载返回 404 | v0.7.0 已于 2026-12-21 发布；确认 URL 使用存在 Linux 资产的 tag，且仓库公开、匿名下载可用 |
| 校验失败 | 下载损坏，重新下载后再试；校验不过时不会写入任何实例文件 |
| 端口被占用 | 安装器会改用可用端口并打印实际端口；想固定端口就用 `--port` |
| 服务起不来，日志报端口绑定失败 | 端口低于 1024：服务以非 root 账号运行，绑不了特权端口，换 ≥1024 的端口重跑安装命令 |
| 服务起不来，日志报 `EACCES`（exec 解释器权限不足） | 安装以 `umask 077` 运行时，实例专属 Python 与虚拟环境落地为 `0700`，只放开读权限后停在 `0744`：服务账号读得到、跑不起来。`v0.7.1` 候选已修（只给本来就是程序的普通文件补执行位，数据与凭据仍不可执行）；发布后升级到 `v0.7.1` 即可。同版本 `upgrade` 也会补权限、拉起停掉的服务并做健康检查 |
| 数据根创建失败 | 数据根的父路径链必须 root 所有且组/其他用户不可写，换一个合规的父目录 |
| 页面能开但报 401 | 令牌不对或没填；重新 `sudo cat` 令牌文件核对 |
| 同端口页面无法打开 | 确认安装时 `--web-ui on`，且当前版本包含前端产物；纯 API 模式根路径返回 404 |
| 语音不可用 | 自托管页面需 HTTPS 或回环安全上下文，且当前连接须指向页面所在实例 |
| 沙箱创建失败 | 平台不降级直连外网：镜像拉取经宿主镜像代理，代理不可用时创建直接失败，看服务日志 |

安装脚本的退出码：`2` 用法错误、`3` 依赖预检未过、`4` 下载或校验失败、`5` 路径信任校验失败、`6` 环境问题。

## 8. 升级、回退、卸载与重装

```bash
# 升级到指定版本
sudo bash install.sh upgrade --version vX.Y.Z

# 回退到指定版本（必须是本机装过的版本）
sudo bash install.sh rollback --version vX.Y.Z

# 卸载本实例
sudo bash install.sh uninstall

# 重装（卸载后恢复配置、令牌与沙箱数据）
sudo bash install.sh install --version vX.Y.Z
```

- **升级**会中断终端会话与端口转发，终端里正在跑的任务可能中断；新版本启动失败且数据兼容时，会自动回退到上一个可用版本并给出结论。
- **回退**只能指向本机已安装过的版本（版本目录 `/opt/sandbox-platform/$(id -u)/versions/<版本>/`）。旧版本目录不会被删掉，所以可以来回切。
- **回退会执行目标版本自带的安装逻辑**：回退到旧版本后，修复与行为都回到该版本的状态（`v0.7.1` 候选的权限修复不在 `v0.7.0` 里）。`v0.7.0` 的安装脚本不会补执行位，也没有任何补权限的入口；回退到 `v0.7.0` 时跑的是 `v0.7.0` 自带的安装逻辑。`v0.7.1` 修好的**共享运行时**（各版本共用的实例专属 CPython）不会因为回退而退回 `0744`，所以旧版本仍能起来；但旧版本虚拟环境里的其它入口脚本、以及用 `v0.7.0` 全新安装出来的实例，仍是旧口径（`v0.7.0` 全新安装会重现该问题）。
- **升级到 `v0.7.1`**（发布后）：`sudo bash install.sh upgrade --version v0.7.1`。它修掉了 `umask 077` 下实例专属 Python 与虚拟环境停在 `0744`、服务账号 exec 报 `EACCES` 的问题；**回退回 `v0.7.0` 会执行旧版安装逻辑**（见上一条）。
- **升级与回退都保留**配置、令牌、沙箱数据与网页开关。显式传 `--web-ui` 会切换开关并重启服务。
- **卸载**会：停掉本实例的沙箱与本实例服务、删除 systemd 单元与 sudoers 片段；**保留**数据根、版本目录（程序版本还在）和沙箱账号的 rootless 守护进程数据（容器与镜像不删），因此重装后能恢复，不需重新配置。卸载不联网、不做依赖预检。
- 卸载只影响本实例：同主机其它部署者的实例不受影响。

## 9. 权限边界

- 安装、升级、回退、卸载都需要 `sudo`，且**实例身份取执行 sudo 的那个普通用户**（按 UID 分实例），直接以 root 跑会被拒绝。
- 服务以**独立的低权限账号**运行：不加入宿主 Docker 组、不访问宿主 Docker 套接字。镜像枚举与宿主导出注入**经受限 helper 完成**，服务账号因此不需要 Docker 组权限。
- 特权操作只经一个**固定路径、不接受参数的受限 helper**；sudoers 只授权这一条，不下发宽泛免密 sudo。
- 安装器**不自动配置 HTTPS**、不签发证书、不改防火墙、不做网络穿透。
- 安装器**不迁移旧的手工部署**：它不识别既有目录，遇到归属不明的账号或容器会拒绝接管而不是默认认领。
- 同主机可以有多个部署者各自的实例，目录、服务、端口、缓存与 CA 相互隔离。

## 10. 已知限制

- 只对 **Ubuntu x86_64** 做验收承诺；其它发行版与架构尽力而为。
- 没有自动更新：版本由你显式指定。
- 令牌只交付初始令牌，轮换不归安装器。
- 终端会话不跨服务重启持久化。
- 没有内置 SSH 隧道，也没有网络穿透。
- 已在 **Ubuntu 24.04.5 隔离 VM** 使用 v0.7.0 真实 Release 资产完成安装、升级、回退、卸载与重装恢复验收；**物理宿主重启未验**。Windows 包仅 CI 构建成功，未在 Windows 真机安装。详见 [[tasks/linux-installer/RESULTS.md|验收留档]]。
- `v0.7.1` 候选已在 **Ubuntu 26.04.1 隔离 VM**（系统 Python 3.14.4、系统级 uv 0.14.0）验收全新安装、从 `0.7.0` 升级、回退后再升级与同版本修复重现，**但尚未发布**；回退到 `0.7.0` 会执行旧版安装逻辑。
- 宿主镜像代理只监听回环地址，没有本地客户端认证。
- 未自动配置 HTTPS/反代；自托管语音依赖安全上下文，HTTP 仅回环可用。

## 11. 实例文件位置

| 路径 | 内容 |
|---|---|
| `/opt/sandbox-platform/<部署者 UID>/etc/config.json` | 实例配置（监听地址、端口、数据根、网页开关、版本） |
| `/opt/sandbox-platform/<部署者 UID>/versions/<版本>/frontend/dist/` | 同版本网页前端产物（开关为 `on` 时由后端同端口托管） |
| `/opt/sandbox-platform/<部署者 UID>/etc/state.json` | 当前版本、已安装版本列表 |
| `/opt/sandbox-platform/<部署者 UID>/versions/<版本>/` | 各版本的程序与虚拟环境 |
| `/opt/sandbox-platform/<部署者 UID>/bin/sandbox-helper` | 受限特权 helper（唯一提权入口） |
| `/opt/sandbox-platform/<部署者 UID>/scripts/linux/install.py` | 已安装的安装器副本（卸载时离线可用） |
| `/var/lib/sandbox-platform/<部署者 UID>/` | 数据根：配置、令牌、沙箱数据、镜像代理缓存与 CA |
| `/etc/systemd/system/sandbox-console@<部署者 UID>.service` | 本实例的服务单元 |
| `/etc/sudoers.d/sandbox-console-<部署者 UID>` | 本实例的 helper 授权片段 |
