# 沙箱平台 —— 控制面核心模块 + 网页控制台 + 命令行

一期交付：沙箱生命周期的可复用核心模块 + 薄壳命令行。二期交付：常驻的 HTTP 服务与网页控制台。

## 目录结构

| 路径 | 内容 |
|---|---|
| `apps/core/src/sandbox_platform/` | 控制面核心模块（生命周期编排、用户与子 ID 段管理、镜像与挂载装配、元数据存储） |
| `apps/core/tests/` | 核心包单元测试与宿主级测试（宿主级测试打 `root` 标记），含代码分层契约测试 |
| `apps/desktop/` | 桌面端 Tauri 壳：Windows 打包、端口转发本机监听与隧道桥接 |
| `apps/web/backend/src/sandbox_console/` | 控制台服务端包：FastAPI 应用工厂、依赖注入、请求与响应模型、沙箱管理路由、宿主镜像与代理设置路由、网页终端桥接 |
| `apps/web/backend/API.md` | 各模块对外函数签名与参数表（含二期 HTTP 接口） |
| `apps/web/backend/tests/` | 服务端接口测试（路由编排、错误映射、终端会话） |
| `apps/web/backend/sandbox-console.service` | systemd 单元模板（只提供模板，不自动安装、不自动启用） |
| `apps/web/frontend/` | 网页控制台前端（React + Vite）：沙箱列表 / 新建沙箱 / 沙箱详情与网页终端 / 代理设置 |
| `apps/web/e2e/` | 端到端验收基建：静态页可达冒烟 + 健康检查门禁 + 契约断言 |
| `apps/cli/sandboxctl.py` | 命令行薄壳：只做参数解析、调用核心模块、打印结果 |
| `base-image/` | 平台基础镜像（Dockerfile、免 root 引导脚本 `rootless/`、判定脚本 `verify.sh` / `verify-rootless.sh`） |
| `infra/` | Cloudflare 基础设施：Terraform 域名层（`dev.sankabox.com` 绑定）+ Worker 部署配置（`infra/worker/`：`wrangler.toml` 绑前端 `dist`、极简 passthrough 脚本）；远端状态存真实 AWS S3 |
| `docs/` | 需求、任务、架构与约定文档 |

**目录变更**

> `platform/` 已于 2026-11-01 重组为 `apps/` 结构：平台目录整体上移并按「核心包 / 网页控制台 / 命令行」重排为 `apps/core`、`apps/web/backend`、`apps/web/frontend`、`apps/web/e2e`、`apps/cli`；核心包与服务端包拆成两个独立的 Python 包（`sandbox_platform` 与 `sandbox_console`，依赖方向单向：服务端依赖核心）；`base-image/` 上移到仓库根。`platform/` 目录已完全消失。

> `probe/`（一期任务 01 的打样探针目录，含 `probe/rootless/`）已于 2026-11-01 整体移除：终端探针验证的主链路已被二期网页终端覆盖；其中免 root 引导四脚本是活依赖，已迁到 `base-image/rootless/`，判定脚本 `verify-rootless.sh` 的指向同步更新，判定能力不变。

> `scripts/`（一期任务 04 的冒烟脚本目录，含 `scripts/smoke-lifecycle.sh`）已于 2026-11-01 整体移除：该脚本跑的是「创建 → 关闭 → 启动 → 删除 → 回收校验」，同一链路已由宿主级 pytest 用例 `apps/core/tests/test_root_lifecycle.py::test_full_lifecycle_create_stop_start_delete` 覆盖，脚本不再单独维护。

> `examples/`（一期任务 06 的全栈示例项目，含 `examples/fullstack-sample/`）已于 2026-11-01 整体移除：示例依赖的默认全栈沙箱镜像已退役，示例用例链随之出栈，端到端验收收敛为 `apps/web/e2e/` 的「静态页可达冒烟 + 契约断言」；示例的实测记录留档在 `docs/tasks/sandbox-platform/RESULTS.md` 与 `apps/web/e2e/RESULTS.md`，内容一字未改。

## 环境准备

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

## 命令行用法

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

## 测试

```bash
cd apps/core && uv run pytest            # 核心包（含命令行薄壳与分层契约）
cd apps/core && uv run pytest -m root    # 额外跑需要真实 root 的宿主级测试
cd apps/web/backend && uv run pytest     # 控制台服务端
```

## 从 Docker Hub 使用基础镜像

当前已公开发布的基础镜像版本为 `nicklin9907/sandbox-platform-base:0.4.2`；Docker Hub 当前只有 `0.4.2` 一个 tag，`latest` 不存在。

在 Linux 宿主上按以下顺序使用公开的基础镜像：

1. 拉取指定版本：

   ```bash
   docker pull nicklin9907/sandbox-platform-base:<版本>
   ```

