"""统一镜像代理（registry cache proxy）的控制面管理。

代理用上游项目 ``rpardini/docker-registry-proxy``（版本钉在 0.8.0），以宿主 root
守护进程容器方式运行：监听宿主回环 ``127.0.0.1:3128``；缓存目录与 CA 目录落在
平台数据根 ``<home>/registry-proxy/`` 下（``SANDBOX_PLATFORM_HOME`` 重定向时跟随）。

沙箱侧通过免 root 守护进程的 systemd 单元注入代理环境变量实现透明缓存：

- ``HTTPS_PROXY`` / ``HTTP_PROXY`` 指向 ``http://127.0.0.1:<port>``
  （免 root 守护进程在 ``--detach-netns`` 模式下留在宿主网络命名空间，
  用宿主回环地址访问代理容器；slirp 网关 10.0.2.2 只在沙箱容器内可达）；
- ``NO_PROXY`` 放行本地地址；
- ``SSL_CERT_FILE`` 指向「系统 CA 束 + 代理 CA」合并后的单个文件。

沙箱内 ``docker pull`` 无需任何额外操作即自动经代理并命中缓存。

代理不可达时**不做降级直连**（用户已拍板）：创建流程直接失败并给出明确报错。

上游依据（0.8.0）：

- 镜像：``rpardini/docker-registry-proxy:0.8.0``（Docker Hub 与 GHCR 同源同版本）；
- 端口：容器内 3128（上游 ``EXPOSE 3128``，客户端只应使用这一个端口）；
- 环境变量：``REGISTRIES``（空格分隔的被拦截仓库清单，docker.io 由上游内置处理）、
  ``AUTH_REGISTRIES``、``ENABLE_MANIFEST_CACHE``、
  ``MANIFEST_CACHE_PRIMARY_TIME`` / ``MANIFEST_CACHE_SECONDARY_TIME`` /
  ``MANIFEST_CACHE_DEFAULT_TIME``（manifest 缓存三层有效期，平台**全部显式
  180d**，见 :data:`MANIFEST_CACHE_PRIMARY_TIME`）、
  ``CACHE_INACTIVE``（nginx 回收长期未访问条目的阈值，平台**显式 180d**，
  见 :data:`CACHE_INACTIVE`）；
- 卷：``/docker_mirror_cache``（镜像层缓存）、``/ca``（CA 与私钥，必须持久化）；
- CA：代理把证书写在 ``/ca/ca.crt``，同时通过 ``http://<host>:3128/ca.crt`` 对外提供；
  私钥在 ``/ca/ca.key``。

代理 referrers 兜底（平台侧补丁，见 :func:`referrers_fallback_fragment`）：
上游镜像的 nginx 配置**不认识** ``/v2/<repo>/referrers/<digest>`` 这条路径——
它落进默认的 ``location /``（不缓存、直接回源）。镜像拉完后客户端还要查一次
引用元数据，缓存里没有这条记录 → 回源 → 上游断网时 502 → 整条拉取失败。
平台在代理容器里幂等打一个补丁：给 referrers 单开一个 location（走既有缓存区，
有效期 180d），上游失败（502/503/504/超时）时回一个 **OCI 空引用列表**
（语义：不知道有没有引用＝按没有处理），对镜像内容与运行零影响。
"""

from __future__ import annotations

import fcntl
import hashlib
import http.client
import json
import logging
import shlex
import socket
import tempfile
import time
import urllib.error
import urllib.request
from dataclasses import dataclass
from pathlib import Path

from .command import CommandResult, run
from .config import DEFAULT_PROXY_PORT, PlatformConfig
from .errors import CommandError, ProxyError
from .userspace import Privilege, SystemUser, ca_bundle_path

logger = logging.getLogger(__name__)

# 代理容器名（默认端口用固定名；换端口时加后缀，避免与既有实例抢端口）
PROXY_CONTAINER_NAME = "sandbox-platform-registry-proxy"
# 代理容器内部的固定路径（上游约定）
PROXY_CACHE_MOUNT = "/docker_mirror_cache"
PROXY_CA_MOUNT = "/ca"
PROXY_INTERNAL_PORT = 3128
# 上游写在 CA 卷里的文件名
CA_CERT_FILENAME = "ca.crt"
CA_KEY_FILENAME = "ca.key"
# 健康检查参数
HEALTH_TCP_TIMEOUT = 3
HEALTH_HTTP_TIMEOUT = 5
# 状态查询用的短超时：状态接口不能等宿主命令跑满默认超时（300 秒）
DOCKER_INSPECT_TIMEOUT = 30
CACHE_SIZE_TIMEOUT = 30
# 重启命令的超时上限：实际超时取它与 restart(timeout) 的较小值
RESTART_COMMAND_TIMEOUT = 120

# manifest 缓存有效期：三个分层旋钮**全部显式 180d**（2026-11-16 用户拍板）。
#
# 上游镜像（rpardini/docker-registry-proxy 0.8.0）的入口脚本按这三个 env
# 生成 nginx 的三段 manifest location（primary 前缀 / 版本式 / 其余）——分层
# 结构保留，只是有效期同值。扫描器侧（cache_manifest.TTL_MANIFEST）同值，
# 两端口径严格对齐。
#
# 注意：manifest 的两个分层正则（MANIFEST_CACHE_PRIMARY_REGEX /
# MANIFEST_CACHE_SECONDARY_REGEX）由镜像自带，平台不接管；blob 的
# `proxy_cache_valid 200 206 60d` 写死在镜像的 nginx.conf 里（无 env 旋钮）
# ——遗留登记。
MANIFEST_CACHE_PRIMARY_TIME = "180d"
MANIFEST_CACHE_SECONDARY_TIME = "180d"
MANIFEST_CACHE_DEFAULT_TIME = "180d"

# nginx inactive（回收长期未访问的缓存条目）：入口脚本的 CACHE_INACTIVE 旋钮
# 默认 60d，平台未传 → 实际 60d。**平台显式传 180d**（2026-11-16 用户拍板
# 「统一 180 天」）：这是「统一 180 天」真正落到回收侧的旋钮——manifest
# 条目声明的有效期 180d，回收阈值也得是 180d，否则 manifest 有效期形同
# 虚设（条目会被 inactive 提前回收）。
CACHE_INACTIVE = "180d"

