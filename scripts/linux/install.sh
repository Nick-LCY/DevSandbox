#!/usr/bin/env bash
#
# DevSandbox Linux 安装脚本（公开试用）。
#
# 用法：
#   sudo bash install.sh [install|upgrade|rollback|uninstall] \
#       [--version vX.Y.Z] [--host IP] [--port PORT] [--data-root PATH] \
#       [--web-ui on|off]
#
# 安全口径（与 docs/prds/linux-installer.md 一致）：
#   - 安装、升级、回退、卸载由部署者显式 sudo 执行；实例身份只取 sudo 部署者
#     （SUDO_UID），不接受其它来源的身份。
#   - 只用固定可信系统 PATH 与 /usr/bin/python3，不执行用户可写二进制。
#   - 外部依赖（Docker、Rootless Docker、uv、systemd、sudo 等）只做一次性预检，
#     缺失项附官方文档链接，本脚本不代装、不改动宿主级依赖。
#   - 下载固定到对应 tag 的 Release 资产，按同 tag 的 SHA256SUMS 校验后再落地；
#     校验不通过即中止，不写入任何实例文件。
#   - 解包只接受普通文件与目录，临时目录与解包产物在退出时清理。
#   - 卸载不联网、不做依赖预检，先校验路径链受信再调用安装器。
#
# 本脚本不实现「安装后不启动」开关：安装完成后由安装器启动本实例服务。

set -euo pipefail
IFS=$'\n\t'
umask 077

# ---------------------------------------------------------------------------
# 固定常量
# ---------------------------------------------------------------------------

# 唯一版本行：随每次软件发布同步更新，发布链按此核对安装脚本版本字段。
RELEASE_TAG='v0.7.1'

# Release 资产来源固定到具体 tag，不经过 latest 跳转。
RELEASE_BASE_URL='https://github.com/Nick-LCY/DevSandbox/releases/download'
PACKAGE_ASSET='devsandbox-linux-x86_64.tar.gz'
CHECKSUM_ASSET='SHA256SUMS'

# 实例根目录：按部署者 UID 分实例，与宿主既有实例布局一致。
PLATFORM_ROOT='/opt/sandbox-platform'

# 固定可信系统 PATH：不含 ~/.local/bin 等用户可写目录。
TRUSTED_PATH='/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin'

# 固定解释器：必须是 root 拥有且组/其他用户不可写。
PYTHON_BIN='/usr/bin/python3'
MIN_PYTHON_MAJOR=3
MIN_PYTHON_MINOR=12

# 退出码
EXIT_USAGE=2
EXIT_PREFLIGHT=3
EXIT_DOWNLOAD=4
EXIT_TRUST=5
EXIT_ENV=6

# 临时工作目录：退出时清理（全局量，EXIT trap 在函数返回后仍要能读到）。
WORK_DIR=""

# ---------------------------------------------------------------------------
# 输出
# ---------------------------------------------------------------------------

log() { printf '[devsandbox] %s\n' "$*"; }
warn() { printf '[devsandbox] 警告: %s\n' "$*" >&2; }
err() { printf '[devsandbox] 错误: %s\n' "$*" >&2; }
die() {
  local code="$1"
  shift
  err "$*"
  exit "$code"
}