2. 打开控制台：`https://dev.sankabox.com/`。
3. 在创建页的镜像列表中选择宿主本地镜像。创建页只列宿主本地已有镜像，平台不会替你 `pull` 镜像；因此要先在运行控制台的 Linux 宿主上完成拉取或自行构建。
4. 创建沙箱并进入网页终端。

需要自装工具链时，可以在自己的 Dockerfile 中继承基础镜像：

```dockerfile
FROM nicklin9907/sandbox-platform-base:<版本>

# 在这里安装自己的语言运行时、依赖和工具
```

基础镜像默认使用 `DOCKER_CLI_VERSION=29.6.2`。如果它与宿主 `dockerd` 版本不匹配，使用者自行重建，例如：

```bash
docker build \
  --build-arg DOCKER_CLI_VERSION=<宿主匹配的版本> \
  --build-arg BASE_VERSION=<版本> \
  -t nicklin9907/sandbox-platform-base:<版本> \
  .
```

已知限制：

- 需要 Linux 宿主；
- 公开发布的是平台基础镜像，没有默认全栈沙箱镜像；
- MinIO 已从 Docker Hub 下架，quay 与 ghcr 没有可用的同名公网仓库，本轮不托管第三方镜像，也不改依赖机制。

## 控制台服务启动方式

二期把控制面核心包常驻为 HTTP 服务（FastAPI + uvicorn）：**命令行与服务端共用同一套核心接口，行为等价**。

```bash
uv run --project apps/web/backend python -m sandbox_console   # 启动服务
```

| 项 | 说明 |
|---|---|
| 监听地址 | 默认 `127.0.0.1:8000`；用环境变量 `SANDBOX_CONSOLE_HOST` / `SANDBOX_CONSOLE_PORT` 覆盖 |
| **访问令牌** | 三期起**全部 `/api`（含终端 WebSocket）受令牌保护**：环境变量 `SANDBOX_CONSOLE_TOKEN` 注入优先（不落盘），未注入时服务在平台数据根生成 `console-token.json`（权限 `0600`）；启动日志只打路径不打令牌。请求带 `Authorization: Bearer <令牌>`，详见 `apps/web/backend/API.md` 第 14 章 |
| **网络边界是第二层** | 令牌是硬需求，但令牌是**单一凭据**（不做账号体系与多用户隔离）：拿到它即拥有平台的全部能力。可以改成内网地址，**仍不得暴露公网**；绑非回环地址时启动会打醒目告警 |
| **跨源口径** | **CORS 放行任意来源**（响应头 `Access-Control-Allow-Origin: *`）；终端 WebSocket 握手**不再校验 `Origin`**。来源不是安全边界（同源判定基于可伪造的 `Host` 头），**准入边界只有令牌与票据**（2026-11-03 用户决策，详见 `apps/web/backend/API.md` 14.4） |
| 平台数据根 | 仍走 `SANDBOX_PLATFORM_HOME`（默认 `/var/lib/sandbox-platform`），与命令行一致 |
| 权限要求 | 与一期命令行一致：进程本身是 root 时直接执行，否则走免密 `sudo`。**仓库单元默认以非 root 用户（`User=sankabox`）运行**（root 直跑仍是受支持的路径），前提清单见下方「运行前提」 |
| 前端托管 | **后端只提供 `/api`，不托管前端**：前端由 Cloudflare Workers 独立托管（后端根路径 `/` 返回 404） |
| 网页终端 | WebSocket 端点需要 `websockets` 库（uvicorn 的 WebSocket 实现）；未安装时握手会被拒（HTTP 404），终端会话建得起来但连不上。握手还要带**一次性票据**（`POST /api/auth/ticket` 换，30 秒内有效、用过即废）：浏览器 `WebSocket` 不能设自定义头，长期令牌不进 URL |
| 接口文档 | `apps/web/backend/API.md` 的「二期 HTTP 接口」章节；运行时的交互式文档在 `/docs`，**默认关闭**，需要时用 `SANDBOX_CONSOLE_DOCS=1` 开启 |
| 错误响应 | 统一 `{"detail": "中文消息"}`；400 / 404 / 409 保留平台异常原文，500 只回「平台内部错误，请查看服务日志」（原文只进日志，不回显宿主路径） |
| 常驻方式 | `apps/web/backend/sandbox-console.service` 是 systemd 单元模板，只提供模板，不自动安装、不自动启用 |

> **部署提醒（三期任务 02）**：这批令牌改造落地后，前端（三期任务 03 之前）不发 `Authorization` 头、也不换票据——**网页控制台在 03 合并前不可用**（`/api` 全部 401）。**02 不得单独部署到在跑的网页控制台**，必须与 03 同批发布。