# env 值按**集合**比较的键（空格分隔的列表值）：书写顺序不同不算漂移。
ENV_LIST_KEYS = frozenset({"REGISTRIES"})

# ---------------------------------------------------------------- referrers 兜底补丁
#
# 补丁形态（容器内两个文件）：
#   · 片段文件 ``/etc/nginx/nginx.referrers.fallback.conf``——referrers 的
#     location 与空引用列表兜底；
#   · 主配置 ``/etc/nginx/nginx.conf`` 里一行 include（带标记行）。
#
# 为什么是「exec 打补丁」而不是「bind-mount 覆盖片段」：镜像**没有**一个
# 入口脚本不碰的 server 级 include 目录——入口脚本每次启动重新生成的正是
# 那几个 include 片段（nginx.manifest.caching.config.conf 等），挂载覆盖
# 会被下一次启动抹掉；而主配置是镜像烤进来的（入口脚本不动它），改它才能
# 把 include 挂上去。改主配置这一步无论如何要在容器内做 ⇒ 走 exec 补丁通道。
#
# 生命周期：主配置的 include 行一旦打上就跨容器重启存活（入口脚本只重新
# 生成 include 片段，不动主配置）；容器被重建（env/挂载漂移 → 删除后重建）
# 时整套文件回到镜像态 ⇒ 补丁必须随 ensure_running / restart **重放**
# （见 :meth:`RegistryProxyManager._ensure_referrers_fallback`）。
#
# 幂等判据：主配置里带标记行 + 片段内容一致 ⇒ 已在位，直接跳过。
REFERRERS_FALLBACK_MARKER = "sandbox_referrers_fallback_v1"
# 容器内片段文件路径
REFERRERS_FALLBACK_CONF = "/etc/nginx/nginx.referrers.fallback.conf"
# 容器内主配置路径（镜像烤进来的，入口脚本每次启动重新生成的是 include 片段）
PROXY_NGINX_CONF = "/etc/nginx/nginx.conf"
# 主配置里的插入锚点：缓存层 server 块的 server_name（主配置里唯一出现一次）
REFERRERS_FALLBACK_ANCHOR = "server_name proxy_caching_;"
# 主配置备份（回滚用；补丁成功后删除）
REFERRERS_FALLBACK_BACKUP = "/etc/nginx/nginx.conf.referrers.bak"
# 空引用列表（OCI index）：语义「不知道有没有引用＝按没有处理」
REFERRERS_FALLBACK_BODY = (
    '{"schemaVersion":2,'
    '"mediaType":"application/vnd.oci.image.index.v1+json",'
    '"manifests":[]}'
)
# 空引用列表的 Content-Type
REFERRERS_FALLBACK_MEDIA_TYPE = "application/vnd.oci.image.index.v1+json"
# referrers 缓存有效期：与 manifest 同口径（统一 180 天）
REFERRERS_FALLBACK_TTL = "180d"
# 容器内 exec 的超时上限（补丁通道都是秒级命令，30 秒足够）
PROXY_EXEC_TIMEOUT = 30


def referrers_fallback_fragment() -> str:
    """referrers 兜底的 nginx 片段（内容确定 ⇒ 可反复重放）。

    片段内容：

    - 一个 ``/v2/<repo>/referrers/`` 的正则 location——**排在既有正则
      location 之前**（主配置里 include 插在缓存层 server 块的最前面）：
      nginx 的正则 location 先到先得，排在前面才不会落到默认的
      ``location /``（那里不缓存、直接回源）；
    - 缓存走既有缓存区（``proxy_cache_path`` 的 ``keys_zone=cache``），
      有效期与 manifest 同口径（180d）；
    - 上游失败（502/503/504/超时）由 ``error_page`` 转兜底 location，
      回一个 OCI 空引用列表（200 + ``application/vnd.oci.image.index.v1+json``）。

    ``proxy_set_header`` 与既有 manifest location 同口径（复制缓存层
    server 层的认证头组）：``Authorization`` 走 ``$finalAuth``（客户端自带
    的令牌优先，否则注入配置的凭据）。
    """
    return f"""    # {REFERRERS_FALLBACK_MARKER}
    # 代理 referrers 兜底：/v2/<repo>/referrers/<digest> 是镜像引用元数据查询，
    # 缓存未命中时回源；上游不可用（502/503/504/超时）时返回 OCI 空引用列表
    # （语义：不知道有没有引用＝按没有处理），对镜像内容与运行零影响。
    location ~ ^/v2/(.*)/referrers/ {{
        set $docker_proxy_request_type "referrers";
        add_header X-Docker-Registry-Proxy-Cache-Upstream-Status "$upstream_cache_status";
        add_header X-Docker-Registry-Proxy-Cache-Type "$docker_proxy_request_type";
        proxy_pass https://$targetHost;
        proxy_cache cache;
        proxy_cache_key $uri;
        proxy_cache_valid 200 {REFERRERS_FALLBACK_TTL};
        proxy_cache_use_stale error timeout updating;
        proxy_intercept_errors on;
        error_page 502 503 504 = @referrers_fallback;
        proxy_set_header Authorization $finalAuth;
        proxy_ssl_protocols TLSv1 TLSv1.1 TLSv1.2 TLSv1.3;
    }}

    location @referrers_fallback {{
        default_type {REFERRERS_FALLBACK_MEDIA_TYPE};
        return 200 '{REFERRERS_FALLBACK_BODY}';
    }}
"""


# 主配置打补丁的脚本（在容器内执行）：标记在位即 ALREADY；锚点缺失即
# ANCHOR_MISSING（**什么都没改**，调用方按失败处理，不留半成品）。
_REFERRERS_PATCH_SCRIPT = f"""# {REFERRERS_FALLBACK_MARKER} patch
set -e
CONF={PROXY_NGINX_CONF}
BAK={REFERRERS_FALLBACK_BACKUP}
INC='include "{REFERRERS_FALLBACK_CONF}";  # {REFERRERS_FALLBACK_MARKER}'
if grep -q '{REFERRERS_FALLBACK_MARKER}' "$CONF"; then
  echo ALREADY
  exit 0
fi
if ! grep -q '{REFERRERS_FALLBACK_ANCHOR}' "$CONF"; then
  echo ANCHOR_MISSING
  exit 3
fi
cp "$CONF" "$BAK"
awk -v inc="$INC" '
  !inserted && index($0, "{REFERRERS_FALLBACK_ANCHOR}") > 0 {{ print inc; print ""; inserted = 1 }}
  {{ print }}
' "$CONF" > "$CONF.new"
mv "$CONF.new" "$CONF"
if ! grep -q '{REFERRERS_FALLBACK_MARKER}' "$CONF"; then
  cp "$BAK" "$CONF"
  echo INSERT_FAILED
  exit 4
fi
echo PATCHED
"""

