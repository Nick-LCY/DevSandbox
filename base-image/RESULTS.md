# 平台基础镜像 · 实测记录

## 0.4.2（当前版本）—— cached-images 纯表体输出（输出清理）

- 执行日期：2026-11-15
- 宿主：Ubuntu 26.04 LTS / Docker 客户端 + 服务端 **29.6.2**（宿主 root 守护进程）
- 镜像：`sandbox-platform/base:0.4.2`，image id `sha256:2ba55a32e5b70096528e7816a3cc4a8d5c8acacd4d88940322fd609b0edfdabd`
- 上游：镜像缓存清单轮的输出清理（用户拍板）：服务端 `tags=only` 渲染与本镜像 `cached-images` 正常态都只保留表格本体
- 提交：c49fcae（服务端 + 脚本 + bump + verify + 单测）、bcc2b9f（e2e + API.md + README）、f9b526f（审查收尾：spec 注释对齐 0.4.2 + 数据行断言补钉 + verify 11.17 引号卫生）

> **0.4.2 的变更原因（patch bump）**：`cached-images` 正常态输出清理——stdout 只保留
> 表格本体（列头 + 数据行）：服务端 `tags=only` 表格去轻表头行（已缓存镜像 N 条｜
> 清单生成时间）与表尾 SIZE 防误读尾注，脚本正常态去尾部「提示：…」追加
> （引导约定仅由 `--help` 文本承载，帮助文本逐字不变）；空清单仅列头行
> （docker images 同款语义）。退出码 0 / 2 / 3、`--noproxy '*'`、5s / 10s 封顶、
> 失败态提示语与缺省 `?format=text`（PRD 验收 10 载体）全部零改动。

### 一、构建与判定

| 项 | 实测 |
|----|------|
| 构建命令 | `docker build --build-arg DOCKER_CLI_VERSION=29.6.2 -t sandbox-platform/base:0.4.2 base-image` |
| verify.sh | **65 项全过**（64 + 新增 1 项：11.17 正常态零追加否定钉——静态断言脚本全文无「提示：拉依赖镜像前先查」GUIDE 追加 + `--help` 保留引导约定句） |
| 体积 | `docker image inspect .Size` **98,501,993 B ≈ 98.5 MB**（0.4.1 同口径 98,501,768 B，+225 B）；`docker images` 口径 384 MB 同级 |
| 镜像内一致性 | 镜像内 `/usr/local/bin/cached-images` sha256（`5fd4fe116740…`）与仓库 `base-image/cached-images` 逐字节一致；OCI label `org.opencontainers.image.version=0.4.2` |
| 全轮门禁 | 后端 pytest **436 全绿**；verify.sh **65 项全过**（11.17 否定钉：正常态零追加）；e2e **71 / 71**（12.3 分钟）；vitest **953** |

### 二、三态真机验证（源码起临时后端，生产零接触，验证后已清理）

临时实例同 0.4.1 口径：源码起临时后端（本轮 :18999）+ 测试数据根只读穿透真缓存（生产数据根零写入）；受限令牌 `sbxr_` 前缀；验证后测试资产全清，无残留监听与容器（`--rm` 自动回收）。

| 态 | 命令要点 | 输出 / 退出码 |
|----|----------|----------------|
| ① 正常（纯表体） | 容器起于 `base:0.4.2`，注入两 env | **纯表格本体（264 字节，仅列头 + 数据行，无轻表头 / SIZE 尾注 / 追加提示行）**；与端点 `?format=text&tags=only` 正文 **cmp 零差异**；**stderr 0 字节**；**rc=0** |
| ② 缺凭据 | 两 env 全缺（镜像不预置，`docker run` 不透传宿主 env） | 一行中文提示（含「回退正常拉取」引导）；**rc=2**（不变） |
| ③ 拒连 | URL 指向无监听端口 | 中文提示；**rc=3**（不变） |
| 跨 TTL | 首次拉取后隔 **65 秒**（> 60s TTL）再拉 | 表体**逐字一致**——0.4.2 起 tags=only 正文无任何动态行（生成时间已迁出表格），e2e 跨 TTL 归一化逻辑据此删除 |
| 帮助 | `cached-images --help` | 与定稿**逐字节一致**（**642 字节**）；rc=0 |

正常态输出样例与空清单（仅列头行）形态见 `base-image/README.md` 0.4.2 专章；生成时间与 SIZE 防误读口径的去向见 `apps/web/backend/API.md` 第 17 章。

## 0.4.1 —— cached-images 表格视图（tags=only）

- 执行日期：2026-11-15
- 宿主：Ubuntu 26.04 LTS / Docker 客户端 + 服务端 **29.6.2**（宿主 root 守护进程）
- 镜像：`sandbox-platform/base:0.4.1`，image id `sha256:33eb5293599a25a0f75703e67da1dde18eef3f548416fb23353a9e7d479e5b13`
- 上游：镜像缓存清单轮后的小增强（用户拍板）：服务端 `?tags=only` 过滤与 docker images 风格表格（apps/web/backend），本镜像的 `cached-images` 消费该视图

> **0.4.1 的变更原因（patch bump）**：`cached-images` 命令行为变更——请求 URL 改为
> `?format=text&tags=only`（tag-only 视图的 docker images 风格表格，服务端预渲染，
> 仍然零解析零 jq）；`--help` 逐字替换为新文本（三态与退出码语义 0 / 2 / 3 不变，
> 失败态提示语引导回退不变，正常态尾部引导语不变）。其余镜像内容零变化。

### 一、构建与判定

| 项 | 实测 |
|----|------|
| 构建命令 | `docker build --build-arg DOCKER_CLI_VERSION=29.6.2 -t sandbox-platform/base:0.4.1 base-image` |
| 构建耗时（墙钟） | **0.4 秒**（增量：全部层与 0.4.0 共用缓存，仅 cached-images COPY 层与 LABEL 重落） |
| verify.sh | **64 项全过**（61 + 新增 3 项：新帮助文本逐字关键行 / 旧帮助文本退役否定钉 / tags=only 表格消费形态；11.7 更新为 `?format=text&tags=only` + Bearer） |
| 体积 | `docker image inspect .Size` **98,501,768 B ≈ 98.5 MB**（0.4.0 同口径 98,501,992 B，-224 B：命令脚本与注释字数变化）；`docker images` 口径 384 MB 同级 |