```bash
# 沙箱管理接口（示例）：全部 /api 都要带 Bearer 令牌
TOKEN=$(cat /var/lib/sandbox-platform/console-token.json | python3 -c 'import json,sys;print(json.load(sys.stdin)["token"])')
curl -s -H "Authorization: Bearer $TOKEN" http://127.0.0.1:8000/api/sandboxes
curl -s -X POST -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
    -d '{"name":"demo","image_source":"host","image":"my-local/app:dev"}' \
    http://127.0.0.1:8000/api/sandboxes
```

创建入参多了一个可选字段 `image_source`：默认 `auto`（一期行为，镜像缺失时经镜像代理拉取），
`host` 表示强制从宿主导出注入（宿主没有该镜像直接报错，不经镜像代理），供网页选用宿主本地镜像。
命令行不传该字段，一期行为零变化。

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
| 代理状态 | 代理没起来不是错误：接口如实回报「不健康」与明细，页面只展示，不报错；状态查询永不抛异常（宿主命令失败或超时都降级成「不健康 + 明细」） |
| 代理重启 | 重启后轮询到健康才返回成功；**代理不可达不降级直连**（与一期一致），失败时 `restarted=false`，原因看服务日志。挂载与当前配置不一致时删除后按首次启动路径重建容器 |
| CA 指纹比对 | 代理 CA 变了自动为已有沙箱用户重装合并 CA 束，响应里回传 `ca_changed`、`ca_reinstalled` 与 `reinstalled_users`；重装失败的用户进 `failed_users` |
| CA 指纹口径 | 变更前后都读得到证书才算「变了」（读不到不等于变了）；指纹对内容做空白归一化后哈希，换行差异不算变更 |
| 缓存镜像清单 | `GET /api/proxy/cache/images`（json / text 两格式 + `tags=only` 过滤视图，60 秒 TTL）：**完整令牌**全 API 照旧；**受限令牌**（`sbxr_` 前缀）仅对这一条只读读径有效，其余路径与非 GET 一律 401——沙箱内 `cached-images` 用它，扫描失败 503 固定文案不静默回空；详见 `apps/web/backend/API.md` 第 17 章 |
| 缓存只增不减 | **不提供清理代理缓存的接口**，页面只展示占用大小 |

> `POST /api/proxy/restart` 能打断正在拉镜像的沙箱（代理不可达时创建 / 启动直接失败）。三期起全部 `/api` 都受令牌保护，它不再是「未认证的特权端点」；但令牌是单一凭据。**回环这一跳没有网络边界保护**（本机任意进程都能连上端口），但接口仍要求令牌；**令牌是唯一准入门槛**。

### 前端部署到 Cloudflare（`infra/`）

网页控制台的**前端产物**托管在 **Cloudflare Workers + 静态资产**上（**不是 Pages**），自定义域名 **`dev.sankabox.com`**；**后端只提供 `/api`**（根路径 `/` 返回 **404**）。部署链是**手动**的，**顺序是硬约束**：

```bash
# 1) 先部署 Worker（内含前端构建）：deploy 脚本 = 先 build 再 wrangler deploy
cd infra/worker && pnpm run deploy

# 2) 后绑定自定义域名（Terraform）：远端状态在真实 AWS S3，必须显式传 backend 配置
cd infra && terraform init -reconfigure -backend-config=backend.hcl
cd infra && terraform apply
```

| 项 | 说明 |
|---|---|
| **顺序（硬约束）** | **`wrangler deploy` 先 → `terraform apply` 后**——域名资源要指向一个**已存在**的 Worker；**反序**会失败或指向不存在的 Worker |
| **单一所有者** | Terraform **只管域名层**（zone data + `workers_custom_domain`），**不声明 `workers_script`**；脚本与静态资产归 `wrangler` |
| **凭据** | Cloudflare API Token 与 AWS 凭据**只走环境变量**（经 `infra/.env` 注入，**不入库**）：`CLOUDFLARE_API_TOKEN` / `TF_VAR_cloudflare_api_token` / `TF_VAR_cloudflare_account_id` / `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` |
| **远端状态** | **真实 AWS S3**（region `ap-southeast-1`，**AWS 默认端点**，**不再用 MinIO**）；状态对象 `dev-sandbox/terraform.tfstate`，**S3 原生锁已开**（`use_lockfile = true`，锁对象 `.tflock`） |
| **改前端时** | **只需重跑第 1 步**；`terraform apply` **不重传静态资产** |
| **详见** | `infra/README.md`（目录说明 / 部署顺序 / 凭据注入 / 状态对象与原生锁）；决策见 `docs/architecture/decisions/0019-控制台前端托管到CloudflareWorkers.md` |

> **与后端部署互不依赖**：后端只提供 `/api`，前端产物与后端进程**各自独立发布**——改前端不必重启后端。

## 运行前提