# 回滚脚本：还原主配置（备份在则还原）→ 按标记摘掉 include 行 → 删片段。
# 目的只有一个：**绝不留下打不开的配置**（下次容器启动 nginx -t 必须能过）。
_REFERRERS_ROLLBACK_SCRIPT = f"""# {REFERRERS_FALLBACK_MARKER} rollback
CONF={PROXY_NGINX_CONF}
FRAG={REFERRERS_FALLBACK_CONF}
BAK={REFERRERS_FALLBACK_BACKUP}
if [ -f "$BAK" ]; then
  cp "$BAK" "$CONF" || true
  rm -f "$BAK" || true
fi
if grep -q '{REFERRERS_FALLBACK_MARKER}' "$CONF" 2>/dev/null; then
  grep -v '{REFERRERS_FALLBACK_MARKER}' "$CONF" > "$CONF.rollback" || true
  mv "$CONF.rollback" "$CONF" || true
fi
rm -f "$FRAG" || true
echo ROLLED_BACK
"""


def proxy_container_name(port: int) -> str:
    """代理容器名：默认端口用固定名，其它端口加端口后缀。"""
    if port == DEFAULT_PROXY_PORT:
        return PROXY_CONTAINER_NAME
    return f"{PROXY_CONTAINER_NAME}-{port}"


def _failure_detail(exc: BaseException) -> str:
    """把异常整理成一句不泄露宿主路径的状态明细。

    状态明细会进 HTTP 响应：只给可诊断的信息（退出码、异常类别），
    宿主绝对路径与特权命令行只进日志。
    """
    if isinstance(exc, CommandError):
        return f"读取代理状态失败：宿主命令执行失败（退出码 {exc.returncode}）"
    if isinstance(exc, UnicodeDecodeError):
        return "读取代理状态失败：代理 CA 证书不是合法的 UTF-8 文本"
    if isinstance(exc, OSError):
        reason = exc.strerror or type(exc).__name__
        return f"读取代理状态失败：宿主访问失败（{reason}）"
    return f"读取代理状态失败：{type(exc).__name__}"


@dataclass(frozen=True)
class ProxyProbe:
    """一次健康探测的结果。"""

    tcp: bool
    http: bool
    detail: str

    @property
    def healthy(self) -> bool:
        """端口可连且能取到代理 CA 证书才算健康。"""
        return self.tcp and self.http


@dataclass(frozen=True)
class ProxyContainerStatus:
    """代理容器的存在与运行状态。"""

    exists: bool
    running: bool


@dataclass(frozen=True)
class ProxyStatus:
    """镜像代理的完整状态（设置页展示用）。

    ``healthy`` 要求端口可连且能取到代理 CA 证书；``certificate_ready`` 只看
    宿主上的 CA 文件是否已就位且可读；``cache_size_bytes`` 是缓存目录占用。
    """

    container: ProxyContainerStatus
    healthy: bool
    tcp_ok: bool
    ca_fetchable: bool
    detail: str
    cache_size_bytes: int
    certificate_ready: bool
    proxy_url: str