### 二、三态真机验证（源码起临时后端，生产零接触，验证后已清理）

临时实例：`SANDBOX_PLATFORM_HOME=/tmp/sbx-041-test-home SANDBOX_CONSOLE_HOST=172.17.0.1 SANDBOX_CONSOLE_PORT=28799 uv run --no-sync --project apps/web/backend python -m sandbox_console`——测试数据根下 **registry-proxy 以符号链接指向真实缓存子树**（扫描器只读穿透符号链接，生产数据根零写入），本机真缓存 29 条目中带标签 3 条（`astral-sh/uv:0.13.7`、`library/python:3.11-slim`、`library/python:3.12-slim`）；绑 docker0 网桥 IP（不对 LAN 暴露）；受限令牌取自测试凭据文件（`sbxr_` 前缀）。耗时含容器创建启动。

| 态 | 命令要点 | 输出 / 退出码 / 耗时 |
|----|----------|----------------------|
| ① 正常（表格视图） | 容器起于 `base:0.4.1`，注入两 env；**额外注入死代理变量**（`HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` 指向 `dead.proxy.local:9`、`NO_PROXY=`）→ 仍成功，实证 `--noproxy '*'` 生效 | docker images 风格表格 3 行 + 轻表头 + SIZE 尾注 + 尾部引导语一行；**rc=0**；**1190ms**；输出与端点 `?format=text&tags=only` 正文逐字一致（仅多空一行 + 引导语） |
| ② 缺凭据 | 两 env 全缺（镜像不预置，`docker run` 不透传宿主 env） | 一行中文提示（含「回退正常拉取」引导）；**rc=2**；**302ms** |
| ③ 拒连 | URL 指向 `http://172.17.0.1:28798`（无监听） | 中文提示（curl rc=7）；**rc=3**；**285ms** |
| ③ HTTP 错误（降级态） | URL 正常、令牌错误（`sbxr_wrong_token_value` → 401） | 中文提示（`--fail` → curl rc=22）；**rc=3**；**302ms**——对应令牌轮换后旧令牌失效的降级口径 |
| 帮助 | `cached-images --help` | 新文本与用户拍板定稿**逐字节一致**（`diff` 全等比对通过）；rc=0 |

正常态表格原文（3 行真数据）：

```text
已缓存镜像 3 条（表格 3 行）｜ 清单生成时间：2026-11-15T13:31:01Z
IMAGE                     ID            SIZE    CACHED TIME
astral-sh/uv:0.13.7       96f40d3904aa  19.3MB  2026-11-06 15:35:14
library/python:3.11-slim  65bd3d9f1d7f  45.6MB  2026-11-06 15:34:48
library/python:3.12-slim  5e2bdb1b0d54  43.3MB  2026-11-12 14:33:22
SIZE 为拉取该条所需链字节，条目间共享 blob，不可求和当缓存占用
```

清理：临时后端（uv / python 子进程与监听）、测试数据根与日志全部删除，无残留监听与容器（`--rm` 自动回收）。

## 0.4.0 —— cached-images 缓存清单命令

- 执行日期：2026-11-15
- 宿主：Ubuntu 26.04 LTS / Docker 客户端 + 服务端 **29.6.2**（宿主 root 守护进程）
- 镜像：`sandbox-platform/base:0.4.0`，image id `sha256:5e30e1976943b107a2ecc50e827d868b147e5a2769306b00f10f43083ee028da`
- 上游：镜像缓存清单轮任务 04（[[tasks/registry-cache-manifest/04-base-image-cached-images.md|任务书]]）；端点与受限令牌由任务 02/03 交付

> **0.4.0 的变更原因**：新增 `cached-images`（`/usr/local/bin/`）：curl 拉服务端预渲染文本（`?format=text`）直接输出，零 jq、零 JSON 解析；显式 `--noproxy '*'`（沙箱 env 有代理变量，平台后端不走镜像代理）；连接 5s / 总 10s 封顶；三态退出码 0 / 2 / 3（两个失败态不同、写进 `--help`），任何失败态不阻塞、引导回退正常拉取。

### 一、构建与判定

| 项 | 实测 |
|----|------|
| 构建命令 | `docker build --build-arg DOCKER_CLI_VERSION=29.6.2 -t sandbox-platform/base:0.4.0 base-image` |
| 构建耗时（墙钟） | **1.8 秒**（增量：底座 / docker 客户端 / apt 层与 0.3.1 共用缓存，仅新增 COPY 层） |
| verify.sh | **61 项全过**（48 + 新增 13 项 cached-images 判定） |
| 体积 | 384 MB（与 0.3.1 同级；新增命令脚本约 4.8 kB） |

### 二、三态真机验证（源码起临时后端，生产零接触，验证后已清理）

临时实例：`SANDBOX_PLATFORM_HOME=/tmp/sbx-04-test-home SANDBOX_CONSOLE_HOST=172.17.0.1 SANDBOX_CONSOLE_PORT=28799 uv run --project apps/web/backend python -m sandbox_console`——测试数据根（无缓存目录 → 端点回 0 条空清单 + 空态文案）、绑 docker0 网桥 IP（不对 LAN 暴露）、受限令牌取自测试凭据文件 `cache-images-token.json`（`sbxr_` 前缀）。耗时含容器创建启动。

