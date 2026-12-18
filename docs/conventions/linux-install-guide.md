# Linux 安装与运维指南（Ubuntu x86_64）

> 面向外部使用者。配套实现见仓库 `scripts/linux/`（安装脚本与安装器），发布口径见 [[conventions/release-process.md|发布流程约定]]。
>
> **发布状态：最新正式版仍为 `v0.6.0`。** `v0.7.0` Linux 安装器在 Ubuntu 24.04.5 隔离 VM 完成全流程验收，但真实 tag、Release 与 Windows 打包尚未完成；Linux Release 资产当前不可用。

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
| Python | `/usr/bin/python3` 为 3.12 及以上（安装脚本用它跑起来） | <https://www.python.org/downloads/> |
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

安装脚本只支持从公开 GitHub Release **匿名下载**，不支持私有仓库凭据或 `Authorization` 头。本文描述的版本尚未发布，资产路径目前不可用。正式发布后，下载（把 `vX.Y.Z` 换成目标版本号）：

```bash
# 固定版本（推荐：版本确定）
curl -fL -o install.sh \
  https://github.com/Nick-LCY/DevSandbox/releases/download/vX.Y.Z/install.sh

```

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
| 监听端口 | `28642`；被占用时安装阶段改用可用端口并持久化，重启后继续沿用 |
| 数据根 | `/var/lib/sandbox-platform/$(id -u)` |
| 实例目录 | `/opt/sandbox-platform/$(id -u)` |
| 目标版本 | 安装脚本内置的版本（与该脚本所属发布一致） |

安装结束会打印：版本、控制台地址、数据根、服务账号、服务单元，以及查看访问令牌的命令。

指定参数（示例）：

```bash
sudo bash install.sh install --host 127.0.0.1 --port 28642 --data-root /srv/sandbox-data
```

| 参数 | 说明 |
|---|---|
| `--version vX.Y.Z` | 目标版本；不带则用脚本内置版本。安装脚本按该版本去下载对应 tag 的 Release 资产 |
| `--host IP` | 监听地址（字面 IP，IPv4/IPv6 均可） |
| `--port PORT` | 监听端口，取值范围 **1–65535**（与核心包的端口校验口径一致）。**但服务以非 root 账号运行，低于 1024 的端口绑不上，实际请用 ≥1024** |
| `--data-root PATH` | 数据根（非根绝对路径，不含 `..`）。**只在首次安装时有效**，之后固定不迁移；其**父路径链必须 root 所有且组/其他用户不可写**（`/srv/...` 可以，`/home/deployer/...` 这类不行） |

安装脚本还接受 `upgrade` / `rollback` / `uninstall` 三个模式，见第 8 节。`sudo bash install.sh --help` 是完整用法。

**配置怎么持久化**：命令行参数只影响本次执行；长期生效靠**重跑安装命令**，安装器会把新值写回 `etc/config.json` 并同步更新实例注册表（重启后沿用）。

| 可调项 | 怎么改 |
|---|---|
| 监听地址 / 监听端口 | `sudo bash install.sh install --version vX.Y.Z --host 192.0.2.10 --port 28642`（`vX.Y.Z` 填当前版本，见下）。当前版本：`sudo cat /opt/sandbox-platform/$(id -u)/etc/state.json` 的 `current_version` |
| 数据根 | 首次安装后固定，**不支持迁移**；重跑时传了不同的 `--data-root` 会被直接拒绝 |

> 不要手改 `etc/config.json`：实例注册表是端口分配的权威来源，只改文件会让两者不一致。

## 4. 访问令牌

令牌是平台的**单一凭据**：拿到它就拥有这台实例的全部能力。安装器生成后**只落盘、不打印明文**，日志里也只出现路径。

安全查看：

```bash
sudo cat /var/lib/sandbox-platform/$(id -u)/console/console-token.json
```

文件权限 `0600`，属主是本实例的服务账号。JSON 里的 `token` 字段填到网页控制台的「设置 → 通用设置 → 访问令牌」，或客户端的令牌输入框。

令牌文件不要贴进聊天、工单或截图。安装器只交付**初始令牌**，令牌轮换不在它的职责内。

## 5. 连接网页控制台