usage() {
  cat <<EOF
用法:
  sudo bash install.sh [install|upgrade|rollback|uninstall] [选项]

模式:
  install            安装（默认模式），默认安装脚本内置版本
  upgrade            升级到指定版本，未指定时用脚本内置版本
  rollback           回退到指定版本，必须用 --version 指定目标版本
  uninstall          卸载本实例（不联网、不做依赖预检）

选项:
  --version vX.Y.Z   指定版本（vMAJOR.MINOR.PATCH），默认 ${RELEASE_TAG}
  --host IP          监听地址，默认 0.0.0.0
  --port PORT        监听端口，默认 28642
  --data-root PATH   数据根目录（绝对路径），默认由安装器按部署者身份决定
  --web-ui on|off    网页控制台开关：on 随服务同端口自托管，off 只提供 API；
                     首次安装默认 on，开关写进实例配置并跨升级/回退保留
  -h, --help         显示本帮助并退出

说明:
  - 安装、升级、回退、卸载都需要 sudo 提权；实例身份取 sudo 部署者（SUDO_UID）。
  - 外部依赖（Docker、Rootless Docker、uv、systemd、sudo）只做预检并给官方链接，
    本脚本不代装；平台自身依赖由安装器通过 uv 处理。
  - 下载来源固定为对应 tag 的 Release 资产，落地前按同 tag 的 SHA256SUMS 校验。
  - 本脚本没有「安装后不启动」开关。
EOF
}

# ---------------------------------------------------------------------------
# 路径与属主均固定为宿主级可信位置；运行时环境不能重定向安装目标。
# ---------------------------------------------------------------------------

platform_root() { printf '%s' "$PLATFORM_ROOT"; }
platform_chain_base() { printf '/opt'; }
trusted_owner_uid() { printf '0'; }

# ---------------------------------------------------------------------------
# 环境收敛
# ---------------------------------------------------------------------------

sanitize_env() {
  unset LD_PRELOAD LD_LIBRARY_PATH LD_AUDIT LD_DEBUG DYLD_INSERT_LIBRARIES \
    PYTHONPATH PYTHONHOME PYTHONSTARTUP PYTHONUSERBASE PYTHONEXECUTABLE \
    BASH_ENV ENV CDPATH GLOBIGNORE PERL5LIB RUBYOPT \
    DOCKER_HOST DOCKER_CONTEXT DOCKER_CONFIG XDG_RUNTIME_DIR TMPDIR \
    HTTP_PROXY HTTPS_PROXY ALL_PROXY NO_PROXY http_proxy https_proxy all_proxy no_proxy \
    2>/dev/null || true
  export PATH="$TRUSTED_PATH"
  export IFS=$'\n\t'
}

# 保留并显式传递 SUDO_UID / SUDO_GID：实例身份与受限 helper 都依赖它。
export_sudo_env() {
  export SUDO_UID="${SUDO_UID:-}"
  export SUDO_GID="${SUDO_GID:-}"
}

# ---------------------------------------------------------------------------
# 路径信任校验
# ---------------------------------------------------------------------------