| 态 | 命令要点 | 输出 / 退出码 / 耗时 |
|----|----------|----------------------|
| ① 正常 | 容器起于 `base:0.4.0`，注入两 env；**额外注入死代理变量**（`HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` 指向 `dead.proxy.local:9`、`NO_PROXY=`）→ 仍成功，实证 `--noproxy '*'` 生效 | 清单原文（0 条 + 空态文案）+ 尾部引导语一行；**rc=0**；**480ms** |
| ② 缺凭据 | 两 env 全缺（镜像不预置，`docker run` 不透传宿主 env） | 一行中文提示（含「回退正常拉取」引导）；**rc=2**；**452ms** |
| ② 补充 | 仅 URL 在场缺 token / token 为空串 | 均一行中文提示；**rc=2**（任一缺失即缺凭据，空串同口径） |
| ③ 拒连 | URL 指向 `http://172.17.0.1:28798`（无监听） | 中文提示（curl rc=7）；**rc=3**；**842ms** |
| ③ 超时封顶 | URL 指向监听但不回包的假端点（`28797`） | 中文提示（curl rc=28）；**rc=3**；**10470ms ≈ max-time 10s 封顶**（含 ~0.5s 容器启动） |
| ③ HTTP 错误（降级态） | URL 正常、令牌错误（`sbxr_wrong_token_value` → 401） | 中文提示（`--fail` → curl rc=22）；**rc=3**；**406ms**——对应令牌轮换后旧令牌失效的降级口径 |
| 帮助 | `cached-images --help` | 用法 + 三态退出码表（0 / 2 / 3）+ 引导约定；rc=0 |

清理：临时后端（uv / python 子进程）、假端点 socket、测试数据根与日志全部删除，无残留监听与容器（`--rm` 自动回收）。

## 0.3.1 —— OSC 1337 pwd 上报注入 + UTF-8 locale

- 执行日期：2026-11-13
- 宿主：Ubuntu 26.04 LTS / 内核 7.0.0-38-generic / cgroup v2
- Docker：客户端 + 服务端 **29.6.2**（宿主 root 守护进程），存储驱动 `overlayfs`（containerd 快照器）
- 镜像：`sandbox-platform/base:0.3.1`，image id `sha256:51c34d2c512cb0ce7dcd0e23bf8cceaf12888ae5723a26fc7972b08eb66aba53`
- 上游依赖：[[tasks/file-pane-obsidian/01-prototype-osc-loop.md|任务 01 打样轮]]（注入写法的真沙箱实测定稿，本轮逐字照抄）

> **0.3.1 的变更原因**：两件事一起 bump——
> ① `/etc/bash.bashrc` **末尾追加** OSC 1337 pwd 上报注入段（交互式非登录 shell 生效）；
> ② Dockerfile 新增两条 `ENV`：`LANG=C.UTF-8` 与 `LC_ALL=C.UTF-8`（容器内 locale 原本处于未定义态）。

### 一、构建

| 项 | 实测 |
|----|------|
| 构建命令 | `docker build --build-arg DOCKER_CLI_VERSION=29.6.2 -t sandbox-platform/base:0.3.1 base-image` |
| 构建耗时（墙钟） | **1.7 秒**（增量：底座层与 docker 客户端层与 0.3.0 共用缓存，只有新增的注入层与 ENV/LABEL 重新落层） |
| 其中注入层 | 0.2 秒（`RUN printf … >> /etc/bash.bashrc`） |
| 构建结果 | 成功（BuildKit，联网构建） |

### 二、体积

| 口径 | 0.3.0 | 0.3.1（当前） | 变化 |
|------|------|------|------|
| `docker image inspect .Size`（验收口径） | 98,494,563 B = 98.5 MB | **98,496,943 B = 98.5 MB** | **+2,380 B** |
| `docker history` 分层（自顶向下） | — | 见下表 | 新增 1 个 12.3 kB 层（注入段） |

`docker history`（0.3.1，自顶向下）：

| 层 | 0.3.1 |
|----|-------|
| `ENTRYPOINT ["/entrypoint.sh"]` | 0 B |
| `WORKDIR /workspace` | 4.1 kB |
| **`RUN` bashrc 注入段（OSC 1337）** | **12.3 kB** |
| `RUN` 入口脚本可执行位 + `/workspace` 目录权限 | 12.3 kB |
| `COPY entrypoint.sh` | 8.19 kB |
| `COPY` docker 客户端二进制 | 42.5 MB |
| `ENV LC_ALL=C.UTF-8` / `ENV LANG=C.UTF-8` | 0 B / 0 B（ENV 不占层体积） |
| `LABEL` / `ARG` | 0 B |
| `RUN` apt 通用工具层（9 包） | 157 MB |
| debian:bookworm-slim 底座 | 85.3 MB |

### 三、注入段的最终形态

`/etc/bash.bashrc` **末尾追加**（原 58 行一字不改，追加后 62 行）：

```bash
# ---- 平台注入：OSC 1337 pwd 上报（交互式非登录 shell 生效）----
# 单引号是关键：$(pwd) 留到画提示符时才求值；写成双引号会把路径冻死。
export PS1="$PS1"'\[\e]1337;CurrentDir=$(pwd)\a\]'
```

**Dockerfile 层面的转义处理**（关键点：容器内落盘的就是上面那行**原文**）：

- 用 `printf '%s\n' <参数…> >> /etc/bash.bashrc` 逐行追加，**不用 `echo`**（dash 的 `echo` 会解释 `\e` 等反斜杠转义，会把行内容改坏）；`printf` 的 `%s` **不解释参数里的反斜杠序列** ⇒ `\e` / `\a` / `\[` / `\]` 原样落盘；
- 行内需要出现**单引号**（`$(pwd)` 必须留在单引号里才能延迟求值），Dockerfile 的 `RUN` 又必须经 `/bin/sh -c` ⇒ 用 shell 的 **`'\''` 拼接技巧**写出：`'export PS1="$PS1"'\''\[\e]1337;CurrentDir=$(pwd)\a\]'\'''`；
- 整行在 `RUN` 里**全程处于单引号内** ⇒ `$(pwd)` 与 `"$PS1"` 在构建期**不被求值**，落盘的就是定稿原文；
- **追加在末尾**是必须的：Debian 的 `/etc/bash.bashrc` 顶部有非交互守卫（`[ -z "$PS1" ] && return`），非交互 shell 读到那里就返回 ⇒ 注入**只对会画提示符的交互式非登录 shell 生效**（这正是想要的效果）。

