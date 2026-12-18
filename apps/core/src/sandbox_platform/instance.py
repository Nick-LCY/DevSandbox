"""宿主级实例身份注册与公开运行配置。

注册表与身份锚点由 root 管理；控制台只读取按自身 UID 发布的公开描述。
"""

from __future__ import annotations

import fcntl
import grp
import ipaddress
import json
import os
import pwd
import secrets
import socket
import stat
import subprocess
from contextlib import contextmanager
from dataclasses import asdict
from pathlib import Path
from typing import Iterator

from .config import DEFAULT_PROXY_ADDRESS, MAX_PORT, MIN_PORT, PlatformConfig
from .errors import ConfigError, PortUnavailableError

DEFAULT_HOST_STATE = Path("/var/lib/sandbox-platform-host")
REGISTRY_DIRNAME = "registry"
PUBLIC_DIRNAME = "public"
ANCHOR_NAME = ".sandbox-platform-instance.json"
HIGH_PRIVILEGE_GROUPS = frozenset({"docker", "sudo", "wheel", "adm", "lxd", "libvirt"})
SYSTEM_SOCKET_PATHS = (Path("/var/run/docker.sock"), Path("/run/docker.sock"))

#: 控制台的默认监听地址：端口可用性探测按这个地址绑定。
DEFAULT_CONSOLE_HOST = "0.0.0.0"


def _require_root() -> None:
    if os.geteuid() != 0:
        raise PermissionError("实例注册和私有实例读取仅允许 root 执行")


def _account(uid: int, role: str) -> pwd.struct_passwd:
    try:
        account = pwd.getpwuid(uid)
    except KeyError:
        raise ConfigError(f"{role} UID 不存在：{uid}") from None
    if account.pw_uid != uid or not account.pw_dir.startswith("/"):
        raise ConfigError(f"{role} 账户信息无效：UID={uid}")
    return account


def _check_service_privileges(service_uid: int, account: pwd.struct_passwd) -> None:
    groups: set[int] = {account.pw_gid}
    try:
        groups.update(os.getgrouplist(account.pw_name, account.pw_gid))
    except (AttributeError, OSError):
        groups.update(entry.gr_gid for entry in grp.getgrall() if account.pw_name in entry.gr_mem)
    for gid in groups:
        try:
            group_name = grp.getgrgid(gid).gr_name.lower()
        except KeyError:
            continue
        if group_name in HIGH_PRIVILEGE_GROUPS:
            raise ConfigError(f"服务账号属于高权限组 {group_name!r}，拒绝注册")
    for path in SYSTEM_SOCKET_PATHS:
        try:
            info = path.stat()
        except FileNotFoundError:
            continue
        if not stat.S_ISSOCK(info.st_mode):
            continue
        group_access = bool(info.st_mode & stat.S_IWGRP) and info.st_gid in groups
        other_access = bool(info.st_mode & stat.S_IWOTH)
        owner_access = info.st_uid == service_uid and bool(info.st_mode & stat.S_IWUSR)
        if group_access or other_access or owner_access:
            raise ConfigError(f"服务账号可以写入宿主 Docker 套接字：{path}")