网页控制台的前端托管在 HTTPS 站点（<https://dev.sankabox.com/>），在控制台的「设置 → 通用设置」里填后端地址与令牌。

### 浏览器连接策略（先看这条）

线上 `https://dev.sankabox.com/` 实测 GET 200。Chromium 156 页面内请求本机私网字面地址 `http://172.17.0.1:<port>`，目标由临时模拟健康应答器提供，未连接生产后端、未使用真实令牌、未做网络拦截。未授予本地网络访问权限时请求失败；授予 `local-network-access` 后，CORS 预检以及模拟端返回的 401 / 200 均可读，模拟 WebSocket 握手 101 且收到消息。此结果说明该环境下私网 HTTP 可通过本地网络权限与 CORS 流程，不代表真实后端验收。公网 HTTP 地址则被 Chromium 按混合内容规则阻止。浏览器、版本与权限状态会影响行为；不能概括为所有非回环 HTTP 都会拦截。

### 可用的连接方式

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

3. **从控制台主机本机的浏览器访问**：把后端地址填成 `http://127.0.0.1:28642`——回环地址被浏览器视为安全来源，不受混合内容拦截。注意后端只提供 `/api`（根路径返回 404），网页界面仍从前端站点加载。

4. **Windows 桌面客户端**：原生程序，连接地址填 `http://192.0.2.10:28642` 再填令牌。**这条路径尚未在 Windows WebView2 环境下实测**——WebView2 同样可能按混合内容规则处理，不保证一定连得上；不通时改用上面第 1 或第 2 条。

明文提醒：走 HTTP 时令牌与终端内容都是明文，**不要把控制台端口暴露到公网**。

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
| 下载返回 404 | 该版本没有 Linux 安装资产（该版本尚未发布），或仓库不公开、匿名下载被拒 |
| 校验失败 | 下载损坏，重新下载后再试；校验不过时不会写入任何实例文件 |
| 端口被占用 | 安装器会改用可用端口并打印实际端口；想固定端口就用 `--port` |
| 服务起不来，日志报端口绑定失败 | 端口低于 1024：服务以非 root 账号运行，绑不了特权端口，换 ≥1024 的端口重跑安装命令 |
| 数据根创建失败 | 数据根的父路径链必须 root 所有且组/其他用户不可写，换一个合规的父目录 |
| 页面能开但报 401 | 令牌不对或没填；重新 `sudo cat` 令牌文件核对 |
| 浏览器提示连接被阻断 | 混合内容，见第 5 节；改用 HTTPS 反向代理 / SSH 端口转发 / 本机回环 |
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
- **升级与回退都保留**配置、令牌与沙箱数据。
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
- 安装、升级、回退、卸载与重装恢复已在 **Ubuntu 24.04.5 隔离 VM** 全流程实测通过；Windows 打包与真实 `v0.7.0` tag / Release 尚未验证或发布。最新正式版仍为 `v0.6.0`。详见 [[tasks/linux-installer/RESULTS.md|验收留档]]。
- 宿主镜像代理只监听回环地址，没有本地客户端认证。

## 11. 实例文件位置

| 路径 | 内容 |
|---|---|
| `/opt/sandbox-platform/<部署者 UID>/etc/config.json` | 实例配置（监听地址、端口、数据根、版本） |
| `/opt/sandbox-platform/<部署者 UID>/etc/state.json` | 当前版本、已安装版本列表 |
| `/opt/sandbox-platform/<部署者 UID>/versions/<版本>/` | 各版本的程序与虚拟环境 |
| `/opt/sandbox-platform/<部署者 UID>/bin/sandbox-helper` | 受限特权 helper（唯一提权入口） |
| `/opt/sandbox-platform/<部署者 UID>/scripts/linux/install.py` | 已安装的安装器副本（卸载时离线可用） |
| `/var/lib/sandbox-platform/<部署者 UID>/` | 数据根：配置、令牌、沙箱数据、镜像代理缓存与 CA |
| `/etc/systemd/system/sandbox-console@<部署者 UID>.service` | 本实例的服务单元 |
| `/etc/sudoers.d/sandbox-console-<部署者 UID>` | 本实例的 helper 授权片段 |