### 四、判定结果

#### `verify.sh`（镜像级，宿主 root 守护进程）：**48 项全通过**（42 项原有 + 6 项新增）

| 判定组 | 项数 | 结果 |
|--------|------|------|
| 0～9. 原有判定组（镜像存在 / 基础命令 / 业务运行时缺席 / 无 volume 挂载点 / `/workspace` 语义 / 入口脚本静态检查 / 无离线包痕迹 / 入口行为 / 通用工具层） | **42** | 通过（逐项与 0.3.0 一致） |
| 10.1 `OSC 1337 注入段在 /etc/bash.bashrc 末尾`（末行逐字节比对定稿原文） | 1 | 通过 |
| 10.2 `OSC 1337 注入为追加（原有 PS1 保留）` | 1 | 通过 |
| 10.3 `bash -i 实测上报 OSC 1337 CurrentDir`（功能判定） | 1 | 通过（载荷 `CurrentDir=/workspace`） |
| 10.4 `sh -i 自然降级：不产生 OSC 序列` | 1 | 通过（0 条 OSC，输出无污染） |
| 10.5 `ENV LANG=C.UTF-8` | 1 | 通过 |
| 10.6 `ENV LC_ALL=C.UTF-8` | 1 | 通过 |
| **合计** | **48** | **不通过 0 项** |

> 判定总数口径：0.3.0 的 **42 项** + 本轮新增 **6 项** = **48 项**（与 0.3.0 当年「35 项 − 2 条被删的否定断言 + 9 条新增 = 42 项」同一套路：镜像内容变了，判定脚本跟着长）。

#### 镜像内实测证据

`bash -i` 的 OSC 序列（`xxd` 实测，`BEL` 终止）：

```
00000080: 3a2f 776f 726b 7370 6163 6523 201b 5d31  :/workspace# .]1
00000090: 3333 373b 4375 7272 656e 7444 6972 3d2f  337;CurrentDir=/
000000a0: 776f 726b 7370 6163 6507 6578 6974 0a65  workspace.exit.e
```

即 `ESC ] 1337 ; CurrentDir = /workspace BEL`（`1b 5d 31 33 33 37 3b … 07`）——与 01 轮真沙箱捕获的字节**完全同形**。

`bash -i` 内 `cd /tmp` 后，下一条 OSC 即变为 `CurrentDir=/tmp`（路径随 `cd` 实时更新 ⇒ `$(pwd)` 确实延迟求值）。

`sh -i`（`/bin/sh` → dash）：**0 条 OSC**，输出干净（`sh: 0: can't access tty; job control turned off` 是无 tty 的正常噪声，不是 bashrc 污染）。

locale：`bash -c 'echo "$LANG|$LC_ALL"'` ⇒ `C.UTF-8|C.UTF-8`。

### 五、踩坑清单

1. **镜像里的 `echo` 不能用来写带反斜杠的行**：dash 的 `echo` 会解释 `\e` / `\a` 等转义序列 ⇒ 写 OSC 注入行会把内容改坏。必须用 `printf '%s\n'`（`%s` 不解释参数里的反斜杠）。
2. **行内单引号在 Dockerfile 的 `RUN` 里要转**：`RUN` 经 `/bin/sh -c`，行内既要保留单引号又要不被展开，用 `'\''` 拼接技巧最省事；**不要**为了省事改成双引号（`$(pwd)` 会被冻死，与 01 轮证伪的写法同型）。
3. **注入必须追加在 `/etc/bash.bashrc` 末尾**：文件顶部的非交互守卫决定了「追加在中间」也会被后面的内容影响、「追加在末尾」才是确定生效的位置。
4. **`verify.sh` 里断言注入行时不能直接用 `grep "^PS1="`**：Debian 的 `PS1` 定义是**缩进两格**的（`  PS1='${debian_chroot:+($debian_chroot)}\u@\h:\w\$ '`），要用 `grep -cE` 匹配「行首可选空白 + `PS1=`」。
5. **镜像内跑 `bash -i` 会带两条噪声**：`bash: cannot set terminal process group` 与 `bash: no job control in this shell`（无 tty 时的正常提示，**不是** bashrc 污染）；判定里按 `1337;CurrentDir=` 子串匹配，不受噪声影响。

---

## 0.3.0 —— 通用工具层

- 执行日期：2026-10-31
- 宿主：Ubuntu 26.04 LTS / 内核 7.0.0-38-generic / cgroup v2
- Docker：客户端 + 服务端 **29.6.2**（宿主 root 守护进程），存储驱动 `overlayfs`（containerd 快照器）
- 免 root 守护进程：复用 `platform/probe/rootless/` 的 00/01/04 脚本（2026-11-01 随探针目录退役迁至 platform/base-image/rootless/，脚本内容零改动）
- 镜像：`sandbox-platform/base:0.3.0`，image id `sha256:d8167c121c69d85a525ce7b66a1665554c9a6c7385967efa1d7a9e6d6ba87102`
- 统一镜像代理：`rpardini/docker-registry-proxy:0.8.0`（沿用现有实例，本轮未改动代理）

> **0.3.0 的变更原因**：新增通用工具层——9 个通用工具包（git / openssh-client / vim / curl / ca-certificates / unzip / xz-utils / procps / less）随镜像预装。
> 代价是构建口径从「所有 RUN 不触网 + 构建显式带 `--network=none`」改为「构建期联网 apt 拉包」，镜像体积相应增长。

### 一、构建

| 项 | 实测 |
|----|------|
| 构建命令 | `docker build --build-arg DOCKER_CLI_VERSION=29.6.2 -t sandbox-platform/base:0.3.0 platform/base-image` |
| 构建耗时（墙钟） | **18 秒** |
| 其中 apt 拉包层 | 12.6 秒（`apt-get update` + `apt-get install --no-install-recommends` + 清索引，同一 `RUN` 层） |
| 其中导出镜像层 | 4.8 秒 |
| 构建结果 | 成功（BuildKit，联网构建） |