- 宿主已安装 Docker 与 `dockerd-rootless.sh`、`newuidmap`/`newgidmap`（`uidmap` 包）。
- 宿主操作（建用户、写 `/etc/subuid`、写用户单元、启停用户级守护进程）需要特权：进程本身是 root 时直接执行，否则走免密 `sudo`。
- 以沙箱用户身份执行命令时：非 root 走免密 `sudo -n -u <用户>`；**仅 root 直跑模式才走 `setpriv`**（`util-linux` 自带，宿主需已安装）切换身份——root 环境下 `sudo` 未必存在。
- 平台数据根目录默认 `/var/lib/sandbox-platform`，可用环境变量 `SANDBOX_PLATFORM_HOME` 重定向到可写路径。**数据根本身须预先存在且属主为运行用户**（非 root 下平台无法在 `/var/lib` 下建目录，目录不存在会启动即报错）；数据根**之下**的子目录（沙箱目录、锁目录、临时目录等）由平台经特权 `install -d` 创建，属主为运行用户。同一台机器请固定用同一种身份操作控制面。
- **非 root 运行控制台的前提清单**（仓库单元默认 `User=sankabox`；与单元文件头注释同一口径）：
  ① **免密 sudo，且授权覆盖两条通道**——`sudo -n <宿主特权命令>`（以 root 跑 docker / useradd / install -d 等）与 `sudo -n -u <任意沙箱用户> <命令>`（以沙箱用户身份执行）都要能过；最常见的 `sankabox ALL=(root) NOPASSWD: ALL` **只覆盖前者**（`(root)` 把可切换的目标用户限定为 root），须用可抄的片段（`sudo visudo` 写入）：
  ```
  sankabox ALL=(ALL) NOPASSWD: ALL
  ```
  这一条覆盖两条通道（runas 可为任意用户），最省事，代价是**等价 root**；要收敛就把命令范围收窄到平台真正用到的那几类（docker、useradd/userdel、install、chmod、tee、loginctl 等）逐条列进 `NOPASSWD` 列表——代价是以后新增宿主命令必须同步补规则。校验：`sudo -n true` 与 `sudo -n -u <某个沙箱用户> id`。
  ② **平台数据根目录须已存在且属主为该运行用户**（非 root 下平台不会代建 `/var/lib/sandbox-platform`，目录不存在或不可写会启动即报错；从 root 切过来时尤其重要：否则会出现锁文件 / 元数据读写失败）——改属主用**排除 `registry-proxy` 子树**的写法（裸 `chown -R` 会把 CA 私钥一起改属主）：
  ```
  sudo find /var/lib/sandbox-platform -path '*/registry-proxy*' -prune \
    -o ! -user <运行用户> -print0 | xargs -0 -r chown <运行用户>:<运行用户>
  ```
  （`registry-proxy` 子树属主保持原样：它经特权通道创建/读写，证书直读失败时自动回退 `sudo`）。
  ③ 控制台监听端口须 **> 1024**（非 root 不能绑特权端口）。
  ④ `~` 展开目标是**运行用户的家目录**（`sankabox` → `/home/sankabox`），内置模板 `tpl_pi_dev` 需要的凭证放在该家目录下（`~/.ssh`、`~/.pi/agent/`）。
  ⑤ **部署快照与快照里的 venv 对该运行用户可读可执行**（root 建的 venv 若 umask 收紧会 Permission denied，必要时 `sudo chmod -R a+rX <快照目录>`）。
- **安全口径提醒**：**非 root 默认不等于降权**——宿主操作经免密 `sudo` 执行，实际权限 ≈ root；要收敛权限，请按上一条①**收窄 sudoers 规则范围**（而不是靠改运行用户）。
- **统一镜像代理**：创建沙箱时平台会拉起代理容器（`rpardini/docker-registry-proxy:0.8.0`，宿主回环 `127.0.0.1:3128`）并做健康检查；代理不可达则创建直接失败，**不降级直连**。缓存与 CA 目录在 `<平台数据根>/registry-proxy/`。
- 镜像来源优先级：镜像来源 `auto`（默认值）一律**先经统一镜像代理拉取**（命中代理缓存走本地）→ 代理拉取失败且宿主本地有该镜像才**回退宿主导出注入**（本地构建镜像不在任何仓库，代理必然拉不到，只有这条路径能拿到）→ 两条途径都失败直接报错，**不降级直连外网**。镜像来源 `host` 表示强制从宿主导出注入，宿主没有该镜像直接报错、不经镜像代理。平台不再维护任何离线镜像包。

## 沙箱容器启动约定

- 容器固定带 `-i` 启动：保持标准输入打开，镜像入口脚本里的交互式 shell（如基础镜像的 `exec bash -i`）才不会因标准输入关闭而立即退出。
- 需要自定义入口时用 `--command "…"`（命令行层用 `--entrypoint ""` 覆盖镜像入口，命令参数跟在镜像名之后）。

## 挂载契约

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
