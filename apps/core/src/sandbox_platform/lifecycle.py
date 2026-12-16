"""沙箱生命周期编排。

一期由命令行薄壳调用，二期由同一模块暴露为 HTTP 路由，行为保持等价。

创建固定 7 步：建用户 → 登记子 ID 段 → 写并起用户级守护进程 → 解析用户声明挂载
→ 起沙箱容器 → 写元数据 → 输出连接方式。任一步失败立即中断，并回滚已完成步骤。

安全约定：

- 沙箱名、镜像名、网络名、环境变量名一律先校验再使用。
- 删除路径不信任元数据：用户信息现查 ``getent passwd``，家目录取查询结果，
  单元路径按查询到的家目录重算，网络只回收平台自建的那一个。
- 同名沙箱的创建 / 启动 / 停止 / 删除按名串行化：并发创建同名沙箱会并行建同一套
  用户、子 ID 段与容器，后到者的回滚会删掉先到者已跑起来的沙箱。
"""

from __future__ import annotations

import fcntl
import logging
import os
import re
import shutil
import stat
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from pathlib import Path

from .command import CommandResult, run
from .config import PlatformConfig
from .daemon import (
    LABEL_MANAGED,
    LABEL_NAME,
    LABEL_ROLE,
    ROLE_DEPENDENCY,
    ROLE_SANDBOX,
    UserContext,
    UserDaemon,
)
from .errors import (
    AlreadyExistsError,
    CommandError,
    ConfigError,
    LifecycleError,
    NotFoundError,
    ProxyError,
    RefreshError,
    SandboxConflictError,
    SandboxError,
    ValidationError,
)
from .files import (
    FileSpec,
    SandboxHomeScope,
    StagedInjection,
    parse_file_declarations,
    probe_host_path,
    stage_file_copies_detailed,
    staging_root,
)
from .forwarding import LABEL_FORWARD_ROLE, ROLE_FORWARD, PortForwardManager
from .images import (
    IMAGE_SOURCE_AUTO,
    IMAGE_SOURCE_CHOICES,
    HostImage,
    ImageManager,
)
from .metadata import (
    STATE_DELETED,
    STATE_RUNNING,
    STATE_STOPPED,
    InjectionRecord,
    MetadataStore,
    SandboxMetadata,
    injection_entry_id,
)
from .mounts import MountSpec, parse_mounts, socket_mount
from .hoststate import HostState
from .namelock import MSG_CONFLICT, NameLockHandle, NameLocker
from .proxy import ProxyStatus, RegistryProxyManager
from .refresh import (
    MSG_ENTRY_NOT_FOUND,
    REASON_CONFLICT,
    REASON_NOT_FOUND,
    InjectionRefresher,
    RefreshResult,
    helper_path,
    remove_spool_root,
    wait_for_helper_writers,
)
from .userspace import Privilege, SystemUser, UserSpaceManager

logger = logging.getLogger(__name__)

SANDBOX_NAME_PATTERN = re.compile(r"[a-z0-9][a-z0-9_-]{0,23}")
IMAGE_NAME_PATTERN = re.compile(r"[A-Za-z0-9][A-Za-z0-9._/:@-]*")
NETWORK_NAME_PATTERN = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]*")
ENV_KEY_PATTERN = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")
SYSTEM_USER_NAME_PATTERN = re.compile(r"[a-z_][a-z0-9_-]{0,30}")

MAX_SYSTEM_USER_LENGTH = 31

# 平台注入到沙箱容器的环境变量：实际生效的 docker 网络名。
# 容器内变量（与终端会话注入的 ``SANDBOX_TERMINAL_SESSION`` 命名风格一致），
# 不是宿主平台参数（平台参数前缀是 ``SANDBOX_PLATFORM_*``）。
SANDBOX_NETWORK_ENV = "SANDBOX_NETWORK"

# 平台强制注入到沙箱容器的 locale 变量与取值（**平台值优先**）。
#
# 双层口径：镜像 ENV（``LANG`` / ``LC_ALL`` = ``C.UTF-8``）是**基础层**，
# 平台在起容器时再注入一遍是**强制层**——docker 的 ``-e`` 会覆盖镜像 ENV，
# 且 ``LC_ALL`` 的优先级高于 ``LANG``：用户经创建参数声明任一条就能把容器内
# locale 打回非 UTF-8（中文输出可能间歇乱码）。所以平台层必须两条都注入，
# 且平台值覆盖用户声明的同名变量。
SANDBOX_LANG_ENV = "LANG"
SANDBOX_LC_ALL_ENV = "LC_ALL"
SANDBOX_LOCALE_VALUE = "C.UTF-8"

# 平台强制注入到沙箱容器的镜像缓存清单入口：后端可达地址 + 受限令牌。
# 服务端（console）在创建 / 启动沙箱时以可选参数递进来（URL 由配置 / 探测
# 得出、令牌从服务端自己的凭据文件读出），核心包不做任何解析与兜底——
# 仅在新建容器时注入。平台值优先，metadata.env 只保存用户声明值。
SANDBOX_IMAGE_CACHE_URL_ENV = "SANDBOX_IMAGE_CACHE_URL"
SANDBOX_IMAGE_CACHE_TOKEN_ENV = "SANDBOX_IMAGE_CACHE_TOKEN"

RECLAIM_UNTOUCHED_NOTE = "用户挂载的宿主机目录不受影响"
RECLAIM_INCOMPLETE_NOTE = "依赖容器清单可能不完整（实时探测失败，仅列出元数据中已知的依赖容器）"

CREATE_STEP_NAMES = (
    "创建专属用户",
    "登记子 UID/GID 段",
    "写入并启动 systemd 用户单元",
    "解析用户声明挂载",
    "启动沙箱容器",
    "写入沙箱元数据",
    "输出连接方式与命令提示",
)

# 注入文件副本的步骤名：它是创建流程里的一步，但**不占**上面 7 步的名额
# （7 项步骤名保持不变，前端与文档的步骤清单不受影响）。
FILE_STAGE_STEP = "注入文件副本"


# ---------------------------------------------------------------- 请求与结果
@dataclass(frozen=True)
class CreateRequest:
    """创建沙箱的入参。

    ``image`` **必填**：默认沙箱镜像已退役，平台不再有兜底镜像。
    ``image_source`` 取 ``auto``（默认）或 ``host``（强制从宿主注入）。
    ``files`` 是文件注入声明（``宿主路径:容器路径``）：平台把宿主文件复制到
    沙箱用户家目录后以只读方式挂进容器，原件零接触。

    ``image_cache_url`` / ``image_cache_token`` 是服务端递进来的镜像缓存
    清单注入参数（模板注入先例的同款位置：服务端读自己的状态、以参数递
    核心包执行，核心包不知道业务存在）：

    - 只由服务端在创建 / 启动沙箱时推导（URL 由服务端配置 / 探测得出、
      令牌从服务端自己的凭据文件读出），两值都可随时重推导，故
      **不进 metadata**（与 ``SANDBOX_NETWORK`` / locale 注入同口径）；
    - 核心包不做任何解析与兜底：递进来（非空）就在
      :meth:`SandboxService._run_sandbox_container` 里平台强制注入
      （平台值优先），没递 / 空值就跳过注入。已有容器再次启动时沿用原环境。
    """

    name: str
    image: str
    mount_declarations: tuple[str, ...] = ()
    files: tuple[str, ...] = ()
    command: tuple[str, ...] | None = None
    env: dict[str, str] = field(default_factory=dict)
    workdir: str | None = None
    network_name: str | None = None
    image_source: str = IMAGE_SOURCE_AUTO
    image_cache_url: str | None = None
    # repr=False：令牌本体不进 repr（对齐服务端 ImageCacheInjection.token 的
    # 同款纪律，防异常回溯 / 调试日志泄露）；eq / replace 语义不受影响。
    image_cache_token: str | None = field(default=None, repr=False)


@dataclass(frozen=True)
class ConnectionInfo:
    """沙箱连接方式与命令提示。"""

    socket_path: str
    container_name: str
    exec_command: str
    docker_command: str
    notes: tuple[str, ...] = ()


@dataclass(frozen=True)
class CreateResult:
    """创建沙箱的结果。"""

    metadata: SandboxMetadata
    connection: ConnectionInfo
    steps: tuple[str, ...] = ()


@dataclass(frozen=True)
class ReclaimPlan:
    """删除沙箱时的回收清单。"""

    sandbox_name: str
    items: tuple[str, ...] = ()
    untouched_note: str = RECLAIM_UNTOUCHED_NOTE
    user_mounts: tuple[str, ...] = ()
    incomplete: bool = False


@dataclass(frozen=True)
class DeleteResult:
    """删除沙箱的结果。

    ``removed`` 是确实回收掉的资源；``failed`` 是尝试过但没成功的条目，
    带原因，如实上报，不吞掉。
    """

    name: str
    existed: bool
    removed: tuple[str, ...] = ()
    failed: tuple[str, ...] = ()
    plan: ReclaimPlan | None = None


@dataclass(frozen=True)
class ProxyRestartResult:
    """重启镜像代理的结果。

    ``success`` 表示重启后代理已通过健康检查；``ca_changed`` 表示代理 CA 指纹
    与重启前不一致（**变更前后都读得到证书**才算变了，读不到不算）；
    ``ca_reinstalled`` 表示合并证书链确实重装过——CA 变了但新 CA 读不到时为
    ``False``，不把未修复报成已修复；``reinstalled_users`` 是因此重装了合并
    CA 束的沙箱用户，``failed_users`` 是重装失败的用户（单个用户失败不阻断
    其余用户）。``message`` 是给用户看的中文结论（不含宿主路径与命令行原文）。
    """

    success: bool
    ca_changed: bool
    message: str
    reinstalled_users: tuple[str, ...] = ()
    failed_users: tuple[str, ...] = ()
    ca_reinstalled: bool = False


# ---------------------------------------------------------------- 入参校验
def validate_sandbox_name(name: str) -> str:
    """校验沙箱名（整串匹配，不接受前后多余字符）。"""
    if not name or not SANDBOX_NAME_PATTERN.fullmatch(name):
        raise ValidationError(
            f"沙箱名非法：{name!r}，只允许小写字母、数字、连字符与下划线，且以字母或数字开头（长度 1~24）"
        )
    return name


def validate_image_name(image: str) -> str:
    """校验镜像名（字符集限制，避免把任意字符串塞进 docker 参数）。"""
    if not image or not IMAGE_NAME_PATTERN.fullmatch(image):
        raise ValidationError(
            f"镜像名非法：{image!r}，只允许字母、数字与 . _ - / : @ 字符，且以字母或数字开头"
        )
    return image


def require_image_name(image: str | None) -> str:
    """校验镜像名；缺失时给出明确报错。

    默认沙箱镜像已退役，平台不再有兜底镜像：创建沙箱必须显式指定镜像。
    """
    if not image or not image.strip():
        raise ValidationError("必须显式指定沙箱镜像（默认镜像已退役）")
    return validate_image_name(image)


def validate_network_name(name: str) -> str:
    """校验网桥网络名。"""
    if not name or not NETWORK_NAME_PATTERN.fullmatch(name):
        raise ValidationError(
            f"网络名非法：{name!r}，只允许字母、数字与 . _ - 字符，且以字母或数字开头"
        )
    return name


def validate_env_pairs(env: dict[str, str]) -> dict[str, str]:
    """校验容器环境变量的键名（白名单字符集）。"""
    for key in env:
        if not key or not ENV_KEY_PATTERN.fullmatch(key):
            raise ValidationError(
                f"环境变量名非法：{key!r}，只允许字母、数字与下划线，且不能以数字开头"
            )
    return env


def validate_image_source(source: str) -> str:
    """校验镜像来源取值（``auto`` / ``host``）。"""
    if source not in IMAGE_SOURCE_CHOICES:
        raise ValidationError(
            f"镜像来源非法：{source!r}，只允许 {' / '.join(IMAGE_SOURCE_CHOICES)}"
        )
    return source