def _ensure_root_parent_chain(path: Path) -> None:
    """Create parent directories as root and reject writable or symlink ancestors."""
    missing: list[Path] = []
    cursor = path
    while not cursor.exists():
        missing.append(cursor)
        cursor = cursor.parent
    for item in reversed(missing):
        item.mkdir(mode=0o755)
        os.chown(item, 0, 0)
        os.chmod(item, 0o755)
    cursor = path
    while True:
        info = cursor.lstat()
        if not stat.S_ISDIR(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o022:
            raise ConfigError(f"实例目录父级必须是 root 管理且不可被组/其他用户写入：{cursor}")
        if cursor == cursor.parent:
            break
        cursor = cursor.parent


def _secure_directory(path: Path, mode: int) -> None:
    path.mkdir(parents=True, exist_ok=True, mode=mode)
    info = path.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != 0:
        raise ConfigError(f"宿主实例目录必须是 root 所有的真实目录：{path}")
    os.chmod(path, mode)


@contextmanager
def _host_lock(host_state: Path) -> Iterator[None]:
    _secure_directory(host_state, 0o755)
    lock_path = host_state / "coordination.lock"
    fd = os.open(lock_path, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o644)
    try:
        info = os.fstat(fd)
        if info.st_uid != 0 or not stat.S_ISREG(info.st_mode) or info.st_mode & 0o022:
            raise ConfigError(f"宿主协调锁必须是 root 管理且可由服务读取的普通文件：{lock_path}")
        os.fchmod(fd, 0o644)
        fcntl.flock(fd, fcntl.LOCK_EX)
        yield
    finally:
        os.close(fd)


def _json_file(path: Path, *, private: bool) -> dict[str, object]:
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_uid != 0:
        raise ConfigError(f"实例描述必须是 root 所有的普通文件：{path}")
    if private and info.st_mode & 0o077:
        raise ConfigError(f"实例私有描述权限过宽：{path}")
    if not private and info.st_mode & 0o022:
        raise ConfigError(f"实例公开描述不可由组或其他用户写入：{path}")
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise ConfigError(f"实例描述不可读取：{path}: {exc}") from exc
    if not isinstance(value, dict):
        raise ConfigError(f"实例描述格式无效：{path}")
    return value


def _write_json(path: Path, value: dict[str, object], mode: int) -> None:
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700 if mode == 0o600 else 0o755)
    if path.parent.stat().st_uid != 0:
        raise ConfigError(f"实例描述父目录必须由 root 所有：{path.parent}")
    temporary = path.with_name(f".{path.name}.{secrets.token_hex(8)}.tmp")
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, mode)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as stream:
            json.dump(value, stream, sort_keys=True, separators=(",", ":"))
            stream.write("\n")
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
        os.chmod(path, mode)
    finally:
        try:
            temporary.unlink()
        except FileNotFoundError:
            pass


def _identity_anchor(config: PlatformConfig, binding_group: str) -> dict[str, object]:
    return {
        "format": 1,
        "instance_id": config.instance_id,
        "deployer_uid": config.deployer_uid,
        "service_uid": config.service_uid,
        "home": str(config.home),
        "service_home": str(config.service_home),
        "account_binding_group": binding_group,
    }


def _create_account_binding_group(name: str, deployer: pwd.struct_passwd, service: pwd.struct_passwd) -> None:
    """Create a no-privilege group with explicit, removable account memberships."""
    created = False
    try:
        subprocess.run(["groupadd", "--system", name], check=True, capture_output=True, text=True)
        created = True
        subprocess.run(["usermod", "--append", "--groups", name, deployer.pw_name], check=True, capture_output=True, text=True)
        subprocess.run(["usermod", "--append", "--groups", name, service.pw_name], check=True, capture_output=True, text=True)
        _verify_account_binding_group(name, deployer, service)
    except (OSError, subprocess.CalledProcessError, ConfigError) as exc:
        if created:
            _remove_account_binding_group(name, deployer, service)
        raise ConfigError(f"无法创建实例账号世代绑定组 {name!r}: {exc}") from exc


def _remove_account_binding_group(name: str, deployer: pwd.struct_passwd, service: pwd.struct_passwd) -> None:
    """Best-effort rollback of explicit memberships and the private marker group."""
    for account in (deployer, service):
        try:
            subprocess.run(["gpasswd", "--delete", account.pw_name, name], check=False, capture_output=True, text=True)
        except OSError:
            pass
    try:
        subprocess.run(["groupdel", name], check=False, capture_output=True, text=True)
    except OSError:
        pass


def _verify_account_binding_group(name: str, deployer: pwd.struct_passwd, service: pwd.struct_passwd) -> None:
    try:
        marker = grp.getgrnam(name)
    except KeyError:
        raise ConfigError(f"实例账号世代绑定组不存在：{name}") from None
    members = set(marker.gr_mem)
    expected = {deployer.pw_name, service.pw_name}
    if members != expected or marker.gr_gid in {deployer.pw_gid, service.pw_gid}:
        raise ConfigError("部署者与服务账号没有唯一、显式的实例世代组成员关系")


