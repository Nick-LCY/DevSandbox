"""安装生命周期实现：install / upgrade / rollback / uninstall。

设计口径（与 PRD、ADR 0031/0032 对齐）：

- **只管本实例**：所有路径都按部署者 UID 分片（``/opt/sandbox-platform/<uid>``、
  ``/etc/systemd/system/sandbox-console@<uid>.service``、
  ``/etc/sudoers.d/sandbox-console-<uid>``），不触碰其它实例的资源。
- **不接管旧资源**：归属标记缺失、账号归属不明、root 注册表里已有同名实例时，
  一律拒绝并给出结论，绝不静默认领。
- **失败只回滚本次**：本次新建的目录、账号、实例注册、服务单元与 sudoers
  片段都在日志（journal）里登记，出错时按相反顺序撤销。
- **配置可持久化**：监听地址、端口、数据根、网页控制台开关写进实例配置；
  数据根首次确定后拒绝静默迁移；端口冲突交给核心包的 ``register_instance``
  分配并持久化。
- **令牌不落日志**：安装器只输出「安全查看令牌」的命令，不输出明文。
- **网页控制台同端口自托管**：版本目录里放受信只读的静态产物
  （``versions/<版本>/frontend/dist``）；开关为 on 时服务拿到绝对路径
  ``SANDBOX_CONSOLE_DIST``，为 off 时该变量不存在，API 行为不变。
"""

from __future__ import annotations

import fcntl
import importlib
import inspect
import ipaddress
import json
import os
import re
import secrets
import shutil
import socket
import stat
import sys
import tempfile
import time
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Any, Callable, Mapping

_HERE = Path(__file__).resolve().parent
if str(_HERE) not in sys.path:  # 允许 /usr/bin/python3 -I 直接执行本目录下的模块
    sys.path.insert(0, str(_HERE))

from health import HealthResult, has_sandbox_hosting_meta, probe, probe_index  # noqa: E402  同目录模块
from sysops import Host, HostError  # noqa: E402  同目录模块

#: 实例程序根目录（按部署者 UID 分片）。
INSTALL_ROOT = Path("/opt/sandbox-platform")
#: systemd 单元目录。
SYSTEMD_UNIT_DIR = Path("/etc/systemd/system")
#: sudoers 片段目录。
SUDOERS_DIR = Path("/etc/sudoers.d")
#: 默认监听地址与端口。
DEFAULT_HOST = "0.0.0.0"
DEFAULT_PORT = 28642
#: 镜像代理端口（与控制台端口分开管理）。
DEFAULT_PROXY_PORT = 3128
#: 默认数据根模板。
DEFAULT_DATA_ROOT_TEMPLATE = "/var/lib/sandbox-platform/{uid}"
#: 服务账号名前缀。
SERVICE_ACCOUNT_PREFIX = "sandbox-console-"
#: systemd 单元名模板（%i 之外的实例标识直接进文件名）。
UNIT_NAME_TEMPLATE = "sandbox-console@{uid}.service"
#: 配置文件名。
CONFIG_NAME = "config.json"
STATE_NAME = "state.json"
OWNER_NAME = "owner.json"
#: 配置与状态文件格式版本。
CONFIG_FORMAT = 1
STATE_FORMAT = 1
OWNER_FORMAT = 1
#: 令牌格式与核心包保持一致。
TOKEN_PREFIX = "sbx_"
TOKEN_SECRET_BYTES = 32
#: 复制安装包时忽略的目录。
IGNORED_PAYLOAD_NAMES = (".venv", "__pycache__", ".git", ".pytest_cache", ".mypy_cache", ".ruff_cache")
#: 版本号格式。
VERSION_PATTERN = re.compile(r"^\d+\.\d+\.\d+$")
#: 网页控制台静态产物在版本目录内的相对路径。
FRONTEND_DIST_RELPATH = ("frontend", "dist")
#: 网页控制台开关写入配置用的键名。
WEB_UI_CONFIG_KEY = "web_ui"
#: 服务端读取网页控制台产物路径的环境变量。
CONSOLE_DIST_ENV = "SANDBOX_CONSOLE_DIST"
#: 通配监听地址（不是可访问地址，摘要里要换成真实 IP）。
WILDCARD_HOSTS = ("0.0.0.0", "::", "")


class InstallError(RuntimeError):
    """安装流程的可定位失败。"""


def _function_parameters(function: Any) -> set[str]:
    """取函数的关键字参数名（用于兼容旧版核心包的调用口径）。"""
    try:
        return set(inspect.signature(function).parameters)
    except (TypeError, ValueError):  # pragma: no cover - 内建或 C 函数没有签名
        return set()


def normalize_version(value: str) -> str:
    """把 ``vX.Y.Z`` / ``X.Y.Z`` 归一成 ``X.Y.Z``。"""
    text = str(value or "").strip()
    if text.startswith("v"):
        text = text[1:]
    if not VERSION_PATTERN.match(text):
        raise InstallError(f"版本号格式非法：{value!r}（应为 X.Y.Z）")
    return text


def format_host_for_url(host: str) -> str:
    """URL 里的主机写法：IPv6 字面量必须加方括号。"""
    return f"[{host}]" if ":" in host else host


def local_addresses() -> list[str]:
    """本机可用于对外访问的地址（不含回环、链路本地与未指定地址）。

    只读探测：不发包、不改任何系统状态。优先用不依赖 DNS 的办法（出站路由
    选中的地址与 ``/proc/net/if_inet6``），只有一条都没拿到时才查一次主机名
    解析（那一步可能等 DNS 超时）。
    """
    addresses: list[str] = []

    def _add(value: str) -> None:
        try:
            parsed = ipaddress.ip_address(str(value).strip())
        except ValueError:
            return
        if parsed.is_loopback or parsed.is_unspecified or parsed.is_link_local:
            return
        if parsed.compressed not in addresses:
            addresses.append(parsed.compressed)

    # 出站路由选中的本机地址（UDP connect 不发包，只看路由结果）。
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe_socket:
            probe_socket.connect(("192.0.2.1", 9))
            _add(probe_socket.getsockname()[0])
    except OSError:
        pass
    # 网卡上的 IPv6 地址（内核直接给，不问 DNS）。
    try:
        with open("/proc/net/if_inet6", "r", encoding="utf-8") as handle:
            for line in handle:
                fields = line.split()
                if len(fields) < 6:
                    continue
                address = fields[0]
                try:
                    packed = bytes.fromhex(address)
                except ValueError:
                    continue
                _add(str(ipaddress.IPv6Address(packed)))
    except (OSError, ValueError):
        pass
    if not addresses:
        try:
            for info in socket.getaddrinfo(socket.gethostname(), None, type=socket.SOCK_STREAM):
                _add(str(info[4][0]))
        except OSError:
            pass
    return addresses


def access_entry(host: str, port: int) -> tuple[str, list[str]]:
    """给出可用的访问入口。

    - 通配监听地址（``0.0.0.0`` / ``::``）本身不是可访问地址：换成本机
      真实地址，并把其它可用地址一并列出；
    - IPv6 字面量加方括号。
    """
    notes: list[str] = []
    literal = format_host_for_url(host) if host else ""
    if host in WILDCARD_HOSTS:
        addresses = local_addresses()
        if addresses:
            url = f"http://{format_host_for_url(addresses[0])}:{port}"
            notes.append(f"监听 {host}:{port}（全部网卡）：请用上面的地址访问本机")
            others = [f"http://{format_host_for_url(item)}:{port}" for item in addresses[1:]]
            if others:
                notes.append("其它可用本机地址：" + "、".join(others))
            return url, notes
        notes.append(
            f"监听 {host}:{port}（全部网卡）：未枚举到本机地址，请用本机实际 IP 访问"
        )
        return f"http://{literal}:{port}", notes
    return f"http://{literal}:{port}", notes


@dataclass
class Options:
    """命令行参数。"""

    version: str | None = None
    host: str | None = None
    port: int | None = None
    data_root: str | None = None
    web_ui: bool | None = None
    deployer_uid: int | None = None
    install_root: str | None = None
    unit_dir: str | None = None
    sudoers_dir: str | None = None
    health_timeout: float = 60.0
    skip_health: bool = False


@dataclass
class InstanceConfig:
    """实例配置（root 管理，0644）。"""

    format: int = CONFIG_FORMAT
    deployer_uid: int = 0
    service_uid: int = 0
    service_name: str = ""
    host: str = DEFAULT_HOST
    port: int = DEFAULT_PORT
    proxy_port: int = DEFAULT_PROXY_PORT
    data_root: str = ""
    install_root: str = ""
    version: str = ""
    build: str = ""
    web_ui: bool = True

    def to_dict(self) -> dict[str, object]:
        return {
            "format": self.format,
            "deployer_uid": self.deployer_uid,
            "service_uid": self.service_uid,
            "service_name": self.service_name,
            "host": self.host,
            "port": self.port,
            "proxy_port": self.proxy_port,
            "data_root": self.data_root,
            "install_root": self.install_root,
            "version": self.version,
            "build": self.build,
            WEB_UI_CONFIG_KEY: bool(self.web_ui),
        }

    @classmethod
    def from_dict(cls, value: Mapping[str, object]) -> "InstanceConfig":
        try:
            return cls(
                format=int(value.get("format", CONFIG_FORMAT)),
                deployer_uid=int(value["deployer_uid"]),
                service_uid=int(value["service_uid"]),
                service_name=str(value["service_name"]),
                host=str(value.get("host") or DEFAULT_HOST),
                port=int(value.get("port") or DEFAULT_PORT),
                proxy_port=int(value.get("proxy_port") or DEFAULT_PROXY_PORT),
                data_root=str(value["data_root"]),
                install_root=str(value.get("install_root") or ""),
                version=str(value.get("version") or ""),
                build=str(value.get("build") or ""),
                # 老配置没有这个键：按「首次安装默认开」处理。
                web_ui=bool(value.get(WEB_UI_CONFIG_KEY, True)),
            )
        except (KeyError, TypeError, ValueError) as exc:
            raise InstallError(f"实例配置字段无效：{exc}") from exc