### 二、体积

| 口径 | 0.2.0 | 0.3.0（当前） | 变化 |
|------|------|------|------|
| `docker image inspect .Size`（验收口径） | 47,693,426 B = 47.7 MB | **98,494,563 B = 98.5 MB** | **+50,801,137 B（+106.5%）** |
| `docker history` 分层合计（未压缩口径） | 134,033,191 B = 134.0 MB | 298,659,623 B = 298.7 MB | +164,626,432 B（+122.9%） |

体积增长全部来自新增的 apt 通用工具层（未压缩 164.6 MB，压缩后净增 50.8 MB）；底座层与 docker 客户端层与 0.2.0 **共用同一层**（层摘要 `sha256:44a87794…` 与 `sha256:8e446bd1…`），未重复占用。

### 三、分层（`docker history`，自顶向下）

| 层 | 0.3.0 | 0.2.0 |
|----|-------|-------|
| `ENTRYPOINT ["/entrypoint.sh"]` | 0 B | 0 B |
| `WORKDIR /workspace` | 4,198 B（4.1 kB） | 4,198 B |
| `RUN` 入口脚本可执行位 + `/workspace` 目录权限 | 12,595 B（12.3 kB） | 12,595 B |
| `COPY entrypoint.sh` | 8,386 B（8.19 kB） | 8,386 B |
| `COPY` docker 客户端二进制（静态 Go） | 44,564,480 B（42.5 MB） | 44,564,480 B |
| `LABEL` / `ARG` | 0 B | 0 B |
| **`RUN` apt 通用工具层（9 包）** | **164,626,432 B（157 MB）** | 无此层 |
| debian:bookworm-slim 底座 | 89,443,532 B（85.3 MB） | 89,443,532 B |
| 分层合计（未压缩） | 298,659,623 B（298.7 MB） | 134,033,191 B（134.0 MB） |

> `docker history` 报的是各层**未压缩**大小，`docker image inspect .Size` 报的是**压缩后**总量，两者口径不同，不可直接相加对比。

### 四、判定结果

#### `verify.sh`（镜像级，宿主 root 守护进程）：42 项全通过

| 判定组 | 项数 | 结果 |
|--------|------|------|
| 0. 镜像存在 | 1 | 通过 |
| 1. 基础命令存在：bash、docker 客户端、`docker --version` 有版本输出 | 3 | 通过 |
| 2. 业务运行时缺席：node、npm、pnpm、python3、python、psql、pg_config、mc、minio、postgres、jq | 11 | 通过（11 项均未安装；git 与 curl 的否定断言已删除，改由第 9 段正向断言） |
| 3. 不内置 volume 挂载点：`inspect .Config.Volumes` 为 `null`、容器内只有 `/proc` `/sys` `/dev` `/etc` 标准挂载 | 2 | 通过 |
| 4. `/workspace` 便捷空目录：是目录、是空目录、可写、不是挂载点、权限位 1777 | 5 | 通过 |
| 5. 入口脚本静态检查：`/entrypoint.sh` 存在、只依赖 bash 与 docker | 2 | 通过 |
| 6. 镜像内无离线包痕迹：无 `/opt/deps`、无 `load-deps.sh` / `fetch-deps.sh` / `images.list`、全盘无 `.tar` 类文件、入口脚本无加载逻辑、镜像根目录清单 | 7 | 通过 |
| 7. 入口行为：docker 缺失 → 输出含 `docker client missing` 且退出码 127 | 1 | 通过 |
| 8. 入口行为：docker 存在 → 进入交互式 bash，退出码 0 | 1 | 通过 |
| 9. **通用工具层在场**：git / openssh-client / vim / curl / unzip / xz-utils / procps / less / ca-certificates | 9 | 通过（逐包断言 `dpkg-query` 查得到版本 + 命令在 PATH；ca-certificates 断言证书文件存在） |
| **合计** | **42** | **不通过 0 项** |

判定总数口径：35 项原有判定 − 2 条被删的否定断言（git / curl） + 9 条新增判定 = **42 项**，与上表逐段相加一致，实测 **不通过 0 项**。

#### `verify-rootless.sh`（真实免 root 守护进程）：5 项全通过（+ 6 项回收校验）

| 判定 | 结果 |
|------|------|
| 入口脚本进入交互式 bash（容器保持运行） | 通过 |
| 容器内 docker 客户端可访问守护进程 | 通过 |
| 镜像内无 `/opt/deps` 离线包目录 | 通过 |
| 容器内 client=29.6.2 == server=29.6.2 | 通过 |
| 客户端版本 == 宿主 root 守护进程版本 29.6.2 | 通过 |
| 回收：容器删除、用户与子 ID 段清除、用户级单元删除、运行时目录回收 | 通过（6 项） |

测完确认脚本自建资源已全部回收：探针用户 `sandboxprobe` 已删除、`/tmp/rootless-probe` 已清理、`/run/user/<uid>` 已回收、测试容器已删除。

### 五、踩坑清单

1. **免 root 探针的用户总线存在竞态**：`01-start-dockerd.sh` 开启 linger 后只等 `/run/user/<uid>` 目录出现，
   不等用户总线套接字就绪，紧接着的 `systemctl --user daemon-reload` 会报
   `Failed to connect to user scope bus via local transport: Connection refused`。
   首次跑失败后重跑即通过（此时 `user@<uid>.service` 与 `/run/user/<uid>/bus` 已就绪）。
   这是探针脚本的时序问题，与基础镜像内容无关。
2. **`--network=none` 口径作废**：apt 必须联网，构建命令不能带 `--network=none`。
   离线环境只能继续用 `sandbox-platform/base:0.2.0`。
3. **包名与命令名不是一一对应**：`openssh-client` 提供 `ssh`、`xz-utils` 提供 `xz`、`procps` 提供 `ps`，
   `ca-certificates` 不提供命令而提供 `/etc/ssl/certs/ca-certificates.crt`——判定脚本按「包→命令」映射表逐条断言。