def _resolve_bind_address(host: str) -> tuple[int, str]:
    """把监听地址解析成 (地址族, 绑定地址)。

    IPv6 地址用 ``AF_INET6`` 绑定；非法地址退回回环 IPv4：探测必须落到
    具体地址上，不能给用户「端口可用」的虚假承诺。
    """
    text = str(host or "").strip()
    if text.startswith("[") and text.endswith("]"):
        text = text[1:-1]
    try:
        address = ipaddress.ip_address(text)
    except ValueError:
        return socket.AF_INET, "127.0.0.1"
    if address.version == 6:
        return socket.AF_INET6, address.compressed
    return socket.AF_INET, address.compressed


def _port_available(port: int, host: str = DEFAULT_CONSOLE_HOST) -> bool:
    """端口可用性探测：按实际监听地址绑定，IPv4 / IPv6 都支持。

    端口上下限与 :meth:`PlatformConfig.validate` 一致（1~65535）。

    探测必须按控制台**实际**绑定的地址来：绑 ``0.0.0.0`` 与绑 ``127.0.0.1``
    的可用性并不等价，只探测回环会把「端口可用」的结论变成虚假承诺 ——
    控制台随后绑定失败，安装的健康检查会一直超时。
    """
    if isinstance(port, bool) or not isinstance(port, int):
        return False
    if not MIN_PORT <= port <= MAX_PORT:
        return False
    family, address = _resolve_bind_address(host)
    sock = socket.socket(family, socket.SOCK_STREAM)
    try:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        sock.bind((address, port))
        return True
    except OSError:
        return False
    finally:
        sock.close()


def _reserve_port(preferred: int, occupied: set[int], host: str = DEFAULT_CONSOLE_HOST) -> int:
    candidates = [preferred, *range(1024, 65536)]
    seen: set[int] = set()
    for port in candidates:
        if port in seen or port in occupied:
            continue
        seen.add(port)
        if _port_available(port, host):
            return port
    raise ConfigError("宿主没有可用的控制台/代理端口")


def _records(host_state: Path) -> list[dict[str, object]]:
    registry = host_state / REGISTRY_DIRNAME
    _secure_directory(registry, 0o700)
    records: list[dict[str, object]] = []
    for path in registry.glob("*.json"):
        records.append(_json_file(path, private=True))
    return records


def _public_config(config: PlatformConfig) -> dict[str, object]:
    data = asdict(config)
    for key, value in tuple(data.items()):
        if isinstance(value, Path):
            data[key] = str(value)
    data["proxy_registries"] = list(config.proxy_registries)
    return {"format": 1, "config": data}


def _binding_group_from_public(value: dict[str, object]) -> str:
    name = value.get("account_binding_group")
    if not isinstance(name, str) or not name.startswith("spb") or len(name) != 32:
        raise ConfigError("公开实例描述缺少有效账号世代绑定组")
    return name


def _config_from_public(value: dict[str, object]) -> PlatformConfig:
    data = value.get("config")
    if not isinstance(data, dict):
        raise ConfigError("公开实例配置缺少 config 对象")
    missing = set(PlatformConfig.__dataclass_fields__) - data.keys()
    if missing:
        raise ConfigError(f"公开实例配置缺少字段：{', '.join(sorted(missing))}")
    try:
        return PlatformConfig(
            **{
                **data,
                "home": Path(str(data["home"])),
                "system_ca_bundle": Path(str(data["system_ca_bundle"])),
                "host_state": Path(str(data["host_state"])),
                "proxy_registries": tuple(data["proxy_registries"]),
            }
        )
    except (KeyError, TypeError, ValueError) as exc:
        raise ConfigError(f"公开实例配置字段无效：{exc}") from exc


