# 沙箱平台

在 Linux 主机上跑沙箱容器、用网页控制台管理它们的平台。网页控制台是**唯一的对外入口**：命令行薄壳只服务仓库内的开发与验收。

- 控制面核心包（沙箱生命周期、用户与子 ID 段管理、镜像与挂载装配）
- 网页控制台（FastAPI 服务端 + React 前端）：沙箱列表、新建沙箱、沙箱详情与网页终端、文件浏览与预览、镜像代理设置
- 桌面端（Windows 安装包）：同一份前端产物的原生外壳，附带本机端口转发

---

## 面向使用者

### Linux 安装（Ubuntu x86_64）

> **发布状态：Linux 安装器随首个包含 Linux 安装资产的正式版本一起提供，该版本尚未发布。** 在它发布之前，下面的下载会返回 404，这是预期结果。

```bash
# 1) 下载安装脚本（正式发布后使用固定版本 URL；仅支持匿名下载）
curl -fL -o install.sh https://github.com/Nick-LCY/DevSandbox/releases/download/vX.Y.Z/install.sh

# 2) 安装（需要 sudo；实例身份取执行 sudo 的那个普通用户）
sudo bash install.sh install
```

> 安装脚本只支持从公开 Release 匿名下载，不支持私有仓库凭据或 `Authorization` 头。Linux 安装资产尚未发布，当前下载地址暂不可用。

安装器会先做一次依赖预检（Docker、Rootless Docker、uv 等，缺失项附官方链接，不代装），再下载、校验、部署并启动服务，最后打印控制台地址与查看令牌的命令。

**完整安装与运维指南（依赖清单、安装参数、令牌、连接方式、升级回退卸载重装、排障、权限边界与已知限制）见 [`docs/conventions/linux-install-guide.md`](docs/conventions/linux-install-guide.md)。**

要点：

- 默认监听 `0.0.0.0:28642`，端口被占用时自动改用可用端口并持久化（服务以非 root 账号运行，端口需 ≥1024）。
- 访问令牌只落盘不打印，查看命令：`sudo cat /var/lib/sandbox-platform/$(id -u)/console/console-token.json`。
- 服务以独立的低权限账号运行，不进宿主 Docker 组（镜像枚举走受限 helper），不下发宽泛免密 sudo。
- 安装器不自动配置 HTTPS、不改防火墙、不迁移旧的手工部署。

### 连接网页控制台

前端托管在 HTTPS 站点（<https://dev.sankabox.com/>）上，控制台里填「后端地址 + 访问令牌」即可。

**浏览器连接策略实测**：线上页面 GET 200。Chromium 156 对本机私网字面地址 `172.17.0.1` 的临时模拟健康应答器，在授予 `local-network-access` 后可读 CORS 预检与模拟 401 / 200 响应，模拟 WS 握手 101 并收到消息；未连生产后端、未用真实令牌、未做网络拦截。公网 HTTP 被混合内容规则阻止。浏览器行为有差异，不能概括为所有非回环 HTTP 都拦；实际私网服务建议 HTTPS 或 SSH。可行做法：

1. 在控制台主机上自备 HTTPS 反向代理（Caddy / nginx，支持 WebSocket 升级），控制台里填 `https://console.example.com`；
2. 用 SSH 端口转发（**你本机的命令，不是平台内置隧道**）：`ssh -N -L 28642:127.0.0.1:28642 deployer@192.0.2.10`，控制台里填 `http://127.0.0.1:28642`（回环不受该限制）；
3. 从控制台主机本机的浏览器访问时，后端地址填 `http://127.0.0.1:28642`（后端只提供 `/api`，网页界面仍从前端站点加载）；
4. Windows 桌面客户端可用 `http://192.0.2.10:28642` 连接，但这条路径**未在 WebView2 环境实测**，不保证一定连得上。

走明文 HTTP 时令牌与终端内容都是明文，不要把控制台端口暴露到公网。

### Windows 桌面端