4. **apt 层的位置有讲究**：通用工具层放在 `FROM ${BASE_IMAGE} AS base` 之后、`ARG DOCKER_CLI_VERSION` 重新声明之前，
   这样客户端版本变化只会让其后的层失效，升级 docker 客户端不必重跑 apt。

---

## 0.2.0 实测记录（历史留档）

- 执行日期：2026-10-29
- 宿主：Ubuntu 26.04 LTS / 内核 7.0.0-38-generic / cgroup v2
- Docker：客户端 + 服务端 **29.6.2**（宿主 root 守护进程），存储驱动 `overlayfs`（containerd 快照器）
- 免 root 守护进程：复用 `platform/probe/rootless/` 的 00/01/04 脚本（2026-11-01 随探针目录退役迁至 platform/base-image/rootless/，脚本内容零改动）
- 镜像：`sandbox-platform/base:0.2.0`，image id `sha256:c89ed16c11a7f8aef0514b900b1febaaeb8ce9825b3b2bb51d0ab1dfd9a50611`
- 统一镜像代理：`rpardini/docker-registry-proxy:0.8.0`
  （digest `sha256:fe958e7a4b7ef01a646d903347a0522b6a9065b44b451c5ef87eb4b6b0f3d770`）

> **0.2.0 的变更原因**：废弃离线包机制（ADR 0008）——依赖镜像与一切外部镜像统一经宿主统一镜像代理缓存拉取，
> 基础镜像不再随依赖镜像膨胀，也不再被依赖版本绑死发布节奏。

---

## 一、体积

### 基础镜像

| 口径 | 0.1.0（已废弃离线包） | 0.2.0（当前） | 变化 |
|------|------|------|------|
| `docker image inspect .Size`（验收口径） | 534,391,230 B = 534.4 MB | **47,693,426 B = 47.7 MB** | **−91.1%** |
| 其中依赖镜像离线包层 | 490 MB | 0 | 全部移除 |

0.2.0 分层构成（`docker history`，未压缩）：

| 层 | 体积 |
|----|------|
| debian:bookworm-slim 底座 | 4.6 MB（与 0.1.0 同底座，共用层） |
| docker 客户端二进制（静态 Go） | 42.5 MB |
| 入口脚本 + 目录权限 | 12.5 kB |

> 旧镜像 `sandbox-platform/base:0.1.0`（534.4 MB）仍保留在宿主上，存量沙箱镜像仍引用它；本轮不重建。

### 依赖镜像离线包

已全部移除：不再有 `deps/images/*.tar`（原 489.5 MB）、不再有 `load-deps.sh` / `fetch-deps.sh`、
镜像内不再有 `/opt/deps` 目录。

---

## 二、判定结果

### `verify.sh`（镜像级，宿主 root 守护进程）：35 项全通过

| 判定组 | 结果 |
|--------|------|
| 镜像存在；bash / docker 客户端存在；`docker --version` 有版本输出 | 通过 |
| 业务运行时缺席：node、npm、pnpm、python3、python、psql、pg_config、mc、minio、postgres、git、curl、jq | 通过（13 项均未安装） |
| 无 `VOLUME` 指令，`inspect .Config.Volumes` 为 `null`；容器内只有 `/proc` `/sys` `/dev` `/etc` 标准挂载 | 通过 |
| `/workspace` 是空目录、可写、非挂载点、权限 1777 | 通过 |
| `/entrypoint.sh` 存在，静态检查无业务运行时调用 | 通过 |
| **镜像内无离线包痕迹**：无 `/opt/deps`、无 `load-deps.sh` / `fetch-deps.sh` / `images.list`、全盘无 `.tar` 类文件、入口脚本无加载逻辑 | 通过（5 项） |
| docker 缺失 → 输出含 `docker client missing` 且退出码 127 | 通过 |
| docker 存在 → 进入交互式 bash，退出码 0 | 通过 |

### `verify-rootless.sh`（真实免 root 守护进程）：5 项全通过（+ 6 项回收校验）

| 判定 | 结果 |
|------|------|
| 入口脚本进入交互式 bash（容器保持运行） | 通过 |
| 容器内 docker 客户端可访问守护进程 | 通过 |
| 镜像内无 `/opt/deps` 离线包目录 | 通过 |
| 容器内 client=29.6.2 == server=29.6.2 | 通过 |
| 客户端版本 == 宿主 root 守护进程版本 29.6.2 | 通过 |
| 回收：容器删除、用户与子 ID 段清除、用户级单元删除、运行时目录回收 | 通过（6 项） |

---

## 三、统一镜像代理实测（核心验收）

### 代理版本与配置

| 项 | 取值 | 依据 |
|----|------|------|
| 代理镜像 | `rpardini/docker-registry-proxy:0.8.0` | 上游稳定版（多架构）；`:latest` 是 master 构建，不用于生产 |
| 镜像 digest | `sha256:fe958e7a4b7ef01a646d903347a0522b6a9065b44b451c5ef87eb4b6b0f3d770` | Docker Hub registry API 返回的 `docker-content-digest` |
| 监听 | 宿主 `127.0.0.1:3128` → 容器 3128 | 上游只暴露 3128；绑回环不对外 |
| 必填环境变量 | `REGISTRIES="docker.io ghcr.io quay.io gcr.io registry.k8s.io"` | 上游拦截清单；docker.io 由上游内置（`registry-1.docker.io` / `auth.docker.io`） |
| 其它环境变量 | `ENABLE_MANIFEST_CACHE=true` | 上游默认 false；开启后 manifest 也缓存，Docker Hub 限流友好 |
| 其它环境变量 | `DISABLE_IPV6=true` | 容器无 IPv6 出口，避免 resolver 返回 AAAA 导致 CONNECT 失败；该值只在容器创建时影响 `resolvers.conf` 生成 |
| 卷 | `/var/lib/sandbox-platform/registry-proxy/cache` → `/docker_mirror_cache`；`/var/lib/sandbox-platform/registry-proxy/ca` → `/ca` | 上游约定；两个卷都必须持久化 |
| CA 证书 | `/ca/ca.crt`（同时经 `http://127.0.0.1:3128/ca.crt` 提供） | 上游 entrypoint 生成 |
| CA 私钥 | `/ca/ca.key`，权限 **0600** | 平台在代理就绪后显式收紧 |
| 健康检查 | TCP 连 `127.0.0.1:3128` + HTTP 取 `/ca.crt` 拿到证书 | 两项都通过才算健康 |