class RegistryProxyManager:
    """统一镜像代理的拉起、探活与 CA 分发。"""

    def __init__(
        self,
        config: PlatformConfig | None = None,
        privilege: Privilege | None = None,
    ) -> None:
        self.config = config or PlatformConfig.from_env()
        self.privilege = privilege or Privilege()
        self.last_error = ""

    # ---------------------------------------------------------------- 名称与路径
    @property
    def container_name(self) -> str:
        """代理容器名。生产配置按实例身份派生唯一名称。"""
        if self.config.proxy_container_name:
            return self.config.proxy_container_name
        if self.config.instance_id:
            suffix = hashlib.sha256(self.config.instance_id.encode()).hexdigest()[:12]
            return f"{PROXY_CONTAINER_NAME}-{suffix}"
        return proxy_container_name(self.config.proxy_port)

    @property
    def ownership_labels(self) -> dict[str, str]:
        """能够验证代理归属的实例标签。"""
        if not self.config.instance_id or self.config.deployer_uid is None:
            return {}
        return {
            "sandbox.platform/instance-id": self.config.instance_id,
            "sandbox.platform/deployer-uid": str(self.config.deployer_uid),
        }

    def _assert_owned_or_absent(self) -> None:
        """拒绝操作无法证明属于当前实例的同名代理容器。"""
        if not self.ownership_labels or not self.container_exists():
            return
        result = run(
            self.privilege.wrap(["docker", "inspect", "--format", "{{json .Config.Labels}}", self.container_name]),
            check=False, timeout=DOCKER_INSPECT_TIMEOUT,
        )
        try:
            labels = json.loads(result.stdout.strip()) if result.ok else {}
        except json.JSONDecodeError:
            labels = {}
        if not isinstance(labels, dict) or any(labels.get(k) != v for k, v in self.ownership_labels.items()):
            raise ProxyError(f"拒绝操作归属不明或属于其他实例的代理容器：{self.container_name}")

    @property
    def proxy_url(self) -> str:
        """沙箱守护进程访问代理用的 URL。"""
        return f"http://{self.config.proxy_address}:{self.config.proxy_port}"

    @property
    def ca_certificate_path(self) -> Path:
        """宿主上的代理 CA 证书路径（对应容器内 ``/ca/ca.crt``）。"""
        return self.config.proxy_ca_dir / CA_CERT_FILENAME

    @property
    def ca_key_path(self) -> Path:
        """宿主上的代理 CA 私钥路径（对应容器内 ``/ca/ca.key``）。"""
        return self.config.proxy_ca_dir / CA_KEY_FILENAME

    # ---------------------------------------------------------------- 目录
    def ensure_directories(self) -> None:
        """创建缓存目录与 CA 目录（幂等）。"""
        for path in (self.config.proxy_cache_dir, self.config.proxy_ca_dir):
            run(
                self.privilege.wrap(["install", "-d", "-m", "0755", str(path)]),
                check=True,
            )

    # ---------------------------------------------------------------- 镜像
    def host_image_exists(self) -> bool:
        """宿主 root 守护进程里是否已有代理镜像。"""
        return run(
            self.privilege.wrap(["docker", "image", "inspect", self.config.proxy_image]),
            check=False,
        ).ok

    def ensure_image(self) -> bool:
        """确保代理镜像在宿主上就位（首启自动拉取一次）。"""
        if self.host_image_exists():
            return True
        logger.info("拉取代理镜像：%s", self.config.proxy_image)
        result = run(
            self.privilege.wrap(["docker", "pull", self.config.proxy_image]),
            check=False,
            timeout=900,
        )
        if not result.ok:
            logger.error("拉取代理镜像失败：%s", result.output.strip())
            return False
        return True

    # ---------------------------------------------------------------- 容器
    def container_exists(self) -> bool:
        """代理容器是否存在。"""
        return run(
            self.privilege.wrap(
                ["docker", "inspect", "--type", "container", self.container_name]
            ),
            check=False,
            timeout=DOCKER_INSPECT_TIMEOUT,
        ).ok

    def container_running(self) -> bool:
        """代理容器是否在运行。"""
        result = run(
            self.privilege.wrap(
                ["docker", "inspect", "--format", "{{.State.Running}}", self.container_name]
            ),
            check=False,
            timeout=DOCKER_INSPECT_TIMEOUT,
        )
        return result.ok and result.stdout.strip() == "true"

    def container_status(self) -> ProxyContainerStatus:
        """代理容器的存在与运行状态。"""
        if not self.container_exists():
            return ProxyContainerStatus(exists=False, running=False)
        return ProxyContainerStatus(exists=True, running=self.container_running())

    def _bind_mounts_match(self) -> bool:
        """既有容器的绑定挂载是否与当前配置一致。

        数据根被重定向过（例如测试用临时目录）时，容器的挂载会指向旧路径，
        此时必须重建容器，否则缓存与 CA 会写到错误的地方。
        """
        result = run(
            self.privilege.wrap(
                ["docker", "inspect", "--format", "{{json .Mounts}}", self.container_name]
            ),
            check=False,
            timeout=DOCKER_INSPECT_TIMEOUT,
        )
        if not result.ok:
            return False
        try:
            mounts = json.loads(result.stdout.strip() or "[]")
        except json.JSONDecodeError:
            return False
        found = {
            item.get("Source"): item.get("Destination")
            for item in mounts
            if isinstance(item, dict)
        }
        expected = {
            str(self.config.proxy_cache_dir): PROXY_CACHE_MOUNT,
            str(self.config.proxy_ca_dir): PROXY_CA_MOUNT,
        }
        return all(found.get(source) == destination for source, destination in expected.items())

    def _run_container(self) -> bool:
        """拉起代理容器。"""
        args = [
            "docker",
            "run",
            "-d",
            "--name",
            self.container_name,
            "--restart",
            "unless-stopped",
            "-p",
            f"127.0.0.1:{self.config.proxy_port}:{PROXY_INTERNAL_PORT}",
        ]
        for key, value in self.ownership_labels.items():
            args.extend(["--label", f"{key}={value}"])
        for key, value in self._container_env().items():
            args.extend(["-e", f"{key}={value}"])
        args.extend(
            [
                "-v",
                f"{self.config.proxy_cache_dir}:{PROXY_CACHE_MOUNT}",
                "-v",
                f"{self.config.proxy_ca_dir}:{PROXY_CA_MOUNT}",
                self.config.proxy_image,
            ]
        )
        result = run(self.privilege.wrap(args), check=False, timeout=300)
        if not result.ok:
            self.last_error = result.output.strip()
            logger.error("启动代理容器失败：%s", self.last_error)
            return False
        return True

    def _container_env(self) -> dict[str, str]:
        """平台托管的容器 env（启动时以 ``-e`` 显式传入的那几个）。

        平台只管这几个：仓库清单、禁用 IPv6 解析、manifest 缓存开关、manifest
        三层有效期、nginx inactive 回收阈值。镜像自带的其余 env（两个分层正则
        等）平台不接管。
        """
        return {
            "REGISTRIES": " ".join(self.config.proxy_registries),
            # 容器无 IPv6 出口，resolver 若先返回 AAAA 会让 CONNECT 不可达并报 502；
            # 此 env 让入口脚本生成 ipv6=off，仅在创建时生效，依赖 env 漂移重建落地。
            "DISABLE_IPV6": "true",
            "ENABLE_MANIFEST_CACHE": "true",
            "MANIFEST_CACHE_PRIMARY_TIME": MANIFEST_CACHE_PRIMARY_TIME,
            "MANIFEST_CACHE_SECONDARY_TIME": MANIFEST_CACHE_SECONDARY_TIME,
            "MANIFEST_CACHE_DEFAULT_TIME": MANIFEST_CACHE_DEFAULT_TIME,
            "CACHE_INACTIVE": CACHE_INACTIVE,
        }

    @staticmethod
    def _env_value_matches(key: str, actual: str | None, expected: str) -> bool:
        """env 值是否一致（列表型 env 按**集合**比较）。

        ``REGISTRIES`` 之类是空格分隔的列表值：同集合不同书写顺序**不算**
        漂移（否则会白白删掉一个健康的容器重建）。其余 env 按字面比较。
        """
        if actual is None:
            return False
        if key in ENV_LIST_KEYS:
            return sorted(actual.split()) == sorted(expected.split())
        return actual == expected

    def _container_env_matches(self) -> bool:
        """容器当前 env 是否与平台托管 env 一致（不一致 → 需重建容器）。

        ``docker restart`` **不会**换 env：改了启动参数想让新值生效，必须
        删除后重建容器。因此重启 / 确保在跑的路径都要先对账 env。

        探测失败（命令失败 / 超时 / 输出为空 / 输出不可解析）→ **视为一致**
        （不触发重建）：重建是破坏性操作（容器 id 与进程都换掉），不能因
        一次探测失败就删容器——宁可不重建（旧 env 继续跑），也不误删。

        **每一次 fail-open 都打 warning**（容器名 + 原因）：静默的「视为
        一致」会让 env 漂移被吞掉，事后无从查起（这正是本轮审查补的洞）。
        """
        try:
            result = run(
                self.privilege.wrap(
                    [
                        "docker",
                        "inspect",
                        "--format",
                        "{{json .Config.Env}}",
                        self.container_name,
                    ]
                ),
                check=False,
                timeout=DOCKER_INSPECT_TIMEOUT,
            )
        except CommandError as exc:
            logger.warning(
                "代理容器 env 探测失败（%s）：%s；按「视为一致」处理，不重建容器",
                self.container_name,
                exc,
            )
            return True
        if not result.ok:
            logger.warning(
                "代理容器 env 探测失败（%s，退出码 %s）；按「视为一致」处理，不重建容器",
                self.container_name,
                result.returncode,
            )
            return True
        raw_text = result.stdout.strip()
        if not raw_text:
            # 探测不到 env（输出为空）→ 视为一致：不因探测失败删容器
            logger.warning(
                "代理容器 env 探测输出为空（%s）；按「视为一致」处理，不重建容器",
                self.container_name,
            )
            return True
        try:
            raw = json.loads(raw_text)
        except json.JSONDecodeError as exc:
            logger.warning(
                "代理容器 env 探测输出不可解析（%s）：%s；按「视为一致」处理，不重建容器",
                self.container_name,
                exc,
            )
            return True
        if not isinstance(raw, list):
            logger.warning(
                "代理容器 env 探测输出不是列表（%s）；按「视为一致」处理，不重建容器",
                self.container_name,
            )
            return True
        current: dict[str, str] = {}
        for item in raw:
            if not isinstance(item, str) or "=" not in item:
                continue
            key, _, value = item.partition("=")
            current[key] = value
        return all(
            self._env_value_matches(key, current.get(key), value)
            for key, value in self._container_env().items()
        )

    def ensure_running(self, timeout: int = 120) -> bool:
        """幂等拉起代理并等到健康。

        返回 ``True`` 表示代理已在跑且健康；``False`` 表示拉起失败或健康检查不通过。
        调用方必须据此失败——代理不可达时不走降级直连。

        并发调用由文件锁串行化：两个沙箱同时创建时只能有一个去建容器。
        """
        self.config.lock_root.mkdir(parents=True, exist_ok=True)
        lock_path = self.config.lock_root / "registry-proxy.lock"
        with open(lock_path, "a+") as lock_file:
            fcntl.flock(lock_file.fileno(), fcntl.LOCK_EX)
            try:
                return self._ensure_running_locked(timeout)
            finally:
                fcntl.flock(lock_file.fileno(), fcntl.LOCK_UN)

    def _ensure_running_locked(self, timeout: int) -> bool:
        """临界区内的拉起实现（调用方必须已持有代理锁）。"""
        self._assert_owned_or_absent()
        self.ensure_directories()
        self.last_error = ""
        if self.container_exists():
            if not self._bind_mounts_match():
                logger.warning("代理容器挂载与当前配置不一致，重建容器")
                self._remove_or_raise()
            elif not self._container_env_matches():
                logger.warning("代理容器 env 与当前配置不一致，重建容器")
                self._remove_or_raise()
            elif not self.container_running():
                logger.info("代理容器已存在但未运行，启动它")
                started = run(
                    self.privilege.wrap(["docker", "start", self.container_name]),
                    check=False,
                    timeout=120,
                )
                if not started.ok:
                    # 起不动的容器（比如端口被占）不能一直占着名字：删掉重建
                    self.last_error = started.output.strip()
                    logger.warning("代理容器启动失败，删除后重建：%s", self.last_error)
                    self._remove_or_raise()
        if not self.container_exists():
            if not self.ensure_image():
                return False
            if not self._run_container():
                return False

        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            probe = self.probe()
            if probe.healthy:
                self.harden_ca_permissions()
                # 代理健康后重放 referrers 兜底补丁（幂等）：容器被重建过
                # （env/挂载漂移）时补丁会丢，这里补回来
                self._replay_referrers_fallback()
                logger.info("镜像代理已就绪：%s", self.proxy_url)
                return True
            time.sleep(2)
        logger.error("镜像代理未在 %s 秒内就绪：%s", timeout, self.proxy_url)
        return False

    def stop(self) -> bool:
        """停止本实例代理容器（不删除）。"""
        self._assert_owned_or_absent()
        if not self.container_exists():
            return True
        result = run(
            self.privilege.wrap(["docker", "stop", self.container_name]),
            check=False,
            timeout=120,
        )
        return result.ok

    def restart(self, timeout: int = 120) -> bool:
        """重启代理容器并等到健康。

        容器存在则重启（挂载与当前配置不一致时删除后按首次启动路径重建），
        不存在则先拉起（复用首次启动路径），随后轮询健康检查直到通过或超时。
        失败返回 ``False`` 并把原因写进 ``last_error``：**不做降级直连**
        （一期既定原则），调用方必须据此失败。

        并发调用由文件锁串行化（与 :meth:`ensure_running` 同一把锁）：
        重启期间另一条创建流程会**阻塞等待这把锁**，等重启结束后
        再判定代理可达性（不是看到「代理不可达」就直接失败）。
        """
        self.config.lock_root.mkdir(parents=True, exist_ok=True)
        lock_path = self.config.lock_root / "registry-proxy.lock"
        with open(lock_path, "a+") as lock_file:
            fcntl.flock(lock_file.fileno(), fcntl.LOCK_EX)
            try:
                return self._restart_locked(timeout)
            finally:
                fcntl.flock(lock_file.fileno(), fcntl.LOCK_UN)

    def _restart_locked(self, timeout: int) -> bool:
        """临界区内的重启实现（调用方必须已持有代理锁）。

        宿主命令失败（超时、命令不存在等）不让异常穿透到接口层：
        写 ``last_error`` 并返回 ``False``，重启接口据此稳定返回 200。
        """
        self.last_error = ""
        try:
            self._assert_owned_or_absent()
            self.ensure_directories()
            if self.container_exists():
                if not self._bind_mounts_match():
                    # 挂载与当前配置不一致（数据根被重定向过）：删除后按首次启动路径重建
                    logger.warning("代理容器挂载与当前配置不一致，删除后重建")
                    self._remove_or_raise()
                elif not self._container_env_matches():
                    # env 与当前配置不一致（如 manifest 有效期从 60d 改 180d）：
                    # `docker restart` 不会换 env，必须删除后重建才能生效
                    logger.warning("代理容器 env 与当前配置不一致，删除后重建")
                    self._remove_or_raise()
                else:
                    logger.info("重启代理容器：%s", self.container_name)
                    result = run(
                        self.privilege.wrap(["docker", "restart", self.container_name]),
                        check=False,
                        timeout=min(timeout, RESTART_COMMAND_TIMEOUT),
                    )
                    if not result.ok:
                        self.last_error = result.output.strip() or "代理容器重启失败"
                        logger.error("重启代理容器失败：%s", self.last_error)
                        return False
            if not self.container_exists():
                logger.info("代理容器不存在，先拉起再探活")
                if not self.ensure_image():
                    self.last_error = "代理镜像拉取失败"
                    logger.error("重启代理失败：%s", self.last_error)
                    return False
                if not self._run_container():
                    return False

            deadline = time.monotonic() + timeout
            while time.monotonic() < deadline:
                probe = self.probe()
                if probe.healthy:
                    self.harden_ca_permissions()
                    # 重启后重放 referrers 兜底补丁（幂等）
                    self._replay_referrers_fallback()
                    logger.info("镜像代理已重启并就绪：%s", self.proxy_url)
                    return True
                time.sleep(2)
            self.last_error = f"代理重启后未在 {timeout} 秒内通过健康检查"
            logger.error(self.last_error)
            return False
        except CommandError as exc:
            self.last_error = f"代理重启命令执行失败：{exc}"
            logger.error("重启代理失败：%s", exc)
            return False
        except ProxyError as exc:
            # 删除失败（重建路径）：错误已在 _remove_or_raise 里记过 last_error，
            # 这里不让异常穿透到接口层——重启接口据此稳定返回 200 + 失败状态
            self.last_error = str(exc)
            logger.error("重启代理失败：%s", exc)
            return False

    def remove(self) -> bool:
        """删除本实例代理容器。"""
        self._assert_owned_or_absent()
        if not self.container_exists():
            return True
        result = run(
            self.privilege.wrap(["docker", "rm", "-f", self.container_name]),
            check=False,
            timeout=120,
        )
        return result.ok

    def _remove_or_raise(self) -> None:
        """删除代理容器；删除失败**抛错**（fail loud，不静默吞掉）。

        删除失败还继续往下走 = 旧容器占着名字与端口，新容器起不来，**env
        漂移被静默吞掉**（最典型的表现：改了有效期，重启后旧 env 照旧跑，
        而日志里什么异常都没有）。重建路径上的删除必须失败即报错。

        抛 :class:`ProxyError`：它与代理的其它失败（不可达 / CA 读不到）
        同属一个域，调用方按同一口径处理。
        """
        if self.remove():
            return
        message = "删除代理容器失败（旧容器删不掉，env / 挂载漂移无法重建）"
        self.last_error = f"{message}：{self.container_name}"
        logger.error("%s：%s", message, self.container_name)
        raise ProxyError(self.last_error)

    # ---------------------------------------------------------------- referrers 兜底
    def _exec_in_proxy(
        self,
        argv: list[str],
        *,
        stdin_text: str | None = None,
        timeout: int = PROXY_EXEC_TIMEOUT,
    ) -> CommandResult:
        """在代理容器内执行一条命令（补丁通道）。

        ``stdin_text`` 非空时带 ``-i``：脚本走标准输入，避开多层引号转义。
        """
        flags = ["-i"] if stdin_text is not None else []
        return run(
            self.privilege.wrap(
                ["docker", "exec", *flags, self.container_name, *[str(item) for item in argv]]
            ),
            stdin_text=stdin_text,
            check=False,
            timeout=timeout,
        )

    def _referrers_fallback_applied(self) -> bool:
        """主配置里是否已带标记行（补丁已在位的判据之一）。"""
        result = self._exec_in_proxy(
            [
                "sh",
                "-c",
                f"grep -q {shlex.quote(REFERRERS_FALLBACK_MARKER)} "
                f"{shlex.quote(PROXY_NGINX_CONF)}",
            ]
        )
        return result.ok

    def _referrers_fallback_fragment_text(self) -> str:
        """容器内片段文件的当前内容（不存在 → 空串）。"""
        result = self._exec_in_proxy(
            ["sh", "-c", f"cat {shlex.quote(REFERRERS_FALLBACK_CONF)}"]
        )
        return result.stdout if result.ok else ""

    def _rollback_referrers_fallback(self) -> None:
        """回滚 referrers 兜底补丁（还原主配置 + 摘掉 include 行 + 删片段）。

        回滚后容器里**不残留任何半成品**：主配置回到可启动形态（下次容器
        启动的 ``nginx -t`` 必须能过），片段文件也不留。
        """
        try:
            result = self._exec_in_proxy(["sh", "-s"], stdin_text=_REFERRERS_ROLLBACK_SCRIPT)
        except CommandError as exc:
            # 回滚命令本身跑不起来（如超时）：不掩盖原始错误，只记日志
            logger.error("referrers 兜底补丁回滚命令执行失败：%s", exc)
            return
        if not result.ok:
            logger.error("referrers 兜底补丁回滚失败：%s", result.output.strip())

    def _ensure_referrers_fallback(self) -> bool:
        """幂等打上 referrers 兜底补丁（上游失败 → 空引用列表）。

        步骤：片段落盘 → 主配置加 include 行 → ``nginx -t`` 校验 →
        ``nginx -s reload``。

        - **已在位**（主配置带标记行且片段内容一致）直接跳过：重复调用无害。
        - 校验或重载失败 → **先回滚再抛错**（:class:`ProxyError`）：
          绝不留下打不开的配置。
        - 容器没在跑 → 跳过（调用点在健康检查之后，理论不会走到）。
        """
        if not self.container_running():
            logger.warning("代理容器未运行，跳过 referrers 兜底补丁")
            return False

        desired = referrers_fallback_fragment()
        if self._referrers_fallback_applied() and (
            self._referrers_fallback_fragment_text() == desired
        ):
            return True

        written = self._exec_in_proxy(
            ["sh", "-c", f"cat > {shlex.quote(REFERRERS_FALLBACK_CONF)}"],
            stdin_text=desired,
        )
        if not written.ok:
            raise ProxyError(f"referrers 兜底片段写入失败：{written.output.strip()}")

        if not self._referrers_fallback_applied():
            patched = self._exec_in_proxy(["sh", "-s"], stdin_text=_REFERRERS_PATCH_SCRIPT)
            if not patched.ok:
                self._rollback_referrers_fallback()
                raise ProxyError(f"referrers 兜底补丁写入失败：{patched.output.strip()}")

        checked = self._exec_in_proxy(["nginx", "-t"])
        if not checked.ok:
            self._rollback_referrers_fallback()
            raise ProxyError(f"referrers 兜底片段校验失败（已回滚）：{checked.output.strip()}")

        reloaded = self._exec_in_proxy(["nginx", "-s", "reload"])
        if not reloaded.ok:
            self._rollback_referrers_fallback()
            raise ProxyError(f"referrers 兜底片段重载失败（已回滚）：{reloaded.output.strip()}")

        # 成功：备份不再是回滚源，删掉（容器里不留半成品）
        self._exec_in_proxy(
            ["sh", "-c", f"rm -f {shlex.quote(REFERRERS_FALLBACK_BACKUP)}"]
        )
        logger.info("代理 referrers 兜底补丁已就位：%s", REFERRERS_FALLBACK_CONF)
        return True

    def _replay_referrers_fallback(self) -> None:
        """重放 referrers 兜底补丁（幂等；失败只记日志，不拖垮代理可用性）。

        补丁失败时**已经回滚**（代理仍以旧配置正常提供服务），所以这里
        **不**让沙箱创建失败：兜底是加固项，不是代理可用性的前提。但失败
        必须显式报错（ERROR 日志 + ``last_error``），不静默吞掉。
        """
        try:
            self._ensure_referrers_fallback()
        except (ProxyError, CommandError) as exc:
            self.last_error = f"referrers 兜底补丁失败：{exc}"
            logger.error("referrers 兜底补丁失败（已回滚，代理仍可用）：%s", exc)

    # ---------------------------------------------------------------- 状态查询
    def cache_size_bytes(self) -> int:
        """代理缓存目录的占用字节数。

        目录不存在按 0 计；统计失败只记日志并返回 0（展示用的数字，
        不因统计失败把整个状态查询变成失败）。``du`` 的超时按 30 秒封顶：
        状态接口不能等宿主命令跑满默认超时（300 秒）。
        路径用 ``--`` 隔开：以 ``-`` 开头的目录名不会被当成选项。
        """
        try:
            result = run(
                self.privilege.wrap(
                    ["du", "-sb", "--", str(self.config.proxy_cache_dir)]
                ),
                check=False,
                timeout=CACHE_SIZE_TIMEOUT,
            )
        except CommandError as exc:
            logger.warning("统计代理缓存占用失败：%s", exc)
            return 0
        if not result.ok:
            if not self.config.proxy_cache_dir.exists():
                return 0
            logger.warning("统计代理缓存占用失败：%s", result.output.strip())
            return 0
        first = result.stdout.strip().split("\n", 1)[0].split("\t", 1)[0].strip()
        try:
            return max(0, int(first))
        except ValueError:
            logger.warning("无法解析代理缓存占用：%s", result.stdout.strip())
            return 0

    def certificate_ready(self) -> bool:
        """代理 CA 证书是否已就位且可读。"""
        path = self.ca_certificate_path
        try:
            return bool(path.read_text(encoding="utf-8").strip())
        except FileNotFoundError:
            return False
        except PermissionError:
            try:
                result = run(
                    self.privilege.wrap(["cat", str(path)]),
                    check=False,
                    timeout=CACHE_SIZE_TIMEOUT,
                )
            except CommandError as exc:
                logger.warning("读取代理 CA 证书失败：%s", exc)
                return False
            return bool(result.ok and result.stdout.strip())
        except UnicodeDecodeError:
            logger.warning("代理 CA 证书不是合法的 UTF-8 文本")
            return False
        except OSError as exc:
            logger.warning("读取代理 CA 证书失败：%s", exc)
            return False

    def status(self) -> ProxyStatus:
        """代理的完整状态（容器 / 健康 / 缓存占用 / 证书就绪 / 访问地址）。

        状态查询**永不抛异常**：宿主命令失败、命令超时、证书读不出来都降级成
        「不健康 + 明细」，不让状态接口变成 500。
        """
        try:
            container = self.container_status()
            probe = self.probe()
            return ProxyStatus(
                container=container,
                healthy=probe.healthy,
                tcp_ok=probe.tcp,
                ca_fetchable=probe.http,
                detail=self._status_detail(container, probe),
                cache_size_bytes=self.cache_size_bytes(),
                certificate_ready=self.certificate_ready(),
                proxy_url=self.proxy_url,
            )
        except (CommandError, OSError, UnicodeDecodeError) as exc:
            logger.warning("读取代理状态失败，降级为不健康：%s", exc)
            return ProxyStatus(
                container=ProxyContainerStatus(exists=False, running=False),
                healthy=False,
                tcp_ok=False,
                ca_fetchable=False,
                detail=_failure_detail(exc),
                cache_size_bytes=0,
                certificate_ready=False,
                proxy_url=self.proxy_url,
            )

    @staticmethod
    def _status_detail(container: ProxyContainerStatus, probe: ProxyProbe) -> str:
        """状态明细：区分「容器不存在」「容器未运行」「端口不通」。"""
        if not container.exists:
            return f"代理容器不存在；{probe.detail}"
        if not container.running:
            return f"代理容器已存在但未运行；{probe.detail}"
        if not probe.tcp:
            return f"代理容器运行中但端口不通；{probe.detail}"
        if not probe.http:
            return f"代理端口可连但取不到 CA 证书；{probe.detail}"
        return probe.detail

    # ---------------------------------------------------------------- 健康检查
    def probe(self) -> ProxyProbe:
        """健康探测：端口可连 + 能从代理取到 CA 证书。"""
        tcp_ok, tcp_detail = self._tcp_probe()
        if not tcp_ok:
            return ProxyProbe(tcp=False, http=False, detail=tcp_detail)
        http_ok, http_detail = self._http_probe()
        return ProxyProbe(tcp=True, http=http_ok, detail=http_detail)

    def health_check(self) -> bool:
        """代理是否健康。"""
        return self.probe().healthy

    def _tcp_probe(self) -> tuple[bool, str]:
        """TCP 连接探测。"""
        try:
            with socket.create_connection(
                ("127.0.0.1", self.config.proxy_port), timeout=HEALTH_TCP_TIMEOUT
            ):
                return True, f"127.0.0.1:{self.config.proxy_port} 可连接"
        except OSError as exc:
            return False, f"127.0.0.1:{self.config.proxy_port} 连接失败：{exc}"

    def _http_probe(self) -> tuple[bool, str]:
        """HTTP 探测：向代理取 CA 证书（顺便验证代理链路与证书生成都正常）。"""
        url = f"http://127.0.0.1:{self.config.proxy_port}/ca.crt"
        # 显式清空代理设置，避免宿主自身的 http_proxy 环境变量干扰探测
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        try:
            with opener.open(url, timeout=HEALTH_HTTP_TIMEOUT) as response:
                payload = response.read()
        except (
            urllib.error.URLError,
            http.client.HTTPException,
            OSError,
            ValueError,
        ) as exc:
            # HTTPException 覆盖截断响应 / 坏状态行这类“连接通了但响应不完整”的情形
            return False, f"取 CA 证书失败（{url}）：{exc}"
        if b"BEGIN CERTIFICATE" not in payload:
            return False, f"CA 响应不是证书（{url}）"
        return True, f"CA 证书可取（{url}，{len(payload)} 字节）"

    # ---------------------------------------------------------------- CA
    def ca_cert_digest(self) -> str:
        """代理 CA 证书的指纹（内容 sha256 前 16 位）。

        内容先做空白归一化再哈希：换行与缩进差异不算「CA 变了」。
        取不到证书时返回空串（证书还没生成或读不到）：调用方据此判断
        「指纹是否变化」时，空串不等于「变了」。
        """
        try:
            content = self.read_ca_certificate()
        except (ProxyError, CommandError, OSError, UnicodeDecodeError):
            return ""
        normalized = "\n".join(
            line.strip() for line in content.splitlines() if line.strip()
        )
        return hashlib.sha256(normalized.encode("utf-8")).hexdigest()[:16]

    def harden_ca_permissions(self) -> None:
        """收紧 CA 私钥权限（0600），证书保持 0644。"""
        run(
            self.privilege.wrap(["chmod", "0600", str(self.ca_key_path)]),
            check=False,
        )
        run(
            self.privilege.wrap(["chmod", "0644", str(self.ca_certificate_path)]),
            check=False,
        )

    def read_ca_certificate(self) -> str:
        """读代理 CA 证书文本。

        证书不是合法 UTF-8 文本时抛 :class:`ProxyError`：内容读不出来
        既算不了指纹，也合并不了证书链。
        """
        path = self.ca_certificate_path
        try:
            return path.read_text(encoding="utf-8")
        except PermissionError:
            result = run(self.privilege.wrap(["cat", str(path)]), check=False)
            if not result.ok:
                raise ProxyError(f"读不到代理 CA 证书：{path}") from None
            return result.stdout
        except FileNotFoundError:
            raise ProxyError(f"代理 CA 证书不存在：{path}") from None
        except UnicodeDecodeError as exc:
            raise ProxyError(f"代理 CA 证书不是合法的 UTF-8 文本：{path}") from exc

    def read_system_ca_bundle(self) -> str:
        """读宿主系统 CA 束文本。"""
        path = self.config.system_ca_bundle
        try:
            return path.read_text(encoding="utf-8")
        except PermissionError:
            result = run(self.privilege.wrap(["cat", str(path)]), check=False)
            if not result.ok:
                raise ProxyError(f"读不到系统 CA 束：{path}") from None
            return result.stdout
        except FileNotFoundError:
            raise ProxyError(f"系统 CA 束不存在：{path}") from None

    def install_ca_bundle(self, user: SystemUser) -> Path:
        """把「系统 CA 束 + 代理 CA」合并成单个文件，装到沙箱用户家目录。

        合并而不是只放代理 CA：沙箱里访问非代理目标（业务 API、数据库等）时
        仍需要系统根证书；只信任代理 CA 会让非代理 TLS 全部失败。

        文件属主是沙箱用户、权限 0644：免 root 守护进程以该用户身份运行，
        必须能读到它（``SSL_CERT_FILE`` 指向该文件）。
        """
        system_ca = self.read_system_ca_bundle()
        proxy_ca = self.read_ca_certificate()
        bundle = system_ca.rstrip() + "\n" + proxy_ca.rstrip() + "\n"

        target = ca_bundle_path(user.home)
        # CA 证书是公开材料；中转文件放在可遍历的系统临时目录，避免沙箱用户
        # 无法穿过服务私有数据根读取它。文件名随机且最终会立即删除。
        handle = tempfile.NamedTemporaryFile(
            "w", encoding="utf-8", prefix="ca-bundle-", suffix=".crt", delete=False,
        )
        with handle:
            handle.write(bundle)
        temp_path = Path(handle.name)
        try:
            # 宿主 root 只准备私有中转文件。沙箱家目录的遍历、目录创建和
            # 目标写入都由沙箱身份完成，避免 root 跟随用户可控符号链接。
            run(self.privilege.wrap(["chmod", "0644", str(temp_path)]), check=True)
            from .daemon import UserContext, UserDaemon

            daemon = UserDaemon(
                UserContext(user=user.name, uid=user.uid, gid=user.gid, home=user.home),
                self.privilege,
            )
            parent = daemon.run_as_user(["install", "-d", "-m", "0755", str(target.parent)], check=False)
            if not parent.ok:
                raise ProxyError(f"无法以沙箱身份准备 CA 目录：{target.parent}")
            installed = daemon.run_as_user(
                ["install", "-m", "0644", str(temp_path), str(target)], check=False
            )
            if not installed.ok:
                raise ProxyError(f"无法以沙箱身份安装 CA 束：{target}")
        finally:
            temp_path.unlink(missing_ok=True)
        logger.info("已由沙箱身份安装合并 CA 束：%s（属主 %s）", target, user.name)
        return target
