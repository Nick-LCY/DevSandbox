# 平台基础镜像 `nicklin9907/sandbox-platform-base`

所有沙箱镜像的唯一底座。提供 **bash、docker 客户端、通用工具层（9 个包）、纯 bash 入口脚本、`cached-images` 缓存清单命令**和容器层工作目录 `/workspace`。

不含任何业务运行时（无 node / pnpm / python3 / psql / mc），也不内置任何 volume 挂载点。

> **目录位置**：本目录 2026-11-01 由 `platform/base-image/` 上移到仓库根 `base-image/`；镜像名 `nicklin9907/sandbox-platform-base:<版本>` 与构建口径均未变。

> **0.4.2 起 `cached-images` 输出仅表体**：表格视图（`?format=text&tags=only`）
> 只剩列头行 + 数据行（缓存为空时仅列头行，docker images 同款语义）：轻表头
> 「条目/行数 + 清单生成时间」、表尾 SIZE 防误读尾注与正常态尾部的引导行全部
> 去除——输出与端点正文逐字一致；引导约定只由 `--help` 文本承载。三态退出码
> 0 / 2 / 3 与失败态引导回退不变。详见[下文专章](#cached-images-缓存清单命令040-新增)。
> **0.4.1 起 `cached-images` 输出表格视图**：命令消费服务端 `?format=text&tags=only`
> （tag-only 过滤视图），输出 docker images 风格表格；`--help` 逐字替换为新文本。
> **0.4.0 起新增 `cached-images` 命令**：查询统一镜像代理「已完整缓存」清单的纯 bash 命令（`/usr/local/bin/cached-images`）。
> **0.3.1 起新增两样东西。** ① `/etc/bash.bashrc` **末尾追加** OSC 1337 pwd 上报注入段（交互式非登录 shell `bash -i` 生效，`sh` / `dash` 自然降级）；② Dockerfile 新增两条 `ENV`：`LANG=C.UTF-8` 与 `LC_ALL=C.UTF-8`（容器内 locale 原本处于未定义态）。
> **0.3.0 起新增通用工具层。** 9 个通用工具包（git / openssh-client / vim / curl / ca-certificates / unzip / xz-utils / procps / less）随镜像预装，构建期联网 apt 拉取。
> **0.2.0 起不再内置依赖镜像离线包。** 依赖镜像（Postgres / MinIO / Logto 等）与一切外部镜像
> 统一经宿主的统一镜像代理（`rpardini/docker-registry-proxy`）缓存拉取，见 ADR 0008。
> 旧的 `sandbox-platform/base:0.2.0` 与 `sandbox-platform/base:0.1.0`（含离线包层）仍保留在宿主上，供存量镜像引用。

## 镜像内容

| 路径 | 内容 | 说明 |
|------|------|------|
| `/usr/local/bin/docker` | docker 客户端 | 静态编译的 Go 二进制，默认由构建参数固定为 29.6.2；使用者版本不匹配时自行重建 |
| `/usr/bin/git`、`/usr/bin/ssh`、`/usr/bin/vim`、`/usr/bin/curl`、`/usr/bin/unzip`、`/usr/bin/xz`、`/usr/bin/ps`、`/usr/bin/less` | 通用工具层 | apt 装的 9 个通用工具包；`ca-certificates` 不提供命令，只提供 `/etc/ssl/certs/ca-certificates.crt` |
| `/entrypoint.sh` | 入口脚本 | 纯 bash，只依赖 bash 与 docker |
| `/usr/local/bin/cached-images` | 缓存清单命令（0.4.0 新增） | 纯 bash + curl，零 jq、零 JSON 解析；三态退出码 0 / 2 / 3 |
| `/etc/bash.bashrc` | 平台注入的 OSC 1337 pwd 上报段 | **追加**在文件末尾（原内容保留）；`bash -i` 起会话时把当前目录以 `ESC ] 1337 ; CurrentDir=<path> BEL` 上报 |
| `/workspace` | 便捷空目录 | 默认写在容器可写层，停止再启动保留文件，删除沙箱时随容器回收 |

镜像内**没有** `/opt/deps/` 目录、**没有** `load-deps.sh` / `fetch-deps.sh`、**没有任何 `.tar` 归档**。

## cached-images 缓存清单命令（0.4.0 新增）

`/usr/local/bin/cached-images`（在 PATH 内）：查询统一镜像代理「已缓存」的镜像清单，让 agent 在拉依赖镜像前先查清单、**可接受的版本集合中优先选已缓存版本**（未命中再回退正常拉取），提高缓存命中率。

### 用法

```bash
cached-images          # 查询清单
cached-images --help   # 帮助（含三态退出码表）
```

命令把服务端预渲染文本（`?format=text&tags=only`，tag-only 过滤视图）**原样输出**：零解析、**不依赖 jq、不碰 JSON**（基础镜像只有 curl）。正常态输出 = docker images 风格表格**仅表体**（IMAGE / ID / SIZE / CACHED TIME 列头行 + 数据行，多标签展开为多行，行按 repo、tag 排序；缓存为空时仅列头行，docker images 同款语义）——0.4.2 起轻表头「条目/表格行数 + 清单生成时间」、表尾 SIZE 防误读尾注与尾部引导行全部去除，前后**无任何说明行**，输出与端点正文逐字一致；生成时间与防误读口径的去向见后文「引导约定与口径承载」。实测样例（0.4.2）：

```text
IMAGE                     ID            SIZE    CACHED TIME
astral-sh/uv:0.13.7       96f40d3904aa  19.3MB  2026-11-06 15:35:14
library/python:3.11-slim  65bd3d9f1d7f  45.6MB  2026-11-06 15:34:48
library/python:3.12-slim  5e2bdb1b0d54  43.3MB  2026-11-12 14:33:22
```

缓存为空时输出仅剩列头行：`IMAGE  ID  SIZE  CACHED TIME`（docker images 同款语义）。

### 引导约定与口径承载（0.4.2 起）

- **引导约定只由 `--help` 文本承载**：帮助文本里的「引导约定：拉依赖镜像前先查缓存镜像清单，可接受的版本集合中优先选已缓存版本。」是唯一承载处；命令正常态不再追加「提示：…」行，stdout 与端点正文逐字一致。
- **清单生成时间**：json `generated_at` 与缺省 text（`?format=text`，仍含生成时间）承载；tag-only 表格不再携带。
- **SIZE 防误读口径**（**声明字节数**、条目间共享 blob 不可求和）：由后端 API 文档第 17 章与缺省 text 的尾注承载；tag-only 表格不再重复。（2026-11-16 起清单口径改为「拉过就算」：SIZE 是 manifest 声明的链字节，不再是「拉取所需链字节」。）

### 三态与退出码

| 态 | 触发条件 | 行为 | 退出码 |
|----|----------|------|--------|
| ① 正常 | 两个 env 在场且端点可达 | 清单表格原样输出（仅表体，无任何追加行） | `0` |
| ② 缺凭据 / 缺 URL / 参数用法错误 | `SANDBOX_IMAGE_CACHE_URL` / `SANDBOX_IMAGE_CACHE_TOKEN` 任一未设置**或为空串**，或传了无法识别的参数（本地侧问题） | 一行中文提示（stderr），引导回退正常拉取 | `2` |
| ③ 不可达 / 超时 / HTTP 错误 | 端点连不上、超时或拒绝请求（含令牌失效 401 的降级态） | 一行中文提示（stderr），引导回退正常拉取 | `3` |

两个失败态退出码**不同**且写进 `--help`。**任何失败态都不阻塞**：提示语引导 agent 回退正常拉取，后续 `docker pull` 照常进行。

### 实现口径（硬约束）

- **纯 bash + coreutils + curl**：脚本零 jq、零脚本解释器调用、零 JSON 解析构造（`verify.sh` 有静态判定）；
- **显式 `--noproxy '*'`**：沙箱 env 里有 `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY`（统一镜像代理的拉取变量），**平台后端调用不走镜像代理**，必须显式绕开——不写这个参数，命令在沙箱内会撞死代理上超时；
- **超时封顶**：`--connect-timeout 5 --max-time 10`，任何网络形态下不挂 shell（实测：拒连即刻返回、监听不回包 10 秒封顶）；
- **凭据形态**：`Authorization: Bearer <受限令牌>`——受限令牌（`sbxr_` 前缀）仅对这一条只读读径有效，由服务端生成与轮换、平台全权管理。

### 缓存环境变量与令牌轮换

服务端在创建或启动沙箱时推导 `SANDBOX_IMAGE_CACHE_URL`（后端可达地址）与 `SANDBOX_IMAGE_CACHE_TOKEN`（受限令牌）。仅首次创建或确认主容器缺失后新建时才注入非空值。复用已有容器时，镜像与环境变量保持原样。

CLI 不提供这两个参数。已有容器缺少凭据时，控制台启停也不会补齐，`cached-images` 退出码为 2。服务端轮换令牌后，旧令牌立即失效，命令收到 401 并以退出码 3 降级。停止再启动不会更新旧令牌。

### 存量沙箱口径（PRD 26）

**升级前创建的沙箱不带本命令**（基础镜像随沙箱创建时固化），**重建至 `base:0.4.2` 后在场**（0.4.1 起消费表格视图、0.4.2 起输出仅表体）。现有沙箱的重建**由用户执行**（平台不代劳）：存量沙箱内执行 `cached-images` 得到「命令不存在」，属预期行为，不是缺陷。

## OSC 1337 pwd 上报注入（0.3.1 新增）

`/etc/bash.bashrc` **末尾追加**一段（**追加**，原内容一字不改）：

```bash
export PS1="$PS1"'\[\e]1337;CurrentDir=$(pwd)\a\]'
```

- **单引号是关键**：`$(pwd)` 留在提示符里，bash **每次画提示符时**才求值 ⇒ 路径随 `cd` 实时更新（写成双引号会在 `export` 那一刻被冻死）；
- `\[` … `\]` 是 bash 的「不可见区」标记，整段 OSC 不占位、不影响光标定位；
- **追加在末尾是必须的**：Debian 的 `/etc/bash.bashrc` 顶部有非交互守卫（`[ -z "$PS1" ] && return`），非交互 shell 读到那里就返回 ⇒ 注入**只对会画提示符的交互式非登录 shell 生效**；
- **生效范围**：交互式非登录 shell（`bash -i`）与登录式交互 shell（`bash -l -i`）；`bash`（非交互）、`bash -c` 不读任何 rc 文件 ⇒ 无 OSC；
- **自然降级**：`/bin/sh` 是 `dash`，只读 `$ENV`（平台未设置），**不读** `/etc/bash.bashrc` ⇒ `sh -i` / `dash -i` 不产生任何 OSC，终端输出不被污染；
- 写法由 01 轮真沙箱实测定稿（实测记录见 [[tasks/file-pane-obsidian/01-prototype-osc-loop.md|任务 01 打样轮]]），**逐字照抄，未自行发挥**。

## UTF-8 locale（0.3.1 新增）

Dockerfile 新增两条 `ENV`：

```dockerfile
ENV LANG=C.UTF-8
ENV LC_ALL=C.UTF-8
```

容器内 locale 原本**处于未定义态**（0.3.1 之前一条 `ENV` 都没有）。这是纯新增，不改变镜像内任何业务运行时（镜像里本来就没有业务运行时）。

## 通用工具层

9 个通用工具包在同一个 `RUN` 层里装完并清掉 apt 索引（`--no-install-recommends`，不留包索引）。包名与命令名不是一一对应：

| 包 | 命令 | 用途 |
|----|------|------|
| `ca-certificates` | 无命令（提供 `/etc/ssl/certs/ca-certificates.crt`） | HTTPS 根证书束，供 curl / git / ssh 校验服务端证书 |
| `curl` | `curl` | 命令行 HTTP(S) 客户端 |
| `git` | `git` | 版本控制 |
| `less` | `less` | 分页查看长文本 |
| `openssh-client` | `ssh` | SSH 客户端 |
| `procps` | `ps` | 进程查看 |
| `unzip` | `unzip` | 解压 zip 包 |
| `vim` | `vim` | 终端编辑器 |
| `xz-utils` | `xz` | xz 压缩 / 解压 |

业务运行时（node / pnpm / python3 / psql / mc 等）仍然**不在**镜像里——工具层只装通用命令行工具。

## 构建

```bash
# 在仓库根目录执行；构建期需要外网（apt 拉取通用工具包）
docker build \
  --build-arg DOCKER_CLI_VERSION=29.6.2 \
  -t nicklin9907/sandbox-platform-base:0.4.2 \
  base-image
```

构建分两个阶段：

1. `FROM docker:29.6.2-cli` —— 抠出 `/usr/local/bin/docker`（静态二进制，可直接放进任意发行版底座）；
2. `FROM debian:bookworm-slim` —— 最终底座（体积优先；bookworm-slim 自带 bash，无需额外安装）。

**构建期需要外网**：apt 要拉 9 个通用工具包，构建命令不再带 `--network=none`（该参数是 0.2.0 时代的口径，已作废）。
离线环境请继续使用 `nicklin9907/sandbox-platform-base:0.2.0`（它是最后一个零网络构建的版本）。

### 构建参数

| 参数 | 默认值 | 说明 |
|------|--------|------|
| `DOCKER_CLI_VERSION` | `29.6.2` | docker 客户端版本，默认固定为 29.6.2；不写入镜像 tag，使用者与宿主守护进程版本不匹配时自行用 `--build-arg` 重建 |
| `BASE_IMAGE` | `debian:bookworm-slim` | 底座发行版 |
| `BASE_VERSION` | `0.4.2` | 只写入 OCI label |

若使用者的宿主守护进程与镜像内 Docker CLI 版本不匹配，请在自己的构建中传入新的 `DOCKER_CLI_VERSION` 重建基础镜像；正式发布不按宿主 dockerd 版本拆分 tag。

## 镜像标签规则

- 命名：`nicklin9907/sandbox-platform-base:<平台语义化版本>`，例如 `nicklin9907/sandbox-platform-base:0.4.2`。
- 版本号语义：`<主>.<次>.<修订>`；镜像 tag 取 `base-image/Dockerfile` 的 `ARG BASE_VERSION`，手动发布输入的 `version` 必须与它的三个版本段完全一致。
- 基础镜像只通过 `.github/workflows/publish-base-image.yml` 的 `workflow_dispatch` 发布；只有显式勾选 `promote_latest` 才同时更新 `latest`，软件版本 tag 不会触发基础镜像发布。
- 0.2.0 的修订原因：废弃离线包机制（ADR 0008），镜像内不再携带依赖镜像 tar。
- 0.3.0 的修订原因：新增通用工具层（9 个包），构建口径从零网络改为联网 apt 拉包。
- 0.3.1 的修订原因：新增 OSC 1337 pwd 上报注入段（`/etc/bash.bashrc`）与两条 UTF-8 locale `ENV`。
- 0.4.0 的修订原因（minor bump）：新增 `cached-images` 缓存清单命令（`/usr/local/bin/cached-images`，镜像缓存清单轮任务 04）。
- 0.4.1 的修订原因（patch bump）：`cached-images` 命令行为变更——请求改为 `?format=text&tags=only` 表格视图、`--help` 逐字替换为新文本（三态退出码与引导回退语义不变）。
- 0.4.2 的修订原因（patch bump）：`cached-images` 正常态输出清理——表格仅表体（服务端去轻表头/尾注）且命令不再追加尾部引导行（引导约定只由 `--help` 承载）；三态退出码、`--noproxy` 与 5s/10s 封顶不变。
- docker 客户端版本固定为构建参数 `DOCKER_CLI_VERSION=29.6.2`，不写进 tag；版本不匹配时由使用者用 `--build-arg DOCKER_CLI_VERSION=...` 重建同一版本的镜像。
- 历史 tag `0.2.0`、`0.3.0`、`0.3.1`、`0.4.0`、`0.4.1` 只存在于开发机，未发布到 Docker Hub；`0.4.2` 已于 2026-12-10 首次发布。需要其它历史版本时由使用者自行 retag。

## 公开发布

公开仓库为 `nicklin9907/sandbox-platform-base`，只发布平台基础镜像，不发布已退役的官方默认全栈沙箱镜像。**截至 2026-12-10，Docker Hub 当前只有 `0.4.2` 一个 tag；`latest` 不存在。**

拉取指定版本：

```bash
docker pull nicklin9907/sandbox-platform-base:0.4.2
```

镜像 tag 取 `base-image/Dockerfile` 的 `ARG BASE_VERSION`，手动运行 `.github/workflows/publish-base-image.yml` 时输入要发布的 `version`；只有显式勾选 `promote_latest` 才更新 `latest`，软件版本 tag 不会触发基础镜像发布。**本次 `v0.4.2` 手动发布未执行 promote，因此 `latest` 当前不存在。**构建与推送只在 GitHub Actions：先构建并验证 `linux/amd64`，通过 `verify.sh` 与冒烟自检后，再推送 `linux/amd64` + `linux/arm64`。

如果 Docker CLI 与宿主 `dockerd` 版本不匹配，使用者自行重建：

```bash
docker build \
  --build-arg DOCKER_CLI_VERSION=29.6.2 \
  --build-arg BASE_VERSION=0.4.2 \
  -t nicklin9907/sandbox-platform-base:0.4.2 \
  base-image
```

- 历史 tag `0.2.0`、`0.3.0`、`0.3.1`、`0.4.0`、`0.4.1` 只存在于开发机，未发布到 Docker Hub；`0.4.2` 已发布。需要其它历史版本时由使用者自行 retag。

## 挂载点约定

| 路径 | 约定 | 说明 |
|------|------|------|
| `/var/run/docker.sock` | **固定挂载点** | 宿主守护进程套接字挂到这里；docker 客户端默认就找这个路径，用户无需设置 `DOCKER_HOST` |
| `/workspace` | 容器层工作目录 | 未挂载时，停止再启动会复用同一主容器及其文件。删除沙箱或从外部删除容器后，平台无法恢复这些文件。需要跨容器保留时，在创建沙箱时声明宿主目录挂载 |

Docker 套接字是唯一固定挂载。Dockerfile 无 `VOLUME` 指令，`docker image inspect` 的 `Volumes` 字段为空。平台不为 `/workspace` 新增卷或迁移文件。用户在创建沙箱时声明的宿主挂载源不随沙箱删除而回收。

运行示例（免 root 守护进程）：

```bash
# 套接字属主是守护进程用户、权限 0660，容器内需以 root 运行才能访问
docker run -it --rm \
  -v /run/user/<uid>/docker.sock:/var/run/docker.sock \
  nicklin9907/sandbox-platform-base:0.4.2
```

## 入口行为

`/entrypoint.sh` 的行为是固定的：

1. `docker` 命令不存在 → 打印一行含 `docker client missing` 的错误，**退出码 127**；
2. `docker` 命令存在 → `exec bash -i` 进入交互式 shell。

入口里**没有任何镜像加载逻辑**：依赖镜像由沙箱守护进程自己经统一镜像代理拉取
（代理环境变量由平台在守护进程单元里注入），沙箱内 `docker pull` 无需额外操作。

## 依赖镜像怎么来

不再随镜像分发，统一走代理：

- 平台在创建沙箱时确保统一镜像代理容器在跑并健康检查通过；
- 沙箱守护进程的 systemd 单元注入 `HTTPS_PROXY` / `HTTP_PROXY` / `NO_PROXY` / `SSL_CERT_FILE`；
- 沙箱内 `docker pull <镜像>` 自动经代理，命中代理缓存，不再反复从公网拉。

代理不可达时拉取直接失败（不降级直连），错误信息里会明确指出代理地址。

## 在默认镜像上叠加用户层

基础镜像就是普通底座，用户镜像直接 `FROM` 它：

```dockerfile
FROM nicklin9907/sandbox-platform-base:0.4.2

# 用户自己的层：代码、配置、其它工具
COPY ./app /opt/app
WORKDIR /opt/app
```

构建用户镜像时**不需要**重新拉取基础镜像（它已经在本地），但用户层自己的 `RUN` 若要下载内容，需要放开网络：

```bash
docker build -t my-sandbox:0.1.0 -f ./Dockerfile .
```

注意：

- 用户镜像里不要写 `VOLUME` 或预置挂载目标，挂载由用户在创建沙箱时声明。
- 若用户镜像里装了业务运行时（node / python / psql 等），那是用户层的责任，基础镜像本身不含这些；
- 基础镜像的入口脚本会被继承。若用户镜像要换入口，直接覆盖 `ENTRYPOINT`，但要保留「docker 客户端缺失时以 127 退出」的约定。

## 验证脚本

| 脚本 | 作用 | 依赖 |
|------|------|------|
| `verify.sh` | 镜像级判定：业务运行时缺席、**通用工具层在场**、无 volume 挂载点、`/workspace` 语义、入口脚本静态检查与入口行为、镜像内无离线包痕迹、**OSC 1337 注入段逐字节比对 + `bash -i` 功能判定 + `sh -i` 降级判定**、两条 locale ENV、**`cached-images` 命令硬约束（PATH / 纯 bash 零 jq / `--noproxy` / 5s+10s 封顶 / 缺凭据态退出码 / 帮助文本退出码表 / 拒连态 13 项 + 0.4.1 起 tags=only 表格视图与新帮助文本逐字关键行 3 项 + 0.4.2 起正常态零追加否定钉 1 项）**（共 65 项） | 宿主 docker 守护进程 |
| `verify-rootless.sh` | 免 root 守护进程联调：入口脚本行为、客户端与服务端版本一致性、镜像内无离线包目录 | 复用同目录 `rootless/` 的 00/01/04 脚本 |

```bash
cd base-image
./verify.sh                                   # 镜像级判定（默认 nicklin9907/sandbox-platform-base:0.4.2）
BASE_IMAGE=nicklin9907/sandbox-platform-base:0.4.2 ./verify-rootless.sh   # 免 root 联调（测完自动回收）
```

正常态 / 不可达态的「活后端」形态属真机验证（需服务端端点与受限令牌在场），不塞 `verify.sh`；`verify.sh` 里的不可达判定用零依赖的「拒连」形态（URL 指向本机必死端口）。实测数据见 [RESULTS.md](RESULTS.md)。

## 目录内容

| 文件 | 作用 |
|------|------|
| `Dockerfile` | 多阶段构建定义 |
| `entrypoint.sh` | 容器入口（纯 bash） |
| `cached-images` | 缓存清单命令源文件（0.4.0 新增，COPY 进镜像 `/usr/local/bin/`） |
| `verify.sh` | 镜像级判定脚本 |
| `verify-rootless.sh` | 免 root 守护进程联调脚本 |
| `rootless/` | 免 root 守护进程引导脚本（`common.sh` / `00-create-user.sh` / `01-start-dockerd.sh` / `04-cleanup.sh`）；原在重组前的 `platform/probe/rootless/`（该路径已随目录重组消失），2026-11-01 随探针目录退役一并迁入本目录 |
| `RESULTS.md` | 实测记录（体积、耗时、代理拉取对比、踩坑） |