> **2026-12-09 变更注记**：代理默认白名单后来追加 `mcr.microsoft.com`，当前默认配置已包含该项；但本轮（2026-10-29）实测未覆盖 MCR 拉取，实测只覆盖了 Docker Hub 的 `busybox` 等镜像。本表的五项清单保持历史实测值，不代表 MCR 已完成实测。

沙箱侧注入（`systemd` 用户单元）：

```
Environment=HTTPS_PROXY=http://127.0.0.1:3128
Environment=HTTP_PROXY=http://127.0.0.1:3128
Environment=NO_PROXY=localhost,127.0.0.1,::1
Environment=SSL_CERT_FILE=/home/sandbox-<name>/.config/sandbox-platform/registry-proxy-ca-bundle.crt
```

`SSL_CERT_FILE` 指向**合并 CA 束**：宿主系统 CA 束（120 份根证书）+ 代理 CA（1 份），共 121 份，
属主沙箱用户、权限 0644。只放代理 CA 会让沙箱内非代理目标的 TLS 全部失败，故必须合并。

### a) 用 base:0.2.0 创建沙箱

```
$ sandboxctl create proxy-lab --image sandbox-platform/base:0.2.0 --command "sleep infinity"
INFO sandbox_platform.proxy：镜像代理已就绪：http://127.0.0.1:3128
INFO sandbox_platform.userspace：创建系统用户：sandbox-proxy-lab
INFO sandbox_platform.proxy：已安装合并 CA 束：/home/sandbox-proxy-lab/.config/sandbox-platform/registry-proxy-ca-bundle.crt（属主 sandbox-proxy-lab）
沙箱 proxy-lab 创建完成
```

平台自建镜像（`sandbox-platform/` 前缀）由宿主导出注入沙箱守护进程，不走代理下载。

### b) 沙箱内首次拉取（缓存未命中）

```
$ docker exec sandbox-proxy-lab docker pull busybox:1.37
Digest: sha256:a7dbc319b1438115a207e11930dc4bb3e643dcb3ec0bdd694bb36cd8fad289ec
Status: Downloaded newer image for busybox:1.37
首次拉取耗时：15.25 秒
```

代理缓存目录随即出现该镜像的 blob（8 个文件，共 2.3 MB）：

```
2212597  /var/lib/sandbox-platform/registry-proxy/cache/f/2c/f680048c00822b67682fe0c4b94a22cf   ← busybox 根层
10573    .../3/ba/52e0d56d97fb8bf512c634641e08cba3
10506    .../2/4a/7059f52a8c5d2ee53bb6bd0d116ae4a2
3064     .../8/12/790da5fa08ef1780d822fa3d70a1c128
1650     .../c/5c/40f919db829f46b7107b667d7c9c65cc
```

代理访问日志里对应记录为 `MISS`。

### c) 删除沙箱 → 重建 → 再拉同一镜像（命中缓存）

```
$ sandboxctl delete proxy-lab --yes && sandboxctl create proxy-lab --image sandbox-platform/base:0.2.0 …
$ docker exec sandbox-proxy-lab docker pull busybox:1.37
Status: Downloaded newer image for busybox:1.37
第二次拉取耗时：3.44 秒
```

代理访问日志（manifest 与全部 blob 均为 `HIT`）：

```
"upstream_cache_status":"HIT","method":"HEAD","uri":"/v2/library/busybox/manifests/1.37"
"upstream_cache_status":"HIT","method":"GET","uri":"/v2/library/busybox/manifests/sha256:a7dbc319…"
"upstream_cache_status":"HIT","method":"GET","uri":"/v2/library/busybox/blobs/sha256:30ecbe15…"
"upstream_cache_status":"HIT","method":"GET","uri":"/v2/library/busybox/blobs/sha256:9177639f…"
"upstream_cache_status":"HIT","method":"GET","uri":"/v2/library/busybox/blobs/sha256:68fe9bff…"
```

**两次拉取耗时对比：15.25 秒（MISS，走外网） → 3.44 秒（HIT，走本地缓存），约 4.4 倍提速。**
第二次仍非零耗时，因为 Docker Hub 的 token 协商与 manifest 拉取要走一遍代理转发。

### d) 停掉代理后再拉（验证无降级语义）

```
$ docker stop sandbox-platform-registry-proxy
$ docker exec sandbox-proxy-lab docker pull busybox:1.36
Error response from daemon: failed to resolve reference "docker.io/library/busybox:1.36":
  failed to do request: Head "https://registry-1.docker.io/v2/library/busybox/manifests/1.36":
  proxyconnect tcp: dial tcp 127.0.0.1:3128: connect: connection refused
失败耗时：0.09 秒
```

错误信息直接点名代理地址与拒绝原因，**没有任何直连公网的降级行为**（守护进程虽然有宿主网络，
但 `HTTPS_PROXY` 强制它走代理）。测完代理已恢复。

### e) 代理不可达时创建沙箱（控制面侧）

让 3128 端口被占位使代理容器起不来时，创建直接失败并回滚：

```
$ sandboxctl create proxy-fail --image sandbox-platform/base:0.2.0 --command "sleep infinity"
ERROR sandbox_platform.proxy：启动代理容器失败：docker: Error response from daemon: failed to set up
  container networking: … failed to bind host port 127.0.0.1:3128/tcp: address already in use
错误：步骤「准备镜像代理」失败：镜像代理未就绪（http://127.0.0.1:3128）：…；平台不做降级直连，请先修复代理后重试
```

失败发生在任何宿主改动之前（沙箱用户尚未创建），无需回滚。

