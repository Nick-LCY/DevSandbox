"""沙箱专属系统用户与子 ID 段管理。

职责：

- 创建/回收沙箱专属 Linux 用户（平台创建，用户家目录随之创建）。
- 动态分配互不重叠的子 UID/GID 段，并登记到 ``/etc/subuid``、``/etc/subgid``。
- 写入免 root Docker 守护进程的 systemd 用户单元（含 ``Delegate=yes`` 与 ``--rootless``）。
- 开启 linger 保活，删除用户前先终止其用户级管理器会话。
"""

from __future__ import annotations

import errno
import fcntl
import logging
import os
import re
import shutil
import stat
import time
from dataclasses import dataclass
from pathlib import Path

from .command import run
from .config import PlatformConfig
from .errors import CommandError, SandboxError

logger = logging.getLogger(__name__)

SUBUID_FILE = Path("/etc/subuid")
SUBGID_FILE = Path("/etc/subgid")

DOCKER_UNIT_NAME = "docker.service"
DOCKERD_ROOTLESS_DEFAULT = "/usr/bin/dockerd-rootless.sh"

# 合并 CA 束在沙箱用户家目录里的相对路径（系统 CA 束 + 代理 CA）
CA_BUNDLE_RELPATH = Path(".config/sandbox-platform/registry-proxy-ca-bundle.crt")
# 代理环境变量的免代理名单：本地地址一律直连
PROXY_NO_PROXY = "localhost,127.0.0.1,::1"


def ca_bundle_path(user_home: str | Path) -> Path:
    """沙箱用户家目录里「合并 CA 束」的落盘路径。"""
    return Path(user_home) / CA_BUNDLE_RELPATH


@dataclass(frozen=True)
class SystemUser:
    """沙箱专属系统用户。"""

    name: str
    uid: int
    gid: int
    home: Path
    created: bool = False

    @property
    def runtime_dir(self) -> Path:
        """用户级 systemd 运行时目录。"""
        return Path(f"/run/user/{self.uid}")

    @property
    def socket_path(self) -> Path:
        """该用户免 root Docker 守护进程的套接字路径。"""
        return self.runtime_dir / "docker.sock"


@dataclass(frozen=True)
class SubIdRange:
    """一段子 UID/GID 映射区间。"""

    start: int
    length: int

    @property
    def end(self) -> int:
        """区间末尾（含）。"""
        return self.start + self.length - 1

    @property
    def spec(self) -> str:
        """``起点:长度`` 文本。"""
        return f"{self.start}:{self.length}"


class Privilege:
    """特权命令前缀包装。

    以 root 运行时直接执行；否则通过免密 ``sudo`` 执行。
    """

    def __init__(self, enabled: bool | None = None) -> None:
        if enabled is None:
            enabled = os.geteuid() != 0
        self.enabled = enabled

    def prefix(self) -> list[str]:
        """特权命令前缀。"""
        return ["sudo", "-n"] if self.enabled else []

    def wrap(self, argv: list[str] | tuple[str, ...]) -> list[str]:
        """给命令加上特权前缀。"""
        return [*self.prefix(), *[str(item) for item in argv]]

    def user_prefix(self, user: str, uid: int, gid: int) -> list[str]:
        """切换到指定系统用户的命令前缀。

        两种形态行为等价（都切到目标用户身份、清空环境后执行）：

        - 非 root：``sudo -n -u <用户>``（免密 sudo）；
        - 进程本身是 root：``setpriv --reuid <uid> --regid <gid> --clear-groups``。

        root 分支必须自带提权前缀：root 环境下 ``sudo`` 未必存在，
        直接拼 ``-u <用户>`` 会被外层命令当成自己的参数，产出非法命令行。
        """
        if self.enabled:
            return ["sudo", "-n", "-u", user]
        return [
            "setpriv",
            "--reuid",
            str(uid),
            "--regid",
            str(gid),
            "--clear-groups",
        ]

    def user_prefix_text(self, user: str, uid: int, gid: int) -> str:
        """切换身份的提示文本（给用户复制到终端里执行）。

        与 :meth:`user_prefix` 同源，但不带 ``sudo -n`` 的非交互标记：
        提示文本是给人看的，粘到终端执行时保留 ``sudo`` 的密码提示更合适。
        """
        if self.enabled:
            return f"sudo -u {user}"
        return f"setpriv --reuid {uid} --regid {gid} --clear-groups"