# 路径本体是否受信：属主必须是受信属主，且组/其他用户不可写。
path_trusted() {
  local target="$1" owner mode
  target=$(readlink -f -- "$target" 2>/dev/null) || return 1
  [ -e "$target" ] || return 1
  owner=$(stat -c '%u' -- "$target" 2>/dev/null) || return 1
  [ "$owner" = "$(trusted_owner_uid)" ] || return 1
  mode=$(stat -c '%a' -- "$target" 2>/dev/null) || return 1
  case "$mode" in
    '' | *[!0-7]*) return 1 ;;
  esac
  [ $((8#$mode & 0022)) -eq 0 ] || return 1
  return 0
}

# 逐级校验路径链：从可信起点到目标文件，每一级都必须受信。
verify_trusted_chain() {
  local target="$1" base="$2" resolved rel prefix comp rest
  resolved=$(readlink -f -- "$target" 2>/dev/null) || return 1
  [ -f "$resolved" ] || return 1
  case "$resolved" in
    "$base"/*) ;;
    *) return 1 ;;
  esac
  path_trusted "$base" || return 1
  rel="${resolved#"$base"/}"
  prefix="$base"
  rest="$rel"
  while [ -n "$rest" ]; do
    comp="${rest%%/*}"
    if [ "$rest" = "$comp" ]; then
      rest=""
    else
      rest="${rest#*/}"
    fi
    prefix="$prefix/$comp"
    if [ "$prefix" = "$resolved" ]; then
      path_trusted "$prefix" || return 1
    else
      [ -d "$prefix" ] || return 1
      path_trusted "$prefix" || return 1
    fi
  done
  return 0
}

# ---------------------------------------------------------------------------
# 参数解析
# ---------------------------------------------------------------------------

MODE="install"
VERSION=""
VERSION_SET=0
HOST=""
PORT=""
DATA_ROOT=""
WEB_UI=""
WEB_UI_SET=0
ACTION=""

parse_args() {
  while [ "$#" -gt 0 ]; do
    case "$1" in
      install | upgrade | rollback | uninstall)
        if [ -n "$ACTION" ]; then
          die "$EXIT_USAGE" "只能指定一个模式（已指定 ${ACTION}，又出现 $1）"
        fi
        ACTION="$1"
        ;;
      --version)
        [ "$#" -ge 2 ] || die "$EXIT_USAGE" "--version 需要参数"
        VERSION="$2"
        VERSION_SET=1
        shift
        ;;
      --version=*)
        VERSION="${1#--version=}"
        VERSION_SET=1
        ;;
      --host)
        [ "$#" -ge 2 ] || die "$EXIT_USAGE" "--host 需要参数"
        HOST="$2"
        shift
        ;;
      --host=*)
        HOST="${1#--host=}"
        ;;
      --port)
        [ "$#" -ge 2 ] || die "$EXIT_USAGE" "--port 需要参数"
        PORT="$2"
        shift
        ;;
      --port=*)
        PORT="${1#--port=}"
        ;;
      --data-root)
        [ "$#" -ge 2 ] || die "$EXIT_USAGE" "--data-root 需要参数"
        DATA_ROOT="$2"
        shift
        ;;
      --data-root=*)
        DATA_ROOT="${1#--data-root=}"
        ;;
      --web-ui)
        [ "$#" -ge 2 ] || die "$EXIT_USAGE" "--web-ui 需要参数"
        WEB_UI="$2"
        WEB_UI_SET=1
        shift
        ;;
      --web-ui=*)
        WEB_UI="${1#--web-ui=}"
        WEB_UI_SET=1
        ;;
      -h | --help)
        usage
        exit 0
        ;;
      --)
        shift
        break
        ;;
      -*)
        die "$EXIT_USAGE" "未知选项: $1（用 --help 查看用法）"
        ;;
      *)
        die "$EXIT_USAGE" "未知参数: $1（用 --help 查看用法）"
        ;;
    esac
    shift
  done
  [ "$#" -eq 0 ] || die "$EXIT_USAGE" "多余参数: $1（用 --help 查看用法）"
  MODE="${ACTION:-install}"
}

validate_version() {
  # 严格三段：vMAJOR.MINOR.PATCH，不接受预发布后缀、构建元数据或前导零。
  printf '%s' "$1" | grep -Eq '^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$'
}

validate_host() {
  # 监听地址只接受字面 IP（IPv4 / IPv6）；用固定解释器的标准库判定。
  local value="$1"
  if [ -x "$PYTHON_BIN" ]; then
    if "$PYTHON_BIN" -I -c 'import ipaddress, sys; ipaddress.ip_address(sys.argv[1])' "$value" >/dev/null 2>&1; then
      return 0
    fi
    die "$EXIT_USAGE" "监听地址不是合法 IP: ${value}"
  fi
  case "$value" in
    '' | *[!0-9A-Fa-f:.]*) die "$EXIT_USAGE" "监听地址格式非法: ${value}" ;;
  esac
}