def validate_system_user_name(name: str) -> str:
    """校验系统用户名（会进 ``sudo -u`` 等特权命令，必须先过白名单）。"""
    if (
        not name
        or len(name) > MAX_SYSTEM_USER_LENGTH
        or not SYSTEM_USER_NAME_PATTERN.fullmatch(name)
    ):
        raise ValidationError(f"系统用户名非法：{name!r}")
    return name


def system_user_name_for_config(config: PlatformConfig, sandbox_name: str) -> str:
    """生成 Linux 支持长度内的实例沙箱账号名。"""
    name = config.system_user_name(sandbox_name)
    if len(name) <= MAX_SYSTEM_USER_LENGTH:
        return name
    if not config.instance_id or not name.startswith("i") or "-" not in name:
        return name
    # Keep the full instance discriminator and shorten the sandbox digest by one
    # character. The complete instance prefix is required for host-wide uniqueness.
    digest = name.rsplit("-", 1)[1]
    return f"{name[:22]}{digest[:9]}"


# ---------------------------------------------------------------- 服务实现
class SandboxService:
    """沙箱生命周期服务（可复用模块，不依赖命令行）。"""

    def __init__(
        self,
        config: PlatformConfig | None = None,
        privilege: Privilege | None = None,
    ) -> None:
        self.config = config or PlatformConfig.from_env()
        if getattr(self.config, "instance_id", "") and os.geteuid() != 0:
            raise ConfigError("绑定实例的 SandboxService 只能由 root 受限 helper 进程运行")
        self.privilege = privilege or Privilege()
        if getattr(self.config, "instance_id", "") and self.privilege.enabled:
            raise ConfigError("绑定实例的 root helper 必须直接以 root 身份操作，禁止通用免密 sudo")
        self.userspace = UserSpaceManager(self.config, self.privilege)
        self.images = ImageManager(self.config, self.privilege)
        self.proxy = RegistryProxyManager(self.config, self.privilege)
        self.store = MetadataStore(self.config)
        self.host_state = None
        if getattr(self.config, "instance_id", ""):
            state_path = getattr(self.config, "host_state", None)
            lock_path = getattr(self.config, "host_lock_path", None)
            if not state_path or not lock_path:
                raise ConfigError("绑定实例缺少宿主归属记录或全局锁路径")
            self.host_state = HostState(
                Path(state_path) / "resources.json", Path(lock_path)
            )
        # 端口转发编排（能力本体在 forwarding 模块）：删除沙箱时要一并回收
        # 转发容器与转发记录，所以生命周期服务持有转发编排入口。
        self.forwards = PortForwardManager(self.config, self.privilege, self)
        # 注入副本刷新编排（能力本体在 refresh 模块）
        self.refreshes = InjectionRefresher(self.config, self.privilege, self)
        # 同名沙箱的**跨进程**互斥锁（平台数据根的 per-name flock）：
        # 控制台服务与命令行是两个进程，各有一把自己的进程内锁，
        # 进程内锁挡不住「控制台在刷新、命令行在删除同一个沙箱」。
        self.locker = NameLocker(self.config, self.privilege)
        # 按沙箱名的进程内互斥锁：同名沙箱的操作必须串行
        self._name_locks: dict[str, threading.RLock] = {}
        self._name_locks_guard = threading.Lock()

    # ---------------------------------------------------------------- 按名互斥
    def _name_lock(self, name: str) -> threading.RLock:
        """取某个沙箱名的进程内互斥锁（同名串行化）。

        用可重入锁：将来某个操作内部再调用同名操作时不会自锁死。
        """
        with self._name_locks_guard:
            lock = self._name_locks.get(name)
            if lock is None:
                lock = threading.RLock()
                self._name_locks[name] = lock
            return lock

    def _name_claim_path(self, name: str) -> Path:
        """沙箱名的占位文件路径（``<平台数据根>/locks/<name>.lock``）。"""
        return self.config.lock_root / f"{name}.lock"

    @contextmanager
    def _sandbox_lock(self, name: str) -> Iterator[NameLockHandle]:
        """同名沙箱的互斥锁：**跨进程 flock** + 进程内 name lock。

        顺序：**先抢跨进程锁（非阻塞）**，再拿进程内锁。反过来会让冲突被
        掩盖：第二个请求先在进程内锁上排队，等第一个做完才拿到跨进程锁——
        那时已经不冲突了，冲突就被悄悄吃掉了（用户看到的是「等了一会儿
        然后成功」，而不是「被拒」）。

        **冲突立即被拒**（非阻塞）：抛 :class:`SandboxConflictError`，
        不排队。同名沙箱的 refresh 与 start / stop / delete 互斥。

        **未知 name 不落锁文件**：锁目录不能随任意名字无界增长；名字不
        对应任何沙箱时只走进程内锁（后续流程自己报「不存在」）。
        """
        if not self.store.exists(name):
            with self._name_lock(name):
                yield NameLockHandle()
            return
        with self.locker.acquire(name) as handle:
            with self._name_lock(name):
                yield handle

    @contextmanager
    def _name_claim(self, name: str) -> Iterator[Path]:
        """原子占用沙箱名（占位文件用 ``O_EXCL`` 落）。

        「查-用」不是原子的：两个并发创建同名沙箱会同时通过存在性检查，
        并行建同一套用户、子 ID 段与容器。占位文件让「占用名字」这一步变成
        原子操作：并发时只有一个能占住，另一个直接拿到「沙箱已存在」。

        占位文件在创建失败时回收；创建成功后保留（名字随沙箱一起被占用），
        删除沙箱时释放。
        """
        path = self._name_claim_path(name)
        path.parent.mkdir(parents=True, exist_ok=True)
        fd = self._claim_name_fd(path, name)
        if fd is None:
            raise AlreadyExistsError(f"沙箱已存在：{name}")
        try:
            # 持有独占锁期间别人不能把占位文件当成残留接管
            fcntl.flock(fd, fcntl.LOCK_EX)
            try:
                yield path
            finally:
                fcntl.flock(fd, fcntl.LOCK_UN)
        except BaseException:
            try:
                path.unlink(missing_ok=True)
            except OSError as exc:  # pragma: no cover - 回收失败只记日志
                logger.warning("回收沙箱名占位文件失败：%s（%s）", path, exc)
            raise
        finally:
            os.close(fd)

    def _claim_name_fd(self, path: Path, name: str) -> int | None:
        """占住沙箱名并返回已打开的文件描述符；失败返回 ``None``。"""
        if self.store.exists(name):
            return None
        for _ in range(2):
            try:
                fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_RDWR, 0o600)
            except FileExistsError:
                if not self._takeover_stale_claim(path, name):
                    return None
                continue
            except OSError as exc:
                raise ConfigError(f"无法占用沙箱名 {name}：{exc}") from exc
            try:
                os.write(fd, f"{os.getpid()}\n".encode("utf-8"))
            except OSError:  # pragma: no cover - 写占位文件失败属于异常宿主状态
                os.close(fd)
                raise
            return fd
        return None

    def _takeover_stale_claim(self, path: Path, name: str) -> bool:
        """接管上次中断留下的占位文件。

        拿不到文件的独占锁说明有进程正在创建同名沙箱（占位仍然有效），
        此时不接管，直接判定名字已被占用。
        """
        if self.store.exists(name):
            return False
        try:
            fd = os.open(path, os.O_RDWR)
        except OSError:
            return False
        try:
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except OSError:
                return False
            if self.store.exists(name):
                return False
            try:
                path.unlink(missing_ok=True)
            except OSError as exc:  # pragma: no cover - 清理失败只记日志
                logger.warning("清理残留的沙箱名占位文件失败：%s（%s）", path, exc)
                return False
            return True
        finally:
            os.close(fd)

    def _release_name_claim(self, name: str) -> bool:
        """释放沙箱名的占位文件（名字重新变为可用）。"""
        path = self._name_claim_path(name)
        try:
            fd = os.open(path, os.O_RDWR)
        except FileNotFoundError:
            return False
        except OSError as exc:  # pragma: no cover - 释放失败只记日志
            logger.warning("释放沙箱名占位失败：%s（%s）", name, exc)
            return False
        try:
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except OSError:
                # 有进程正在创建同名沙箱，占位仍然有效
                return False
            try:
                path.unlink(missing_ok=True)
            except OSError as exc:  # pragma: no cover - 释放失败只记日志
                logger.warning("释放沙箱名占位失败：%s（%s）", name, exc)
                return False
            return True
        finally:
            os.close(fd)

    # ---------------------------------------------------------------- 归属核验
    def _owner_key(self, name: str) -> str:
        return f"{self.config.instance_id}/{name}"

    def _preflight_account_owner(self, name: str, username: str, user: SystemUser | None = None) -> None:
        if self.host_state is None:
            return
        with self.host_state.locked():
            records = self.host_state.read()["sandboxes"]
            record = records.get(self._owner_key(name))
            if record is None or record.get("system_user") != username:
                raise SandboxConflictError(f"系统账号已存在但无本实例可信归属：{username}")
            if user is not None and (record.get("uid"), record.get("gid")) != (user.uid, user.gid):
                raise SandboxConflictError(f"系统账号身份与宿主归属记录不符：{username}")

    def _register_account_owner(self, name: str, user: SystemUser) -> None:
        if self.host_state is None:
            return
        key = self._owner_key(name)
        with self.host_state.locked():
            state = self.host_state.read()
            existing = state["sandboxes"].get(key)
            value = {"instance_id": self.config.instance_id, "name": name,
                     "system_user": user.name, "uid": user.uid, "gid": user.gid,
                     "home": str(user.home)}
            if existing is not None and any(existing.get(k) != v for k, v in value.items()):
                raise SandboxConflictError(f"宿主归属记录与账号不符：{user.name}")
            state["sandboxes"][key] = value
            self.host_state.write(state)

    def _verify_metadata_owner(self, metadata: SandboxMetadata) -> None:
        if self.host_state is None:
            return
        if metadata.instance_id != self.config.instance_id:
            raise SandboxConflictError(f"沙箱元数据不属于当前实例：{metadata.name}")
        with self.host_state.locked():
            record = self.host_state.read()["sandboxes"].get(self._owner_key(metadata.name))
        if not record or any(record.get(k) != v for k, v in {
            "instance_id": self.config.instance_id, "name": metadata.name,
            "system_user": metadata.system_user, "uid": metadata.uid, "gid": metadata.gid,
            "home": metadata.home,
        }.items()):
            raise SandboxConflictError(f"沙箱缺少匹配的可信宿主归属记录：{metadata.name}")
        actual_user = self.userspace.lookup_user(metadata.system_user)
        if actual_user is None or (actual_user.uid, actual_user.gid, str(actual_user.home)) != (
            metadata.uid, metadata.gid, metadata.home
        ):
            raise SandboxConflictError(f"宿主账号实际身份与可信归属记录不符：{metadata.system_user}")
        if record.get("container_id") and record.get("container_id") != metadata.container_id:
            raise SandboxConflictError(f"沙箱容器 ID 与可信宿主归属记录不符：{metadata.name}")

    def _verify_bound_container(self, metadata: SandboxMetadata) -> None:
        if self.host_state is None:
            return
        self._verify_metadata_owner(metadata)
        with self.host_state.locked():
            record = self.host_state.read()["sandboxes"].get(self._owner_key(metadata.name))
        if not record or record.get("container_id") != metadata.container_id:
            raise SandboxConflictError(f"沙箱缺少完整容器 ID 宿主登记：{metadata.name}")
        if not re.fullmatch(r"[0-9a-f]{64}", metadata.container_id or ""):
            raise SandboxConflictError(f"沙箱元数据容器 ID 不完整：{metadata.name}")
        user = self.userspace.lookup_user(metadata.system_user)
        if user is None:
            raise SandboxConflictError(f"沙箱系统账号不存在：{metadata.system_user}")
        daemon = self._daemon_for_user(user)
        state = daemon.inspect_container_state(metadata.container_name)
        if state is not None:
            self._verify_container_state(metadata, daemon, state)

    def _register_container_owner(self, metadata: SandboxMetadata) -> None:
        if self.host_state is None:
            return
        with self.host_state.locked():
            state = self.host_state.read()
            record = state["sandboxes"].get(self._owner_key(metadata.name))
            if not record:
                raise SandboxConflictError(f"沙箱账号归属记录不存在：{metadata.name}")
            record["container_name"] = metadata.container_name
            record["container_id"] = metadata.container_id
            record["network_name"] = metadata.network_name if metadata.network_owned else ""
            self.host_state.write(state)

    def _verify_container(self, metadata: SandboxMetadata, daemon: UserDaemon) -> None:
        """Demand the recorded full ID and all ownership labels before acting."""
        state = daemon.inspect_container_state(metadata.container_name)
        if state is None:
            return
        actual_id = state[0]
        if not re.fullmatch(r"[0-9a-f]{64}", metadata.container_id or "") or actual_id != metadata.container_id:
            raise SandboxConflictError(f"沙箱容器完整 ID 与可信记录不符：{metadata.container_name}")
        labels = daemon.container_labels(actual_id)
        expected = {LABEL_NAME: metadata.name, LABEL_ROLE: ROLE_SANDBOX,
                    LABEL_MANAGED: "true", "sandbox.platform/instance-id": self.config.instance_id}
        if any(labels.get(key) != value for key, value in expected.items()):
            raise SandboxConflictError(f"沙箱容器实例归属标签无效：{metadata.container_name}")

    # ---------------------------------------------------------------- 查询
    def find(self, name: str) -> SandboxMetadata | None:
        """取沙箱元数据；不存在返回 ``None``。"""
        name = validate_sandbox_name(name)
        metadata = self.store.load(name)
        if metadata is not None:
            self._verify_metadata_owner(metadata)
            self._verify_bound_container(metadata)
        return metadata

    def get(self, name: str) -> SandboxMetadata:
        """取沙箱元数据；不存在抛 :class:`NotFoundError`。"""
        name = validate_sandbox_name(name)
        metadata = self.store.load(name)
        if metadata is None:
            raise NotFoundError(f"沙箱不存在：{name}")
        self._verify_metadata_owner(metadata)
        self._verify_bound_container(metadata)
        return metadata

    def list(self) -> list[SandboxMetadata]:
        """列出全部沙箱，并尽力刷新运行状态。"""
        result: list[SandboxMetadata] = []
        for metadata in self.store.list_all():
            try:
                self._verify_metadata_owner(metadata)
                self._verify_bound_container(metadata)
            except SandboxError:
                logger.error("忽略无可信实例归属的沙箱元数据：%s", metadata.name)
                continue
            result.append(self._refresh_state(metadata))
        return result

    def daemon_for(self, name: str) -> UserDaemon:
        """取沙箱对应的守护进程操作入口。

        沙箱不存在抛 :class:`NotFoundError`；执行身份（系统用户现查）与权限构造
        复用既有逻辑，调用方不另起一套特权路径。
        """
        metadata = self.get(name)
        return self._daemon_for(metadata)

    def _refresh_state(self, metadata: SandboxMetadata) -> SandboxMetadata:
        """按实际运行情况刷新沙箱状态。"""
        if not self.userspace.user_exists(metadata.system_user):
            metadata.state = STATE_DELETED
            return metadata
        daemon = self._daemon_for(metadata)
        if not daemon.socket_ready():
            metadata.state = STATE_STOPPED
            return metadata
        if daemon.container_running(metadata.container_name):
            metadata.state = STATE_RUNNING
        else:
            metadata.state = STATE_STOPPED
        return metadata

    # ---------------------------------------------------------------- 镜像与代理
    def list_host_images(self) -> list[HostImage]:
        """实时枚举宿主本地镜像（创建页下拉用）。

        含用户自己本地构建、任何仓库都没有的镜像；悬空镜像不进列表。
        """
        return self.images.list_host_images()

    def proxy_status(self) -> ProxyStatus:
        """镜像代理的运行与健康状态（设置页展示用）。"""
        return self.proxy.status()

    def restart_proxy(self, timeout: int = 120) -> ProxyRestartResult:
        """重启镜像代理；CA 指纹变化时为已有沙箱用户重装合并 CA 束。

        重启后比对代理 CA 指纹：指纹变了说明代理重新生成了 CA，
        沙箱里指向旧 CA 的合并证书链会失效，必须重装。

        指纹口径：**变更前后都读得到证书**才算「变了」——读不到（空串）
        不等于变了，否则 CA 首次生成会被误报成「CA 已变更」。
        """
        before = self.proxy.ca_cert_digest()
        ok = self.proxy.restart(timeout)
        after = self.proxy.ca_cert_digest()
        ca_changed = bool(before) and bool(after) and before != after
        reinstalled: tuple[str, ...] = ()
        failed: tuple[str, ...] = ()
        ca_reinstalled = False
        ca_unreadable = False
        if ca_changed:
            try:
                reinstalled, failed = self._reinstall_ca_bundles()
                ca_reinstalled = not failed
            except ProxyError as exc:
                # 新 CA 读不到：合并证书链装不了，如实回报「未重装」
                ca_unreadable = True
                logger.error(
                    "CA 指纹已变更，但新 CA 读取失败，未能重装合并证书链：%s", exc
                )
        if not ok:
            logger.error("重启镜像代理失败：%s", self.proxy.last_error)
            message = "代理重启失败，详见服务日志"
            if ca_changed:
                if ca_reinstalled:
                    message += (
                        f"；CA 指纹已变更，已为 {len(reinstalled)} 个沙箱用户重装合并 CA 束"
                    )
                else:
                    message += "；CA 指纹已变更，但合并证书链未能重装，请代理恢复后重新执行重启"
            return ProxyRestartResult(
                success=False,
                ca_changed=ca_changed,
                message=message,
                reinstalled_users=reinstalled,
                failed_users=failed,
                ca_reinstalled=ca_reinstalled,
            )
        if not ca_changed:
            message = "代理已重启并通过健康检查"
        elif ca_unreadable:
            message = (
                "代理已重启并通过健康检查；CA 指纹已变更，"
                "但新 CA 读取失败，未能重装合并证书链"
            )
        elif ca_reinstalled:
            message = (
                f"代理已重启并通过健康检查；CA 指纹已变更，"
                f"已为 {len(reinstalled)} 个沙箱用户重装合并 CA 束"
            )
        else:
            message = (
                "代理已重启并通过健康检查；CA 指纹已变更，"
                f"但 {len(failed)} 个沙箱用户重装合并 CA 束失败，详见服务日志"
            )
        return ProxyRestartResult(
            success=True,
            ca_changed=ca_changed,
            message=message,
            reinstalled_users=reinstalled,
            failed_users=failed,
            ca_reinstalled=ca_reinstalled,
        )

    def _reinstall_ca_bundles(self) -> tuple[tuple[str, ...], tuple[str, ...]]:
        """为已有沙箱用户重装合并 CA 束（代理 CA 变更后调用）。

        返回 (重装成功的用户名, 失败的用户名)。
        新 CA 读不到时抛 :class:`ProxyError`：调用方据此如实回报「未重装」，
        不把未修复报成已修复。
        用户信息现查 ``getent passwd``：元数据里的家目录不可信。
        单个用户失败只记日志并继续其余用户：一个人的异常不能拖垮整批重装。
        """
        # 先确认新 CA 读得到：读不到就不装（装上去的证书链也是错的）
        self.proxy.read_ca_certificate()
        reinstalled: list[str] = []
        failed: list[str] = []
        for metadata in self.store.list_all():
            user = self._resolve_user(metadata)
            if user is None:
                continue
            try:
                self.proxy.install_ca_bundle(user)
            except Exception as exc:  # noqa: BLE001 - 单用户失败只记日志，继续其余用户
                logger.error("为沙箱用户 %s 重装合并 CA 束失败：%s", user.name, exc)
                failed.append(user.name)
                continue
            reinstalled.append(user.name)
        return tuple(reinstalled), tuple(failed)

    # ---------------------------------------------------------------- 内部辅助
    def _daemon_for(self, metadata: SandboxMetadata) -> UserDaemon:
        """按元数据构造守护进程操作入口（优先用宿主上现查到的用户信息）。"""
        user = self._resolve_user(metadata)
        if user is not None:
            return self._daemon_for_user(user)
        return UserDaemon(
            UserContext(
                user=metadata.system_user,
                uid=metadata.uid,
                gid=metadata.gid,
                home=Path(metadata.home),
            ),
            self.privilege,
        )

    def _daemon_for_user(self, user: SystemUser) -> UserDaemon:
        """按已确认的系统用户构造守护进程操作入口。"""
        return UserDaemon(
            UserContext(user=user.name, uid=user.uid, gid=user.gid, home=user.home),
            self.privilege,
        )

    def _resolve_user(self, metadata: SandboxMetadata) -> SystemUser | None:
        """按元数据里的用户名现查系统用户信息。

        删除路径不信任元数据：uid / gid / 家目录一律现查 ``getent passwd``。
        用户名非法或查不到时返回 ``None``，调用方据此拒绝执行特权命令。
        """
        try:
            validate_system_user_name(metadata.system_user)
        except ValidationError:
            logger.error("元数据里的系统用户名非法，拒绝使用：%r", metadata.system_user)
            return None
        user = self.userspace.lookup_user(metadata.system_user)
        if user is None:
            return None
        if self.host_state is not None:
            with self.host_state.locked():
                record = self.host_state.read()["sandboxes"].get(self._owner_key(metadata.name))
            if not record or (record.get("uid"), record.get("gid")) != (user.uid, user.gid):
                raise SandboxConflictError(f"系统账号实际身份与可信记录不符：{metadata.system_user}")
        return user

    def _container_name(self, name: str) -> str:
        """沙箱容器名。"""
        return f"sandbox-{name}"

    def _network_name(self, name: str) -> str:
        """沙箱网桥网络名。"""
        return f"{name}-net"

    def _network_reclaimable(self, metadata: SandboxMetadata) -> bool:
        """该网络是否由平台自建、可以回收。

        只有平台按 ``<沙箱名>-net`` 规则自建的网络才回收；用户指定的网络只接入不回收。
        """
        if not metadata.network_owned:
            return False
        return metadata.network_name == self._network_name(metadata.name)

    def _register_network_owner(self, name: str, network_name: str) -> None:
        if self.host_state is None:
            return
        with self.host_state.locked():
            state = self.host_state.read()
            state.setdefault("networks", {})[self._owner_key(name)] = network_name
            record = state.get("sandboxes", {}).get(self._owner_key(name))
            if not record or record.get("instance_id") != self.config.instance_id or record.get("name") != name:
                raise SandboxConflictError(f"沙箱账号归属记录不匹配，拒绝登记网络：{name}")
            record["network_name"] = network_name
            self.host_state.write(state)

    def _network_owned_by_instance(self, metadata: SandboxMetadata) -> bool:
        if self.host_state is None:
            return self._network_reclaimable(metadata)
        with self.host_state.locked():
            state = self.host_state.read()
        record = state.get("sandboxes", {}).get(self._owner_key(metadata.name), {})
        return (
            metadata.network_owned
            and record.get("instance_id") == self.config.instance_id
            and record.get("name") == metadata.name
            and record.get("system_user") == metadata.system_user
            and (record.get("uid"), record.get("gid")) == (metadata.uid, metadata.gid)
            and state.get("networks", {}).get(self._owner_key(metadata.name)) == metadata.network_name
            and record.get("network_name") == metadata.network_name
        )

    def _dependency_containers(
        self, daemon: UserDaemon, metadata: SandboxMetadata
    ) -> list[str]:
        """列出本沙箱网络上的依赖容器（不含沙箱容器自身）。

        实时探测失败时退回元数据里已知的依赖容器列表。
        """
        known = list(metadata.dependency_containers or [])
        try:
            scanned = daemon.containers_on_network(metadata.network_name)
        except (CommandError, OSError) as exc:
            logger.error("探测沙箱 %s 依赖容器失败，沿用已知列表：%s", metadata.name, exc)
            scanned = []
        if scanned is None:
            logger.error("探测网络 %s 上的容器失败，改用元数据已知列表", metadata.network_name)
            scanned = []
        result: list[str] = []
        for container in known + scanned:
            if container == metadata.container_name or container in result:
                continue
            try:
                labels = daemon.container_labels(container)
            except Exception:
                if self.host_state is not None:
                    continue
                labels = {}
            if labels.get(LABEL_FORWARD_ROLE) == ROLE_FORWARD:
                continue
            if self.host_state is not None:
                if labels.get("sandbox.platform/instance-id") != self.config.instance_id or labels.get(LABEL_ROLE) != ROLE_DEPENDENCY:
                    continue
            result.append(container)
        return result

    # ---------------------------------------------------------------- 创建
    def create(self, request: CreateRequest) -> CreateResult:
        """创建沙箱（固定 7 步，任一步失败回滚已完成步骤）。"""
        name = validate_sandbox_name(request.name)
        system_user_name = system_user_name_for_config(self.config, name)
        existing_user = self.userspace.lookup_user(system_user_name)
        if self.host_state is not None and existing_user is not None:
            self._preflight_account_owner(name, system_user_name, existing_user)
        if len(system_user_name) > MAX_SYSTEM_USER_LENGTH:
            raise ValidationError(f"沙箱名过长，系统用户名会超过 {MAX_SYSTEM_USER_LENGTH} 字符：{name}")
        validate_system_user_name(system_user_name)
        # 同名串行化 + 原子占用名字：并发创建同名沙箱不会并行建同一套宿主资源
        with self._name_lock(name):
            with self._name_claim(name):
                return self._create_locked(request, name, system_user_name)

    def _create_locked(
        self, request: CreateRequest, name: str, system_user_name: str
    ) -> CreateResult:
        """创建流程本体（调用方必须已持有名字锁与名字占位）。"""
        # 前置校验：输入不合法时不得在宿主上留下任何副作用
        self._precheck(request)

        # 统一镜像代理必须先就绪：代理不可达时不做降级直连（用户已拍板），
        # 直接终止创建并给出明确报错（此时尚未在宿主上做任何改动）。
        self._ensure_proxy_running("准备镜像代理")

        self._ensure_data_directories()

        # 先回滚容器、网络等资源，再趁 daemon 仍可查询时判断是否能回收新用户。
        completed: list[tuple[str, object]] = []
        user_steps: list[tuple[str, object]] = []
        container_id: str | None = None
        current_step = CREATE_STEP_NAMES[0]
        try:
            # ① 创建专属用户（只有本次新建的用户才进回滚清单）
            existing_user = self.userspace.lookup_user(system_user_name)
            if self.host_state is not None and existing_user is not None:
                self._preflight_account_owner(name, system_user_name, existing_user)
            system_user = self.userspace.ensure_user(system_user_name)
            if self.host_state is not None:
                self._register_account_owner(name, system_user)
            daemon = self._daemon_for_user(system_user)
            if system_user.created:
                user_steps.append((current_step, self._rollback_owner_record(name, system_user)))
                user_steps.append((current_step, self._rollback_user(system_user)))

            # ② 登记子 UID/GID 段
            current_step = CREATE_STEP_NAMES[1]
            entries_before = self.userspace.read_subid_entries(system_user.name)
            subid = self.userspace.allocate_subid_range(system_user.name)
            if not entries_before or system_user.created:
                user_steps.append((current_step, self._rollback_subid(system_user.name, subid)))

            # ③ 写入并启动 systemd 用户单元（含 enable-linger）
            current_step = CREATE_STEP_NAMES[2]
            # 合并 CA 束必须先于守护进程就位（单元里的 SSL_CERT_FILE 指向它）
            self._install_ca_bundle(current_step, system_user)
            unit_path = self.userspace.unit_path(system_user)
            unit_preexisting = unit_path.exists()
            daemon_was_active = daemon.is_active()
            daemon_was_enabled = daemon.is_enabled() if hasattr(daemon, "is_enabled") else False
            linger_was_enabled = self.userspace.linger_state(system_user.name) is True
            unit_path = self.userspace.write_docker_unit(system_user)
            # 回滚只恢复由本次操作改变的 service/enable/unit 状态。
            user_steps.append((current_step, self._rollback_unit(
                daemon, system_user, unit_path,
                not unit_preexisting,
                not daemon_was_active,
                not daemon_was_enabled,
                not linger_was_enabled,
            )))
            self.userspace.enable_linger(system_user.name)
            if not daemon.wait_for_runtime_dir(timeout=60):
                daemon.ensure_user_manager()
                if not daemon.wait_for_runtime_dir(timeout=60):
                    raise LifecycleError(
                        current_step,
                        f"用户级 systemd 运行时目录未就绪：{daemon.context.runtime_dir}",
                    )
            daemon.ensure_user_manager()
            daemon.systemctl_retry(["daemon-reload"])
            daemon.systemctl_retry(["enable", "docker.service"])
            started = daemon.systemctl_retry(["start", "--no-block", "docker.service"])
            if not started.ok:
                raise LifecycleError(
                    current_step,
                    f"启动用户级守护进程失败：{started.output.strip()}",
                )
            if not daemon.wait_for_socket(timeout=120):
                raise LifecycleError(
                    current_step,
                    f"守护进程套接字未出现：{daemon.context.socket_path}"
                    f"（可用 journalctl --user -u docker.service 查看用户级日志）",
                )

            # ④ 解析用户声明挂载（只解析与校验，不动宿主目录）
            current_step = CREATE_STEP_NAMES[3]
            access_check = getattr(daemon, "can_access_path", None)
            user_mounts = self._parse_user_mounts(
                request.mount_declarations, access_check=access_check
            )
            socket = socket_mount(str(daemon.context.socket_path), self.config.socket_mount_path)
            for mount in user_mounts:
                if mount.container_path == socket.container_path:
                    raise ValidationError(
                        f"容器内路径 {mount.container_path} 是平台固定挂载的套接字路径，用户不能重复声明"
                    )
                if not daemon.can_access_path(mount.host_path, mount.read_only):
                    required = "可读且可穿过" if mount.read_only else "可读、可写且可穿过"
                    raise ValidationError(
                        f"宿主路径对沙箱用户 {daemon.context.user} 不可访问（需{required}）：{mount.host_path}"
                    )
            all_mounts = [socket, *user_mounts]

            # ④bis 注入文件副本：复制到沙箱用户家目录的暂存目录，只读挂进容器
            # （副本不进 metadata.mounts：那一份是「平台不回收」的口径，
            #   注入副本随沙箱家目录一起回收，单列在 metadata.files）
            current_step = FILE_STAGE_STEP
            # 家目录范围快照：此时专属用户已建好，它自己的家目录也在受限集合里
            home_scope = self._file_home_scope()
            file_specs = self._parse_file_declarations(request.files, home_scope=home_scope)
            staged_files = stage_file_copies_detailed(
                file_specs,
                user=system_user,
                privilege=self.privilege,
                extra_forbidden=[self.config.home],
                home_scope=home_scope,
                deployer_uid=self.config.deployer_uid,
            )
            file_mounts = [item.mount for item in staged_files]
            # 注入声明记录（**实例事实**）：已校验的源路径 + 托管副本 + 容器
            # 目标 + 种类 + 副本身份。刷新轮靠它定位「这一条」，不反查模板。
            injections = [
                self._injection_record(index, item)
                for index, item in enumerate(staged_files)
            ]
            if file_specs:
                # 只有真复制了副本才登记回滚：没有副本时删暂存目录会误伤
                # 同一账号上上一轮留下的东西
                completed.append((current_step, self._rollback_staged_files(system_user)))
            all_mounts = [socket, *user_mounts, *file_mounts]

            # ⑤ 启动沙箱容器并挂载套接字与用户声明挂载
            current_step = CREATE_STEP_NAMES[4]
            image = require_image_name(request.image)
            self.images.ensure_image_from_source(image, daemon, request.image_source)
            network_name = request.network_name or self._network_name(name)
            network_owned = request.network_name is None
            network_existed = daemon.network_exists(network_name)
            if self.host_state is not None and network_existed and network_owned:
                with self.host_state.locked():
                    state_record = self.host_state.read()
                    owner_record = state_record.get("sandboxes", {}).get(self._owner_key(name), {})
                    if (state_record.get("networks", {}).get(self._owner_key(name)) != network_name
                            or owner_record.get("network_name") != network_name):
                        raise LifecycleError(current_step, f"同名网络缺少可信实例归属，拒绝接管：{network_name}")
            if not network_existed and not network_owned:
                raise LifecycleError(current_step, f"用户指定网络不存在，拒绝创建或接管：{network_name}")
            if not network_existed:
                created = daemon.create_network(network_name)
                if not created.ok:
                    raise LifecycleError(current_step, f"创建网络 {network_name} 失败：{created.output.strip()}")
                if network_owned:
                    completed.append((current_step, self._rollback_network(daemon, network_name, name)))
                    if self.host_state is not None:
                        self._register_network_owner(name, network_name)
            container_name = self._container_name(name)
            self._remove_owned_predecessor(daemon, name, container_name, current_step)
            # 归属检查失败时不碰既有网络，检查通过后沿用原有的平台网络回滚规则。
            if network_owned and network_existed and self.host_state is None:
                completed.append((current_step, self._rollback_network(daemon, network_name, name)))
            run_result = self._run_sandbox_container(
                daemon,
                container_name=container_name,
                image=image,
                mounts=all_mounts,
                network=network_name,
                command=request.command,
                env=dict(request.env),
                workdir=request.workdir,
                name=name,
                image_cache_url=request.image_cache_url,
                image_cache_token=request.image_cache_token,
            )
            # 只有成功的 docker run 返回的完整 ID 能证明归属。不能按名称回滚。
            container_id = self._created_container_id(run_result, current_step)
            completed.append((current_step, self._rollback_container(daemon, container_id, name, system_user)))
            self._require_running(
                daemon.inspect_container_state(container_name), container_name, current_step, container_id
            )

            # ⑥ 写入沙箱元数据
            current_step = CREATE_STEP_NAMES[5]
            metadata = SandboxMetadata(
                name=name,
                system_user=system_user.name,
                uid=system_user.uid,
                gid=system_user.gid,
                home=str(system_user.home),
                subid_start=subid.start,
                subid_length=subid.length,
                image=image,
                socket_path=str(daemon.context.socket_path),
                socket_mount_path=socket.container_path,
                container_name=container_name,
                container_id=container_id,
                network_name=network_name,
                unit_path=str(unit_path),
                state=STATE_RUNNING,
                image_source=request.image_source,
                network_owned=network_owned,
                mounts=user_mounts,
                files=file_mounts,
                injections=injections,
                command=list(request.command or ()),
                env=dict(request.env),
                workdir=request.workdir or "",
                instance_id=getattr(self.config, "instance_id", ""),
            )
            self.store.save(metadata)
            self._register_container_owner(metadata)
            completed.append((current_step, self._rollback_metadata(name)))

            # ⑦ 输出连接方式与命令提示
            current_step = CREATE_STEP_NAMES[6]
            connection = self._connection_info(metadata, daemon)
            return CreateResult(metadata=metadata, connection=connection, steps=CREATE_STEP_NAMES)
        except Exception as exc:
            self._rollback(completed)
            if user_steps and self._can_rollback_user(daemon, system_user):
                self._rollback(user_steps)
            if isinstance(exc, CommandError):
                raise LifecycleError(current_step, f"命令执行失败（{exc.returncode}）", cause=exc) from exc
            if isinstance(exc, SandboxError):
                raise
            raise LifecycleError(current_step, str(exc), cause=exc) from exc

    def _remove_owned_predecessor(
        self, daemon: UserDaemon, name: str, container_name: str, step: str
    ) -> None:
        """仅按已核验归属的完整 ID 删除遗留容器，避免同名替换误删。"""
        conflict = f"同名容器已被非本平台管理的容器占用：{container_name}"
        try:
            state = daemon.inspect_container_state(container_name)
            if state is None:
                return
            container_id = state[0]
            labels = daemon.container_labels(container_id)
        except Exception as exc:
            raise LifecycleError(step, f"{conflict}（无法确认归属：{exc}）", cause=exc) from exc
        expected = {LABEL_NAME: name, LABEL_MANAGED: "true"}
        if self.host_state is not None:
            with self.host_state.locked():
                owner = self.host_state.read()["sandboxes"].get(self._owner_key(name))
            if not owner or owner.get("container_id") != container_id:
                raise LifecycleError(step, conflict)
            if not re.fullmatch(r"[0-9a-f]{64}", container_id):
                raise LifecycleError(step, conflict)
            expected.update({LABEL_ROLE: ROLE_SANDBOX,
                             "sandbox.platform/instance-id": self.config.instance_id})
        if not labels or any(labels.get(key) != value for key, value in expected.items()):
            raise LifecycleError(step, conflict)
        removed = daemon.remove_container(container_id)
        if not removed.ok:
            raise LifecycleError(step, f"删除已有容器 {container_name} 失败：{removed.output.strip()}")

    @staticmethod
    def _created_container_id(result: CommandResult, step: str) -> str:
        if not result.ok:
            raise LifecycleError(step, f"启动沙箱容器失败：{result.output.strip()}")
        container_id = result.stdout.strip()
        if not re.fullmatch(r"[0-9a-f]{64}", container_id):
            raise LifecycleError(step, "docker run 未返回有效的完整容器 ID")
        return container_id

    def _run_sandbox_container(
        self,
        daemon: UserDaemon,
        *,
        container_name: str,
        image: str,
        mounts: list[MountSpec],
        network: str,
        command: tuple[str, ...] | None,
        env: dict[str, str],
        workdir: str | None,
        name: str,
        image_cache_url: str | None = None,
        image_cache_token: str | None = None,
    ) -> CommandResult:
        """使用已准备好的镜像新建并启动主容器，仅用于首次创建或主容器缺失时。

        ``SANDBOX_NETWORK`` 取实际生效的网络名（``network`` 实参）。用户创建时
        指定了自定义网络就取那个自定义值，**绝不字符串拼 ``<沙箱名>-net``**。

        平台在这里同时**强制**注入 locale（``LANG`` / ``LC_ALL`` = ``C.UTF-8``）：
        镜像 ENV 是**基础层**，平台注入是**强制层**——docker 的 ``-e`` 覆盖镜像 ENV，
        且 ``LC_ALL`` 优先级高于 ``LANG``，用户声明任一条都会废掉镜像那层修复。

        平台在这里同时**强制**注入镜像缓存清单入口（``SANDBOX_IMAGE_CACHE_URL`` /
        ``SANDBOX_IMAGE_CACHE_TOKEN``）：值由服务端在创建 / 启动沙箱时递进来，
        核心包只注入非空值。

        四条口径：
        - **平台注入值优先**：用户声明的同名变量被覆盖（平台说的网络才是真在用的那个；
          locale 同理：平台要的就是 UTF-8，不给用户留废掉它的口子；镜像缓存清单
          入口同理：沙箱内命令只认平台递进来的地址与令牌）；
        - **不写入 metadata**：``metadata.env`` 只装用户声明的值（平台注入值不是用户声明的）；
        - **不经 API 响应掩码**：不进 ``metadata.env`` ⇒ 不会出现在详情接口的环境变量清单里；
        - **不就地改写调用方的 env**：合并在本方法内的新 dict 上做，调用方传入的 dict 原样返回。
        """
        labels = {
            LABEL_NAME: name,
            LABEL_ROLE: ROLE_SANDBOX,
            LABEL_MANAGED: "true",
        }
        if self.host_state is not None:
            labels["sandbox.platform/instance-id"] = self.config.instance_id
        container_env = dict(env)
        if network:
            container_env[SANDBOX_NETWORK_ENV] = network
        # locale 强制层：平台值覆盖用户声明的同名变量（镜像 ENV 只是基础层）
        container_env[SANDBOX_LANG_ENV] = SANDBOX_LOCALE_VALUE
        container_env[SANDBOX_LC_ALL_ENV] = SANDBOX_LOCALE_VALUE
        # 镜像缓存清单入口只注入非空值。
        if image_cache_url:
            container_env[SANDBOX_IMAGE_CACHE_URL_ENV] = image_cache_url
        if image_cache_token:
            container_env[SANDBOX_IMAGE_CACHE_TOKEN_ENV] = image_cache_token
        logger.info(
            "创建沙箱容器请求：sandbox=%s image=%s network=%s mount_count=%d env_keys=%s command_argc=%d",
            name, image, network, len(mounts), sorted(container_env), len(command or ()),
        )
        return daemon.run_container(
            name=container_name,
            image=image,
            mounts=mounts,
            network=network,
            command=command,
            env=container_env,
            labels=labels,
            workdir=workdir,
        )

    def _ensure_proxy_ready(self, step: str, user: SystemUser) -> None:
        """代理就绪后同步 CA 束，涵盖代理重建时的证书变化。"""
        self._ensure_proxy_running(step)
        self._install_ca_bundle(step, user)

    def _install_ca_bundle(self, step: str, user: SystemUser) -> None:
        """把「系统 CA 束 + 代理 CA」合并文件装到沙箱用户家目录。"""
        try:
            self.proxy.install_ca_bundle(user)
        except ProxyError as exc:
            raise LifecycleError(step, f"安装合并 CA 束失败：{exc}") from exc

    def _ensure_proxy_running(self, step: str) -> None:
        """拉起代理并做健康检查；不通过则直接失败（不降级直连）。"""
        try:
            ready = self.proxy.ensure_running()
        except ProxyError as exc:
            # 重建路径上删除旧容器失败：代理起不来（env 漂移无法生效），
            # 直接失败——不降级直连，也不把漂移静默吞掉
            raise LifecycleError(step, f"镜像代理重建失败：{exc}") from exc
        if not ready:
            probe = self.proxy.probe()
            detail = probe.detail
            if self.proxy.last_error:
                detail = f"{detail}；{self.proxy.last_error}"
            raise LifecycleError(
                step,
                f"镜像代理未就绪（{self.proxy.proxy_url}）：{detail}；"
                "平台不做降级直连，请先修复代理后重试",
            )

    def _ensure_data_directories(self) -> None:
        """准备运行期目录；绑定实例将元数据与锁目录限制为 root 私有。"""
        if self.host_state is None:
            paths = ((self.config.home, 0o755), (self.config.sandbox_root, 0o755),
                     (self.config.lock_root, 0o755), (self.config.temp_root, 0o755))
            owner_uid, owner_gid = os.getuid(), os.getgid()
        else:
            paths = ((self.config.sandbox_root, 0o700),
                     (self.config.lock_root, 0o700),
                     (self.config.temp_root, 0o700))
            owner_uid = owner_gid = 0
        for path, mode in paths:
            try:
                info = path.lstat()
            except FileNotFoundError:
                info = None
            if info is not None:
                if not stat.S_ISDIR(info.st_mode) or (self.host_state is not None and info.st_uid != 0):
                    raise ConfigError(f"运行期目录不是可信真实目录，拒绝接管：{path}")
                if self.host_state is not None:
                    os.chmod(path, mode)
                continue
            run(
                self.privilege.wrap([
                    "/usr/bin/install", "-d", "-m", f"{mode:04o}",
                    "-o", str(owner_uid), "-g", str(owner_gid), str(path),
                ]),
                check=True,
            )

    def _parse_user_mounts(
        self,
        declarations: tuple[str, ...] | list[str],
        *,
        access_check=None,
    ) -> list[MountSpec]:
        """解析用户声明挂载（平台数据根等敏感路径一律拒绝）。"""
        return parse_mounts(
            list(declarations),
            extra_forbidden=[self.config.home],
            access_check=access_check,
        )

    def _parse_file_declarations(
        self,
        declarations: tuple[str, ...] | list[str],
        *,
        home_scope: SandboxHomeScope | None = None,
    ) -> list[FileSpec]:
        """解析文件注入声明（平台数据根等敏感路径一律拒绝）。

        注入源的宿主范围限制：不得落在**任何**沙箱用户家目录内（含本次目标
        沙箱自己的家目录）。干跑与实跑走的是同一套判定（同一个方法）。
        """
        return parse_file_declarations(
            list(declarations),
            extra_forbidden=[self.config.home],
            home_scope=home_scope if home_scope is not None else self._file_home_scope(),
        )

    def _file_home_scope(self) -> SandboxHomeScope:
        """注入源的家目录范围限制（沙箱用户家目录，现查系统用户表）。"""
        return SandboxHomeScope(
            user_prefix=self.config.user_prefix,
            privilege=self.privilege,
            deployer_uid=self.config.deployer_uid,
        )

    def _injection_record(self, index: int, item: StagedInjection) -> InjectionRecord:
        """把一条已落盘的注入副本记成**实例事实**。

        记的是**已校验**的宿主源路径（创建时的口径：归一化 + 真实路径双重
        比对 + 敏感清单 + 家目录范围），不是模板里的配置，也不是运行时
        反查出来的。条目标识由输入**确定性**算出 ⇒ 稳定。
        """
        return InjectionRecord(
            entry_id=injection_entry_id(
                index,
                item.spec.host_path,
                item.mount.host_path,
                item.spec.container_path,
            ),
            source_path=item.spec.host_path,
            staged_path=item.mount.host_path,
            container_path=item.spec.container_path,
            kind=item.kind,
            dev=item.dev,
            ino=item.ino,
        )

    def _precheck(self, request: CreateRequest) -> None:
        """创建前的干跑校验：只解析不落地，避免非法输入留下宿主副作用。"""
        require_image_name(request.image)
        validate_image_source(request.image_source)
        if request.network_name:
            validate_network_name(request.network_name)
        validate_env_pairs(dict(request.env))
        user_mounts = self._parse_user_mounts(request.mount_declarations)
        for mount in user_mounts:
            if mount.container_path == self.config.socket_mount_path:
                raise ValidationError(
                    f"容器内路径 {mount.container_path} 是平台固定挂载的套接字路径，用户不能重复声明"
                )
        mount_container_paths = {mount.container_path for mount in user_mounts}
        home_scope = self._file_home_scope()
        for spec in self._parse_file_declarations(request.files, home_scope=home_scope):
            if spec.container_path == self.config.socket_mount_path:
                raise ValidationError(
                    f"容器内路径 {spec.container_path} 是平台固定挂载的套接字路径，用户不能重复声明"
                )
            if spec.container_path in mount_container_paths:
                raise ValidationError(
                    f"容器内路径 {spec.container_path} 与用户声明的挂载路径重复，用户不能重复声明"
                )
            # 注入路径的存在性与类型（顺带判掉符号链接）走特权探测；
            # 探测末尾还会按符号链接解析出的真实路径复核一遍受限范围
            probe_host_path(
                self.privilege,
                spec.host_path,
                extra_forbidden=[self.config.home],
                home_scope=home_scope,
                deployer_uid=self.config.deployer_uid,
            )

    def _connection_info(self, metadata: SandboxMetadata, daemon: UserDaemon) -> ConnectionInfo:
        """组装连接方式与命令提示。"""
        context = daemon.context
        # 身份切换前缀与实际执行同源：非 root 是 sudo -u，root 是 setpriv
        switch = self.privilege.user_prefix_text(
            context.user, context.uid, context.gid
        )
        env_prefix = (
            f"{switch} env "
            f"XDG_RUNTIME_DIR={context.runtime_dir} "
            f"DOCKER_HOST=unix://{context.socket_path}"
        )
        notes = (
            f"沙箱容器：{metadata.container_name}",
            f"套接字挂载点（容器内）：{metadata.socket_mount_path}",
            "平台不预置任何默认目录，未声明挂载时容器内只有套接字一个挂载点",
        )
        return ConnectionInfo(
            socket_path=str(context.socket_path),
            container_name=metadata.container_name,
            exec_command=f"{env_prefix} docker exec -it {metadata.container_name} bash",
            docker_command=f"{env_prefix} docker ps",
            notes=notes,
        )

    # ---------------------------------------------------------------- 启动与关闭
    def start(
        self,
        name: str,
        *,
        image_cache_url: str | None = None,
        image_cache_token: str | None = None,
    ) -> SandboxMetadata:
        """启动沙箱，复用已有主容器及其可写层。

        镜像缓存地址与令牌只在主容器缺失、需要新建时注入，不写入元数据。
        """
        name = validate_sandbox_name(name)
        with self._sandbox_lock(name):
            try:
                return self._start_locked(
                    name,
                    image_cache_url=image_cache_url,
                    image_cache_token=image_cache_token,
                )
            except CommandError as exc:
                raise LifecycleError("启动沙箱", f"命令执行失败（{exc.returncode}）", cause=exc) from exc

    def _start_locked(
        self,
        name: str,
        *,
        image_cache_url: str | None = None,
        image_cache_token: str | None = None,
    ) -> SandboxMetadata:
        """启动流程本体（调用方必须已持有名字锁）。"""
        metadata = self.get(name)
        if self.host_state is not None:
            if metadata.instance_id != self.config.instance_id:
                raise SandboxConflictError(f"沙箱元数据不属于当前实例：{metadata.name}")
            self._verify_metadata_owner(metadata)
        user = self._resolve_user(metadata)
        if user is None:
            raise LifecycleError("启动沙箱", f"沙箱系统用户在宿主上不存在：{metadata.system_user}")
        daemon = self._daemon_for_user(user)

        if not daemon.is_active():
            # 用户单元的 SSL_CERT_FILE 依赖本地 CA 束。此处不能先重建共享代理。
            self._install_ca_bundle("启动沙箱", user)
            if not daemon.wait_for_runtime_dir(timeout=60):
                daemon.ensure_user_manager()
                if not daemon.wait_for_runtime_dir(timeout=60):
                    raise LifecycleError(
                        "启动沙箱", f"用户级 systemd 运行时目录未就绪：{daemon.context.runtime_dir}"
                    )
            daemon.ensure_user_manager()
            daemon.systemctl_retry(["daemon-reload"])
            daemon.systemctl_retry(["enable", "docker.service"])
            started = daemon.systemctl_retry(["start", "--no-block", "docker.service"])
            if not started.ok:
                raise LifecycleError(
                    "启动沙箱", f"启动用户级守护进程失败：{started.output.strip()}"
                )
        if not daemon.wait_for_socket(timeout=120):
            raise LifecycleError("启动沙箱", f"守护进程套接字未出现：{daemon.context.socket_path}")

        container = metadata.container_name
        state = self._inspect_and_sync(daemon, metadata)
        expected_id = state[0] if state is not None else None
        if state is not None and state[1]:
            if self.host_state is not None:
                self._verify_container_state(metadata, daemon, state)
            return metadata

        try:
            self._ensure_staged_files_exist(metadata.files)
            self._ensure_proxy_ready("启动沙箱", user)
            if expected_id is None:
                expected_id = self._create_missing_container(
                    daemon, metadata, image_cache_url, image_cache_token
                )
                if self.host_state is not None:
                    metadata.container_id = expected_id
                    self._register_container_owner(metadata)
            else:
                result = daemon.start_container(expected_id)
                if not result.ok:
                    raise LifecycleError("启动沙箱", f"启动沙箱容器失败：{result.output.strip()}")
            after = self._inspect_and_sync(daemon, metadata)
        except SandboxError:
            actual = self._sync_after_failure(daemon, metadata)
            if expected_id is not None:
                self._require_same_container(actual, expected_id, container, "启动沙箱")
            raise

        self._require_running(after, container, "启动沙箱", expected_id)
        return metadata

    @staticmethod
    def _require_same_container(
        state: tuple[str, bool] | None, expected_id: str, container: str, step: str
    ) -> None:
        if state is not None and state[0] != expected_id:
            raise LifecycleError(step, f"同名容器冲突，沙箱容器 ID 已变化：{container}")

    @classmethod
    def _require_running(
        cls, state: tuple[str, bool] | None, container: str, step: str, expected_id: str
    ) -> None:
        """原地启动与新建都必须核对本次操作的容器 ID。"""
        cls._require_same_container(state, expected_id, container, step)
        if state is None or not state[1]:
            raise LifecycleError(step, f"启动后沙箱容器未运行：{container}")

    def _inspect_and_sync(
        self, daemon: UserDaemon, metadata: SandboxMetadata
    ) -> tuple[str, bool] | None:
        """后续操作或复查可能失败，先落盘已确认的变化。缺失时保留最后已知 ID。"""
        state = daemon.inspect_container_state(metadata.container_name)
        if self.host_state is not None:
            if state is not None:
                self._verify_container_state(metadata, daemon, state)
        container_id, running = state if state is not None else (metadata.container_id, False)
        status = STATE_RUNNING if running else STATE_STOPPED
        if (metadata.container_id, metadata.state) != (container_id, status):
            metadata.container_id, metadata.state = container_id, status
            self.store.save(metadata)
        return state

    def _verify_container_state(self, metadata: SandboxMetadata, daemon: UserDaemon, state: tuple[str, bool]) -> None:
        with self.host_state.locked():
            record = self.host_state.read()["sandboxes"].get(self._owner_key(metadata.name))
        if not record or record.get("container_id") != state[0]:
            raise SandboxConflictError(f"容器 ID 与宿主可信记录不符：{metadata.container_name}")
        if state[0] != metadata.container_id:
            raise SandboxConflictError(f"沙箱容器完整 ID 与可信记录不符：{metadata.container_name}")
        if not record or record.get("container_id") != state[0]:
            raise SandboxConflictError(f"容器 ID 与宿主可信记录不符：{metadata.container_name}")
        labels = daemon.container_labels(state[0])
        for key, value in ((LABEL_NAME, metadata.name), (LABEL_ROLE, ROLE_SANDBOX),
                           (LABEL_MANAGED, "true"),
                           ("sandbox.platform/instance-id", self.config.instance_id)):
            if labels.get(key) != value:
                raise SandboxConflictError(f"沙箱容器实例归属标签无效：{metadata.container_name}")

    def _sync_after_failure(
        self, daemon: UserDaemon, metadata: SandboxMetadata
    ) -> tuple[str, bool] | None:
        """命令失败或超时后可能已经生效。只保存确切状态，保留最初的异常。"""
        try:
            return self._inspect_and_sync(daemon, metadata)
        except (SandboxError, OSError) as exc:
            logger.error("同步沙箱 %s 状态失败：%s", metadata.name, exc)
            return None

    def _create_missing_container(
        self,
        daemon: UserDaemon,
        metadata: SandboxMetadata,
        image_cache_url: str | None,
        image_cache_token: str | None,
    ) -> str:
        """仅在确认容器缺失后准备镜像和网络。同名冲突直接失败。"""
        self.images.ensure_image_from_source(
            metadata.image, daemon, metadata.image_source, require_host_image=False
        )

        if not daemon.network_exists(metadata.network_name):
            if not metadata.network_owned:
                raise SandboxConflictError(
                    f"用户指定网络已不存在，拒绝创建或接管：{metadata.network_name}"
                )
            if self.host_state is not None and not self._network_owned_by_instance(metadata):
                raise SandboxConflictError(
                    f"网络缺少可信实例归属，拒绝创建：{metadata.network_name}"
                )
            created = daemon.create_network(metadata.network_name)
            if not created.ok:
                raise LifecycleError("启动沙箱", f"创建网络 {metadata.network_name} 失败：{created.output.strip()}")

        socket = socket_mount(metadata.socket_path, metadata.socket_mount_path)
        all_mounts = [socket, *metadata.mounts, *metadata.files]
        run_result = self._run_sandbox_container(
            daemon,
            container_name=metadata.container_name,
            image=metadata.image,
            mounts=all_mounts,
            network=metadata.network_name,
            command=tuple(metadata.command) if metadata.command else None,
            env=dict(metadata.env),
            workdir=metadata.workdir or None,
            name=metadata.name,
            image_cache_url=image_cache_url,
            image_cache_token=image_cache_token,
        )
        return self._created_container_id(run_result, "启动沙箱")

    def _ensure_staged_files_exist(self, files: list[MountSpec]) -> None:
        """启动前逐条检查注入副本还在不在。

        暂存副本随沙箱用户家目录存放：家目录被清掉（手工清理、清理脚本、
        用户自己删了家目录）之后副本就没了。这时必须明确报错，不能让
        Docker 静默建一个空目录挂进容器——容器里看着有路径，读出来是空的。
        """
        for mount in files:
            probe = run(
                self.privilege.wrap(["test", "-e", mount.host_path]),
                check=False,
            )
            if probe.ok:
                continue
            raise LifecycleError(
                "启动沙箱",
                f"注入文件副本已不存在，无法启动沙箱：{mount.host_path}"
                "（暂存副本随沙箱用户家目录存放，可能已被清理）",
            )

    def stop(self, name: str, stop_dependencies: bool = True) -> SandboxMetadata:
        """关闭沙箱：停止沙箱容器（依赖容器是否一并停止由显式参数控制，默认停）。"""
        name = validate_sandbox_name(name)
        with self._sandbox_lock(name):
            try:
                return self._stop_locked(name, stop_dependencies)
            except CommandError as exc:
                raise LifecycleError("停止沙箱", f"命令执行失败（{exc.returncode}）", cause=exc) from exc

    def _stop_locked(self, name: str, stop_dependencies: bool) -> SandboxMetadata:
        """停止流程本体（调用方必须已持有名字锁）。"""
        metadata = self.get(name)
        daemon = self._daemon_for(metadata)

        container = metadata.container_name
        state = self._inspect_and_sync(daemon, metadata)
        if state is not None and state[1]:
            expected_id = state[0]
            try:
                result = daemon.stop_container(expected_id)
                if not result.ok:
                    raise LifecycleError("停止沙箱", f"停止沙箱容器失败：{result.output.strip()}")
                state = self._inspect_and_sync(daemon, metadata)
            except SandboxError:
                actual = self._sync_after_failure(daemon, metadata)
                self._require_same_container(actual, expected_id, container, "停止沙箱")
                raise
            self._require_same_container(state, expected_id, container, "停止沙箱")
            if state is not None and state[1]:
                raise LifecycleError("停止沙箱", f"停止后沙箱容器仍在运行：{container}")

        dependencies = self._dependency_containers(daemon, metadata)
        if dependencies != metadata.dependency_containers:
            metadata.dependency_containers = dependencies
            self.store.save(metadata)

        if stop_dependencies:
            for dependency in metadata.dependency_containers:
                try:
                    result = daemon.stop_container(dependency)
                except (CommandError, OSError) as exc:
                    logger.error("停止依赖容器 %s 失败：%s", dependency, exc)
                else:
                    if not result.ok:
                        reason = result.output.strip() or f"退出码 {result.returncode}"
                        logger.error("停止依赖容器 %s 失败：%s", dependency, reason)

        # 端口转发联动：该沙箱的转发容器一并停止（转发记录保留）
        # 转发侧出错不能拖垮沙箱停止：失败只记日志，继续走完停止流程
        try:
            forward_result = self.forwards.stop_for_sandbox(name)
        except (SandboxError, OSError) as exc:
            logger.error("停止转发容器失败：%s", exc)
        else:
            for item in forward_result.failed:
                logger.error("停止转发容器失败：%s", item)

        return metadata

    # ---------------------------------------------------------------- 刷新
    def refresh_injection(self, name: str, entry_id: str) -> RefreshResult:
        """刷新某一条注入的**托管副本**（运行中沙箱，**不停机**）。

        口径：

        - **只认已保存的条目标识**：宿主源 / 托管副本 / 容器目标一律从
          **本实例的元数据**里查（不查模板、不接受调用方给路径）；
        - **旧实例没有条目** ⇒ 无可刷对象（不迁移、不补录）；
        - **只处理运行中沙箱**：停机的沙箱直接拒绝（不做自动启动）；
        - **互斥**：与该沙箱的 start / stop / delete 互斥（同名锁，
          跨进程 + 进程内），冲突**立即被拒**（不排队）；
        - **不 exec、不 restart、不重挂载、不 ``docker cp``**：容器与
          终端会话不受影响。

        失败抛 :class:`RefreshError`（带 ``reason`` 分类码与固定中文文案，
        服务端按分类码映射状态码）。
        """
        name = validate_sandbox_name(name)
        if not entry_id or not entry_id.strip():
            raise RefreshError(MSG_ENTRY_NOT_FOUND, reason=REASON_NOT_FOUND)
        try:
            with self._sandbox_lock(name) as lock:
                try:
                    metadata = self.get(name)
                except NotFoundError as exc:
                    raise RefreshError(
                        MSG_ENTRY_NOT_FOUND, reason=REASON_NOT_FOUND
                    ) from exc
                try:
                    return self.refreshes.refresh(metadata, entry_id)
                except RefreshError as exc:
                    if exc.hold_lock:
                        self._settle_helper_writers(
                            lock, exc.writer_token, exc.spool_root
                        )
                    raise
        except SandboxConflictError as exc:
            raise RefreshError(MSG_CONFLICT, reason=REASON_CONFLICT) from exc

    def _settle_helper_writers(
        self, lock: NameLockHandle, token: str, spool_root: str = ""
    ) -> None:
        """helper 异常退出后：等**本次执行**的写者收工，再决定放不放锁。

        只按本次刷新的操作令牌找写者（见 ``refresh.live_helper_pids``）：
        别的沙箱的并发刷新与本次无关，不让本次为它阻塞，也不因它把本次
        的锁永久放弃。

        - 收干净 ⇒ 正常释放锁（外层 ``finally`` 会做），并删本次专属暂存；
        - 收不干净 ⇒ **放弃**这把锁（不解锁、不关 fd）：锁被释放就可能
          与仍在写入的副本并发。暂存目录也保留（写者可能仍在读）。这是
          **真实未知**的保底：锁保持到进程退出，暂存留待人工清理，
          绝不猜测写者已经结束。
        - 没有令牌（理论上不该发生）⇒ 同样保守放弃，不退回全局匹配。
        """
        if not token:
            logger.error(
                "刷新失败但没有本次执行令牌：无法判定写者是否收工，锁保持到进程退出"
            )
            lock.abandon()
            return
        if wait_for_helper_writers(helper_path(), token):
            remove_spool_root(spool_root)
            return
        logger.error(
            "本次刷新的写者在等待上限内未收工：锁保持到进程退出，暂存目录保留"
        )
        lock.abandon()

    # ---------------------------------------------------------------- 删除
    def reclaim_plan(self, name: str) -> ReclaimPlan:
        """列出删除沙箱时平台会回收的资源。

        依赖容器清单 = 元数据里的已知列表 ∪ 删除前实时扫描到的容器；
        实时探测失败时保留旧列表并标注清单可能不完整。
        """
        name = validate_sandbox_name(name)
        metadata = self.find(name)
        if metadata is None:
            return ReclaimPlan(sandbox_name=name, items=(), untouched_note=RECLAIM_UNTOUCHED_NOTE)
        items: list[str] = [
            f"沙箱容器 {metadata.container_name}",
        ]

        known = list(metadata.dependency_containers or [])
        scanned = self._scan_network_containers(metadata)
        incomplete = scanned is None
        dependencies: list[str] = []
        for container in known + (scanned or []):
            if container == metadata.container_name or container in dependencies:
                continue
            dependencies.append(container)
        if dependencies:
            items.append(f"依赖容器 {', '.join(dependencies)}")

        forwards = self.forwards.store.list_for_sandbox(name)
        if forwards:
            forward_containers = ", ".join(
                self.forwards.container_name(item.sandbox, item.container_port)
                for item in forwards
            )
            items.append(f"转发容器 {forward_containers}（平台自建，随沙箱回收）")
            items.append(
                f"转发记录 {', '.join(item.id for item in forwards)}"
                f"（{self.forwards.store.root}）"
            )

        if incomplete:
            items.append(RECLAIM_INCOMPLETE_NOTE)

        items.append(
            f"网桥网络 {metadata.network_name}"
            if metadata.network_owned
            else f"网桥网络 {metadata.network_name}（用户指定，平台不回收）"
        )
        items.extend(
            [
                f"systemd 用户单元 {metadata.unit_path}",
                f"系统用户 {metadata.system_user} 与家目录 {metadata.home}",
                f"子 UID/GID 段 {metadata.subid_start}:{metadata.subid_length}（/etc/subuid、/etc/subgid）",
                f"平台元数据 {self.store.path_for(metadata.name)}",
            ]
        )
        user_mounts = tuple(mount.host_path for mount in metadata.mounts)
        return ReclaimPlan(
            sandbox_name=name,
            items=tuple(items),
            untouched_note=RECLAIM_UNTOUCHED_NOTE,
            user_mounts=user_mounts,
            incomplete=incomplete,
        )

    def _scan_network_containers(self, metadata: SandboxMetadata) -> list[str] | None:
        """实时扫描沙箱网络上的容器；探测失败返回 ``None``。

        **转发容器不算依赖容器**：转发容器是平台自建资源，只在转发清单里出现
        （带 ``sandbox-platform.role=forward`` 标签）。这里按标签把它们剔掉，
        免得同一批容器在回收清单里出现两次。
        """
        user = self._resolve_user(metadata)
        if user is None:
            return None
        daemon = self._daemon_for_user(user)
        scanned = daemon.containers_on_network(metadata.network_name)
        if scanned is None:
            return None
        forward_containers = set(
            daemon.container_names_by_label(f"{LABEL_FORWARD_ROLE}={ROLE_FORWARD}")
        )
        candidates = [name for name in scanned if name not in forward_containers]
        if self.host_state is None:
            return candidates
        result: list[str] = []
        for container in candidates:
            if container == metadata.container_name:
                state = daemon.inspect_container_state(container)
                if state is not None:
                    self._verify_container_state(metadata, daemon, state)
                    result.append(container)
                continue
            labels = daemon.container_labels(container)
            if (labels.get("sandbox.platform/instance-id") == self.config.instance_id
                    and labels.get(LABEL_ROLE) == ROLE_DEPENDENCY):
                result.append(container)
        return result

    def delete(self, name: str) -> DeleteResult:
        """删除沙箱：按固定回收清单回收平台资源，用户声明挂载的宿主机目录一律不触碰。"""
        name = validate_sandbox_name(name)
        with self._sandbox_lock(name):
            return self._delete_locked(name)

    def _delete_locked(self, name: str) -> DeleteResult:
        """删除流程本体（调用方必须已持有名字锁）。"""
        metadata = self.find(name)
        if metadata is None:
            # 名字没被任何沙箱占用：残留的占位文件一并清掉
            self._release_name_claim(name)
            return DeleteResult(
                name=name,
                existed=False,
                removed=(),
                failed=(),
                plan=ReclaimPlan(sandbox_name=name, items=(), untouched_note=RECLAIM_UNTOUCHED_NOTE),
            )

        plan = self.reclaim_plan(name)
        removed: list[str] = []
        failed: list[str] = []

        # ①bis 回收转发容器与转发记录（平台自建资源）。
        # 必须排在网络删除之前：转发容器接在沙箱网络上，不先撤下来网络删不掉。
        # 转发侧出错不能中断删除：失败进回收清单的 failed 列表，其余步骤照走。
        try:
            forward_result = self.forwards.reclaim_for_sandbox(name)
        except SandboxError as exc:
            logger.error("回收转发容器与转发记录失败：%s", exc)
            failed.append(f"回收转发容器与转发记录失败：{exc}")
        else:
            removed.extend(forward_result.removed)
            failed.extend(forward_result.failed)

        # 用户信息现查 getent passwd：元数据里的 uid / gid / 家目录不可信
        user = self._resolve_user(metadata)

        if user is None:
            failed.append(
                f"系统用户 {metadata.system_user} 在宿主上不存在或名字非法：容器与网络未回收"
            )
        else:
            daemon = self._daemon_for_user(user)

            # ① 删除沙箱容器与依赖容器（元数据已知列表 ∪ 实时扫描）
            containers = {metadata.container_name, *(metadata.dependency_containers or [])}
            scanned = daemon.containers_on_network(metadata.network_name)
            if scanned is not None:
                containers.update(scanned)
            for container in sorted(containers):
                if not daemon.container_exists(container):
                    continue
                try:
                    labels = daemon.container_labels(container)
                except Exception:
                    if self.host_state is not None:
                        failed.append(f"容器 {container} 归属核验失败，保留容器")
                        continue
                    labels = {}
                if labels.get(LABEL_FORWARD_ROLE) == ROLE_FORWARD:
                    # 转发容器由 PortForwardManager 按 sandbox-platform.forward.* 标签
                    # 单独核验与回收，不能把它误认成网络依赖容器。
                    continue
                if self.host_state is not None:
                    if container == metadata.container_name:
                        state = daemon.inspect_container_state(container)
                        if state is None:
                            continue
                        self._verify_container_state(metadata, daemon, state)
                    else:
                        labels = daemon.container_labels(container)
                        if labels.get("sandbox.platform/instance-id") != self.config.instance_id or labels.get(LABEL_ROLE) != ROLE_DEPENDENCY:
                            continue
                result = daemon.remove_container(container)
                if result.ok:
                    removed.append(f"容器 {container}")
                else:
                    failed.append(f"容器 {container} 删除失败：{result.output.strip()}")

            # ② 删除网桥网络（仅平台自建的网络）
            if self._network_owned_by_instance(metadata) and daemon.network_exists(
                metadata.network_name
            ):
                result = daemon.remove_network(metadata.network_name)
                if result.ok:
                    removed.append(f"网络 {metadata.network_name}")
                else:
                    failed.append(f"网络 {metadata.network_name} 删除失败：{result.output.strip()}")
            elif not metadata.network_owned:
                logger.info(
                    "网络 %s 由用户指定，平台只接入不回收（如需清理请在沙箱内自行删除）",
                    metadata.network_name,
                )

            if self.host_state is not None:
                try:
                    self.userspace.validate_subid_range(
                        metadata.system_user,
                        (metadata.subid_start, metadata.subid_length),
                    )
                except SandboxError as exc:
                    failed.append(f"子 UID/GID 映射核验失败，保留账号资源：{exc}")

            if self.host_state is not None and failed:
                logger.error("沙箱 %s 有资源回收失败，保留账号、守护进程与映射以供恢复", name)
            else:
                # ③ 停止并禁用 systemd 用户单元（单元路径按现查到的家目录重算）
                unit_path = self.userspace.unit_path(user)
                disable_result = daemon.disable_daemon()
                if not disable_result.ok and daemon.is_enabled():
                    failed.append(f"禁用用户级守护进程单元失败：{disable_result.output.strip()}")
                stop_result = daemon.stop_daemon()
                if not stop_result.ok and daemon.is_active():
                    failed.append(f"停止用户级守护进程失败：{stop_result.output.strip()}")
                if not self.userspace.disable_linger(user.name):
                    if self.userspace.linger_state(user.name) is True:
                        failed.append(f"关闭 linger 保活失败：{user.name}")
                    else:
                        logger.warning("关闭 linger 保活失败：%s（已确认 linger 未开启）", user.name)
                if self._remove_unit_files(unit_path, user):
                    removed.append(f"systemd 用户单元 {unit_path}")
                else:
                    failed.append(f"systemd 用户单元 {unit_path} 删除失败")

                # ④ 删除用户与家目录
                if self.host_state is not None and failed:
                    logger.error("沙箱 %s 守护进程或单元回收失败，保留账号与数据", name)
                elif self.userspace.user_exists(user.name):
                    if self.userspace.remove_user(user):
                        removed.append(f"系统用户 {user.name} 与家目录 {user.home}")
                    else:
                        removed.append(f"系统用户 {user.name}")
                        failed.append(
                            f"系统用户 {user.name} 仍有残留进程，家目录 {user.home} 未回收"
                        )
                else:
                    removed.append(f"系统用户 {user.name}（此前已不存在）")
                    self._remove_home(user.home)

        if self.host_state is not None and failed:
            failed.append("平台元数据与宿主归属记录已保留，待资源恢复后重试删除")
        else:
            # ⑤ 回收子 UID/GID 段（用户名必须先过白名单）
            try:
                validate_system_user_name(metadata.system_user)
            except ValidationError:
                failed.append(f"系统用户名非法，未回收子 UID/GID 段：{metadata.system_user!r}")
            else:
                expected_subid = (metadata.subid_start, metadata.subid_length)
                had_entries = (
                    self.userspace.has_subid_range(metadata.system_user, expected_subid)
                    if self.host_state is not None
                    else bool(self.userspace.read_subid_entries(metadata.system_user))
                )
                try:
                    self.userspace.remove_subid_range(
                        metadata.system_user,
                        expected=expected_subid if self.host_state is not None else None,
                    )
                except SandboxError as exc:
                    failed.append(f"子 UID/GID 段回收失败：{exc}")
                else:
                    if had_entries:
                        removed.append(f"子 UID/GID 段 {metadata.subid_start}:{metadata.subid_length}")
                    else:
                        removed.append(
                            f"子 UID/GID 段 {metadata.subid_start}:{metadata.subid_length}（此前已随用户删除回收）"
                        )

            if self.host_state is not None and failed:
                failed.append("宿主归属记录已保留，待映射问题修复后重试删除")
            else:
                # ⑥ 删除平台元数据
                try:
                    deleted_metadata = self.store.delete(name)
                except OSError as exc:
                    failed.append(f"平台元数据 {self.store.path_for(name)} 删除失败：{exc}")
                else:
                    if deleted_metadata:
                        removed.append(f"平台元数据 {self.store.path_for(name)}")
                        self._clear_host_owner(metadata)
                        self._release_name_claim(name)
                    else:
                        failed.append(f"平台元数据 {self.store.path_for(name)} 删除失败")

        return DeleteResult(
            name=name,
            existed=True,
            removed=tuple(removed),
            failed=tuple(failed),
            plan=plan,
        )

    def _clear_host_owner(self, metadata: SandboxMetadata) -> None:
        if self.host_state is None:
            return
        key = self._owner_key(metadata.name)
        with self.host_state.locked():
            state = self.host_state.read()
            record = state.get("sandboxes", {}).get(key)
            if record is not None and record.get("container_id") == metadata.container_id:
                state["sandboxes"].pop(key, None)
                if state.get("networks", {}).get(key) == metadata.network_name:
                    state["networks"].pop(key, None)
                self.host_state.write(state)

    def _remove_unit_files(self, unit_path: Path, user: SystemUser) -> bool:
        """让沙箱账号自行删除自己的单元文件，不以 root 写入其家目录。"""
        if unit_path != self.userspace.unit_path(user):
            return False
        try:
            return self.userspace.remove_docker_unit(user)
        except (SandboxError, OSError) as exc:
            logger.error("删除 systemd 用户单元失败：%s（%s）", unit_path, exc)
            return False

    def _remove_home(self, home: Path) -> None:
        """清理已不存在用户的残留家目录（失败只记日志，不吞异常）。"""
        try:
            if not home.exists():
                return
            shutil.rmtree(home)
        except OSError as exc:
            logger.error("删除家目录失败：%s（%s）", home, exc)

    # ---------------------------------------------------------------- 回滚
    def _rollback(self, completed: list[tuple[str, object]]) -> None:
        """按相反顺序回滚已完成的步骤。"""
        for step, action in reversed(completed):
            try:
                action()  # type: ignore[operator]
                logger.info("已回滚步骤：%s", step)
            except Exception as exc:  # noqa: BLE001 - 回滚尽力而为，不因单步失败中断
                logger.error("回滚步骤「%s」失败：%s", step, exc)

    @staticmethod
    def _can_rollback_user(daemon: UserDaemon, user: SystemUser) -> bool:
        """只有确认用户 daemon 中没有任何容器时才回收账号级资源。"""
        try:
            remaining = list(daemon.list_container_ids())
        except Exception as exc:
            logger.error("用户 %s 家目录保留，无法枚举容器：%s（%s）", user.name, user.home, exc)
            return False
        if remaining:
            logger.error(
                "用户 %s 家目录保留，仍有容器未回收：%s（%s）",
                user.name, user.home, ", ".join(sorted(remaining)),
            )
            return False
        return True

    def _rollback_owner_record(self, name: str, user: SystemUser):
        """Remove only the ownership record created during this attempt."""

        def action() -> None:
            if self.host_state is None:
                return
            key = self._owner_key(name)
            with self.host_state.locked():
                state = self.host_state.read()
                record = state.get("sandboxes", {}).get(key)
                if (
                    record
                    and (record.get("uid"), record.get("gid")) == (user.uid, user.gid)
                    and not record.get("container_id")
                    and not record.get("network_name")
                ):
                    state["sandboxes"].pop(key, None)
                    self.host_state.write(state)

        return action

    def _rollback_user(self, system_user: SystemUser):
        """回滚：删除用户与家目录（只针对本次新建的用户）。"""

        def action() -> None:
            if self.userspace.user_exists(system_user.name):
                self.userspace.remove_user(system_user)
            else:
                self._remove_home(system_user.home)

        return action

    def _rollback_subid(self, user_name: str, allocated: SubIdRange):
        """回收且只回收本次新写入的相同 UID/GID 映射。"""

        def action() -> None:
            current = self.userspace.read_subid_entries(user_name)
            expected = (allocated.start, allocated.length)
            if (current.get("subuid") == expected and current.get("subgid") == expected) or self.host_state is None:
                self.userspace.remove_subid_range(user_name, expected=expected)

        return action

    def _rollback_unit(
        self, daemon: UserDaemon, system_user: SystemUser, unit_path: Path,
        remove_unit: bool = True, stop_daemon: bool = True,
        disable_daemon: bool = True, disable_linger: bool = True,
    ):
        """恢复本次建立的用户单元状态，不停止或移除既有服务。"""

        def action() -> None:
            if disable_daemon:
                daemon.disable_daemon()
            if stop_daemon:
                daemon.stop_daemon()
            if disable_linger:
                self.userspace.disable_linger(system_user.name)
            if remove_unit:
                self._remove_unit_files(unit_path, system_user)

        return action

    def _rollback_container(
        self,
        daemon: UserDaemon,
        container_id: str,
        sandbox_name: str | None = None,
        user: SystemUser | None = None,
    ):
        """只删除本次创建且再次核验过归属的容器。"""

        def action() -> None:
            if self.host_state is not None:
                if sandbox_name is None or user is None:
                    raise SandboxConflictError("绑定实例回滚容器时缺少账号身份")
                with self.host_state.locked():
                    record = self.host_state.read().get("sandboxes", {}).get(
                        self._owner_key(sandbox_name)
                    )
                if (
                    not record
                    or record.get("instance_id") != self.config.instance_id
                    or record.get("name") != sandbox_name
                    or record.get("system_user") != user.name
                    or (record.get("uid"), record.get("gid")) != (user.uid, user.gid)
                    or record.get("container_id") not in (None, container_id)
                ):
                    raise SandboxConflictError(
                        f"回滚容器缺少匹配的可信宿主归属，保留容器：{container_id}"
                    )
                state = daemon.inspect_container_state(container_id)
                if state is not None:
                    if state[0] != container_id:
                        raise SandboxConflictError(
                            f"回滚容器 ID 与本次创建结果不符，保留容器：{container_id}"
                        )
                    labels = daemon.container_labels(container_id)
                    expected = {
                        LABEL_NAME: sandbox_name,
                        LABEL_ROLE: ROLE_SANDBOX,
                        LABEL_MANAGED: "true",
                        "sandbox.platform/instance-id": self.config.instance_id,
                    }
                    if any(labels.get(key) != value for key, value in expected.items()):
                        raise SandboxConflictError(
                            f"回滚容器实例归属标签无效，保留容器：{container_id}"
                        )
            try:
                result = daemon.remove_container(container_id)
            except (CommandError, OSError) as exc:
                raise LifecycleError(
                    CREATE_STEP_NAMES[4], f"删除容器 {container_id} 失败：{exc}", cause=exc
                ) from exc
            if not result.ok:
                reason = result.output.strip() or f"退出码 {result.returncode}"
                raise LifecycleError(CREATE_STEP_NAMES[4], f"删除容器 {container_id} 失败：{reason}")
            if self.host_state is not None:
                with self.host_state.locked():
                    state = self.host_state.read()
                    for record in state.get("sandboxes", {}).values():
                        if record.get("container_id") == container_id:
                            record.pop("container_id", None)
                            record.pop("container_name", None)
                            self.host_state.write(state)
                            break

        return action

    def _rollback_network(
        self, daemon: UserDaemon, network_name: str, sandbox_name: str | None = None
    ):
        """独立回收本次创建的平台网络与对应宿主登记。"""

        def action() -> None:
            if self.host_state is not None and sandbox_name is not None:
                key = self._owner_key(sandbox_name)
                with self.host_state.locked():
                    state = self.host_state.read()
                    record = state.get("sandboxes", {}).get(key)
                    if (
                        state.get("networks", {}).get(key) != network_name
                        or not record
                        or record.get("instance_id") != self.config.instance_id
                        or record.get("name") != sandbox_name
                        or record.get("network_name") != network_name
                    ):
                        raise SandboxConflictError(
                            f"回滚网络缺少匹配的可信宿主归属，保留网络：{network_name}"
                        )
            if daemon.network_exists(network_name):
                result = daemon.remove_network(network_name)
                if not result.ok:
                    raise LifecycleError(
                        CREATE_STEP_NAMES[4], f"删除网络 {network_name} 失败：{result.output.strip()}"
                    )
            if self.host_state is not None and sandbox_name is not None:
                key = self._owner_key(sandbox_name)
                with self.host_state.locked():
                    state = self.host_state.read()
                    if state.get("networks", {}).get(key) == network_name:
                        state["networks"].pop(key, None)
                        record = state.get("sandboxes", {}).get(key)
                        if record and record.get("network_name") == network_name:
                            record["network_name"] = ""
                        self.host_state.write(state)

        return action

    def _rollback_metadata(self, name: str):
        """回滚：删除平台元数据。"""

        def action() -> None:
            self.store.delete(name)

        return action

    def _rollback_staged_files(self, system_user: SystemUser):
        """回滚：删除注入文件的暂存副本目录。

        副本落在沙箱用户家目录里，正常路径下随家目录一起回收；这里显式删一次
        是为了「家目录不删」（用户本来就存在）时也不留半截副本。
        """

        def action() -> None:
            staging = staging_root(system_user.home)
            result = run(self.privilege.wrap(["rm", "-rf", str(staging)]), check=False)
            if not result.ok:
                logger.error(
                    "删除注入文件暂存目录失败：%s（%s）", staging, result.output.strip()
                )

        return action