def register_instance(
    *,
    deployer_uid: int,
    service_uid: int,
    home: Path | str | None = None,
    host_state: Path | str | None = None,
    console_port: int = 28642,
    proxy_port: int = 3128,
    console_host: str = DEFAULT_CONSOLE_HOST,
    **config_overrides: object,
) -> PlatformConfig:
    """root 显式注册一个新实例；目录或 UID 已存在时拒绝接管。

    ``console_host`` 是控制台实际绑定的监听地址：端口可用性按它判定，
    避免把「回环上可用」的端口当成可用端口发给使用者。
    """
    _require_root()
    if deployer_uid == 0 or service_uid == 0:
        raise ConfigError("部署者与控制台服务都必须使用非 root UID")
    _account(deployer_uid, "部署者")
    service = _account(service_uid, "服务")
    _check_service_privileges(service_uid, service)
    state = Path(host_state) if host_state is not None else DEFAULT_HOST_STATE
    if state != DEFAULT_HOST_STATE:
        raise ConfigError(f"宿主实例注册必须使用全局协调目录：{DEFAULT_HOST_STATE}")
    instance_home = Path(home) if home is not None else Path("/var/lib/sandbox-platform") / str(deployer_uid)
    if not instance_home.is_absolute() or not state.is_absolute():
        raise ConfigError("实例数据目录与宿主状态目录必须是绝对路径")
    if service.pw_dir != str(instance_home / "console"):
        raise ConfigError("服务账号家目录必须绑定到实例 console 目录")
    _ensure_root_parent_chain(instance_home.parent)
    _ensure_root_parent_chain(state)
    _secure_directory(state, 0o755)
    with _host_lock(state):
        records = _records(state)
        if any(int(record.get("deployer_uid", -1)) == deployer_uid for record in records):
            raise ConfigError(f"部署者 UID 已绑定实例，拒绝重复注册：{deployer_uid}")
        if any(int(record.get("service_uid", -1)) == service_uid for record in records):
            raise ConfigError(f"服务 UID 已绑定实例，拒绝重复注册：{service_uid}")
        occupied: set[int] = set()
        for record in records:
            for key in ("console_port", "proxy_port"):
                try:
                    occupied.add(int(record[key]))
                except (KeyError, TypeError, ValueError):
                    raise ConfigError("宿主私有实例注册表含无效端口") from None
        selected_console = _reserve_port(console_port, occupied, console_host)
        occupied.add(selected_console)
        selected_proxy = _reserve_port(
            proxy_port, occupied, str(config_overrides.get("proxy_address") or DEFAULT_PROXY_ADDRESS)
        )
        instance_id = secrets.token_hex(15)
        account_prefix = instance_id[:20]
        if any(
            str(record.get("instance_id", ""))[:20] == account_prefix
            for record in records
        ):
            raise ConfigError("实例账号命名空间前缀重复，拒绝注册")
        config = PlatformConfig(
            home=instance_home,
            instance_id=instance_id,
            deployer_uid=deployer_uid,
            service_uid=service_uid,
            console_port=selected_console,
            proxy_port=selected_proxy,
            host_state=state,
            **config_overrides,
        )
        config.validate()
        if config.service_home != Path(service.pw_dir):
            raise ConfigError("实例服务目录与服务账号家目录不一致")
        if config.home.exists():
            raise ConfigError(f"实例数据目录已存在，拒绝接管：{config.home}")
        public_path = state / PUBLIC_DIRNAME / f"{service_uid}.json"
        if public_path.exists():
            raise ConfigError(f"服务 UID 已有公开实例描述，拒绝覆盖：{service_uid}")
        binding_group = f"spb{instance_id[:29]}"
        deployer = _account(deployer_uid, "部署者")
        _create_account_binding_group(binding_group, deployer, service)
        registry_path = state / REGISTRY_DIRNAME / f"{instance_id}.json"
        home_created = False
        try:
            config.home.mkdir(parents=True, mode=0o711)
            home_created = True
            os.chown(config.home, 0, 0)
            os.chmod(config.home, 0o711)
            config.service_home.mkdir(mode=0o700)
            os.chown(config.service_home, service_uid, service.pw_gid)
            os.chmod(config.service_home, 0o700)
            anchor = _identity_anchor(config, binding_group)
            _write_json(config.home / ANCHOR_NAME, anchor, 0o644)
            record = {**anchor, "console_port": selected_console, "proxy_port": selected_proxy}
            _write_json(registry_path, record, 0o600)
            _secure_directory(state / PUBLIC_DIRNAME, 0o755)
            _write_json(public_path, {**_public_config(config), "account_binding_group": binding_group}, 0o644)
            return config
        except BaseException:
            for path in (public_path, registry_path, config.home / ANCHOR_NAME):
                try:
                    path.unlink()
                except FileNotFoundError:
                    pass
            if home_created:
                import shutil
                shutil.rmtree(config.home, ignore_errors=True)
            _remove_account_binding_group(binding_group, deployer, service)
            raise