@dataclass
class InstanceState:
    """实例状态（root 管理，0644）。"""

    format: int = STATE_FORMAT
    current_version: str = ""
    previous_version: str = ""
    installed_versions: list[str] = field(default_factory=list)
    build: str = ""
    status: str = "installed"

    def to_dict(self) -> dict[str, object]:
        return {
            "format": self.format,
            "current_version": self.current_version,
            "previous_version": self.previous_version,
            "installed_versions": list(self.installed_versions),
            "build": self.build,
            "status": self.status,
        }

    @classmethod
    def from_dict(cls, value: Mapping[str, object]) -> "InstanceState":
        versions = value.get("installed_versions")
        return cls(
            format=int(value.get("format", STATE_FORMAT)),
            current_version=str(value.get("current_version") or ""),
            previous_version=str(value.get("previous_version") or ""),
            installed_versions=[str(item) for item in versions] if isinstance(versions, list) else [],
            build=str(value.get("build") or ""),
            status=str(value.get("status") or "installed"),
        )


class Journal:
    """本次运行产生的副作用登记；失败时按相反顺序撤销。"""

    def __init__(self) -> None:
        self._undo: list[Callable[[], None]] = []

    def add(self, action: Callable[[], None]) -> None:
        self._undo.append(action)

    def rollback(self) -> list[str]:
        errors: list[str] = []
        for action in reversed(self._undo):
            try:
                action()
            except Exception as exc:  # 回滚尽力而为，失败也要继续撤销其余项
                errors.append(str(exc))
        self._undo.clear()
        return errors

    def commit(self) -> None:
        self._undo.clear()


#: 固定路径启动器：按状态文件里的当前版本拉起控制台，并注入版本与监听地址。
LAUNCHER_SOURCE = '''#!/usr/bin/python3 -I
"""固定路径启动器：按实例状态里的当前版本拉起控制台服务。

只读实例状态与配置，不做安装逻辑；版本切换只改 ``etc/state.json``，
因此升级与回退不需要改 systemd 单元。
"""

import json
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def fail(message):
    print("控制台启动失败：" + message, file=sys.stderr)
    raise SystemExit(2)


def main():
    try:
        state = json.loads((ROOT / "etc" / "state.json").read_text(encoding="utf-8"))
        config = json.loads((ROOT / "etc" / "config.json").read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        fail("实例状态不可读：%s" % exc)
        return
    version = str(state.get("current_version") or "")
    version_dir = ROOT / "versions" / version
    python = version_dir / "apps" / ".venv" / "bin" / "python"
    if not python.exists():
        fail("当前版本 %s 的虚拟环境不存在：%s" % (version, python))
        return
    env = dict(os.environ)
    build_file = version_dir / "BUILD"
    try:
        if build_file.exists():
            env["SANDBOX_BUILD"] = build_file.read_text(encoding="utf-8").strip()
    except OSError as exc:
        fail("构建标识不可读：%s" % exc)
        return
    env["SANDBOX_CONSOLE_HOST"] = str(config.get("host") or "127.0.0.1")
    # 网页控制台静态产物：开关为 on 时把绝对路径交给后端（后端据此同端口
    # 托管前端）；为 off 时清掉变量，后端保持纯 API 形态。
    # 产物缺失或不可读由后端自己降级（记可定位日志、API 照常可用），启动器
    # 不因为产物缺失就把服务拖死。
    raw_web_ui = config.get("web_ui", None)
    web_ui = True if raw_web_ui is None else bool(raw_web_ui)
    dist = version_dir / "frontend" / "dist"
    if web_ui:
        env["SANDBOX_CONSOLE_DIST"] = str(dist)
    else:
        env.pop("SANDBOX_CONSOLE_DIST", None)
    env.setdefault("PYTHONUNBUFFERED", "1")
    os.execve(str(python), [str(python), "-m", "sandbox_console"], env)


main()
'''