validate_options() {
  if [ "$VERSION_SET" = 1 ] && ! validate_version "$VERSION"; then
    die "$EXIT_USAGE" "版本格式非法: ${VERSION}（应为 vMAJOR.MINOR.PATCH）"
  fi
  if [ -n "$PORT" ]; then
    case "$PORT" in
      '' | *[!0-9]*) die "$EXIT_USAGE" "端口格式非法: ${PORT}" ;;
    esac
    if [ "$PORT" -lt 1 ] || [ "$PORT" -gt 65535 ]; then
      die "$EXIT_USAGE" "端口超出范围: ${PORT}（应为 1-65535）"
    fi
  fi
  if [ -n "$HOST" ]; then
    validate_host "$HOST"
  fi
  if [ -n "$DATA_ROOT" ]; then
    case "$DATA_ROOT" in
      /*) ;;
      *) die "$EXIT_USAGE" "数据根目录必须是绝对路径: ${DATA_ROOT}" ;;
    esac
    case "/${DATA_ROOT#/}/" in
      */../*) die "$EXIT_USAGE" "数据根目录不得包含 .. 路径段: ${DATA_ROOT}" ;;
    esac
  fi
  if [ "$MODE" = "rollback" ] && [ "$VERSION_SET" != 1 ]; then
    die "$EXIT_USAGE" "rollback 必须用 --version 指定要回退到的目标版本"
  fi
  if [ "$WEB_UI_SET" = 1 ]; then
    case "$WEB_UI" in
      on | off) ;;
      *) die "$EXIT_USAGE" "网页控制台开关只接受 on 或 off: ${WEB_UI}" ;;
    esac
  fi
}

# ---------------------------------------------------------------------------
# 部署者身份：只取 sudo 部署者
# ---------------------------------------------------------------------------

SUDO_UID_VALUE=""

detect_deployer() {
  if [ "$(id -u)" -ne 0 ]; then
    die "$EXIT_USAGE" "需要提权：请以 sudo bash install.sh ... 运行（实例身份取 sudo 部署者）"
  fi
  SUDO_UID_VALUE="${SUDO_UID:-}"
  if [ -z "$SUDO_UID_VALUE" ]; then
    die "$EXIT_USAGE" "无法确定部署者身份（SUDO_UID 缺失）：请由普通用户通过 sudo 执行本脚本"
  fi
  if [ "$SUDO_UID_VALUE" = "0" ]; then
    die "$EXIT_USAGE" "部署者身份非法（SUDO_UID=0）：请由普通用户通过 sudo 执行本脚本"
  fi
  case "$SUDO_UID_VALUE" in
    '' | *[!0-9]*) die "$EXIT_USAGE" "部署者身份非法（SUDO_UID=${SUDO_UID_VALUE}）" ;;
  esac
}

# ---------------------------------------------------------------------------
# 依赖预检
#
# 一次性执行、汇总输出；每项缺失附官方文档链接；不代装、不改动宿主依赖。
# ---------------------------------------------------------------------------

PREFLIGHT_ROWS=""

preflight_row() {
  # $1 状态（ok/missing）, $2 名称, $3 说明, $4 官方链接
  PREFLIGHT_ROWS="${PREFLIGHT_ROWS}${1}"$'\t'"${2}"$'\t'"${3}"$'\t'"${4}"$'\n'
}

probe_os() {
  local id ver major minor
  [ -r /etc/os-release ] || return 1
  id=$(sed -n 's/^ID=//p' /etc/os-release | tr -d '"' | head -1)
  ver=$(sed -n 's/^VERSION_ID=//p' /etc/os-release | tr -d '"' | head -1)
  [ "$id" = "ubuntu" ] || return 1
  major="${ver%%.*}"
  minor="${ver#*.}"
  minor="${minor%%.*}"
  case "$major" in
    '' | *[!0-9]*) return 1 ;;
  esac
  case "$minor" in
    '' | *[!0-9]*) return 1 ;;
  esac
  [ "$major" -gt 24 ] && return 0
  [ "$major" -eq 24 ] && [ "$minor" -ge 4 ] && return 0
  return 1
}

probe_arch() {
  [ "$(uname -m)" = "x86_64" ]
}

probe_python() {
  local ver major minor
  [ -x "$PYTHON_BIN" ] || return 1
  path_trusted "$PYTHON_BIN" || return 1
  ver=$("$PYTHON_BIN" -I -c 'import sys; print("%d.%d" % sys.version_info[:2])' 2>/dev/null) || return 1
  major="${ver%%.*}"
  minor="${ver#*.}"
  minor="${minor%%.*}"
  case "$major" in
    '' | *[!0-9]*) return 1 ;;
  esac
  case "$minor" in
    '' | *[!0-9]*) return 1 ;;
  esac
  [ "$major" -gt "$MIN_PYTHON_MAJOR" ] && return 0
  [ "$major" -eq "$MIN_PYTHON_MAJOR" ] && [ "$minor" -ge "$MIN_PYTHON_MINOR" ] && return 0
  return 1
}

probe_system_commands() {
  local tool
  for tool in id readlink stat grep sed tr head uname mktemp rm; do
    command -v "$tool" >/dev/null 2>&1 || return 1
    path_trusted "$(command -v "$tool")" || return 1
  done
}

probe_systemd() {
  local systemctl_path
  systemctl_path=$(command -v systemctl 2>/dev/null) || return 1
  path_trusted "$systemctl_path" || return 1
  systemctl --version >/dev/null 2>&1 || return 1
  [ -d /run/systemd/system ] || return 1
  return 0
}

# Root helper 访问宿主 Docker；每个沙箱由项目自行创建 Rootless Docker。
# 不探测部署者个人 daemon、socket 或 Docker 组成员关系。
probe_docker() {
  local docker_path
  docker_path=$(command -v docker 2>/dev/null) || return 1
  path_trusted "$docker_path" || return 1
  docker info >/dev/null 2>&1
}

# 保留 Docker CE Rootless Docker 工具预检，但不要求部署者预先运行 daemon。
probe_rootless_docker() {
  local tool
  for tool in dockerd-rootless.sh dockerd-rootless-setuptool.sh rootlesskit slirp4netns newuidmap newgidmap; do
    local tool_path
    tool_path=$(command -v "$tool" 2>/dev/null) || return 1
    path_trusted "$tool_path" || return 1
  done
}

probe_uv() {
  local uv_path
  uv_path=$(command -v uv 2>/dev/null) || return 1
  [ -n "$uv_path" ] || return 1
  path_trusted "$uv_path" || return 1
  return 0
}

probe_sudo() {
  local sudo_path
  sudo_path=$(command -v sudo 2>/dev/null) || return 1
  path_trusted "$sudo_path"
}

run_preflight() {
  local missing=0 id name detail link status rest

  for entry in \
    "commands|系统命令|必需命令须来自固定可信系统 PATH，且属主为 root、不可被组/其他用户写入|https://www.gnu.org/software/coreutils/" \
    "os|发行版与版本|Ubuntu 24.04 及以上|https://documentation.ubuntu.com/server/server/how-to/software/upgrade-your-release/" \
    "arch|CPU 架构|x86_64|https://github.com/Nick-LCY/DevSandbox/releases" \
    "python|Python 运行时|/usr/bin/python3 3.12 及以上|https://www.python.org/downloads/" \
    "systemd|systemd|以 systemd 托管本实例服务|https://www.freedesktop.org/software/systemd/" \
    "docker|Docker CE 引擎|root helper 可访问宿主 Docker 引擎|https://docs.docker.com/engine/install/ubuntu/" \
    "rootless|Rootless Docker 工具|Docker CE Rootless 工具已安装；项目为每个沙箱创建 daemon，不要求部署者自己的 daemon 或 Docker 组|https://docs.docker.com/engine/security/rootless/" \
    "uv|系统 uv|需安装 root 所有且不可被普通用户修改的系统 uv（推荐 /usr/local/bin/uv）；不信任 ~/.local/bin/uv 等用户文件|https://docs.astral.sh/uv/getting-started/installation/" \
    "sudo|sudo|安装与卸载需要 sudo 提权|https://www.sudo.ws/"; do
    id="${entry%%|*}"
    rest="${entry#*|}"
    name="${rest%%|*}"
    rest="${rest#*|}"
    detail="${rest%%|*}"
    link="${rest#*|}"

    case "$id" in
      commands) probe_system_commands && status="ok" || status="missing" ;;
      os) probe_os && status="ok" || status="missing" ;;
      arch) probe_arch && status="ok" || status="missing" ;;
      python) probe_python && status="ok" || status="missing" ;;
      systemd) probe_systemd && status="ok" || status="missing" ;;
      docker) probe_docker && status="ok" || status="missing" ;;
      rootless) probe_rootless_docker && status="ok" || status="missing" ;;
      uv) probe_uv && status="ok" || status="missing" ;;
      sudo) probe_sudo && status="ok" || status="missing" ;;
      *) status="missing" ;;
    esac

    if [ "$status" = "ok" ]; then
      preflight_row ok "$name" "$detail" "$link"
    else
      preflight_row missing "$name" "缺失：${detail}" "$link"
      missing=$((missing + 1))
    fi
  done

  log "依赖预检结果："
  while IFS=$'\t' read -r status name detail link; do
    [ -n "$status" ] || continue
    if [ "$status" = "ok" ]; then
      printf '  [通过] %s —— %s\n' "$name" "$detail"
    else
      printf '  [缺失] %s —— %s\n' "$name" "$detail"
      [ -n "$link" ] && printf '         官方文档: %s\n' "$link"
    fi
  done <<<"$PREFLIGHT_ROWS"

  if [ "$missing" -gt 0 ]; then
    err "预检发现 ${missing} 项依赖缺失。本脚本不代装外部依赖，请按上面的官方链接自行安装后重新运行。"
    return 1
  fi
  return 0
}

# 端口占用只做提示：端口冲突由安装阶段选择可用端口并持久化。
report_port_hint() {
  [ -n "$PORT" ] || return 0
  local bind_host="$HOST"
  [ -n "$bind_host" ] || bind_host="0.0.0.0"
  if "$PYTHON_BIN" -I - "$bind_host" "$PORT" >/dev/null 2>&1 <<'PY'
import socket
import sys

host = sys.argv[1]
port = int(sys.argv[2])
sock = socket.socket()
sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
try:
    sock.bind((host, port))
except OSError:
    raise SystemExit(1)
finally:
    sock.close()
raise SystemExit(0)
PY
  then
    return 0
  fi
  warn "端口 ${PORT} 当前已被占用：安装阶段会改用可用端口并持久化，重启后继续沿用。"
}

# ---------------------------------------------------------------------------
# 下载、校验与安全解包
# ---------------------------------------------------------------------------

validate_release_base() {
  local base="$1"
  case "$base" in
    *[[:space:]]*) die "$EXIT_DOWNLOAD" "下载源地址非法（含空白字符）" ;;
  esac
  case "$base" in
    https://*) return 0 ;;
    http://127.0.0.1* | http://localhost* | http://\[::1\]*)
      die "$EXIT_DOWNLOAD" "只允许 https 下载源"
      ;;
    *) die "$EXIT_DOWNLOAD" "下载源地址非法: ${base}" ;;
  esac
}

# 下载 + 校验 + 安全解包 + 包根校验。成功时在标准输出打印包根路径。
bootstrap_package() {
  local archive_url="$1" checksum_url="$2" dest="$3" expected_version="$4"
  "$PYTHON_BIN" -I - "$archive_url" "$checksum_url" "$dest" "$expected_version" "$PACKAGE_ASSET" <<'PY'
import hashlib
import os
import pathlib
import re
import sys
import tarfile
import urllib.request

archive_url, checksum_url, dest_dir, expected_version, package_asset = sys.argv[1:6]


def fail(message, code=4):
    print(f"[devsandbox] 错误: {message}", file=sys.stderr)
    raise SystemExit(code)


def fetch(url, out_path):
    request = urllib.request.Request(url, headers={"User-Agent": "devsandbox-installer"})
    try:
        with urllib.request.urlopen(request, timeout=120) as response:
            payload = response.read()
    except Exception as exc:  # 任何下载异常都要给可定位结论
        fail(f"下载失败: {url} ({exc})")
    with open(out_path, "wb") as handle:
        handle.write(payload)
    return payload


sums_text = fetch(checksum_url, os.path.join(dest_dir, "SHA256SUMS")).decode("utf-8", "replace")
expected = None
for line in sums_text.splitlines():
    line = line.strip()
    if not line:
        continue
    parts = line.split()
    if len(parts) != 2:
        continue
    digest, name = parts[0].lower(), parts[1].lstrip("*")
    if name != package_asset:
        continue
    if expected is not None:
        fail(f"SHA256SUMS 中存在多条 {package_asset} 条目: {checksum_url}")
    expected = digest

if expected is None:
    fail(f"SHA256SUMS 中没有 {package_asset} 条目: {checksum_url}")
if not re.fullmatch(r"[0-9a-f]{64}", expected):
    fail(f"SHA256SUMS 中 {package_asset} 的摘要格式非法: {expected}")

archive_path = os.path.join(dest_dir, package_asset)
payload = fetch(archive_url, archive_path)
actual = hashlib.sha256(payload).hexdigest()
if actual != expected:
    fail(
        "校验失败，已中止（未写入任何实例文件）\n"
        f"  下载地址: {archive_url}\n"
        f"  期望 sha256: {expected}\n"
        f"  实际 sha256: {actual}"
    )

package_dir = os.path.join(dest_dir, "package")
os.makedirs(package_dir, exist_ok=True)
try:
    with tarfile.open(archive_path, "r:gz") as archive:
        for member in archive.getmembers():
            if not (member.isreg() or member.isdir()):
                fail(f"归档包含非普通文件或目录条目，拒绝解包: {member.name}")
            pure = pathlib.PurePosixPath(member.name)
            if pure.is_absolute() or ".." in pure.parts:
                fail(f"归档条目路径非法，拒绝解包: {member.name}")
        archive.extractall(package_dir, filter="data")
except tarfile.TarError as exc:
    fail(f"解包失败: {archive_path} ({exc})")


def has_version(directory):
    return os.path.isfile(os.path.join(directory, "VERSION"))


root = None
if has_version(package_dir):
    root = package_dir
else:
    candidates = [
        entry
        for entry in sorted(os.listdir(package_dir))
        if os.path.isdir(os.path.join(package_dir, entry)) and has_version(os.path.join(package_dir, entry))
    ]
    if len(candidates) == 1:
        root = os.path.join(package_dir, candidates[0])
if root is None:
    fail(f"包根未找到 VERSION 文件（解包目录: {package_dir}）")

version_path = os.path.join(root, "VERSION")
try:
    with open(version_path, "rb") as handle:
        raw = handle.read().decode("utf-8")
except (OSError, UnicodeDecodeError) as exc:
    fail(f"包内 VERSION 无法读取: {version_path} ({exc})")
if raw not in (expected_version, expected_version + "\n"):
    fail(
        "包内 VERSION 与目标版本不一致，已中止\n"
        f"  期望: {expected_version}\n"
        f"  实际: {raw!r}"
    )

for required in ("BUILD", os.path.join("scripts", "linux", "install.py")):
    if not os.path.isfile(os.path.join(root, required)):
        fail(f"包内缺少必需文件: {required}")
if not os.path.isdir(os.path.join(root, "apps")):
    fail("包内缺少必需目录: apps")

print(root)
PY
}

# ---------------------------------------------------------------------------
# 安装器调用
# ---------------------------------------------------------------------------

run_installer() {
  # $1 包根路径；其余为传给安装器的模式与选项。
  local package_root="$1"
  shift
  local installer="${package_root}/scripts/linux/install.py"
  if [ ! -f "$installer" ]; then
    die "$EXIT_ENV" "包内缺少安装器: ${installer}"
  fi
  local status=0
  "$PYTHON_BIN" -I "$installer" "$@" || status=$?
  if [ "$status" -ne 0 ]; then
    err "安装器退出码 ${status}"
    exit "$status"
  fi
}

# ---------------------------------------------------------------------------
# 主流程
# ---------------------------------------------------------------------------

run_uninstall() {
  # 卸载不联网、不做依赖预检：只校验路径链受信后直接调用安装器。
  local instance_dir
  instance_dir="$(platform_root)/${SUDO_UID_VALUE}"
  local installer="${instance_dir}/scripts/linux/install.py"
  if ! verify_trusted_chain "$installer" "$(platform_chain_base)"; then
    die "$EXIT_TRUST" "卸载路径不可信: ${installer}（需属主受信且组/其他用户不可写）"
  fi
  log "卸载目标: ${installer}"
  local status=0
  "$PYTHON_BIN" -I "$installer" uninstall || status=$?
  if [ "$status" -ne 0 ]; then
    err "安装器退出码 ${status}"
    exit "$status"
  fi
}

main() {
  sanitize_env
  export_sudo_env
  parse_args "$@"
  validate_options

  case "$MODE" in
    install | upgrade | rollback | uninstall) ;;
    *) die "$EXIT_USAGE" "未知模式: ${MODE}" ;;
  esac

  detect_deployer

  log "模式: ${MODE}"
  if [ "$VERSION_SET" = 1 ]; then
    log "目标版本: ${VERSION}"
  else
    VERSION="$RELEASE_TAG"
    log "目标版本: ${VERSION}（脚本内置版本）"
  fi
  if [ "$MODE" = "uninstall" ] && { [ "$VERSION_SET" = 1 ] || [ -n "$HOST" ] || [ -n "$PORT" ] || [ -n "$DATA_ROOT" ] || [ "$WEB_UI_SET" = 1 ]; }; then
    warn "uninstall 模式不使用版本与监听参数，已忽略"
  fi
  log "部署者 UID: ${SUDO_UID_VALUE}"

  if [ "$MODE" = "uninstall" ]; then
    run_uninstall
    return 0
  fi

  if [ "$MODE" = "upgrade" ] || [ "$MODE" = "rollback" ]; then
    warn "升级/回退会中断终端会话与端口转发，终端内正在运行的任务可能中断。"
  fi

  run_preflight || exit "$EXIT_PREFLIGHT"
  report_port_hint

  local base_url="$RELEASE_BASE_URL"
  validate_release_base "$base_url"

  local work_dir
  work_dir=$(mktemp -d "${TMPDIR:-/tmp}/devsandbox-install.XXXXXXXX") ||
    die "$EXIT_ENV" "无法创建临时工作目录"
  # 退出（含中断）时清理临时目录与解包产物。
  WORK_DIR="$work_dir"
  trap 'rm -rf -- "${WORK_DIR:-}"' EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM

  local archive_url="${base_url}/${VERSION}/${PACKAGE_ASSET}"
  local checksum_url="${base_url}/${VERSION}/${CHECKSUM_ASSET}"
  log "下载: ${archive_url}"
  log "校验: ${checksum_url}"

  local package_root
  package_root=$(bootstrap_package "$archive_url" "$checksum_url" "$work_dir" "${VERSION#v}") ||
    exit "$EXIT_DOWNLOAD"

  log "包根: ${package_root}"

  local -a installer_args=()
  installer_args+=("$MODE")
  [ -n "$HOST" ] && installer_args+=(--host "$HOST")
  [ -n "$PORT" ] && installer_args+=(--port "$PORT")
  [ -n "$DATA_ROOT" ] && installer_args+=(--data-root "$DATA_ROOT")
  [ "$WEB_UI_SET" = 1 ] && installer_args+=(--web-ui "$WEB_UI")
  installer_args+=(--version "$VERSION")

  run_installer "$package_root" "${installer_args[@]}"
}

# 允许被 source（单测直接调用内部函数）；直接执行时才跑主流程。
if [ "${BASH_SOURCE[0]}" = "${0}" ]; then
  main "$@"
fi