def _verify_binding(config: PlatformConfig, service_uid: int, binding_group: str) -> None:
    if service_uid == 0:
        raise ConfigError("控制台服务不能以 root 身份运行")
    if config.service_uid != service_uid or not config.instance_id:
        raise ConfigError("当前服务 UID 与实例绑定不一致")
    service = _account(service_uid, "服务")
    deployer = _account(int(config.deployer_uid), "部署者")
    if service.pw_dir != str(config.service_home):
        raise ConfigError("当前服务账号家目录与实例身份不一致")
    if not binding_group:
        raise ConfigError("实例注册缺少账号世代绑定组")
    _verify_account_binding_group(binding_group, deployer, service)
    anchor_path = config.home / ANCHOR_NAME
    cursor = config.home
    while True:
        info = cursor.lstat()
        if (
            not stat.S_ISDIR(info.st_mode)
            or info.st_uid != 0
            or info.st_mode & 0o022
        ):
            raise ConfigError(f"实例身份路径含非 root 管理目录：{cursor}")
        if cursor == cursor.parent:
            break
        cursor = cursor.parent
    anchor = _json_file(anchor_path, private=False)
    expected = _identity_anchor(config, binding_group)
    if anchor != expected:
        raise ConfigError("实例主目录身份锚点不匹配，拒绝认领")
    info = config.home.lstat()
    if info.st_uid != 0 or not stat.S_ISDIR(info.st_mode) or info.st_mode & 0o022:
        raise ConfigError("实例主目录不满足 root 管理权限")
    service_info = config.service_home.lstat()
    if (
        service_info.st_uid != service_uid
        or not stat.S_ISDIR(service_info.st_mode)
        or service_info.st_mode & 0o077
    ):
        raise ConfigError("实例 service_home 归属、权限或类型无效")


def _load_bound_instance(record: dict[str, object], state: Path) -> PlatformConfig:
    """按私有注册记录读取并校验实例绑定。"""
    service_uid = record.get("service_uid")
    if isinstance(service_uid, bool) or not isinstance(service_uid, int):
        raise ConfigError("实例私有注册缺少有效服务 UID")
    config_path = state / PUBLIC_DIRNAME / f"{service_uid}.json"
    config = _config_from_public(_json_file(config_path, private=False))
    config.validate()
    if config.host_state != state:
        raise ConfigError("公开实例描述的宿主状态路径与 root 注册不一致")
    if record.get("instance_id") != config.instance_id:
        raise ConfigError("私有注册与公开实例描述不匹配")
    binding_group = _binding_group_from_public(_json_file(config_path, private=False))
    if record.get("account_binding_group") != binding_group:
        raise ConfigError("实例账号世代组与 root 私有注册不匹配")
    if record.get("console_port") != config.console_port or record.get("proxy_port") != config.proxy_port:
        raise ConfigError("实例端口与 root 私有注册不匹配")
    for key in ("deployer_uid", "service_uid", "home", "service_home"):
        expected = getattr(config, key)
        if key.endswith("_uid"):
            expected = int(expected)
        elif key.endswith("home"):
            expected = str(expected)
        if record.get(key) != expected:
            raise ConfigError(f"实例私有绑定字段不匹配：{key}")
    _verify_binding(config, service_uid, binding_group)
    _check_service_privileges(service_uid, _account(service_uid, "服务"))
    return config


def load_instance(service_uid: int) -> PlatformConfig:
    """root 读取私有注册，并核对服务账户、家目录与 root 身份锚点。"""
    _require_root()
    state = DEFAULT_HOST_STATE
    matches: list[dict[str, object]] = []
    for record in _records(state):
        if record.get("service_uid") == service_uid:
            matches.append(record)
    if len(matches) != 1:
        raise ConfigError(f"服务 UID 没有唯一实例绑定：{service_uid}")
    return _load_bound_instance(matches[0], state)


