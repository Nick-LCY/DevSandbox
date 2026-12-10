# 平台基础镜像 nicklin9907/sandbox-platform-base
# （不写 # syntax 指令：BuildKit 内置前端即可满足，无外网构建时不必去仓库拉取前端镜像）
# 内容：bash + docker 客户端 + 通用工具层（9 个包）+ 纯 bash 入口脚本 + /workspace 便捷空目录
# 约束：
#   1) 构建期需要外网（apt 拉取通用工具包），构建命令不得再带 --network=none；
#   2) 镜像内不内置任何 volume 挂载点（无 VOLUME 指令、无预置宿主机挂载目录）；
#   3) docker 客户端版本必须与宿主守护进程一致（ARG 化，改版本只需改构建参数）；
#   4) 镜像内不含任何离线依赖包（0.2.0 起废弃）：依赖镜像统一经宿主统一镜像代理
#      缓存拉取，见 ADR 0008。
#
# 构建：
#   docker build \
#     --build-arg DOCKER_CLI_VERSION=29.6.2 \
#     -t nicklin9907/sandbox-platform-base:0.4.2 base-image

# 客户端版本：与宿主 dockerd 版本保持一致（client/server 版本一致性是验收判据）
ARG DOCKER_CLI_VERSION=29.6.2
# 底座：体积优先的精简发行版
ARG BASE_IMAGE=debian:bookworm-slim
# 镜像版本号，仅用于 OCI label
ARG BASE_VERSION=0.4.2

# ---------------------------------------------------------------- 阶段 1：抠 docker 客户端
# 官方 docker 客户端镜像里的 /usr/local/bin/docker 是静态编译的 Go 二进制，可直接跨发行版使用
FROM docker:${DOCKER_CLI_VERSION}-cli AS dockercli

# ---------------------------------------------------------------- 阶段 2：最终镜像
FROM ${BASE_IMAGE} AS base

# 通用工具层（放在 ARG 重新声明之前：ARG 值变化时其后的 RUN 缓存才失效，
# 客户端版本升级不必重跑 apt）
RUN set -eux; \
    export DEBIAN_FRONTEND=noninteractive; \
    apt-get update; \
    apt-get install -y --no-install-recommends \
        ca-certificates curl git less openssh-client procps unzip vim xz-utils; \
    rm -rf /var/lib/apt/lists/*

# 全局 ARG 在 FROM 之后不可见，需在构建阶段内重新声明
ARG DOCKER_CLI_VERSION
ARG BASE_VERSION

LABEL org.opencontainers.image.title="nicklin9907/sandbox-platform-base" \
      org.opencontainers.image.description="平台基础镜像：bash + docker 客户端 + 通用工具层 + /workspace 便捷空目录" \
      org.opencontainers.image.version="${BASE_VERSION}" \
      io.sandbox-platform.docker-client.version="${DOCKER_CLI_VERSION}"

# UTF-8 locale（0.3.1 新增）：容器内 locale 原本处于未定义态，中文输出可能间歇乱码。
# 两条都是纯新增，不影响镜像内任何业务运行时（镜像里本来就没有业务运行时）。
ENV LANG=C.UTF-8
ENV LC_ALL=C.UTF-8

# docker 客户端（静态二进制，无外部运行库依赖）
COPY --from=dockercli /usr/local/bin/docker /usr/local/bin/docker

# 入口脚本（纯 bash）
COPY entrypoint.sh /entrypoint.sh

# cached-images（0.4.0 新增；0.4.1 起请求表格视图；0.4.2 起输出仅表体）：
# 查询统一镜像代理「已缓存」清单的纯 bash 命令。放 /usr/local/bin（在 PATH 内）：
# curl 拉服务端预渲染文本（?format=text&tags=only，docker images 风格表格，
# 0.4.2 起仅列头 + 数据行）直接输出，零 jq、零 JSON 解析；正常态不追加任何
# 说明行；对后端调用显式 --noproxy（沙箱 env 有代理变量，平台后端不走镜像代理）；
# 连接 5s / 总 10s 封顶；三态退出码 0 / 2 / 3，失败态不阻塞（详见脚本头注释与 README）。
COPY cached-images /usr/local/bin/cached-images

# 本地文件操作，不触网：脚本可执行位 + /workspace 便捷空目录（容器层目录，非 volume）
RUN set -eux; \
    chmod 0755 /entrypoint.sh /usr/local/bin/cached-images; \
    mkdir -p /workspace; \
    chmod 1777 /workspace

# OSC 1337 pwd 上报注入（0.3.1 新增）：追加到 /etc/bash.bashrc 末尾，保留原有内容。
# 定稿写法逐字取自 01 轮真沙箱实测（docs/tasks/file-pane-obsidian/01-prototype-osc-loop.md）：
#     export PS1="$PS1"'\[\e]1337;CurrentDir=$(pwd)\a\]'
# 单引号是关键：$(pwd) 必须留到「画提示符时」才求值（写双引号会在 export 那一刻被冻死）；
# \[ \] 是 bash 的不可见区标记，整段 OSC 不占位、不参与光标定位。
# 追加在文件末尾是必须的：Debian 的 /etc/bash.bashrc 顶部有非交互守卫，
# 非交互 shell 读到那里就返回 ⇒ 注入只对会画提示符的交互式非登录 shell（bash -i）生效。
# 转义说明：RUN 里用 printf '%s\n' 逐行追加（printf 的 %s 不解释参数里的反斜杠转义，
# 落盘的就是上面那行原文）；行内的单引号用 shell 的 '\'' 拼接技巧写出。
# 构建期自检：追加后立刻 grep -Fx 校验「落盘的那一行逐字节等于定稿原文」——
# 不等则本次构建直接失败（set -e），坏镜像出不了厂；「该行是不是最后一个非空行」
# 由 verify.sh 判（构建期不判，判了就把镜像结构也钉死在构建脚本里）。
RUN set -eux; \
    printf '%s\n' \
      '' \
      '# ---- 平台注入：OSC 1337 pwd 上报（交互式非登录 shell 生效）----' \
      '# 单引号是关键：$(pwd) 留到画提示符时才求值；写成双引号会把路径冻死。' \
      'export PS1="$PS1"'\''\[\e]1337;CurrentDir=$(pwd)\a\]'\''' \
      >> /etc/bash.bashrc; \
    grep -Fxq 'export PS1="$PS1"'\''\[\e]1337;CurrentDir=$(pwd)\a\]'\''' /etc/bash.bashrc

WORKDIR /workspace

# 入口固定为纯 bash 脚本：docker 客户端存在则 exec 交互式 bash，不存在则报错并以 127 退出
ENTRYPOINT ["/entrypoint.sh"]