---

## 四、测试与冒烟

| 项 | 结果 |
|----|------|
| `pytest`（全量，含 root 标记测试） | **158 项全通过**（其中新增代理回归 14 项：单元模板四环境变量、代理不可达→创建失败且报错明确、`ensure_running` 幂等、CA 束生成与权限、合并 CA 束同时含系统与代理两份） |
| `ruff check src/ tests/ cli/` | 零告警 |
| `scripts/smoke-lifecycle.sh` | 两遍全绿，各 30 项判定（新增：单元注入四环境变量、合并 CA 束可读且含多份证书、沙箱内经代理拉取小镜像成功） |

---

## 五、完成标准逐条核对

| 完成标准 | 结论 | 依据 |
|----------|------|------|
| 基础镜像 0.2.0 可构建，无外网构建 | 通过 | `docker build --network=none` 成功；RUN 步骤仅本地文件操作 |
| 镜像内含 docker 客户端，版本与宿主一致 | 通过 | `Docker version 29.6.2`；容器内 client == server == 宿主 |
| 纯 bash 入口脚本，只依赖 bash 与 docker | 通过 | `verify.sh` 静态检查无命中 |
| 入口行为固定：docker 存在则 exec 交互式 bash，不存在则报错退出码 127 | 通过 | 两条判定均通过 |
| 镜像不内置任何 volume 挂载点 | 通过 | `inspect .Config.Volumes = null`；容器内只有标准挂载 |
| 便捷空目录 `/workspace` 可写、容器层目录 | 通过 | 空目录、1777、可创建删除文件、`/proc/mounts` 无命中 |
| **镜像内无离线包痕迹（deps 目录、加载脚本、tar 包）** | 通过 | `verify.sh` 5 项断言 + 全盘 `find` 无 `.tar` 类文件 |
| 入口脚本无离线包加载逻辑 | 通过 | 静态检查 `load-deps` / `docker load` / `/opt/deps` / `images.list` 均无命中 |
| 沙箱内 `docker pull` 经统一代理成功，代理缓存出现该镜像 blob | 通过 | 第三节 b 项：8 个缓存文件 / 2.3 MB |
| 删沙箱重建后再拉命中缓存并记录耗时 | 通过 | 15.25 秒 → 3.44 秒，日志 `HIT` |
| 代理不可达时拉取明确失败、无降级直连 | 通过 | 第三节 d 项：`proxyconnect tcp: … connection refused`，0.09 秒失败 |
| 代理不可达时创建沙箱明确失败 | 通过 | 第三节 e 项：步骤「准备镜像代理」失败并回滚 |
| CA 私钥权限 0600；合并 CA 束含系统与代理两份 | 通过 | `/ca/ca.key` 0600；合并束 121 份证书 |

---

## 六、踩坑清单

1. **免 root 守护进程不在 slirp 网络命名空间里**（本轮最关键的坑）：`dockerd-rootless.sh` 默认启用
   `--detach-netns`，守护进程进程本身留在**宿主网络命名空间**（只有容器在 slirp4netns 命名空间里）。
   因此守护进程访问代理要用宿主回环地址 `127.0.0.1:3128`；slirp 网关 `10.0.2.2` 只在**沙箱容器内**可达，
   给守护进程写 `10.0.2.2` 会把请求发到宿主局域网网关，表现为拉取报 `unexpected EOF`（连接被对端静默关闭），
   代理日志里看不到任何请求。平台因此把代理地址做成配置项（`SANDBOX_PLATFORM_PROXY_ADDRESS`），
   默认 `127.0.0.1`，并在单元里显式固定 `DOCKERD_ROOTLESS_ROOTLESSKIT_DETACH_NETNS=true`。
2. **`unexpected EOF` 不等于「网络不通」**：dockerd 拉取失败报这个错时，先确认守护进程在哪个网络命名空间
   （`readlink /proc/<dockerd pid>/ns/net`），再确认代理地址是否可达；本例中代理日志完全无记录，
   才定位到地址用错了命名空间。
3. **代理的 CA 必须与系统 CA 合并**：只把代理 CA 放进 `SSL_CERT_FILE` 会让沙箱内所有非代理目标的
   TLS 握手失败（业务 API、数据库连接等）。平台把系统 CA 束（`/etc/ssl/certs/ca-certificates.crt`）
   与代理 CA 合并成一个文件装到沙箱用户家目录。
4. **代理容器里的 nginx 会 chown 缓存目录**：nginx 的 cache manager 会把缓存目录改成 worker 用户
   （容器内 uid 100），宿主上表现为目录属主变成 `usbmux`（uid 100）。不影响代理写入，
   但读取缓存内容需要 root；CA 目录不受影响，私钥仍是 0600 root。
5. **代理不可达时的错误信息要指名道姓**：守护进程报的是 `proxyconnect tcp: dial tcp 127.0.0.1:3128:
   connect: connection refused`，用户一眼能看出是代理问题；平台侧在创建流程里再补一条
   「镜像代理未就绪（地址）：…；平台不做降级直连」，两层信息都不遮蔽。
6. **代理容器名要带端口后缀**：测试用临时数据根 + 独立端口时，代理容器名若固定会与生产实例抢名字与端口。
   平台按端口派生容器名（默认 3128 用固定名，其它端口加后缀）。
7. **并发创建要加锁**：两个沙箱同时创建会同时去建代理容器，后一个撞名失败。代理拉起用文件锁串行化。
8. **宿主 DNS 只在宿主网络命名空间可用**：slirp 命名空间里 `/etc/resolv.conf` 指向 systemd-resolved 的
   `127.0.0.53`，在命名空间内不可达，沙箱容器内的 DNS 解析会失败。这正好说明代理是必需的：
   代理在宿主侧解析仓库域名，守护进程只需把域名交给代理。
9. **旧镜像保留**：0.1.0 基础镜像与 `sandbox-platform/sandbox-default:0.1.0` 均未重建、未删除，
   存量引用不受影响；默认沙箱镜像的重建是后续任务。