def instance_for_deployer(deployer_uid: int) -> PlatformConfig:
    """root 按部署者 UID 读取唯一实例绑定。

    安装器只知道自己属于哪个部署者，按部署者定位实例是生命周期管理的
    唯一入口；归属不明或存在多个绑定时一律拒绝。
    """
    _require_root()
    if isinstance(deployer_uid, bool) or not isinstance(deployer_uid, int) or deployer_uid <= 0:
        raise ConfigError(f"部署者 UID 非法：{deployer_uid}")
    state = DEFAULT_HOST_STATE
    matches: list[dict[str, object]] = []
    for record in _records(state):
        if record.get("deployer_uid") == deployer_uid:
            matches.append(record)
    if len(matches) != 1:
        raise ConfigError(f"部署者 UID 没有唯一实例绑定：{deployer_uid}")
    return _load_bound_instance(matches[0], state)


def update_console_port(deployer_uid: int, console_port: int, *, host: str = DEFAULT_CONSOLE_HOST) -> PlatformConfig:
    """root 更新已注册实例的控制台端口，并保持私有注册与公开描述一致。

    端口被其它实例占用或按实际监听地址不可绑定时拒绝；成功与否都以文件
    为准，重启后继续使用同一端口。两个文件（私有注册 + 公开描述）是一份
    注册：任一写入或写入后的校验失败，都把**已写入**的文件恢复原状，并
    如实报告回滚结果，不留下两份文件互相矛盾的状态。
    """
    _require_root()
    if isinstance(console_port, bool) or not isinstance(console_port, int):
        raise ConfigError(f"控制台端口非法：{console_port}")
    if not MIN_PORT <= console_port <= MAX_PORT:
        raise ConfigError(f"控制台端口非法：{console_port}（应为 {MIN_PORT}~{MAX_PORT}）")
    state = DEFAULT_HOST_STATE
    with _host_lock(state):
        records = _records(state)
        matches = [record for record in records if record.get("deployer_uid") == deployer_uid]
        if len(matches) != 1:
            raise ConfigError(f"部署者 UID 没有唯一实例绑定：{deployer_uid}")
        record = matches[0]
        if record.get("console_port") == console_port:
            return _load_bound_instance(record, state)
        occupied: set[int] = set()
        for other in records:
            if other is record:
                continue
            for key in ("console_port", "proxy_port"):
                try:
                    occupied.add(int(other[key]))
                except (KeyError, TypeError, ValueError):
                    raise ConfigError("宿主私有实例注册表含无效端口") from None
        if console_port in occupied:
            raise PortUnavailableError(f"控制台端口已被其它实例占用：{console_port}")
        if not _port_available(console_port, host):
            raise PortUnavailableError(f"控制台端口不可用：{console_port}（监听地址 {host}）")
        instance_id = record.get("instance_id")
        service_uid = record.get("service_uid")
        if not isinstance(instance_id, str) or not isinstance(service_uid, int):
            raise ConfigError("实例私有注册缺少有效标识")
        registry_path = state / REGISTRY_DIRNAME / f"{instance_id}.json"
        public_path = state / PUBLIC_DIRNAME / f"{service_uid}.json"
        public = _json_file(public_path, private=False)
        config = public.get("config")
        if not isinstance(config, dict):
            raise ConfigError("公开实例配置缺少 config 对象")
        old_record = dict(record)
        old_public = dict(public)
        new_record = {**record, "console_port": console_port}
        new_public = {**public, "config": {**config, "console_port": console_port}}
        # 只登记真正写入成功的文件：回滚时按相反顺序恢复这些文件，
        # 没写过的文件保持原样，不做无谓改写。
        written: list[tuple[Path, dict[str, object], int]] = []
        try:
            _write_json(registry_path, new_record, 0o600)
            written.append((registry_path, old_record, 0o600))
            _write_json(public_path, new_public, 0o644)
            written.append((public_path, old_public, 0o644))
            return _load_bound_instance(new_record, state)
        except BaseException as exc:
            restore_errors: list[str] = []
            for path, previous, mode in reversed(written):
                try:
                    _write_json(path, previous, mode)
                except Exception as restore_exc:
                    restore_errors.append(f"{path.name}：{restore_exc}")
            if restore_errors:
                raise ConfigError(
                    f"控制台端口切换失败且回滚不完整：{exc}；回滚失败：{'；'.join(restore_errors)}"
                ) from exc
            raise