def pick_free_range(
    ranges: list[tuple[int, int]],
    base: int,
    length: int,
) -> int:
    """在给定区间集合里挑一段不重叠的空闲区间起点。

    参数
    ----
    ranges : 已占用区间列表，每项为 ``(起点, 长度)``
    base : 允许的最小起点
    length : 需要的区间长度
    """
    candidate = base
    ordered = sorted(ranges)
    while True:
        conflict: tuple[int, int] | None = None
        for start, span in ordered:
            if candidate < start + span and start < candidate + length:
                conflict = (start, span)
                break
        if conflict is None:
            return candidate
        candidate = conflict[0] + conflict[1]


class UserSpaceManager:
    """系统用户与子 ID 段的管理入口。"""

    def __init__(
        self,
        config: PlatformConfig | None = None,
        privilege: Privilege | None = None,
    ) -> None:
        self.config = config or PlatformConfig.from_env()
        self.privilege = privilege or Privilege()

    # ---------------------------------------------------------------- 读文件
    def _read_text(self, path: Path) -> str:
        try:
            return path.read_text(encoding="utf-8")
        except PermissionError:
            result = run(self.privilege.wrap(["cat", str(path)]), check=False)
            if not result.ok:
                return ""
            return result.stdout
        except FileNotFoundError:
            return ""

    def _write_text(self, path: Path, content: str) -> None:
        if not self.privilege.enabled:
            path.write_text(content, encoding="utf-8")
            return
        run(self.privilege.wrap(["tee", str(path)]), stdin_text=content, check=True)

    # ---------------------------------------------------------------- 用户
    def user_exists(self, name: str) -> bool:
        """用户是否存在。"""
        result = run(["id", "-u", name], check=False)
        return result.ok

    def lookup_user(self, name: str) -> SystemUser | None:
        """查询用户信息；不存在返回 ``None``。

        信息一律现查 ``getent passwd``：uid / gid / 家目录都取自当前系统，
        不接受调用方传进来的旧值（删除路径上的元数据不可信）。
        """
        result = run(["getent", "passwd", name], check=False)
        if not result.ok:
            return None
        first_line = result.stdout.strip().splitlines()
        if not first_line:
            return None
        fields = first_line[0].split(":")
        if len(fields) < 6:
            return None
        try:
            uid = int(fields[2])
            gid = int(fields[3])
        except ValueError:
            return None
        home = Path(fields[5]) if fields[5] else Path(f"/home/{name}")
        return SystemUser(name=name, uid=uid, gid=gid, home=home)

    def ensure_user(self, name: str) -> SystemUser:
        """确保用户存在（不存在则创建），返回用户信息。

        返回值里的 ``created`` 标记本次调用是否新建了用户：只有本次新建的用户
        才允许进回滚清单，否则回滚会误删用户本来就在用的账号。
        """
        if not name or len(name) > 31 or not re.fullmatch(r"[a-z_][a-z0-9_-]*", name):
            raise SandboxError(f"系统用户名非法：{name!r}")
        existing = self.lookup_user(name)
        if existing is not None:
            logger.info("系统用户已存在：%s（uid=%s）", name, existing.uid)
            return existing
        logger.info("创建系统用户：%s", name)
        run(
            self.privilege.wrap(
                ["useradd", "--create-home", "--shell", "/bin/bash", name]
            ),
            check=True,
        )
        created = self.lookup_user(name)
        if created is None:  # pragma: no cover - useradd 成功但查不到属于异常宿主状态
            raise SandboxError(f"系统用户创建后仍查不到：{name}")
        return SystemUser(
            name=created.name,
            uid=created.uid,
            gid=created.gid,
            home=created.home,
            created=True,
        )

    # ---------------------------------------------------------------- 子 ID 段
    def read_subid_entries(self, user_name: str) -> dict[str, tuple[int, int]]:
        """读取某用户在子 UID/GID 文件中的登记段。"""
        entries: dict[str, tuple[int, int]] = {}
        for key, path in (("subuid", SUBUID_FILE), ("subgid", SUBGID_FILE)):
            for line in self._read_text(path).splitlines():
                fields = line.strip().split(":")
                if len(fields) != 3:
                    continue
                if fields[0] != user_name:
                    continue
                if key in entries:
                    raise SandboxError(f"用户 {user_name} 在 {key} 中有多个子 ID 段，拒绝自动管理")
                try:
                    entries[key] = (int(fields[1]), int(fields[2]))
                except ValueError:
                    continue
        return entries

    def all_allocated_ranges(self, *, exclude_user: str | None = None) -> list[tuple[int, int]]:
        """列出所有已用区间，可在核验既有账户时排除其自身条目。"""
        ranges: list[tuple[int, int]] = []
        for path in (SUBUID_FILE, SUBGID_FILE):
            for line in self._read_text(path).splitlines():
                fields = line.strip().split(":")
                if len(fields) != 3 or fields[0] == exclude_user:
                    continue
                try:
                    ranges.append((int(fields[1]), int(fields[2])))
                except ValueError:
                    continue
        return ranges

    def allocate_subid_range(self, user_name: str) -> SubIdRange:
        """为用户分配（必要时登记）子 UID/GID 段。

        已存在合规登记时沿用原段，保证同一沙箱反复启停使用同一段。
        """
        lock_path = getattr(self.config, "host_lock_path", None) if getattr(self.config, "instance_id", "") else None
        if not lock_path:
            self.config.lock_root.mkdir(parents=True, exist_ok=True)
            lock_path = self.config.lock_root / "subid.lock"
        lock_path = Path(lock_path)
        lock_path.parent.mkdir(parents=True, exist_ok=True)
        with open(lock_path, "a+") as lock_file:
            fcntl.flock(lock_file.fileno(), fcntl.LOCK_EX)
            try:
                return self._allocate_subid_range_locked(user_name)
            finally:
                fcntl.flock(lock_file.fileno(), fcntl.LOCK_UN)

    def _allocate_subid_range_locked(self, user_name: str) -> SubIdRange:
        entries = self.read_subid_entries(user_name)
        uid_entry, gid_entry = entries.get("subuid"), entries.get("subgid")
        # useradd may allocate both mappings automatically. Preserve that allocation
        # when it is valid; never repair one side by overwriting another owner's row.
        if uid_entry is not None or gid_entry is not None:
            if uid_entry != gid_entry:
                raise SandboxError(f"用户 {user_name} 的子 UID/GID 映射不一致，拒绝覆盖")
            assert uid_entry is not None
            start, length = uid_entry
            if start < self.config.subid_base or length < self.config.subid_length:
                raise SandboxError(f"用户 {user_name} 已有子 ID 段不符合配置，拒绝覆盖")
            if any(start < other_start + other_length and other_start < start + length
                   for other_start, other_length in self.all_allocated_ranges(exclude_user=user_name)):
                raise SandboxError(f"用户 {user_name} 的子 ID 段与其他账户重叠，拒绝使用")
            return SubIdRange(start=start, length=length)

        occupied = self.all_allocated_ranges()
        start = pick_free_range(occupied, self.config.subid_base, self.config.subid_length)
        length = self.config.subid_length
        self._write_subid_entry(SUBUID_FILE, user_name, start, length)
        try:
            self._write_subid_entry(SUBGID_FILE, user_name, start, length)
        except Exception:
            # Undo only our newly inserted UID row; leave concurrent/old rows alone.
            self._remove_subid_entry(SUBUID_FILE, user_name, (start, length))
            raise
        logger.info("登记子 ID 段：%s %d:%d", user_name, start, length)
        return SubIdRange(start=start, length=length)

    def _write_subid_entry(self, path: Path, user_name: str, start: int, length: int) -> None:
        """写入（或替换）某用户在子 ID 文件中的条目，保留其他用户条目。"""
        lines = [
            line
            for line in self._read_text(path).splitlines()
            if line.strip() and not line.strip().startswith(f"{user_name}:")
        ]
        lines.append(f"{user_name}:{start}:{length}")
        content = "\n".join(lines) + "\n"
        if not self.privilege.enabled:
            path.write_text(content, encoding="utf-8")
            return
        run(self.privilege.wrap(["tee", str(path)]), stdin_text=content, check=True)

    def remove_subid_range(
        self, user_name: str, expected: tuple[int, int] | None = None
    ) -> bool:
        """回收子 ID 映射，可限定为本次平台登记的精确区间。

        分配与回收使用同一把宿主级锁，保持跨实例读—改—写原子性。
        """
        lock_path = getattr(self.config, "host_lock_path", None) if getattr(self.config, "instance_id", "") else None
        if not lock_path:
            self.config.lock_root.mkdir(parents=True, exist_ok=True)
            lock_path = self.config.lock_root / "subid.lock"
        lock_path = Path(lock_path)
        lock_path.parent.mkdir(parents=True, exist_ok=True)
        with open(lock_path, "a+") as lock_file:
            fcntl.flock(lock_file.fileno(), fcntl.LOCK_EX)
            try:
                return self._remove_subid_range_locked(user_name, expected)
            finally:
                fcntl.flock(lock_file.fileno(), fcntl.LOCK_UN)

    def validate_subid_range(self, user_name: str, expected: tuple[int, int]) -> bool:
        """验证待回收段；缺失返回 False，不匹配则拒绝任何账号清理。"""
        entries: list[list[tuple[int, int]]] = []
        for path in (SUBUID_FILE, SUBGID_FILE):
            current: list[tuple[int, int]] = []
            for line in self._read_text(path).splitlines():
                fields = line.strip().split(":")
                if len(fields) != 3 or fields[0] != user_name:
                    continue
                try:
                    current.append((int(fields[1]), int(fields[2])))
                except ValueError:
                    continue
            entries.append(current)
        if not entries[0] and not entries[1]:
            return False
        if entries[0].count(expected) != 1 or entries[1].count(expected) != 1:
            raise SandboxError(f"用户 {user_name} 的子 UID/GID 映射与可信区间不一致")
        return True

    def has_subid_range(self, user_name: str, expected: tuple[int, int]) -> bool:
        """检查精确段是否各在 subuid 与 subgid 中登记一次。"""
        found: list[int] = []
        for path in (SUBUID_FILE, SUBGID_FILE):
            count = 0
            for line in self._read_text(path).splitlines():
                fields = line.strip().split(":")
                if len(fields) != 3 or fields[0] != user_name:
                    continue
                try:
                    count += (int(fields[1]), int(fields[2])) == expected
                except ValueError:
                    continue
            found.append(count)
        return found == [1, 1]

    def _remove_subid_entry(self, path: Path, user_name: str, expected: tuple[int, int]) -> bool:
        content = self._read_text(path)
        retained: list[str] = []
        removed = False
        for line in content.splitlines():
            fields = line.strip().split(":")
            if len(fields) == 3 and fields[0] == user_name:
                try:
                    value = (int(fields[1]), int(fields[2]))
                except ValueError:
                    value = None
                if value == expected:
                    removed = True
                    continue
            retained.append(line)
        if removed:
            self._write_text(path, ("\n".join(retained).rstrip("\n") + "\n") if retained else "")
        return removed

    def _remove_subid_range_locked(
        self, user_name: str, expected: tuple[int, int] | None = None
    ) -> bool:
        """临界区内回收；expected 存在时保留用户的其他区间。"""
        if expected is not None:
            occurrences = []
            for path in (SUBUID_FILE, SUBGID_FILE):
                matching: list[tuple[int, int]] = []
                for line in self._read_text(path).splitlines():
                    fields = line.strip().split(":")
                    if len(fields) == 3 and fields[0] == user_name:
                        try:
                            matching.append((int(fields[1]), int(fields[2])))
                        except ValueError:
                            continue
                occurrences.append(matching)
            if not occurrences[0] and not occurrences[1]:
                return False
            if occurrences[0].count(expected) != 1 or occurrences[1].count(expected) != 1:
                raise SandboxError(f"用户 {user_name} 的子 UID/GID 映射与待回收区间不一致")
        removed = False
        for path in (SUBUID_FILE, SUBGID_FILE):
            content = self._read_text(path)
            lines: list[str] = []
            path_removed = False
            for line in content.splitlines():
                fields = line.strip().split(":")
                if len(fields) != 3 or fields[0] != user_name:
                    if line.strip():
                        lines.append(line)
                    continue
                if expected is not None:
                    try:
                        exact = (int(fields[1]), int(fields[2])) == expected
                    except ValueError:
                        exact = False
                    if not exact:
                        lines.append(line)
                        continue
                path_removed = True
            if not path_removed:
                continue
            removed = True
            new_content = ("\n".join(lines) + "\n") if lines else ""
            self._write_text(path, new_content)
        return removed

    # ---------------------------------------------------------------- systemd 单元
    def unit_dir(self, user: SystemUser) -> Path:
        """用户级 systemd 单元目录。"""
        return user.home / ".config" / "systemd" / "user"

    def unit_path(self, user: SystemUser) -> Path:
        """用户级 Docker 守护进程单元文件路径。"""
        return self.unit_dir(user) / DOCKER_UNIT_NAME

    def dockerd_rootless_path(self) -> str:
        """免 root 守护进程启动脚本路径。"""
        found = shutil.which("dockerd-rootless.sh")
        return found or DOCKERD_ROOTLESS_DEFAULT

    def proxy_url(self) -> str:
        """沙箱守护进程访问统一镜像代理的 URL。

        默认 ``http://127.0.0.1:<port>``：dockerd-rootless.sh 默认启用 ``--detach-netns``，
        守护进程进程本身留在宿主网络命名空间（只有容器在 slirp4netns 命名空间里），
        因此守护进程要用宿主回环地址访问代理；slirp 网关 10.0.2.2 只在沙箱容器内可达。
        """
        return f"http://{self.config.proxy_address}:{self.config.proxy_port}"

    def render_unit(self, user: SystemUser) -> str:
        """渲染 systemd 用户单元内容。

        统一镜像代理（ADR 0008）：单元里注入代理环境变量，沙箱内 ``docker pull``
        自动经代理并命中缓存。``SSL_CERT_FILE`` 指向「系统 CA 束 + 代理 CA」的合并文件，
        非代理目标的 TLS 仍然可用。

        ``DOCKERD_ROOTLESS_ROOTLESSKIT_DETACH_NETNS=true`` 显式固定守护进程的网络命名空间
        位置（与 dockerd-rootless.sh 的默认值一致）：守护进程留在宿主网络命名空间，
        才能用回环地址访问代理，容器仍在 slirp4netns 命名空间里。
        """
        socket_path = user.socket_path
        proxy_url = self.proxy_url()
        return (
            "[Unit]\n"
            f"Description=Docker daemon (rootless) for {user.name}\n"
            "After=network.target\n"
            "\n"
            "[Service]\n"
            "Type=notify\n"
            "NotifyAccess=all\n"
            "Environment=PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin\n"
            f"Environment=HOME={user.home}\n"
            f"Environment=DOCKER_HOST=unix://{socket_path}\n"
            f"Environment=HTTPS_PROXY={proxy_url}\n"
            f"Environment=HTTP_PROXY={proxy_url}\n"
            f"Environment=NO_PROXY={PROXY_NO_PROXY}\n"
            f"Environment=SSL_CERT_FILE={ca_bundle_path(user.home)}\n"
            "Environment=DOCKERD_ROOTLESS_ROOTLESSKIT_DETACH_NETNS=true\n"
            f"ExecStart={self.dockerd_rootless_path()} --rootless\n"
            "ExecReload=/bin/kill -s HUP $MAINPID\n"
            "TimeoutSec=0\n"
            "Restart=always\n"
            "RestartSec=2\n"
            "LimitNOFILE=infinity\n"
            "LimitNPROC=infinity\n"
            "LimitCORE=infinity\n"
            "TasksMax=infinity\n"
            "Delegate=yes\n"
            "KillMode=mixed\n"
            "\n"
            "[Install]\n"
            "WantedBy=default.target\n"
        )

    def write_docker_unit(self, user: SystemUser) -> Path:
        """写入用户级守护进程单元（目录与文件属主必须是该用户）。"""
        unit_dir = self.unit_dir(user)
        unit_path = self.unit_path(user)
        content = self.render_unit(user)
        self._validate_user_dirs(user, (user.home, user.home / ".config", user.home / ".config" / "systemd", unit_dir), allow_missing=True)
        if unit_path.exists() or unit_path.is_symlink():
            info = unit_path.lstat()
            if not stat.S_ISREG(info.st_mode) or info.st_uid != user.uid or info.st_mode & 0o022:
                raise SandboxError(f"已有 systemd 单元路径不安全，拒绝接管：{unit_path}")
            try:
                if unit_path.read_text(encoding="utf-8") == content:
                    return unit_path
            except OSError as exc:
                raise SandboxError(f"无法核验已有 systemd 单元，拒绝覆盖：{unit_path}") from exc
            raise SandboxError(f"systemd 用户单元已存在且内容不匹配，拒绝覆盖：{unit_path}")
        prefix = self.privilege.user_prefix(user.name, user.uid, user.gid)
        run(
            [*prefix, "/usr/bin/install", "-d", "-m", "0755",
             str(user.home / ".config"), str(user.home / ".config" / "systemd"), str(unit_dir)],
            check=True,
        )
        temporary = run(
            [*prefix, "/usr/bin/mktemp", str(user.home / ".sandbox-platform-unit.XXXXXX")],
            check=True,
        )
        temp_path = Path(temporary.stdout.strip())
        if temp_path.parent != user.home or not temp_path.name.startswith(".sandbox-platform-unit."):
            raise SandboxError("用户级临时 systemd 单元路径无效")
        try:
            run([*prefix, "/usr/bin/tee", str(temp_path)], stdin_text=content, check=True)
            run([*prefix, "/usr/bin/chmod", "0644", str(temp_path)], check=True)
            run([*prefix, "/usr/bin/install", "-m", "0644", str(temp_path), str(unit_path)], check=True)
        finally:
            run([*prefix, "/usr/bin/rm", "-f", "--", str(temp_path)], check=False)
        logger.info("已写入用户级单元：%s", unit_path)
        return unit_path

    def _validate_user_dirs(
        self, user: SystemUser, paths: tuple[Path, ...], *, allow_missing: bool
    ) -> None:
        for path in paths:
            for candidate in reversed((*path.parents, path)):
                try:
                    info = candidate.lstat()
                except FileNotFoundError:
                    if allow_missing:
                        continue
                    raise SandboxError(f"用户目录不存在：{candidate}") from None
                if not stat.S_ISDIR(info.st_mode):
                    raise SandboxError(f"拒绝穿越非目录或符号链接路径：{candidate}")
                if candidate == user.home or candidate.is_relative_to(user.home):
                    if info.st_uid != user.uid:
                        raise SandboxError(f"拒绝使用非沙箱用户所有的家目录子路径：{candidate}")

    def remove_docker_unit(self, user: SystemUser) -> bool:
        """以沙箱账号自身权限删除单元文件与 enable 软链。"""
        unit_path = self.unit_path(user)
        wants_path = unit_path.parent / "default.target.wants" / unit_path.name
        self._validate_user_dirs(
            user,
            (user.home, user.home / ".config", user.home / ".config" / "systemd",
             unit_path.parent, wants_path.parent),
            allow_missing=True,
        )
        prefix = self.privilege.user_prefix(user.name, user.uid, user.gid)
        for path in (unit_path, wants_path):
            if not path.exists() and not path.is_symlink():
                continue
            parent_info = path.parent.lstat()
            if not stat.S_ISDIR(parent_info.st_mode) or parent_info.st_uid != user.uid:
                return False
            run([*prefix, "/usr/bin/rm", "-f", "--", str(path)], check=True)
        return True

    # ---------------------------------------------------------------- linger 与回收
    def enable_linger(self, user_name: str) -> bool:
        """开启 linger 保活（用户未登录时守护进程仍在）。"""
        result = run(self.privilege.wrap(["loginctl", "enable-linger", user_name]), check=False)
        if not result.ok:
            logger.warning("开启 linger 失败：%s", result.output)
            return False
        return True

    def disable_linger(self, user_name: str) -> bool:
        """关闭 linger 保活。"""
        result = run(self.privilege.wrap(["loginctl", "disable-linger", user_name]), check=False)
        return result.ok

    def linger_state(self, user_name: str) -> bool | None:
        """查 linger 是否开启；查不到（无 logind 等）返回 ``None``。"""
        result = run(
            self.privilege.wrap(
                ["loginctl", "show-user", user_name, "--property=Linger"]
            ),
            check=False,
        )
        if not result.ok:
            return None
        value = result.stdout.strip().split("=", 1)[-1].strip().lower()
        if value == "yes":
            return True
        if value == "no":
            return False
        return None

    def terminate_user(self, user_name: str, uid: int | None = None) -> bool:
        """终止用户会话与用户级 systemd 管理器（删用户前必须做）。

        返回 ``True`` 表示该用户的进程已全部退出；``False`` 表示仍有残留进程。
        常规终止超时后升级处置：先停用户级 systemd 管理器，再对残留进程强杀。
        """
        result = run(self.privilege.wrap(["loginctl", "terminate-user", user_name]), check=False)
        if not result.ok:
            logger.warning("终止用户 %s 的会话失败：%s", user_name, result.output)
        if self._wait_user_processes_gone(user_name, attempts=5):
            return True

        logger.warning("用户 %s 的进程未在 5 秒内退出，升级处置", user_name)
        if uid is None:
            uid = self.system_uid_of(user_name)
        if uid is not None:
            run(
                self.privilege.wrap(["systemctl", "stop", f"user@{uid}.service"]),
                check=False,
                timeout=60,
            )
        for pid in self._user_pids(user_name):
            run(self.privilege.wrap(["kill", "-9", str(pid)]), check=False)
        return self._wait_user_processes_gone(user_name, attempts=5)

    def _user_pids(self, user_name: str) -> list[int]:
        """取该用户名下正在运行的进程 PID。"""
        probe = run(["pgrep", "-u", user_name], check=False)
        if not probe.ok:
            return []
        pids: list[int] = []
        for item in probe.stdout.split():
            try:
                pids.append(int(item))
            except ValueError:
                continue
        return pids

    def _wait_user_processes_gone(self, user_name: str, attempts: int) -> bool:
        """等待该用户名的进程全部退出。"""
        for _ in range(attempts):
            if not self._user_pids(user_name):
                return True
            time.sleep(1)
        return not self._user_pids(user_name)

    def wait_for_runtime_gone(self, uid: int, timeout: int = 30) -> bool:
        """等待用户运行时目录被回收。

        删除用户后立刻重建同名用户（uid 复用）时，系统级 user@<uid>.service
        可能仍处于停止过程中，导致新的用户级守护进程拉不起来；这里等它收干净。
        """
        path = f"/run/user/{uid}"
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if not run(self.privilege.wrap(["test", "-d", path]), check=False).ok:
                return True
            time.sleep(1)
        logger.warning("用户运行时目录未在 %s 秒内回收：%s", timeout, path)
        return False

    def remove_user(self, user: SystemUser, remove_home: bool = True) -> bool:
        """删除用户（先终止会话），并回收家目录。

        返回 ``True`` 表示用户与家目录都已回收；``False`` 表示用户已删但家目录保留
        （该用户仍有残留进程，删家目录会毁掉正在运行进程的工作目录）。
        """
        processes_cleared = self.terminate_user(user.name, uid=user.uid)
        result = run(self.privilege.wrap(["userdel", "-r", user.name]), check=False)
        if not result.ok:
            fallback = run(self.privilege.wrap(["userdel", user.name]), check=False)
            if not fallback.ok:
                raise CommandError(
                    ["userdel", user.name],
                    fallback.returncode,
                    fallback.stdout,
                    fallback.stderr,
                    message="删除系统用户失败",
                )
        self.wait_for_runtime_gone(user.uid)
        if not remove_home:
            return True
        try:
            home_exists = user.home.exists()
        except OSError:
            home_exists = True
        if not home_exists:
            return True
        if not processes_cleared:
            logger.error(
                "用户 %s 仍有残留进程，家目录保留未删：%s", user.name, user.home
            )
            return False
        try:
            shutil.rmtree(user.home)
        except OSError as exc:
            logger.error("删除家目录失败：%s（%s）", user.home, exc)
            return False
        return True

    # ---------------------------------------------------------------- 查询辅助
    def system_uid_of(self, user_name: str) -> int | None:
        """取用户 uid。"""
        user = self.lookup_user(user_name)
        return user.uid if user else None


def is_enoent(exc: OSError) -> bool:
    """判断异常是否为文件不存在。"""
    return exc.errno == errno.ENOENT