class Installer:
    """安装生命周期执行器。"""

    def __init__(
        self,
        host: Host,
        options: Options | None = None,
        *,
        env: Mapping[str, str] | None = None,
        package_root: Path | None = None,
        health_opener: Callable[..., Any] | None = None,
        index_opener: Callable[..., Any] | None = None,
    ) -> None:
        self.host = host
        self.options = options or Options()
        self.env = dict(os.environ if env is None else env)
        self.package_root = package_root
        self.health_opener = health_opener
        self.index_opener = index_opener
        self.journal = Journal()
        self._backups: list[Path] = []
        self._warnings: list[str] = []
        self._core: Any = None
        self._resumable = False
        self._bootstrapped = False
        self._bootstrapped_data_root = ""
        self._endpoint_changed = False
        self._web_ui_changed = False
        self._resolve_roots()
        self.deployer_uid = self._detect_deployer_uid()

    # ------------------------------------------------------------------ 路径
    def _resolve_roots(self) -> None:
        """Resolve roots; the legacy test redirect is accepted only without root."""
        test_mode = str(self.env.get("DEVSANDBOX_INSTALL_TEST_MODE", "")).strip() == "1"
        if test_mode and self.host.euid() == 0:
            raise InstallError("拒绝 root 使用 DEVSANDBOX_INSTALL_TEST_MODE")
        base = self.options.install_root
        unit_dir = self.options.unit_dir
        sudoers_dir = self.options.sudoers_dir
        test_root = str(self.env.get("DEVSANDBOX_INSTALL_TEST_ROOT", "")).strip() if test_mode else ""
        if test_mode and not test_root:
            raise InstallError("测试模式必须指定 DEVSANDBOX_INSTALL_TEST_ROOT")
        if test_root:
            root = Path(test_root)
            base = base or str(root / "opt" / "sandbox-platform")
            unit_dir = unit_dir or str(root / "etc" / "systemd" / "system")
            sudoers_dir = sudoers_dir or str(root / "etc" / "sudoers.d")
        self._base_root = Path(base or str(INSTALL_ROOT))
        self._unit_dir = Path(unit_dir or str(SYSTEMD_UNIT_DIR))
        self._sudoers_dir = Path(sudoers_dir or str(SUDOERS_DIR))
        self._test_root = Path(test_root) if test_root else None
        for path in (self._base_root, self._unit_dir, self._sudoers_dir):
            if not path.is_absolute() or ".." in path.parts or not re.fullmatch(r"/[A-Za-z0-9_./-]*", str(path)):
                raise InstallError(f"资源路径必须是安全的绝对路径：{path}")

    @property
    def install_root(self) -> Path:
        return self._base_root / str(self.deployer_uid)

    @property
    def etc_dir(self) -> Path:
        return self.install_root / "etc"

    @property
    def config_path(self) -> Path:
        return self.etc_dir / CONFIG_NAME

    @property
    def state_path(self) -> Path:
        return self.etc_dir / STATE_NAME

    @property
    def owner_path(self) -> Path:
        return self.etc_dir / OWNER_NAME

    @property
    def versions_dir(self) -> Path:
        return self.install_root / "versions"

    @property
    def bin_dir(self) -> Path:
        return self.install_root / "bin"

    @property
    def helper_path(self) -> Path:
        return self.bin_dir / "sandbox-helper"

    @property
    def launcher_path(self) -> Path:
        return self.bin_dir / "sandbox-console"

    @property
    def core_dir(self) -> Path:
        return self.install_root / "core"

    @property
    def unit_name(self) -> str:
        return UNIT_NAME_TEMPLATE.format(uid=self.deployer_uid)

    @property
    def unit_path(self) -> Path:
        return self._unit_dir / self.unit_name

    @property
    def sudoers_path(self) -> Path:
        return self._sudoers_dir / f"{SERVICE_ACCOUNT_PREFIX}{self.deployer_uid}"

    # ------------------------------------------------------------------ 基础
    def _instance_lock(self, *, create: bool = False):
        for root in (self._base_root, self._unit_dir, self._sudoers_dir, self.install_root):
            cursor = Path(root.anchor)
            for part in root.parts[1:]:
                cursor /= part
                if cursor.is_symlink():
                    raise InstallError(f"拒绝通过符号链接访问实例路径：{cursor}")
        if create:
            self.host.mkdir(self.install_root, 0o755)
        elif not self.install_root.is_dir():
            raise InstallError("本部署者没有已安装的实例，请先执行 install")
        lock_path = self.install_root / ".lifecycle.lock"
        if lock_path.is_symlink():
            raise InstallError(f"拒绝使用符号链接锁文件：{lock_path}")
        stream = open(lock_path, "a", encoding="ascii")
        fcntl.flock(stream.fileno(), fcntl.LOCK_EX)
        return stream

    def _unlock(self, stream: Any) -> None:
        fcntl.flock(stream.fileno(), fcntl.LOCK_UN)
        stream.close()

    def _detect_deployer_uid(self) -> int:
        if self.options.deployer_uid is not None:
            uid = int(self.options.deployer_uid)
            if uid <= 0:
                raise InstallError("部署者 UID 必须是正整数")
            return uid
        raw = str(self.env.get("SUDO_UID", "")).strip()
        if raw.isdigit() and int(raw) > 0:
            return int(raw)
        raise InstallError("无法确定部署者 UID：请以 sudo 执行，或显式指定 --deployer-uid")

    def _require_root(self) -> None:
        if self.host.euid() != 0:
            raise InstallError("安装、升级、回退与卸载都需要 root 权限，请用 sudo 执行")

    def _resolve_package_root(self) -> Path:
        """定位安装包根目录（含 ``VERSION`` 与 ``apps/``）。"""
        if self.package_root is not None:
            return self.package_root
        here = Path(__file__).resolve()
        candidates: list[Path] = []
        if len(here.parents) > 2:
            candidates.append(here.parents[2])
        state = self._load_state_or_none()
        if state and state.current_version:
            candidates.append(self.versions_dir / state.current_version)
        for candidate in candidates:
            if self.host.is_file(candidate / "VERSION") and self.host.is_dir(candidate / "apps"):
                return candidate
        raise InstallError("找不到安装包（需要 VERSION 与 apps/），无法继续")

    def _package_meta(self, package_root: Path) -> tuple[str, str]:
        version = normalize_version(self.host.read_text(package_root / "VERSION").strip())
        build = self.host.read_text(package_root / "BUILD").strip() if self.host.is_file(package_root / "BUILD") else ""
        if not build:
            raise InstallError("安装包缺少 BUILD 构建标识")
        return version, build

    def _core_instance(self) -> Any:
        """导入核心包的实例注册模块（root 侧注册表与公开描述的唯一入口）。"""
        if self._core is not None:
            return self._core
        source_root = self.core_dir if self.host.is_dir(self.core_dir / "sandbox_platform") else None
        if source_root is None:
            package_root = self._resolve_package_root()
            source_root = package_root / "apps" / "core" / "src"
        if not self.host.is_dir(source_root / "sandbox_platform"):
            raise InstallError("找不到核心包源码（apps/core/src/sandbox_platform）")
        entry = str(source_root)
        if entry not in sys.path:
            sys.path.insert(0, entry)
        try:
            self._core = importlib.import_module("sandbox_platform.instance")
        except Exception as exc:
            raise InstallError(f"核心包不可导入：{exc}") from exc
        return self._core

    # ------------------------------------------------------------ 配置与状态
    def _validate_config(self, config: InstanceConfig) -> None:
        if config.deployer_uid != self.deployer_uid:
            raise InstallError("配置中的部署者 UID 不匹配")
        if config.service_name != f"{SERVICE_ACCOUNT_PREFIX}{self.deployer_uid}":
            raise InstallError("服务账号名称不符合本实例命名规则")
        if not Path(config.data_root).is_absolute() or ".." in Path(config.data_root).parts or any(c in config.data_root for c in "\\\\\n\r\x00\t "):
            raise InstallError("配置中的数据根路径不安全")
        if Path(config.data_root).is_symlink():
            raise InstallError("配置中的数据根不得是符号链接")
        if config.install_root != str(self.install_root) or config.service_uid <= 0:
            raise InstallError("配置中的实例路径或服务 UID 与本实例不匹配")
        if not re.fullmatch(r"[A-Za-z0-9.:_-]+", config.host):
            raise InstallError("配置中的监听地址包含非法字符")
        if not 1 <= int(config.port) <= 65535 or not 1 <= int(config.proxy_port) <= 65535:
            raise InstallError("配置中的端口无效")

    def _load_config(self) -> InstanceConfig | None:
        if not self.host.is_file(self.config_path):
            return None
        try:
            return InstanceConfig.from_dict(self.host.read_json(self.config_path))
        except InstallError:
            raise
        except Exception as exc:
            raise InstallError(f"实例配置不可读：{self.config_path}：{exc}") from exc

    def _load_state_or_none(self) -> InstanceState | None:
        if not self.host.is_file(self.state_path):
            return None
        try:
            return InstanceState.from_dict(self.host.read_json(self.state_path))
        except Exception as exc:
            raise InstallError(f"实例状态不可读：{self.state_path}：{exc}") from exc

    def _load_owner(self) -> dict[str, object] | None:
        if not self.host.is_file(self.owner_path):
            return None
        try:
            return self.host.read_json(self.owner_path)
        except Exception as exc:
            raise InstallError(f"实例归属标记不可读：{self.owner_path}：{exc}") from exc

    def _snapshot_file(self, path: Path, *, keep_when_resumable: bool = False) -> None:
        """登记文件回滚动作：恢复原内容，或在原本不存在时删除。

        ``keep_when_resumable`` 用于「失败后保留绑定供续装」的文件：续装
        场景下这类文件不参与回滚，否则续装就没有配置与状态可认。
        """
        if path.is_symlink():
            raise InstallError(f"拒绝覆盖符号链接文件：{path}")
        previous = self.host.read_text(path) if self.host.is_file(path) else None

        def restore() -> None:
            if keep_when_resumable and self._resumable:
                return
            if previous is None:
                self.host.remove(path)
            else:
                self.host.write_text(path, previous)

        self.journal.add(restore)

    def _snapshot_path(self, path: Path) -> None:
        if path.is_symlink():
            raise InstallError(f"拒绝修改符号链接路径：{path}")
        if not path.exists():
            self.journal.add(lambda: self.host.remove(path))
            return
        backup_root = Path(tempfile.mkdtemp(prefix="sandbox-lifecycle-"))
        self._backups.append(backup_root)
        backup = backup_root / "item"
        if path.is_dir():
            shutil.copytree(path, backup, symlinks=True)
        else:
            shutil.copy2(path, backup, follow_symlinks=False)

        def restore() -> None:
            self.host.remove(path)
            if backup.is_dir():
                shutil.copytree(backup, path, symlinks=True)
            elif backup.exists():
                path.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(backup, path, follow_symlinks=False)

        self.journal.add(restore)

    def _cleanup_backups(self) -> None:
        for path in self._backups:
            shutil.rmtree(path, ignore_errors=True)
        self._backups.clear()

    def _save_config(self, config: InstanceConfig) -> None:
        self.host.mkdir(self.etc_dir, 0o755)
        self.host.write_json(self.config_path, config.to_dict(), 0o644)

    def _save_state(self, state: InstanceState) -> None:
        self.host.mkdir(self.etc_dir, 0o755)
        self.host.write_json(self.state_path, state.to_dict(), 0o644)

    def _save_owner(self, config: InstanceConfig) -> None:
        self.host.mkdir(self.etc_dir, 0o755)
        self.host.write_json(
            self.owner_path,
            {
                "format": OWNER_FORMAT,
                "deployer_uid": config.deployer_uid,
                "service_uid": config.service_uid,
                "service_name": config.service_name,
                "install_root": config.install_root,
                "data_root": config.data_root,
            },
            0o644,
        )

    # ------------------------------------------------------------------ 命令
    def run(self, command: str) -> dict[str, object]:
        # 每条命令独立记账：上一条命令的待回滚项不应影响下一条。
        self.journal = Journal()
        self._warnings = []
        if command == "install":
            return self.install()
        if command == "upgrade":
            return self.upgrade()
        if command == "rollback":
            return self.rollback()
        if command == "uninstall":
            return self.uninstall()
        raise InstallError(f"未知命令：{command}")

    # ------------------------------------------------------------------ 安装
    def install(self) -> dict[str, object]:
        self._require_root()
        stream = self._instance_lock(create=True)
        self.journal = Journal()
        self._backups = []
        self._resumable = False
        self._bootstrapped = False
        self._bootstrapped_data_root = ""
        self._endpoint_changed = False
        self._web_ui_changed = False
        try:
            return self._install()
        except Exception as exc:
            # 先定回滚口径，再执行回滚：回滚动作要知道这次是「彻底撤销」
            # 还是「保留绑定供续装」。
            self._decide_resume_mode()
            errors = self.journal.rollback()
            suffix = ""
            if self._resumable:
                self._mark_state_failed()
                suffix = "；实例绑定、配置与数据已保留，重新执行 install 可继续安装"
            self._cleanup_empty_install_root()
            raise self._failure("安装", exc, errors, suffix) from exc
        finally:
            self._cleanup_backups()
            self._unlock(stream)

    def _decide_resume_mode(self) -> None:
        """失败回滚前决定：彻底撤销，还是保留绑定供续装。

        只有「本次新建的数据根里已有服务写入的内容」才保留：此时数据根
        不是空目录，整块删除会删掉可能已经在用的东西；而保留绑定、配置与
        状态后，下次 install 可以直接续装，不再出现「注册被删、数据根成
        孤儿、之后每次 install 都失败」的死局。
        """
        if not self._bootstrapped:
            return
        config = self._load_config()
        if config is None:
            return
        if self._data_root_has_service_content(config):
            self._resumable = True

    def _data_root_has_service_content(self, config: InstanceConfig) -> bool:
        """数据根里是否有本轮服务写入的内容（安装器自己写的令牌不算）。"""
        home = Path(config.data_root)
        service_home = home / "console"
        anchor = self._anchor_name()
        try:
            for item in home.iterdir():
                if item.name in (anchor, service_home.name):
                    continue
                return True
        except OSError:
            return False
        try:
            for item in service_home.iterdir():
                if item.name == "console-token.json":
                    continue
                return True
        except OSError:
            return False
        return False

    def _anchor_name(self) -> str:
        """核心包的身份锚点文件名（回滚时用它识别「本次注册创建的空壳」）。"""
        try:
            return str(getattr(self._core_instance(), "ANCHOR_NAME", ".sandbox-platform-instance.json"))
        except InstallError:
            return ".sandbox-platform-instance.json"

    def _mark_state_failed(self) -> None:
        """把实例状态标成未完成：续装前一眼能看出上次安装没有跑完。"""
        state = self._load_state_or_none() or InstanceState()
        state.status = "failed"
        try:
            self._save_state(state)
        except Exception:  # pragma: no cover - 状态标记失败不掩盖原始失败
            pass

    def _keep_when_resumable(self, action: Callable[[], None]) -> Callable[[], None]:
        """回滚动作在「保留绑定供续装」时跳过。"""

        def guarded() -> None:
            if self._resumable:
                return
            action()

        return guarded

    def _failure(self, action: str, exc: Exception, errors: list[str], suffix: str = "") -> InstallError:
        """把宿主错误、操作系统错误统一成可定位的结论，并带上回滚结果。"""
        detail = f"{action}失败：{exc}"
        if errors:
            detail += f"；回滚失败：{'；'.join(errors)}"
        if suffix:
            detail += suffix
        if isinstance(exc, InstallError):
            return InstallError(detail)
        return InstallError(f"{detail}（宿主或文件系统错误）")

    def _cleanup_empty_install_root(self) -> None:
        """首次安装失败时清掉本次留下的空目录树（不含任何文件）。"""
        root = self.install_root
        if not root.is_dir():
            return
        for current, dirnames, filenames in os.walk(root, topdown=False):
            directory = Path(current)
            if directory == root or filenames or dirnames:
                continue
            try:
                directory.rmdir()
            except OSError:
                pass
        try:
            if not [item for item in root.iterdir() if item.name != ".lifecycle.lock"]:
                for item in root.iterdir():
                    item.unlink()
                root.rmdir()
        except OSError:
            pass

    def _install(self) -> dict[str, object]:
        self._require_root()
        package_root = self._resolve_package_root()
        version, build = self._package_meta(package_root)
        self._check_requested_version(version)
        config = self._load_config()
        state = self._load_state_or_none() or InstanceState()
        previous_version = state.current_version
        if state.current_version == version and (state.build != build or (config and config.build != build)):
            raise InstallError(f"版本 {version} 已安装但 BUILD 不同，拒绝同版本身份漂移")
        if config is None:
            config = self._bootstrap(version, build)
        else:
            config = self._adopt(config, version, build)
        self._validate_config(config)
        self._journal_service_state()
        state = replace(state, installed_versions=list(state.installed_versions))
        state.current_version = version
        state.build = build
        state.status = "installing"
        if version not in state.installed_versions:
            state.installed_versions.append(version)
        self._snapshot_file(self.state_path, keep_when_resumable=True)
        self._install_payload(package_root, version)
        self._install_frontend_dist(package_root, version)
        self._check_frontend_dist(config, version)
        self._install_helper(package_root)
        self._install_management_scripts(package_root)
        self._install_launcher()
        self._write_unit(config)
        self._write_sudoers(config)
        self._save_state(state)
        self._ensure_token(config)
        self._start_service(restart=self._needs_restart(previous_version, version))
        self._health_check(config, version=version, build=build)
        self._verify_web_ui(config, version=version)
        state.status = "installed"
        self._save_state(state)
        self.journal.commit()
        return self._summary(config, state)

    def _needs_restart(self, previous_version: str, version: str) -> bool:
        """本次安装是否需要重启服务。

        监听地址 / 端口变更后**必须**实际重启：``systemctl enable --now`` 对
        已在运行的单元不会重启，运行中的进程会继续用旧地址对外服务。网页
        控制台开关变更同样要重启：环境变量是启动时注入的，运行中的进程
        不会自己换掉产物路径。同版同配置的重复安装不重启：没有必要打断
        正在跑的会话。
        """
        if self._endpoint_changed or self._web_ui_changed:
            return True
        return bool(previous_version) and previous_version != version

    def _check_requested_version(self, version: str) -> None:
        if not self.options.version:
            return
        requested = normalize_version(self.options.version)
        if requested != version:
            raise InstallError(f"安装包版本 {version} 与 --version {self.options.version} 不一致")

    def _resolve_data_root(self) -> str:
        if self.options.data_root:
            root = os.path.normpath(str(self.options.data_root))
        elif self._test_root is not None:
            root = str(self._test_root / "var" / "lib" / "sandbox-platform" / str(self.deployer_uid))
        else:
            root = DEFAULT_DATA_ROOT_TEMPLATE.format(uid=self.deployer_uid)
        if not root.startswith("/") or ".." in Path(root).parts or any(c in root for c in "\\\\\n\r\x00\t "):
            raise InstallError(f"数据根必须是安全的绝对路径：{root}")
        if Path(root).is_symlink():
            raise InstallError(f"数据根不得是符号链接：{root}")
        return root

    def _bootstrap(self, version: str, build: str) -> InstanceConfig:
        """首次安装：建账号、注册实例、写配置。"""
        data_root = self._resolve_data_root()
        service_name = f"{SERVICE_ACCOUNT_PREFIX}{self.deployer_uid}"
        if self.host.account(service_name) is not None:
            raise InstallError(f"服务账号 {service_name} 已存在且归属不明，拒绝接管")
        self._bootstrapped = True
        self._bootstrapped_data_root = data_root
        self.host.mkdir(self.etc_dir, 0o755)
        self.host.chmod(self.install_root, 0o755)
        service_uid = self.host.create_service_account(service_name, Path(data_root) / "console")
        self.journal.add(self._keep_when_resumable(lambda: self.host.delete_service_account(service_name)))
        try:
            registered = self._core_register_instance(
                service_uid=service_uid,
                home=Path(data_root),
                console_port=int(self.options.port or DEFAULT_PORT),
                console_host=str(self.options.host or DEFAULT_HOST),
            )
        except Exception as exc:
            raise InstallError(f"实例注册失败：{exc}") from exc
        self.journal.add(self._keep_when_resumable(self._release_instance))
        config = InstanceConfig(
            deployer_uid=self.deployer_uid,
            service_uid=int(service_uid),
            service_name=service_name,
            host=self.options.host or DEFAULT_HOST,
            port=int(registered.console_port),
            proxy_port=int(registered.proxy_port),
            data_root=data_root,
            install_root=str(self.install_root),
            version=version,
            build=build,
            # 首次安装默认开网页控制台；--web-ui off 可以显式关掉。
            web_ui=True if self.options.web_ui is None else bool(self.options.web_ui),
        )
        self._snapshot_file(self.config_path, keep_when_resumable=True)
        self._save_config(config)
        self._snapshot_file(self.owner_path, keep_when_resumable=True)
        self._save_owner(config)
        return config

    def _core_register_instance(self, *, service_uid: int, home: Path, console_port: int, console_host: str) -> Any:
        """注册实例；核心包支持按实际监听地址判定端口可用性。"""
        core = self._core_instance()
        arguments: dict[str, Any] = {
            "deployer_uid": self.deployer_uid,
            "service_uid": int(service_uid),
            "home": home,
            "console_port": int(console_port),
            "proxy_port": DEFAULT_PROXY_PORT,
        }
        if "console_host" in _function_parameters(core.register_instance):
            arguments["console_host"] = console_host
        return core.register_instance(**arguments)

    def _core_update_console_port(self, port: int, host: str) -> Any:
        """切换控制台端口；核心包支持按实际监听地址判定可用性。"""
        core = self._core_instance()
        function = core.update_console_port
        if "host" in _function_parameters(function):
            return function(self.deployer_uid, int(port), host=host)
        return function(self.deployer_uid, int(port))

    def _adopt(self, config: InstanceConfig, version: str, build: str) -> InstanceConfig:
        """复用已注册实例：核对归属，应用显式配置变更。"""
        owner = self._load_owner()
        if owner is None:
            raise InstallError("实例目录缺少归属标记，归属不明，拒绝接管")
        if int(owner.get("deployer_uid", -1)) != self.deployer_uid:
            raise InstallError("实例归属标记与部署者 UID 不一致，拒绝接管")
        self._validate_config(config)
        core = self._core_instance()
        try:
            registered = core.instance_for_deployer(self.deployer_uid)
        except Exception as exc:
            raise InstallError(f"找不到本部署者的实例注册记录：{exc}") from exc
        if int(registered.service_uid) != int(config.service_uid):
            raise InstallError("实例注册记录与服务账号不一致，拒绝接管")
        account = self.host.account(config.service_name)
        if account is None or int(account["uid"]) != int(config.service_uid):
            raise InstallError(f"服务账号 {config.service_name} 缺失或 UID 不匹配，拒绝接管")
        requested_root = os.path.normpath(str(self.options.data_root)) if self.options.data_root else ""
        if requested_root and requested_root != config.data_root:
            raise InstallError(
                f"数据根已固定为 {config.data_root}，不支持静默迁移到 {requested_root}"
            )
        old_host = config.host
        if self.options.host:
            if any(c in self.options.host for c in "\n\r\x00"):
                raise InstallError("监听地址包含非法字符")
            if self.options.host != config.host:
                config.host = self.options.host
                self._endpoint_changed = True
        if self.options.port is not None:
            port = int(self.options.port)
            if not 1 <= port <= 65535:
                raise InstallError("控制台端口必须在 1 到 65535 之间")
            if port != int(config.port):
                old_port = int(config.port)
                try:
                    # 按改动后的实际监听地址判定可用性：端口在回环上可用
                    # 不等于在控制台真正绑定的地址上可用。
                    self._core_update_console_port(port, host=config.host)
                except Exception as exc:
                    if not self._is_port_unavailable(exc):
                        raise InstallError(f"控制台端口无法切换到 {port}：{exc}") from exc
                    # 请求的端口用不了（被其它实例占用或不可绑定）：按「端口冲突在
                    # 安装阶段改用可用端口」的口径保留本实例当前端口，不让整次
                    # 安装失败；当前端口本身可用，重启后继续沿用。
                    self._warnings.append(
                        f"控制台端口 {port} 不可用（{exc}），继续使用 {old_port}"
                    )
                else:
                    self.journal.add(
                        lambda: self._core_update_console_port(old_port, host=old_host)
                    )
                    config.port = port
                    self._endpoint_changed = True
        # 网页控制台开关：只在命令行显式给了值时才改；不给就沿用配置里的
        # 持久化值（升级、回退、重装都要保留开关）。
        if self.options.web_ui is not None and bool(self.options.web_ui) != bool(config.web_ui):
            config.web_ui = bool(self.options.web_ui)
            self._web_ui_changed = True
        config.version = version
        config.build = build
        self._snapshot_file(self.config_path)
        self._save_config(config)
        return config

    def _is_port_unavailable(self, exc: Exception) -> bool:
        """判断端口切换失败是否只是「端口用不了」。

        核心包用 :class:`PortUnavailableError` 表达「被其它实例占用 / 不可绑定」；
        旧版本的核心包没有这个类，退回到按文案判定。其余异常一律当真失败。
        """
        if type(exc).__name__ == "PortUnavailableError":
            return True
        text = str(exc)
        return "已被其它实例占用" in text or "端口不可用" in text

    def _release_instance(self) -> None:
        """回滚本次注册：撤销 root 注册与账号世代组。

        数据根仍是本次新建的空目录时整块撤销（含数据根）；数据根里已有
        服务写入的内容时**不撤销**：既不删数据，也不做「删了注册、只剩孤儿
        根」的半回滚 —— 绑定与配置保留下来，下次 install 直接续装。
        """
        if self._resumable:
            return
        core = self._core_instance()
        try:
            core.release_instance(self.deployer_uid, remove_home=True)
        except Exception:
            # 数据根仍只有本次注册创建的空壳时，安装器自己清掉它再撤销注册；
            # 其它情况不碰数据，如实报错，不留孤儿根。
            if not self._remove_pristine_data_root():
                raise
            core.release_instance(self.deployer_uid, remove_home=False)

    def _remove_pristine_data_root(self) -> bool:
        """清掉本次新建、仍只有注册空壳的数据根。

        只在「数据根是本次新建且内容只有身份锚点与空的服务家目录」时删除；
        任何其它内容一律保留（宁可留下可续装的绑定，也不删数据）。
        """
        if not self._bootstrapped or not self._bootstrapped_data_root:
            return False
        home = Path(self._bootstrapped_data_root)
        service_home = home / "console"
        anchor = self._anchor_name()
        try:
            children = {item.name for item in home.iterdir()}
            service_children = {item.name for item in service_home.iterdir()}
        except OSError:
            return False
        if children - {anchor, service_home.name} or service_children:
            return False
        try:
            self.host.remove(home)
        except OSError:
            return False
        return True

    # -------------------------------------------------------------- 程序部署
    def _install_payload(self, package_root: Path, version: str) -> None:
        """把应用载荷放进版本目录（版本目录并存，旧版本不删）。"""
        target = self.versions_dir / version
        if self.host.is_dir(target):
            marker = target / "VERSION"
            existing = self.host.read_text(marker).strip() if self.host.is_file(marker) else ""
            if existing != version:
                raise InstallError(f"版本目录已存在但版本标记不符，拒绝覆盖：{target}")
            installed_build = self.host.read_text(target / "BUILD").strip() if self.host.is_file(target / "BUILD") else ""
            package_build = self.host.read_text(package_root / "BUILD").strip() if self.host.is_file(package_root / "BUILD") else ""
            if installed_build and package_build and installed_build != package_build:
                raise InstallError(f"版本 {version} 的既有构建标识与安装包不一致，拒绝同版本身份漂移")
            if self.host.is_dir(target / "apps" / ".venv"):
                # 目标版本已在位：不改写已有可用版本，也不重写运行中的虚拟环境。
                # 但权限要补：历史安装留下的 0744 解释器，服务账号执行不了。
                self._relax_runtime_permissions(target)
                return
            # 残留的半成品目录：登记快照后再重建，回滚时能恢复原状。
            self._snapshot_path(target)
            self.host.remove(target)
        self.host.mkdir(target, 0o755)
        self.journal.add(lambda: self.host.remove(target))
        self.host.copy_tree(
            package_root / "apps",
            target / "apps",
            ignore=IGNORED_PAYLOAD_NAMES,
        )
        scripts = package_root / "scripts" / "linux"
        if self.host.is_dir(scripts):
            self.host.copy_tree(scripts, target / "scripts" / "linux", ignore=IGNORED_PAYLOAD_NAMES)
        self.host.copy_file(package_root / "VERSION", target / "VERSION", 0o644)
        if self.host.is_file(package_root / "BUILD"):
            self.host.copy_file(package_root / "BUILD", target / "BUILD", 0o644)
        self.host.make_world_readable(target)
        self._sync_python(target)

    # ------------------------------------------------- 网页控制台静态产物
    def _version_frontend_dist(self, version: str) -> Path:
        """版本目录里的网页控制台产物路径。"""
        return self.versions_dir.joinpath(version, *FRONTEND_DIST_RELPATH)

    def _install_frontend_dist(self, package_root: Path, version: str) -> bool:
        """把网页控制台静态产物放进版本目录（受信只读、拒绝穿透）。

        产物与开关无关：开关只决定服务是否向后端注入产物路径。这样同版本
        重装改开关时不必重新下载产物，回退到旧版本时那一版也有自己的产物。
        """
        target = self._version_frontend_dist(version)
        if self.host.is_dir(target) and self.host.is_file(target / "index.html"):
            return True
        source = package_root.joinpath(*FRONTEND_DIST_RELPATH)
        if not self.host.is_dir(source):
            return False
        if self.host.exists(target):
            # 残留的半成品目录：登记快照后再重建，回滚时能恢复原状。
            self._snapshot_path(target)
            self.host.remove(target)
        # 父目录只给穿越权限（0755）：产物目录本身在下面落成只读。
        self.host.mkdir(target.parent, 0o755)
        try:
            self.host.copy_readonly_tree(source, target)
        except HostError as exc:
            raise InstallError(f"网页控制台产物落地失败：{exc}") from exc
        return True

    def _check_frontend_dist(self, config: InstanceConfig, version: str) -> None:
        """核对当前版本的网页控制台产物是否齐备。

        开关为 on 而产物缺失：直接失败——「装了但用不了」不能算安装成功。
        """
        dist = self._version_frontend_dist(version)
        ready = self.host.is_file(dist / "index.html")
        if config.web_ui and not ready:
            raise InstallError(
                f"网页控制台产物缺失：{dist}/index.html 不存在"
                "（--web-ui on 需要同版本静态产物；可用 --web-ui off 先装成纯 API 形态）"
            )
        if not config.web_ui and not ready:
            self._warnings.append(
                "安装包内没有网页控制台静态产物：当前是纯 API 形态，--web-ui on 暂时不可用"
            )

    def _verify_web_ui(self, config: InstanceConfig, *, version: str) -> None:
        """核对网页控制台入口。

        开启时是硬条件：产物要在、入口要能打开、入口里要有后端插入的托管
        标记 —— 缺任何一项都不算装好，不许「假成功」。

        关闭时入口应当是 404：根路径仍返回 200 且带托管标记，说明网页控制台
        仍然被托管（开关没生效），这是硬失败；根路径返回的是后端自己的落地
        页（没有托管标记）只给提示，不阻断安装。
        """
        if config.web_ui:
            dist = self._version_frontend_dist(version)
            if not self.host.is_dir(dist):
                raise InstallError(f"网页控制台产物缺失：{dist}")
            result = self._probe_console_index(config)
            if result.status != 200:
                detail = result.error or "无响应"
                raise InstallError(f"网页控制台入口不可访问（HTTP {result.status}）：{detail}")
            if not has_sandbox_hosting_meta(result.body):
                raise InstallError(
                    "网页控制台入口缺少后端插入的托管标记"
                    '（<meta name="sandbox-hosting" content="self">）'
                )
            return
        result = self._probe_console_index(config)
        if result.status == 200 and has_sandbox_hosting_meta(result.body):
            raise InstallError("网页控制台已关闭，但控制台根路径仍在托管网页控制台")
        if result.status == 200:
            self._warnings.append(
                "网页控制台已关闭，但控制台根路径仍返回 200（后端自己的落地页）：请确认网页入口确实未暴露"
            )
        elif result.status == 0:
            self._warnings.append(f"无法确认网页控制台入口状态：{result.error or '无响应'}")

    def _probe_console_index(self, config: InstanceConfig):
        """探测控制台入口：先试根路径，再试 index.html。"""
        first = probe_index(config.host, config.port, path="/", opener=self.index_opener)
        if first.status == 200:
            return first
        second = probe_index(config.host, config.port, path="/index.html", opener=self.index_opener)
        if second.status == 200:
            return second
        return first

    def _sync_python(self, target: Path) -> None:
        """用 uv 同步平台自身依赖（服务端与核心包）。"""
        apps = target / "apps"
        python_root = self.install_root / "python"
        cache_root = self.install_root / "uv-cache"
        self.host.mkdir(python_root, 0o755)
        self.host.mkdir(cache_root, 0o700)
        env = {
            "UV_PYTHON_INSTALL_DIR": str(python_root),
            "UV_CACHE_DIR": str(cache_root),
            "UV_NO_PROGRESS": "1",
        }
        result = self.host.run(
            [self._uv_path(), "sync", "--frozen", "--no-dev", "--no-editable", "--all-packages"],
            cwd=apps,
            env=env,
        )
        if not result.ok:
            detail = result.describe()
            if "No such file" in detail or "not found" in detail:
                raise InstallError("找不到 uv（平台依赖由 uv 管理，请先安装 uv 后重试）")
            raise InstallError(f"uv sync 失败：{detail}")
        venv = apps / ".venv"
        if not self.host.is_dir(venv):
            raise InstallError(f"uv sync 未生成虚拟环境：{venv}")
        self._relax_runtime_permissions(target)

    def _relax_runtime_permissions(self, target: Path) -> None:
        """把受信运行时与虚拟环境放开到服务账号可读、可执行。

        安装脚本以 ``umask 077`` 运行：uv 托管的解释器与虚拟环境里的入口
        脚本落地就是 0700。只放开读权限的话它们停在 0744 —— 服务账号读得到、
        执行不了，启动器 exec 解释器时报 EACCES。

        口径（与 ``make_world_readable(executable=True)`` 一致）：

        - 只放开**本来就是程序**的普通文件（属主带执行位）：数据与凭据文件
          没有执行位，不会被设成可执行；
        - 不给组/其他用户写位；
        - setuid/setgid 等特权位一律收敛掉，不留给服务账号；
        - 符号链接只校验可信度，不改链接本身，也不改树外目标（系统解释器）；
        - 校验或遍历出错一律上抛：修复看起来成功、服务照样起不来是最坏的
          结果。

        范围严格限定在**受信运行时**：共享的 uv 托管解释器目录
        （``<install_root>/python``，所有版本共用）与**指定版本**的虚拟环境
        （``<target>/apps/.venv``）；不碰其它目录。
        """
        python_root = self.install_root / "python"
        if self.host.is_dir(python_root):
            self.host.make_world_readable(python_root, executable=True)
        venv = target / "apps" / ".venv"
        if self.host.is_dir(venv):
            self.host.make_world_readable(venv, executable=True)

    def _uv_path(self) -> str:
        """定位 uv：优先用安装器继承的可信 PATH 里的绝对路径。"""
        import shutil

        path = str(self.env.get("PATH") or os.environ.get("PATH") or "")
        found = shutil.which("uv", path=path) if path else None
        return found or "uv"

    def _install_helper(self, source_root: Path) -> None:
        """安装固定路径的受限 helper 与它的 root 核心树。"""
        helper_source = source_root / "apps" / "core" / "root" / "sandbox-helper"
        core_source = source_root / "apps" / "core" / "src" / "sandbox_platform"
        if not self.host.is_file(helper_source):
            raise InstallError("安装包缺少受限 helper（apps/core/root/sandbox-helper）")
        if not self.host.is_dir(core_source):
            raise InstallError("安装包缺少核心包源码（apps/core/src/sandbox_platform）")
        target_core = self.core_dir / "sandbox_platform"
        self.host.mkdir(self.core_dir, 0o755)
        self._snapshot_path(target_core)
        self.host.remove(target_core)
        self.host.copy_tree(core_source, target_core, ignore=IGNORED_PAYLOAD_NAMES)
        self.host.make_world_readable(self.core_dir)
        self._snapshot_path(self.helper_path)
        self.host.copy_file(helper_source, self.helper_path, 0o755)

    def _install_management_scripts(self, package_root: Path) -> None:
        """保留管理脚本到固定位置，卸载时无需网络即可再次执行。"""
        source = package_root / "scripts" / "linux"
        if not self.host.is_dir(source):
            return
        target = self.install_root / "scripts" / "linux"
        self._snapshot_path(target)
        self.host.remove(target)
        self.host.copy_tree(source, target, ignore=IGNORED_PAYLOAD_NAMES)
        self.host.make_world_readable(target)
        entry = target / "install.py"
        if self.host.is_file(entry):
            self.host.chmod(entry, 0o755)

    def _install_launcher(self) -> None:
        """固定路径启动器（不是符号链接，root 所有）。"""
        self.host.mkdir(self.bin_dir, 0o755)
        self._snapshot_path(self.launcher_path)
        self.host.write_text(self.launcher_path, LAUNCHER_SOURCE, 0o755)

    # -------------------------------------------------------------- 服务单元
    def _write_unit(self, config: InstanceConfig) -> None:
        self._ensure_traversable_dirs()
        unit = (
            f"# sandbox-platform-managed uid={config.deployer_uid}\n"
            "[Unit]\n"
            f"Description=Sandbox Platform console for deployer UID {config.deployer_uid}\n"
            "After=network-online.target\n"
            "Wants=network-online.target\n"
            "\n"
            "[Service]\n"
            "Type=simple\n"
            f"User={config.service_name}\n"
            f"Group={config.service_name}\n"
            f"WorkingDirectory={self._unit_path_value(config.data_root)}\n"
            f"ExecStart={self.launcher_path}\n"
            "Restart=on-failure\n"
            "RestartSec=3\n"
            "UMask=0077\n"
            "PrivateTmp=yes\n"
            # 只读化 /usr、/boot、/efi，**不**只读化 /etc：
            # 受限 helper 要管沙箱专属用户与子 ID 映射（写 /etc/passwd、
            # /etc/shadow、/etc/group、/etc/gshadow、/etc/subuid、/etc/subgid），
            # 而 helper 继承本单元的挂载命名空间：/etc 一旦只读，
            # useradd 会报「cannot lock /etc/passwd」，沙箱创建整条链路不可用。
            # 服务账号本身不是 root，/etc 里的文件属主与权限不受影响。
            "ReadOnlyPaths=/usr -/boot -/efi\n"
            f"ReadWritePaths={self._unit_path_value(config.data_root)}\n"
            "Environment=PYTHONUNBUFFERED=1\n"
            "\n"
            "[Install]\n"
            "WantedBy=multi-user.target\n"
        )
        if self.host.exists(self.unit_path):
            current = self.host.read_text(self.unit_path) if self.host.is_file(self.unit_path) else ""
            if f"# sandbox-platform-managed uid={config.deployer_uid}" not in current:
                raise InstallError(f"systemd 单元已存在且不属于本安装器，拒绝接管：{self.unit_path}")
        self._snapshot_file(self.unit_path)
        self.host.write_text(self.unit_path, unit, 0o644)

    def _unit_path_value(self, data_root: str) -> str:
        """写入 systemd 单元的路径：必须是安全绝对路径，不带换行等注入字符。"""
        value = str(Path(data_root) / "console")
        if not value.startswith("/") or any(char in value for char in "\n\r\x00") or " " in value:
            raise InstallError(f"数据根路径不能安全写入服务单元：{value}")
        return value

    def _ensure_traversable_dirs(self) -> None:
        """确保服务账号能穿过的实例目录链。

        安装脚本以 ``umask 077`` 运行，实例目录若按 umask 创建会是 0700：
        服务账号既进不去实例目录（单元报 203/EXEC），也读不到版本目录里的
        虚拟环境。这里只给实例自己管理的目录补上穿越权限。
        """
        for path in (self._base_root, self.install_root, self.versions_dir, self.bin_dir):
            if self.host.is_dir(path):
                self.host.chmod(path, 0o755)

    def _write_sudoers(self, config: InstanceConfig) -> None:
        """只授权固定路径、空参数的受限 helper。"""
        rule = f'# sandbox-platform-managed uid={config.deployer_uid}\n{config.service_name} ALL=(root) NOPASSWD: {self.helper_path} ""\n'
        if self.host.exists(self.sudoers_path):
            current = self.host.read_text(self.sudoers_path) if self.host.is_file(self.sudoers_path) else ""
            if f"# sandbox-platform-managed uid={config.deployer_uid}" not in current:
                raise InstallError(f"sudoers 片段已存在且不属于本安装器，拒绝接管：{self.sudoers_path}")
        self._snapshot_file(self.sudoers_path)
        self.host.write_text(self.sudoers_path, rule, 0o440)
        result = self.host.validate_sudoers(self.sudoers_path)
        if not result.ok:
            raise InstallError(f"sudoers 片段校验失败：{result.describe()}")

    # ------------------------------------------------------------------ 令牌
    def _token_path(self, config: InstanceConfig) -> Path:
        return Path(config.data_root) / "console" / "console-token.json"

    def _ensure_token(self, config: InstanceConfig) -> None:
        """生成初始令牌（只写文件，不输出明文）。"""
        path = self._token_path(config)
        if self.host.exists(path):
            if not self.host.is_file(path):
                raise InstallError(f"令牌路径存在但不是普通文件，拒绝使用：{path}")
            return
        token = TOKEN_PREFIX + secrets.token_urlsafe(TOKEN_SECRET_BYTES)
        payload = {"token": token, "created_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
        self._write_private_file(path, json.dumps(payload, ensure_ascii=False, indent=2) + "\n")
        account = self.host.account(config.service_name)
        if account is not None:
            self.host.chown(path, int(account["uid"]), int(account["gid"]))
        self.journal.add(lambda: self.host.remove(path))

    def _write_private_file(self, path: Path, text: str) -> None:
        """安全写文件：目标目录可被服务账号写入，因此不用可预测的临时名跟随链接。"""
        path.parent.mkdir(parents=True, exist_ok=True, mode=0o755)
        flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0)
        try:
            descriptor = os.open(path, flags, 0o600)
        except FileExistsError:
            return
        with os.fdopen(descriptor, "w", encoding="utf-8") as stream:
            stream.write(text)
            stream.flush()
            os.fsync(stream.fileno())
        os.chmod(path, 0o600)

    def _read_token(self, config: InstanceConfig) -> str:
        """安全读令牌：数据根下可被服务账号写入，逐段拒绝符号链接。"""
        path = self._token_path(config)
        root = Path(config.data_root)
        root_fd = -1
        console_fd = -1
        try:
            root_fd = os.open(root, os.O_RDONLY | os.O_DIRECTORY)
            console_fd = os.open(
                "console",
                os.O_RDONLY | os.O_DIRECTORY | getattr(os, "O_NOFOLLOW", 0),
                dir_fd=root_fd,
            )
            token_fd = os.open(
                path.name,
                os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_CLOEXEC", 0),
                dir_fd=console_fd,
            )
        except OSError as exc:
            raise InstallError(f"令牌文件不可安全读取：{path}：{exc}") from exc
        finally:
            for descriptor in (console_fd, root_fd):
                if descriptor >= 0:
                    os.close(descriptor)
        try:
            metadata = os.fstat(token_fd)
            if not stat.S_ISREG(metadata.st_mode) or metadata.st_mode & 0o077:
                raise InstallError(f"令牌文件类型或权限不安全：{path}")
            chunks: list[bytes] = []
            size = 0
            while chunk := os.read(token_fd, 4096):
                size += len(chunk)
                if size > 65536:
                    raise InstallError("令牌文件过大")
                chunks.append(chunk)
        finally:
            os.close(token_fd)
        try:
            payload = json.loads(b"".join(chunks).decode("utf-8"))
        except (UnicodeDecodeError, ValueError) as exc:
            raise InstallError(f"令牌文件内容无效：{path}") from exc
        token = payload.get("token") if isinstance(payload, dict) else None
        if not isinstance(token, str) or not token:
            raise InstallError(f"令牌文件内容无效：{path}")
        return token

    # ------------------------------------------------------------------ 服务
    def _restore_active_state(self, active: bool) -> None:
        if not self.host.exists(self.unit_path):
            return
        self._systemctl_checked("daemon-reload")
        self._systemctl_checked("start" if active else "stop", self.unit_name)

    def _journal_service_state(self) -> None:
        active_result = self.host.systemctl("is-active", self.unit_name)
        enabled_result = self.host.systemctl("is-enabled", self.unit_name)
        active = active_result.stdout.strip() == "active"
        enabled = enabled_result.stdout.strip() == "enabled"

        def restore() -> None:
            if not self.host.exists(self.unit_path):
                return
            self._systemctl_checked("daemon-reload")
            self._systemctl_checked("enable" if enabled else "disable", self.unit_name)
            self._restore_active_state(active)

        self.journal.add(restore)

    def _systemctl_checked(self, *args: str) -> None:
        result = self.host.systemctl(*args)
        if not result.ok:
            raise InstallError(f"systemctl {' '.join(args)} 失败：{result.describe()}")

    def _reset_failed_state(self) -> None:
        """清掉本实例单元的 failed 状态。

        单元文件已经移除并 daemon-reload，systemd 里不再有这一项，
        ``reset-failed`` 会以「Unit ... not loaded」失败：这是预期结果，
        不当作错误；其余失败仍要报出来。
        """
        result = self.host.systemctl("reset-failed", self.unit_name)
        if result.ok:
            return
        detail = f"{result.stdout}{result.stderr}"
        if "not loaded" in detail:
            return
        raise InstallError(f"systemctl reset-failed {self.unit_name} 失败：{result.describe()}")

    def _start_service(self, *, restart: bool = False) -> None:
        """启动本实例服务。

        监听地址 / 端口变更后必须**实际重启**：``systemctl enable --now`` 对
        已在运行的单元不会重启，运行中的进程会继续用旧地址对外服务，变更
        就成了静默的假象。
        """
        self._systemctl_checked("daemon-reload")
        if restart:
            enabled = self.host.systemctl("enable", self.unit_name)
            if not enabled.ok:
                raise InstallError(f"服务启用失败：{enabled.describe()}")
            result = self.host.systemctl("restart", self.unit_name)
            if not result.ok:
                raise InstallError(f"服务重启失败：{result.describe()}")
        else:
            result = self.host.systemctl("enable", "--now", self.unit_name)
            if not result.ok:
                raise InstallError(f"服务启动失败：{result.describe()}")
        # 回滚时先停用本实例单元：失败安装不该留下持续重启的单元与启用链接。
        self.journal.add(lambda: self._disable_service())

    def _disable_service(self) -> None:
        """停用本实例单元（回滚用）：停止服务并撤掉启用链接。"""
        self._systemctl_checked("stop", self.unit_name)
        self._systemctl_checked("disable", self.unit_name)

    def _restart_service(self) -> None:
        self._systemctl_checked("daemon-reload")
        result = self.host.systemctl("restart", self.unit_name)
        if not result.ok:
            raise InstallError(f"服务重启失败：{result.describe()}")

    def _health_check(
        self,
        config: InstanceConfig,
        *,
        version: str,
        build: str,
        timeout: float | None = None,
    ) -> HealthResult:
        if self.options.skip_health:
            return HealthResult(ok=True, status=200, payload={"version": version, "build": build})
        token = self._read_token(config)
        budget = self.options.health_timeout if timeout is None else timeout
        deadline = time.monotonic() + max(budget, 1.0)
        last: HealthResult | None = None
        while True:
            active = self.host.systemctl("is-active", self.unit_name)
            state_text = f"{active.stdout}{active.stderr}".strip()
            if not active.ok and "failed" in state_text:
                raise InstallError("服务单元进入 failed 状态")
            result = probe(
                config.host,
                config.port,
                token,
                timeout=5.0,
                opener=self.health_opener,
            )
            if result.ok:
                self._verify_health(result, version=version, build=build)
                return result
            last = result
            if time.monotonic() >= deadline:
                break
            time.sleep(1.0)
        detail = last.error if last and last.error else "无响应"
        raise InstallError(f"健康检查未通过：{detail}")

    def _verify_health(self, result: HealthResult, *, version: str, build: str) -> None:
        actual = result.version
        if actual != version:
            raise InstallError(
                f"健康检查版本不符：安装版本 {version}，服务回报 {actual!r}"
                "（/api/health 必须回报安装版本，否则无法确认跑的是本次安装的程序）"
            )
        actual_build = result.build
        if actual_build != build:
            raise InstallError(f"健康检查构建标识不符：期望 {build}，实际 {actual_build!r}")

    # ------------------------------------------------------- 同版本修复与回退核对
    def _repair_same_version(
        self,
        config: InstanceConfig,
        state: InstanceState,
        *,
        version: str,
        build: str,
    ) -> dict[str, object]:
        """同版本升级：补执行权限、确保服务在跑、过健康检查。

        同版本升级不是「没事可做」：历史安装留下的 ``0744`` 解释器让服务
        账号 exec 失败（EACCES），此时直接返回成功就是**假成功**。

        口径：

        - 复用已装载荷：**不重跑 uv sync**，只补执行权限；
        - 服务不在跑才启动；已经在跑的**不重启**（不打断正在跑的会话）；
        - 健康检查失败就是失败：报出可定位结论，不报成功。
        """
        target = self.versions_dir / version
        if not self.host.is_dir(target):
            raise InstallError(
                f"版本目录缺失：{target}（同版本升级无法补权限，请重新执行 install）"
            )
        # 1) 补执行权限：共享运行时（uv 托管的解释器）与本版本虚拟环境。
        self._relax_runtime_permissions(target)
        # 2) 服务必须在跑：停了才启动，已经在跑的不动它。
        active = self.host.systemctl("is-active", self.unit_name).stdout.strip() == "active"
        if not active:
            self._systemctl_checked("daemon-reload")
            self._systemctl_checked("enable", "--now", self.unit_name)
        # 3) 健康检查：失败不许假成功。
        self._health_check(config, version=version, build=build)
        return self._summary(config, state)

    def _restore_previous_service(self, active: bool) -> None:
        """回退后把服务拉回旧版本。

        升级失败时状态文件已回滚到旧版本，但**运行中的进程还是刚失败的新
        版本**（它的版本目录已被回滚删除）：只 ``start`` 不会换版本，必须
        重启，否则「自动回退」只是改了状态文件，服务照旧跑着坏掉的新版本。
        """
        if not self.host.exists(self.unit_path):
            return
        self._systemctl_checked("daemon-reload")
        if active:
            self._systemctl_checked("restart", self.unit_name)
        else:
            self._systemctl_checked("stop", self.unit_name)

    def _verify_previous_service_health(
        self,
        version: str,
        build: str,
        *,
        active: bool,
    ) -> list[str]:
        """核对回退后旧服务的健康状态。

        「已自动回退」是有条件的：旧服务必须真的回到旧版本并通过健康检查。
        核对不通过就如实报出来，不让回退失败被回退结论掩盖。

        本方法**只收集结论**：任何异常都转成一条可定位的说明，不上抛——
        它跑在失败处理路径上，抛异常会把真正的失败原因顶掉。
        """
        if not active or not version:
            return []
        try:
            restored = self._load_config()
            if restored is None:
                return ["回退后读不到实例配置，无法确认旧服务健康状态"]
            # 失败路径上的核对用较短预算：不让一次失败的升级再拖一分钟。
            budget = min(float(self.options.health_timeout), 30.0)
            self._health_check(restored, version=version, build=build, timeout=budget)
        except Exception as exc:
            return [f"回退后旧服务健康检查未通过：{exc}"]
        return []

    # ------------------------------------------------------------------ 升级
    def upgrade(self) -> dict[str, object]:
        self._require_root()
        stream = self._instance_lock()
        self.journal = Journal()
        self._backups = []
        self._web_ui_changed = False
        try:
            return self._upgrade_locked()
        finally:
            self._cleanup_backups()
            self._unlock(stream)

    def _upgrade_locked(self) -> dict[str, object]:
        self._require_root()
        print("升级会中断终端会话和端口转发，终端内运行的任务可能中断。", file=sys.stderr)
        config = self._require_existing_config()
        package_root = self._resolve_package_root()
        version, build = self._package_meta(package_root)
        self._check_requested_version(version)
        state = self._load_state_or_none() or InstanceState()
        previous = state.current_version
        if state.status == "failed":
            raise InstallError("上次安装未完成，请先重新执行 install 续装，再执行升级")
        if version == previous:
            if build != state.build or build != config.build:
                raise InstallError(f"版本 {version} 已安装但 BUILD 不同，拒绝同版本身份漂移")
            return self._repair_same_version(config, state, version=version, build=build)
        old_active = self.host.systemctl("is-active", self.unit_name)
        new_state = replace(
            state,
            current_version=version,
            previous_version=previous,
            build=build,
            status="upgrading",
            installed_versions=list(state.installed_versions),
        )
        if version not in new_state.installed_versions:
            new_state.installed_versions.append(version)
        self._snapshot_file(self.state_path)
        try:
            if previous:
                # 升级前先把**当前在用版本**的运行时补齐执行权限：历史安装
                # 留下的 0744 解释器让服务账号 exec 失败（EACCES）。升级
                # 失败回退用的还是这一份运行时，不先修好，回退后旧服务
                # 同样起不来。
                self._relax_runtime_permissions(self.versions_dir / previous)
            config = self._adopt(config, version, build)
            self._install_payload(package_root, version)
            self._install_frontend_dist(package_root, version)
            self._check_frontend_dist(config, version)
            self._install_helper(package_root)
            self._install_management_scripts(package_root)
            self._install_launcher()
            self._write_unit(config)
            self._write_sudoers(config)
            self._save_state(new_state)
            self._restart_service()
            self._health_check(config, version=version, build=build)
            self._verify_web_ui(config, version=version)
            new_state.status = "installed"
            self._save_state(new_state)
        except Exception as exc:
            errors = self.journal.rollback()
            was_active = old_active.stdout.strip() == "active"
            try:
                self._restore_previous_service(was_active)
            except Exception as restore_exc:
                errors.append(f"恢复旧服务失败：{restore_exc}")
            else:
                # 回退后必须核对旧服务健康：旧服务没回到旧版本或起不来时，
                # 不许用「已自动回退」盖过去。
                errors.extend(
                    self._verify_previous_service_health(previous, state.build, active=was_active)
                )
            detail = f"升级到 {version} 失败：{exc}"
            suffix = f"；已自动回退到 {previous or '未安装状态'}" if not errors else ""
            raise self._failure("升级", InstallError(detail), errors, suffix) from exc
        self.journal.commit()
        return self._summary(config, new_state)

    # ------------------------------------------------------------------ 回退
    def rollback(self) -> dict[str, object]:
        self._require_root()
        stream = self._instance_lock()
        self.journal = Journal()
        self._backups = []
        self._web_ui_changed = False
        try:
            return self._rollback_locked()
        finally:
            self._cleanup_backups()
            self._unlock(stream)

    def _rollback_locked(self) -> dict[str, object]:
        self._require_root()
        config = self._require_existing_config()
        state = self._load_state_or_none() or InstanceState()
        target = normalize_version(self.options.version or state.previous_version)
        if target not in state.installed_versions:
            raise InstallError(f"版本 {target} 未安装过，不能回退")
        target_dir = self.versions_dir / target
        if not self.host.is_dir(target_dir):
            raise InstallError(f"版本目录缺失：{target}")
        build = self._version_build(target)
        if not build:
            raise InstallError(f"版本 {target} 缺少 BUILD，拒绝切换身份不完整的版本")
        previous = state.current_version
        if target == previous:
            if build != state.build or build != config.build:
                raise InstallError(f"版本 {target} 的 BUILD 与当前身份不符")
            return self._summary(config, state)
        old_active = self.host.systemctl("is-active", self.unit_name)
        new_state = replace(state, current_version=target, previous_version=previous, build=build, status="rolling_back")
        new_state.installed_versions = list(state.installed_versions)
        self._snapshot_file(self.state_path)
        self._snapshot_file(self.config_path)
        try:
            self._install_helper(target_dir)
            # 回退复用旧版本的虚拟环境：那棵目录可能还停在旧安装器留下的
            # 0744（服务账号执行不了解释器），回退前先补齐执行位。
            self._relax_runtime_permissions(target_dir)
            self._install_rollback_frontend_dist(target)
            if self.options.web_ui is not None and bool(self.options.web_ui) != bool(config.web_ui):
                # 开关变了：启动器按配置注入环境变量，必须在重启前落盘。
                config.web_ui = bool(self.options.web_ui)
                self._web_ui_changed = True
            self._check_frontend_dist(config, target)
            self._save_state(new_state)
            if self._web_ui_changed:
                self._save_config(config)
            self._restart_service()
            self._health_check(config, version=target, build=build)
            self._verify_web_ui(config, version=target)
            config.version = target
            config.build = build
            self._save_config(config)
            new_state.status = "installed"
            self._save_state(new_state)
        except Exception as exc:
            errors = self.journal.rollback()
            try:
                self._restore_active_state(old_active.stdout.strip() == "active")
            except Exception as restore_exc:
                errors.append(f"恢复旧服务失败：{restore_exc}")
            detail = f"回退到 {target} 失败：{exc}"
            suffix = f"；已恢复到 {previous}" if not errors else ""
            raise self._failure("回退", InstallError(detail), errors, suffix) from exc
        self.journal.commit()
        return self._summary(config, new_state)

    def _version_build(self, version: str) -> str:
        marker = self.versions_dir / version / "BUILD"
        if self.host.is_file(marker):
            return self.host.read_text(marker).strip()
        return ""

    def _package_version_or_none(self, package_root: Path) -> str | None:
        """取包内版本号；读不到或格式非法时返回 ``None``。"""
        marker = package_root / "VERSION"
        if not self.host.is_file(marker):
            return None
        try:
            return normalize_version(self.host.read_text(marker).strip())
        except InstallError:
            return None

    def _install_rollback_frontend_dist(self, target: str) -> None:
        """回退目标版本的网页控制台产物。

        回退命令下载的就是目标版本的发布包，包里带该版本的静态产物：能对上
        版本就补进目标版本目录；对不上就不乱拷贝，保留目标版本目录里已有的
        产物（没有就是没有，由产物核对给出结论）。
        """
        try:
            package_root = self._resolve_package_root()
        except InstallError:
            return
        if self._package_version_or_none(package_root) != target:
            return
        self._install_frontend_dist(package_root, target)

    # ------------------------------------------------------------------ 卸载
    def uninstall(self) -> dict[str, object]:
        self._require_root()
        stream = self._instance_lock()
        self.journal = Journal()
        self._backups = []
        try:
            return self._uninstall()
        except Exception as exc:
            errors = self.journal.rollback()
            raise self._failure("卸载", exc, errors) from exc
        finally:
            self._cleanup_backups()
            self._unlock(stream)

    def _uninstall(self) -> dict[str, object]:
        self._require_root()
        config = self._require_existing_config()
        state = self._load_state_or_none() or InstanceState()
        if self.host.exists(self.unit_path):
            unit = self.host.read_text(self.unit_path) if self.host.is_file(self.unit_path) else ""
            if f"# sandbox-platform-managed uid={self.deployer_uid}" not in unit:
                raise InstallError(f"拒绝卸载不属于本安装器的 systemd 单元：{self.unit_path}")
        if self.host.exists(self.sudoers_path):
            sudoers = self.host.read_text(self.sudoers_path) if self.host.is_file(self.sudoers_path) else ""
            if f"# sandbox-platform-managed uid={self.deployer_uid}" not in sudoers:
                raise InstallError(f"拒绝卸载不属于本安装器的 sudoers 片段：{self.sudoers_path}")
        warnings: list[str] = []
        self._journal_service_state()
        warnings.extend(self._stop_sandboxes(config))
        warnings.extend(self._stop_proxy(config))
        active = self.host.systemctl("stop", self.unit_name)
        if not active.ok:
            raise InstallError(f"服务停止失败：{active.describe()}")
        disabled = self.host.systemctl("disable", self.unit_name)
        if not disabled.ok:
            raise InstallError(f"服务禁用失败：{disabled.describe()}")
        self._snapshot_file(self.unit_path)
        self.host.remove(self.unit_path)
        self._systemctl_checked("daemon-reload")
        self._reset_failed_state()
        self._snapshot_file(self.sudoers_path)
        self.host.remove(self.sudoers_path)
        self._snapshot_file(self.state_path)
        state.status = "uninstalled"
        self._save_state(state)
        self.journal.commit()
        summary = self._summary(config, state)
        summary["warnings"] = warnings + list(self._warnings)
        summary["status"] = "uninstalled"
        summary["preserved"] = [
            config.data_root,
            str(self.install_root),
        ]
        return summary

    def _stop_sandboxes(self, config: InstanceConfig) -> list[str]:
        """停止本实例的沙箱（通过受限 helper，不直接拼宿主命令）。"""
        if not self.host.is_file(self.helper_path):
            return ["受限 helper 未安装，跳过沙箱停止"]
        try:
            listing = self.host.helper_call(self.helper_path, config.service_uid, "list", {})
        except HostError as exc:
            return [f"停止沙箱失败（数据已保留，可稍后重试）：{exc}"]
        data = listing.get("data")
        names: list[str] = []
        if isinstance(data, list):
            for item in data:
                if isinstance(item, dict) and isinstance(item.get("name"), str):
                    names.append(str(item["name"]))
        warnings: list[str] = []
        for name in names:
            try:
                self.host.helper_call(self.helper_path, config.service_uid, "stop", {"name": name})
            except HostError as exc:
                warnings.append(f"沙箱 {name} 停止失败：{exc}")
        return warnings

    def _proxy_ownership_labels(self, registered: Any) -> dict[str, str]:
        """代理归属标签：优先取核心包 ProxyManager 的口径，避免与核心漂移。"""
        try:
            proxy = importlib.import_module("sandbox_platform.proxy")
            labels = dict(proxy.RegistryProxyManager(config=registered).ownership_labels)
            if labels:
                return {str(key): str(value) for key, value in labels.items()}
        except Exception:
            pass
        return {
            "sandbox.platform/instance-id": str(getattr(registered, "instance_id", "")),
            "sandbox.platform/deployer-uid": str(self.deployer_uid),
        }

    def _stop_proxy(self, config: InstanceConfig) -> list[str]:
        """只停止标签确认归属本实例的代理容器。"""
        try:
            core = self._core_instance()
            registered = core.instance_for_deployer(self.deployer_uid)
            name = str(getattr(registered, "proxy_container_name", "") or "")
            instance_id = str(getattr(registered, "instance_id", "") or "")
            if (
                int(getattr(registered, "deployer_uid", -1)) != self.deployer_uid
                or int(getattr(registered, "service_uid", -1)) != config.service_uid
                or not re.fullmatch(r"[0-9a-f]{30}", instance_id)
                or not re.fullmatch(r"[A-Za-z0-9._-]{1,80}", name)
            ):
                return ["镜像代理归属校验失败，未停止任何容器"]
            inspected = self.host.run([
                "docker", "inspect", "--format", "{{json .Config.Labels}}", name
            ])
            if not inspected.ok:
                # docker 的报错文案大小写各版本不一（No such object / no such
                # object）：按大小写不敏感判定「容器本来就不存在」。
                detail = f"{inspected.stderr}{inspected.stdout}".lower()
                if "no such object" in detail or "no such container" in detail:
                    return []
                return [f"镜像代理归属读取失败，未停止容器：{inspected.describe()}"]
            try:
                labels = json.loads(inspected.stdout)
            except (TypeError, ValueError):
                return ["镜像代理标签无效，未停止任何容器"]
            expected = self._proxy_ownership_labels(registered)
            if not isinstance(labels, dict) or any(labels.get(key) != value for key, value in expected.items()):
                return ["镜像代理属于其他实例或归属不明，未停止任何容器"]
            result = self.host.stop_container(name)
            if not result.ok and "No such" not in result.stderr:
                return [f"镜像代理容器 {name} 停止失败（数据已保留）：{result.describe()}"]
            return []
        except Exception as exc:
            return [f"镜像代理归属校验或停止失败，未保证停止：{exc}"]

    # ------------------------------------------------------------------ 输出
    def _require_existing_config(self) -> InstanceConfig:
        config = self._load_config()
        if config is None:
            raise InstallError("本部署者没有已安装的实例，请先执行 install")
        return config

    def _summary(self, config: InstanceConfig, state: InstanceState) -> dict[str, object]:
        url, access_notes = access_entry(config.host, int(config.port))
        return {
            "status": state.status,
            "version": state.current_version,
            "previous_version": state.previous_version,
            "build": config.build,
            "host": config.host,
            "port": config.port,
            "url": url,
            "bind": format_host_for_url(config.host) + f":{config.port}",
            "web_ui": bool(config.web_ui),
            "web_ui_url": url if config.web_ui else "",
            "access_notes": access_notes,
            "data_root": config.data_root,
            "install_root": str(self.install_root),
            "service_account": config.service_name,
            "unit": self.unit_name,
            "token_command": f"sudo cat {self._token_path(config)}",
            "installed_versions": list(state.installed_versions),
            "warnings": list(self._warnings),
        }