def release_instance(deployer_uid: int, *, remove_home: bool = False) -> None:
    """root 撤销一次实例注册（安装失败回滚用）。

    默认保留数据目录：数据归使用者，回滚只撤销本次建立的注册与账号世代组。
    ``remove_home=True`` 用于「本次注册后立刻失败」的场景，此时数据目录是
    本次新建的空目录。
    """
    _require_root()
    if isinstance(deployer_uid, bool) or not isinstance(deployer_uid, int) or deployer_uid <= 0:
        raise ConfigError(f"部署者 UID 非法：{deployer_uid}")
    state = DEFAULT_HOST_STATE
    with _host_lock(state):
        records = _records(state)
        matches = [record for record in records if record.get("deployer_uid") == deployer_uid]
        if len(matches) != 1:
            raise ConfigError(f"部署者 UID 没有唯一实例绑定：{deployer_uid}")
        record = matches[0]
        instance_id = record.get("instance_id")
        service_uid = record.get("service_uid")
        if not isinstance(instance_id, str) or not isinstance(service_uid, int):
            raise ConfigError("实例私有注册缺少有效标识")
        registry_path = state / REGISTRY_DIRNAME / f"{instance_id}.json"
        public_path = state / PUBLIC_DIRNAME / f"{service_uid}.json"
        binding_group = record.get("account_binding_group")
        if not isinstance(binding_group, str) or not binding_group:
            raise ConfigError("实例私有注册缺少账号世代绑定组")
        if remove_home:
            # Resolve the home from the complete public binding and validate its
            # marker, service account home, and every trusted ancestor before any
            # destructive operation. This also supports explicitly configured roots.
            config = _load_bound_instance(record, state)
            home = config.home
            if not home.is_absolute() or home == Path("/") or home == Path(""):
                raise ConfigError("拒绝删除无效实例数据根")
            if home != Path(str(record.get("home", ""))):
                raise ConfigError("实例私有注册缺少有效数据根")
            expected_children = {home / ANCHOR_NAME, config.service_home}
            try:
                children = set(home.iterdir())
                service_children = tuple(config.service_home.iterdir())
            except OSError as exc:
                raise ConfigError(f"无法验证本次创建的空实例数据根：{exc}") from exc
            if children != expected_children or service_children:
                raise ConfigError("实例数据根含有非本次注册创建的数据，拒绝删除")
            import shutil

            shutil.rmtree(home)
        else:
            raw_home = record.get("home")
            if not isinstance(raw_home, str) or not raw_home:
                raise ConfigError("实例私有注册缺少有效数据根")
            home = Path(raw_home)
        for path in (public_path, registry_path, home / ANCHOR_NAME):
            try:
                path.unlink()
            except FileNotFoundError:
                pass
        deployer = _account(int(record["deployer_uid"]), "部署者")
        service = _account(service_uid, "服务")
        _remove_account_binding_group(binding_group, deployer, service)


def service_config() -> PlatformConfig:
    """服务账号按自身 UID 读取 root 发布的无敏感公开配置。"""
    service_uid = os.geteuid()
    config_path = DEFAULT_HOST_STATE / PUBLIC_DIRNAME / f"{service_uid}.json"
    public_value = _json_file(config_path, private=False)
    config = _config_from_public(public_value)
    config.validate()
    if config.service_uid != service_uid:
        raise ConfigError("公开实例配置与当前服务 UID 不匹配")
    _verify_binding(config, service_uid, _binding_group_from_public(public_value))
    _check_service_privileges(service_uid, _account(service_uid, "服务"))
    return config