从 [GitHub Releases](https://github.com/Nick-LCY/DevSandbox/releases) 下载 `DevSandbox-0.7.0-windows-x64-setup.exe` 这类文件安装。安装包未签名，首次运行可能出现 SmartScreen 告警，点「更多信息 → 仍要运行」即可。

### 基础镜像

公开可用的平台基础镜像只有 `nicklin9907/sandbox-platform-base:0.4.2`（Docker Hub 上没有 `latest` tag）：

```bash
docker pull nicklin9907/sandbox-platform-base:0.4.2
```

创建沙箱时，镜像列表只列**宿主本地已有镜像**，平台不会替你拉取镜像——需要先在跑控制台的那台 Linux 主机上拉好或自己构建。自己的镜像继承基础镜像即可：

```dockerfile
FROM nicklin9907/sandbox-platform-base:0.4.2

# 在这里装自己的运行时与依赖
```

镜像内容与构建口径见 [`base-image/README.md`](base-image/README.md)。

---

## 开发者

### 目录结构

| 路径 | 内容 |
|---|---|
| `apps/core/src/sandbox_platform/` | 控制面核心模块（生命周期编排、用户与子 ID 段管理、镜像与挂载装配、元数据存储） |
| `apps/core/tests/` | 核心包单元测试与宿主级测试（宿主级测试打 `root` 标记），含代码分层契约测试 |
| `apps/web/backend/src/sandbox_console/` | 控制台服务端包：FastAPI 应用工厂、依赖注入、请求与响应模型、沙箱管理路由、宿主镜像与代理设置路由、网页终端桥接 |
| `apps/web/backend/API.md` | 各模块对外函数签名与参数表（含二期 HTTP 接口） |
| `apps/web/backend/tests/` | 服务端接口测试（路由编排、错误映射、终端会话） |
| `apps/web/backend/sandbox-console.service` | systemd 单元模板（只提供模板，不自动安装、不自动启用） |
| `apps/web/frontend/` | 网页控制台前端（React + Vite）：沙箱列表 / 新建沙箱 / 沙箱详情与网页终端 / 文件浏览与预览 / 代理设置 |
| `apps/web/e2e/` | 端到端验收基建：静态页可达冒烟 + 健康检查门禁 + 契约断言 |
| `apps/desktop/` | 桌面端 Tauri 壳：Windows 打包、端口转发本机监听与隧道桥接 |
| `apps/cli/sandboxctl.py` | 命令行薄壳（开发与验收用，不是对外入口） |
| `base-image/` | 平台基础镜像（Dockerfile、免 root 引导脚本 `rootless/`、判定脚本 `verify.sh` / `verify-rootless.sh`） |
| `scripts/linux/` | Linux 安装器：安装脚本、安装器与生命周期编排（对外口径见 [`docs/conventions/linux-install-guide.md`](docs/conventions/linux-install-guide.md)） |
| `infra/` | Cloudflare 基础设施：Terraform 域名层 + Worker 部署配置 |
| `docs/` | 需求、任务、架构与约定文档 |

### 环境准备

`apps/` 是 uv 工作区根，成员两个：核心包与服务端包（命令行不是成员，它是单文件薄壳）。

```bash
cd apps
uv sync --all-packages --all-groups   # 安装两个成员的运行与测试依赖
```

> 工作区根是虚拟工程：只装工作区成员自身的依赖，不带任何运行库。

同步完成后，两个包各自跑自己的测试：

```bash
cd apps/core && uv run pytest            # 核心包测试
cd apps/web/backend && uv run pytest     # 控制台服务端测试
```

> 工作区两个成员共用同一个虚拟环境 `apps/.venv`，**按成员同步是精确对齐的**：
> 只同步核心包会把服务端包的依赖（fastapi / uvicorn / websockets）裁掉，反过来也一样。
> 两边都要用时，取解释器一律给 `uv run` 加 `--no-sync`，环境一次性同步好就行。

### 测试

```bash
cd apps/core && uv run pytest            # 核心包（含命令行薄壳与分层契约）
cd apps/core && uv run pytest -m root    # 额外跑需要真实 root 的宿主级测试
cd apps/web/backend && uv run pytest     # 控制台服务端
```

### 在本机把后端跑起来（开发用，不是对外部署方式）

```bash
uv run --project apps/web/backend python -m sandbox_console   # 启动服务
```

对外部署一律用安装器（受限 helper、独立低权限服务账号）；下面的口径只用于本机开发与自测。

| 项 | 说明 |
|---|---|
| 监听地址 | 默认 `127.0.0.1:8000`；用环境变量 `SANDBOX_CONSOLE_HOST` / `SANDBOX_CONSOLE_PORT` 覆盖 |
| 访问令牌 | 全部 `/api`（含终端 WebSocket）受令牌保护：环境变量 `SANDBOX_CONSOLE_TOKEN` 注入优先（不落盘），未注入时服务在平台数据根生成 `console-token.json`（权限 `0600`）；启动日志只打路径不打令牌。请求带 `Authorization: Bearer <令牌>`，详见 `apps/web/backend/API.md` 第 14 章 |
| 网络边界 | 令牌是**单一凭据**（不做账号体系与多用户隔离）：拿到它即拥有平台的全部能力。可以改成内网地址，**仍不得暴露公网**；绑非回环地址时启动会打醒目告警 |
| 跨源口径 | CORS 放行任意来源（`Access-Control-Allow-Origin: *`），终端 WebSocket 握手不校验 `Origin`；准入边界只有令牌与票据。浏览器策略另有混合内容与本地网络权限；实测范围和边界见下方连接说明，不能概括为所有非回环 HTTP 都拦 |
| 平台数据根 | 走 `SANDBOX_PLATFORM_HOME`（默认 `/var/lib/sandbox-platform`），与命令行一致 |
| 权限要求 | 宿主操作（建用户、写 `/etc/subuid`、启停用户级守护进程）需要特权：进程本身是 root 时直接执行，否则走免密 sudo，且 sudo 规则要同时覆盖 `sudo -n <宿主特权命令>` 与 `sudo -n -u <任意沙箱用户> <命令>` 两条通道。**这是本机开发的前提，不是部署模型** |
| 前端托管 | 后端只提供 `/api`，不托管前端（根路径 `/` 返回 404）；前端由 Cloudflare Workers 独立托管，部署见 [`infra/README.md`](infra/README.md) |
| 网页终端 | WebSocket 握手要带一次性票据（`POST /api/auth/ticket` 换，30 秒内有效、用过即废），浏览器 `WebSocket` 不能设自定义头，长期令牌不进 URL |
| 接口文档 | `apps/web/backend/API.md`；运行时的交互式文档在 `/docs`，**默认关闭**，需要时用 `SANDBOX_CONSOLE_DOCS=1` 开启 |
| 错误响应 | 统一 `{"detail": "中文消息"}`；400 / 404 / 409 保留平台异常原文，500 只回「平台内部错误，请查看服务日志」 |

```bash
# 沙箱管理接口（示例）：全部 /api 都要带 Bearer 令牌
TOKEN=$(cat /var/lib/sandbox-platform/console-token.json | python3 -c 'import json,sys;print(json.load(sys.stdin)["token"])')
curl -s -H "Authorization: Bearer $TOKEN" http://127.0.0.1:8000/api/sandboxes
```

其余宿主侧接口（镜像枚举 `GET /api/images`、代理状态 `GET /api/proxy/status`、代理重启 `POST /api/proxy/restart`、缓存清单 `GET /api/proxy/cache/images`）的入参出参与错误映射见 `apps/web/backend/API.md` 第 11、17 章。

### 宿主镜像与代理设置接口

```bash
# 实时枚举宿主本地镜像（创建页下拉的选项来源）
curl -s -H "Authorization: Bearer $TOKEN" http://127.0.0.1:8000/api/images

# 镜像代理状态（容器 / 健康 / 缓存占用 / 证书就绪 / 访问地址）
curl -s -H "Authorization: Bearer $TOKEN" http://127.0.0.1:8000/api/proxy/status

# 重启镜像代理（CA 指纹变了会自动为已有沙箱用户重装合并 CA 束）
curl -s -X POST -H "Authorization: Bearer $TOKEN" http://127.0.0.1:8000/api/proxy/restart

# 镜像缓存清单（已完整缓存的镜像；?format=text&tags=only 供沙箱内 cached-images 直接输出）
curl -s -H "Authorization: Bearer $TOKEN" "http://127.0.0.1:8000/api/proxy/cache/images?format=json"
```

| 项 | 说明 |
|---|---|
| 镜像枚举 | 实时列出宿主本地镜像（含用户自己本地构建、任何仓库都没有的镜像）；悬空镜像不进列表；**不提供网页拉取镜像的接口** |
| 代理状态 | 代理没起来不是错误：接口如实回报「不健康」与明细，页面只展示，不报错；状态查询永不抛异常 |
| 代理重启 | 重启后轮询到健康才返回成功；**代理不可达不降级直连**，失败时 `restarted=false`，原因看服务日志。挂载与当前配置不一致时删除后按首次启动路径重建容器 |
| CA 指纹口径 | 变更前后都读得到证书才算「变了」（读不到不等于变了）；指纹对内容做空白归一化后哈希，换行差异不算变更 |
| 缓存镜像清单 | `GET /api/proxy/cache/images`（json / text 两格式 + `tags=only` 过滤视图，60 秒 TTL）：**完整令牌**全 API 照旧；**受限令牌**（`sbxr_` 前缀）仅对这一条只读读径有效，其余路径与非 GET 一律 401——沙箱内 `cached-images` 用它，扫描失败 503 固定文案不静默回空 |
| 缓存只增不减 | **不提供清理代理缓存的接口**，页面只展示占用大小 |

### 前端部署到 Cloudflare（`infra/`）

网页控制台的**前端产物**托管在 **Cloudflare Workers + 静态资产**上（**不是 Pages**），自定义域名 **`dev.sankabox.com`**；**后端只提供 `/api`**（根路径 `/` 返回 404）。部署链是**手动**的，**顺序是硬约束**：

```bash
# 1) 先部署 Worker（内含前端构建）：deploy 脚本 = 先 build 再 wrangler deploy
cd infra/worker && pnpm run deploy

# 2) 后绑定自定义域名（Terraform）：远端状态在真实 AWS S3，必须显式传 backend 配置
cd infra && terraform init -reconfigure -backend-config=backend.hcl
cd infra && terraform apply
```

| 项 | 说明 |
|---|---|
| 顺序（硬约束） | **`wrangler deploy` 先 → `terraform apply` 后**——域名资源要指向一个**已存在**的 Worker；反序会失败或指向不存在的 Worker |
| 单一所有者 | Terraform **只管域名层**（zone data + `workers_custom_domain`），**不声明 `workers_script`**；脚本与静态资产归 `wrangler` |
| 凭据 | Cloudflare API Token 与 AWS 凭据**只走环境变量**（经 `infra/.env` 注入，**不入库**） |
| 远端状态 | **真实 AWS S3**（`ap-southeast-1`，AWS 默认端点，**不是 MinIO**）；状态对象 `dev-sandbox/terraform.tfstate`，**S3 原生锁已开**（`use_lockfile = true`） |
| 改前端时 | **只需重跑第 1 步**；`terraform apply` **不重传静态资产** |
| 详见 | `infra/README.md`；决策见 [[architecture/decisions/0019-控制台前端托管到CloudflareWorkers.md|ADR 0019]] |

> **与后端部署互不依赖**：后端只提供 `/api`，前端产物与后端进程**各自独立发布**——改前端不必重启后端。

### 本机开发运行前提

对外部署一律用安装器；下面是**本机开发**把后端跑起来的前提。

- 宿主已安装 Docker 与 `dockerd-rootless.sh`、`newuidmap`/`newgidmap`（`uidmap` 包）。
- 宿主操作（建用户、写 `/etc/subuid`、写用户单元、启停用户级守护进程）需要特权：进程本身是 root 时直接执行，否则走免密 sudo。
- 以沙箱用户身份执行命令时：非 root 走免密 `sudo -n -u 沙箱用户名`；**仅 root 直跑模式**才用 `setpriv`（`util-linux` 自带）切换身份——root 环境下 `sudo` 未必存在。
- **免密 sudo 规则要同时覆盖两条通道**：`sudo -n <宿主特权命令>` 与 `sudo -n -u <任意沙箱用户> <命令>`。`deployer ALL=(root) NOPASSWD: ALL` 只覆盖前者，要覆盖两条得用 `deployer ALL=(ALL) NOPASSWD: ALL`——代价是等价 root；想收敛就把平台真正用到的那几类命令（docker、useradd/userdel、install、chmod、tee、loginctl 等）逐条列进 `NOPASSWD`。
- 平台数据根默认 `/var/lib/sandbox-platform`，可用 `SANDBOX_PLATFORM_HOME` 重定向到可写路径；**数据根本身须预先存在且属主为运行用户**（非 root 下平台不会在 `/var/lib` 下建目录，目录不存在会启动即报错）；数据根**之下**的子目录由平台经特权 `install -d` 创建。改属主**不要用裸 `chown -R`**——`registry-proxy` 子树含 CA 私钥，要把它排除掉。
- 控制台监听端口须 **≥ 1024**（非 root 不能绑特权端口）。
- `~` 展开目标是**运行用户的家目录**，内置模板 `tpl_pi_dev` 需要的凭证放在该家目录下（`~/.ssh`、`~/.pi/agent/`）。
- 部署快照与快照里的 venv 对该运行用户可读可执行（root 建的 venv 若 umask 收紧会 Permission denied）。
- **非 root 默认不等于降权**：宿主操作经免密 sudo 执行，实际权限 ≈ root；要收敛权限，请收窄 sudoers 规则范围，而不是靠改运行用户。

### 命令行薄壳（开发与验收用）

命令行是单文件薄壳，不是工作区成员；用核心包项目的解释器跑它：

```bash
# 创建（只有套接字一个固定挂载，其余挂载全部由用户声明）
uv run --project apps/core python apps/cli/sandboxctl.py create demo \
    --image docker:29.6.2-cli \
    --command "sleep infinity" \
    --mount /tmp/demo-data:/data:ro

# 关闭（默认连依赖容器一起停）
uv run --project apps/core python apps/cli/sandboxctl.py stop demo

# 启动（复用同一用户、同一子 ID 段、同一守护进程）
uv run --project apps/core python apps/cli/sandboxctl.py start demo

# 删除（默认交互确认，--yes 跳过）
uv run --project apps/core python apps/cli/sandboxctl.py delete demo --yes

# 列表
uv run --project apps/core python apps/cli/sandboxctl.py list
```

### 沙箱容器启动约定

- 容器固定带 `-i` 启动：保持标准输入打开，镜像入口脚本里的交互式 shell（如基础镜像的 `exec bash -i`）才不会因标准输入关闭而立即退出。
- 需要自定义入口时用 `--command "…"`（命令行层用 `--entrypoint ""` 覆盖镜像入口，命令参数跟在镜像名之后）。

### 挂载契约

| 挂载 | 来源 | 平台是否处置宿主目录 |
|---|---|---|
| Docker 套接字（容器内 `/var/run/docker.sock`） | 平台固定 | 不适用 |
| `--mount 宿主路径:容器路径[:ro]` | 用户声明 | **不创建、不删除、不修改** |

用户声明的宿主路径命中敏感清单一律拒绝：`/etc`、`/proc`、`/sys`、`/dev`、`/boot`、`/root`、
宿主 Docker 套接字、平台数据根（默认 `/var/lib/sandbox-platform`），路径含逗号也拒绝
（Docker 的挂载参数以逗号分段）。

删除沙箱时平台只回收自己创建的资源：沙箱容器、依赖容器、网桥网络、守护进程与用户单元、系统用户与家目录、子 UID/GID 段、平台元数据。
删除前的提示清单会实时扫描守护进程网络上的容器并入清单（探测失败时标注「可能不完整」）；
用户通过 `--network` 指定的网络**只接入不回收**。

### 其它运行口径

- **统一镜像代理**：创建沙箱时平台会拉起代理容器（`rpardini/docker-registry-proxy:0.8.0`，宿主回环 `127.0.0.1:3128`）并做健康检查；代理不可达则创建直接失败，**不降级直连**。缓存与 CA 目录在 `<平台数据根>/registry-proxy/`。
- **镜像来源优先级**：`auto`（默认值）先经统一镜像代理拉取（命中缓存走本地）→ 代理拉取失败且宿主本地有该镜像才回退宿主导出注入 → 两条途径都失败直接报错，**不降级直连外网**。`host` 表示强制从宿主导出注入，宿主没有该镜像直接报错。

### 目录沿革（给看旧文档的人）

- `platform/` 已于 2026-11-01 重组为 `apps/`：核心包 `apps/core`、控制台服务端 `apps/web/backend`、前端 `apps/web/frontend`、命令行薄壳 `apps/cli`；`base-image/` 上移到仓库根。
- `probe/`（含 `probe/rootless/`）、`scripts/` 冒烟脚本目录、`examples/` 示例目录均已移除；免 root 引导脚本迁入 `base-image/rootless/`，冒烟覆盖改由 `apps/core/tests` 与 `apps/web/e2e` 承担。

### 文档索引

- 对外安装与运维：[`docs/conventions/linux-install-guide.md`](docs/conventions/linux-install-guide.md)
- 接口契约：[`apps/web/backend/API.md`](apps/web/backend/API.md)
- 文档库地图：[`docs/README.md`](docs/README.md)
- 发布流程与版本记录：[`docs/conventions/release-process.md`](docs/conventions/release-process.md)
