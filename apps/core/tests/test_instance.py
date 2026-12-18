"""实例配置与宿主端口分配的单元测试。"""

from __future__ import annotations

import json
import socket
from contextlib import nullcontext
from pathlib import Path
from types import SimpleNamespace
from concurrent.futures import ThreadPoolExecutor

import pytest

from sandbox_platform import ConfigError, PlatformConfig, PortUnavailableError
from sandbox_platform import instance


def test_bound_config_paths_and_proxy_name(tmp_path: Path) -> None:
    config = PlatformConfig(
        home=tmp_path / "instance",
        instance_id="a1b2c3d4" * 3 + "a1b2c3",
        deployer_uid=1200,
        service_uid=1300,
        host_state=tmp_path / "host",
    )
    assert config.service_home == config.home / "console"
    assert config.host_lock_path == config.host_state / "coordination.lock"
    assert config.proxy_container_name == "sandbox-platform-proxy-" + "a1b2c3d4" * 3 + "a1b2c3"
    assert config.system_user_name("demo").startswith(f"i{config.instance_id[:20]}-")
    assert len(config.system_user_name("demo")) == 31
    assert config.system_user_name("demo") != config.system_user_name("other")
    assert config.host_helper_path == Path("/opt/sandbox-platform/1200/bin/sandbox-helper")
    assert config.sandbox_root == config.home / "sandboxes"
    assert config.lock_root == config.home / "locks"
    assert config.temp_root == config.home / "tmp"
    assert config.proxy_root == config.home / "registry-proxy"
    assert config.proxy_ca_dir == config.home / "registry-proxy" / "ca"
    assert config.forward_root == config.home / "forwards"
    assert config.with_overrides(console_port=28643).console_port == 28643
    assert PlatformConfig(home=tmp_path).service_home == tmp_path


def test_reserve_port_skips_conflicts_and_persists_selection(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(instance, "_port_available", lambda port, host="0.0.0.0": port == 28644)
    assert instance._reserve_port(28642, {28642, 28643}) == 28644


def test_private_identity_anchor_rejects_different_instance(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    config = PlatformConfig(
        home=tmp_path / "instance",
        instance_id="1" * 30,
        deployer_uid=1200,
        service_uid=1300,
    )
    config.home.mkdir()
    (config.home / instance.ANCHOR_NAME).write_text("{}", encoding="utf-8")
    account = SimpleNamespace(pw_uid=1300, pw_name="svc", pw_gid=1300, pw_dir=str(config.service_home))
    config.service_home.mkdir()
    monkeypatch.setattr(instance, "_account", lambda uid, role: account)
    monkeypatch.setattr(instance, "_json_file", lambda path, private: {"instance_id": "2" * 30})
    monkeypatch.setattr(instance, "_verify_account_binding_group", lambda *args: None)
    monkeypatch.setattr(Path, "lstat", lambda self: SimpleNamespace(st_uid=0, st_mode=0o40711))
    with pytest.raises(ConfigError, match="身份锚点不匹配"):
        instance._verify_binding(config, 1300, "spb" + "a" * 30)


def test_concurrent_registration_keeps_distinct_persisted_ports(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """模拟 root 文件权限边界，实际并发走文件锁与注册表序列化。"""
    class RootOwnedStat:
        def __init__(self, result: object) -> None:
            self._result = result

        st_uid = 0

        def __getattr__(self, name: str):
            return getattr(self._result, name)

    def fake_fstat(fd: int):
        return RootOwnedStat(original_fstat(fd))

    def fake_account(uid: int, role: str):
        if role == "服务":
            home = service_homes[uid]
        else:
            home = str(tmp_path / f"deployer-{uid}")
        return SimpleNamespace(pw_uid=uid, pw_name=f"u{uid}", pw_gid=uid, pw_dir=home)

    service_homes = {1300: str(tmp_path / "i-1" / "console"), 1301: str(tmp_path / "i-2" / "console")}
    host_state = tmp_path / "host-state"
    monkeypatch.setattr(instance, "DEFAULT_HOST_STATE", host_state)
    monkeypatch.setattr(instance, "_require_root", lambda: None)
    monkeypatch.setattr(instance, "_account", fake_account)
    monkeypatch.setattr(instance.pwd, "getpwuid", lambda uid: fake_account(uid, "服务" if uid >= 1300 else "部署者"))
    monkeypatch.setattr(instance, "_check_service_privileges", lambda uid, account: None)
    monkeypatch.setattr(instance, "_create_account_binding_group", lambda name, deployer, service: None)
    monkeypatch.setattr(instance, "_secure_directory", lambda path, mode: Path(path).mkdir(parents=True, exist_ok=True))
    monkeypatch.setattr(instance, "_ensure_root_parent_chain", lambda path: Path(path).mkdir(parents=True, exist_ok=True))
    original_fstat = instance.os.fstat
    monkeypatch.setattr(instance.os, "fstat", fake_fstat)
    monkeypatch.setattr(instance.os, "chown", lambda *args: None)
    monkeypatch.setattr(instance, "_port_available", lambda port, host="0.0.0.0": port in {28642, 28643, 3128, 3129})

    def owner_checked_json(path: Path, value: dict[str, object], mode: int) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(value), encoding="utf-8")
        path.chmod(mode)

    monkeypatch.setattr(instance, "_write_json", owner_checked_json)
    monkeypatch.setattr(
        instance,
        "_json_file",
        lambda path, private: json.loads(Path(path).read_text(encoding="utf-8")),
    )

    def register(pair: tuple[int, int]) -> PlatformConfig:
        deployer_uid, service_uid = pair
        root = tmp_path / f"i-{service_uid - 1299}"
        return instance.register_instance(
            deployer_uid=deployer_uid,
            service_uid=service_uid,
            home=root,
            host_state=tmp_path / "host-state",
        )

    with ThreadPoolExecutor(max_workers=2) as executor:
        first, second = list(executor.map(register, [(1200, 1300), (1201, 1301)]))

    assert first.console_port != second.console_port
    assert first.proxy_port != second.proxy_port
    persisted = [
        json.loads(path.read_text(encoding="utf-8"))
        for path in (tmp_path / "host-state" / instance.REGISTRY_DIRNAME).glob("*.json")
    ]
    assert len(persisted) == 2
    assert {item["console_port"] for item in persisted} == {first.console_port, second.console_port}
    assert {item["proxy_port"] for item in persisted} == {first.proxy_port, second.proxy_port}


def test_binding_group_requires_explicit_membership(monkeypatch: pytest.MonkeyPatch) -> None:
    deployer = SimpleNamespace(pw_name="deploy", pw_gid=1200)
    service = SimpleNamespace(pw_name="service", pw_gid=1300)
    monkeypatch.setattr(instance.grp, "getgrnam", lambda name: SimpleNamespace(gr_mem=["deploy"], gr_gid=1400))
    with pytest.raises(ConfigError, match="显式"):
        instance._verify_account_binding_group("spb" + "a" * 29, deployer, service)


def test_registration_failure_removes_marker_and_partial_instance(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    home = tmp_path / "instance"
    state = tmp_path / "state"
    service_home = home / "console"
    deployer = SimpleNamespace(pw_uid=1200, pw_name="deploy", pw_gid=1200, pw_dir=str(tmp_path / "deploy"))
    service = SimpleNamespace(pw_uid=1300, pw_name="service", pw_gid=1300, pw_dir=str(service_home))
    removed: list[str] = []
    monkeypatch.setattr(instance, "_require_root", lambda: None)
    monkeypatch.setattr(instance, "_account", lambda uid, role: deployer if role == "部署者" else service)
    monkeypatch.setattr(instance, "_check_service_privileges", lambda uid, account: None)
    monkeypatch.setattr(instance, "_create_account_binding_group", lambda name, deployer, service: None)
    monkeypatch.setattr(instance, "_remove_account_binding_group", lambda name, deployer, service: removed.append(name))
    monkeypatch.setattr(instance, "_secure_directory", lambda path, mode: Path(path).mkdir(parents=True, exist_ok=True))
    monkeypatch.setattr(instance, "_ensure_root_parent_chain", lambda path: Path(path).mkdir(parents=True, exist_ok=True))
    monkeypatch.setattr(instance, "DEFAULT_HOST_STATE", state)
    monkeypatch.setattr(instance, "_host_lock", lambda _state: nullcontext())
    monkeypatch.setattr(instance, "_port_available", lambda port, host="0.0.0.0": True)
    monkeypatch.setattr(instance.os, "chown", lambda *args: None)

    def fail_private_record(path: Path, value: dict[str, object], mode: int) -> None:
        if path.parent.name == instance.REGISTRY_DIRNAME:
            raise OSError("simulated registry write failure")
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(value), encoding="utf-8")
        path.chmod(mode)

    monkeypatch.setattr(instance, "_write_json", fail_private_record)
    with pytest.raises(OSError, match="simulated"):
        instance.register_instance(deployer_uid=1200, service_uid=1300, home=home, host_state=state)
    assert not home.exists()
    assert len(removed) == 1 and removed[0].startswith("spb")


def test_service_account_in_docker_group_is_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    account = SimpleNamespace(pw_uid=1300, pw_name="svc", pw_gid=44)
    monkeypatch.setattr(instance.os, "getgrouplist", lambda name, gid: [44])
    monkeypatch.setattr(instance.grp, "getgrgid", lambda gid: SimpleNamespace(gr_name="docker"))
    monkeypatch.setattr(instance, "SYSTEM_SOCKET_PATHS", ())
    with pytest.raises(ConfigError, match="docker"):
        instance._check_service_privileges(1300, account)


def test_service_account_with_host_socket_write_access_is_rejected(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    socket_path = tmp_path / "docker.sock"
    host_socket = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    try:
        host_socket.bind(str(socket_path))
        socket_path.chmod(0o666)
        monkeypatch.setattr(instance.os, "getgrouplist", lambda name, gid: [44])
        monkeypatch.setattr(instance.grp, "getgrgid", lambda gid: SimpleNamespace(gr_name="users"))
        monkeypatch.setattr(instance, "SYSTEM_SOCKET_PATHS", (socket_path,))
        account = SimpleNamespace(pw_uid=1300, pw_name="svc", pw_gid=44)
        with pytest.raises(ConfigError, match="套接字"):
            instance._check_service_privileges(1300, account)
    finally:
        host_socket.close()


def test_instance_anchor_and_service_home_are_not_preclaimed(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    home = tmp_path / "instance"
    service_home = home / "console"
    account = SimpleNamespace(pw_uid=1300, pw_name="svc", pw_gid=1300, pw_dir=str(service_home))
    monkeypatch.setattr(instance, "_require_root", lambda: None)
    monkeypatch.setattr(instance, "_account", lambda uid, role: account)
    monkeypatch.setattr(instance.pwd, "getpwuid", lambda uid: SimpleNamespace(pw_dir=str(service_home)))
    monkeypatch.setattr(instance, "_check_service_privileges", lambda uid, account: None)
    monkeypatch.setattr(instance, "_create_account_binding_group", lambda name, deployer, service: None)
    monkeypatch.setattr(instance, "_secure_directory", lambda path, mode: Path(path).mkdir(parents=True, exist_ok=True))
    monkeypatch.setattr(instance, "_ensure_root_parent_chain", lambda path: Path(path).mkdir(parents=True, exist_ok=True))
    monkeypatch.setattr(instance, "DEFAULT_HOST_STATE", tmp_path / "state")
    monkeypatch.setattr(instance, "_host_lock", lambda _state: nullcontext())
    monkeypatch.setattr(instance, "_port_available", lambda port, host="0.0.0.0": True)
    monkeypatch.setattr(instance.os, "chown", lambda *args: None)

    def owner_checked_json(path: Path, value: dict[str, object], mode: int) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(value), encoding="utf-8")
        path.chmod(mode)

    monkeypatch.setattr(instance, "_write_json", owner_checked_json)
    config = instance.register_instance(
        deployer_uid=1200, service_uid=1300, home=home, host_state=tmp_path / "state"
    )
    assert (config.home / instance.ANCHOR_NAME).is_file()
    assert config.service_home == service_home
    assert service_home.is_dir()


def test_existing_home_cannot_be_claimed(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    home = tmp_path / "existing"
    home.mkdir()
    service_home = home / "console"
    service_home.mkdir()
    account = SimpleNamespace(pw_uid=1300, pw_name="svc", pw_gid=1300, pw_dir=str(service_home))
    monkeypatch.setattr(instance, "_require_root", lambda: None)
    monkeypatch.setattr(instance, "_account", lambda uid, role: account)
    monkeypatch.setattr(instance.pwd, "getpwuid", lambda uid: SimpleNamespace(pw_dir=str(service_home)))
    monkeypatch.setattr(instance, "_check_service_privileges", lambda uid, account: None)
    monkeypatch.setattr(instance, "_create_account_binding_group", lambda name, deployer, service: None)
    monkeypatch.setattr(instance, "_secure_directory", lambda path, mode: Path(path).mkdir(parents=True, exist_ok=True))
    monkeypatch.setattr(instance, "_ensure_root_parent_chain", lambda path: Path(path).mkdir(parents=True, exist_ok=True))
    monkeypatch.setattr(instance, "DEFAULT_HOST_STATE", tmp_path / "state")

    monkeypatch.setattr(instance, "_host_lock", lambda _state: nullcontext())
    monkeypatch.setattr(instance, "_port_available", lambda port, host="0.0.0.0": True)
    with pytest.raises(ConfigError, match="拒绝接管"):
        instance.register_instance(
            deployer_uid=1200,
            service_uid=1300,
            home=home,
            host_state=tmp_path / "state",
        )


def _binding_record(**overrides: object) -> dict[str, object]:
    record = {
        "format": 1,
        "instance_id": "a" * 30,
        "deployer_uid": 1200,
        "service_uid": 1300,
        "home": "/var/lib/sandbox-platform/1200",
        "service_home": "/var/lib/sandbox-platform/1200/console",
        "account_binding_group": "spb" + "b" * 29,
        "console_port": 28642,
        "proxy_port": 3128,
    }
    record.update(overrides)
    return record


def test_instance_for_deployer_requires_unique_binding(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(instance, "_require_root", lambda: None)
    monkeypatch.setattr(instance, "_records", lambda state: [_binding_record()])
    monkeypatch.setattr(instance, "_load_bound_instance", lambda record, state: record)
    assert instance.instance_for_deployer(1200)["console_port"] == 28642
    with pytest.raises(ConfigError, match="唯一实例绑定"):
        instance.instance_for_deployer(9999)


def test_update_console_port_persists_to_registry_and_public(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    state = tmp_path / "state"
    record = _binding_record()
    writes: list[tuple[Path, dict[str, object], int]] = []
    public = {
        "format": 1,
        "config": {"console_port": 28642, "instance_id": "a" * 30},
        "account_binding_group": record["account_binding_group"],
    }
    monkeypatch.setattr(instance, "_require_root", lambda: None)
    monkeypatch.setattr(instance, "DEFAULT_HOST_STATE", state)
    monkeypatch.setattr(instance, "_host_lock", lambda _state: nullcontext())
    monkeypatch.setattr(instance, "_records", lambda _state: [record])
    monkeypatch.setattr(instance, "_port_available", lambda port, host="0.0.0.0": True)
    monkeypatch.setattr(instance, "_json_file", lambda path, private: public)
    monkeypatch.setattr(instance, "_load_bound_instance", lambda record, _state: record)
    monkeypatch.setattr(
        instance,
        "_write_json",
        lambda path, value, mode: writes.append((Path(path), dict(value), mode)),
    )

    instance.update_console_port(1200, 28650)

    registry_write = [item for item in writes if item[0].parent.name == instance.REGISTRY_DIRNAME]
    public_write = [item for item in writes if item[0].parent.name == instance.PUBLIC_DIRNAME]
    assert registry_write and registry_write[0][1]["console_port"] == 28650
    assert public_write and public_write[0][1]["config"]["console_port"] == 28650


def test_update_console_port_rolls_back_private_record_if_public_write_fails(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    state = tmp_path / "state"
    record = _binding_record()
    public = {
        "format": 1,
        "config": {"console_port": 28642, "instance_id": "a" * 30},
        "account_binding_group": record["account_binding_group"],
    }
    files: dict[Path, dict[str, object]] = {
        state / instance.REGISTRY_DIRNAME / f"{record['instance_id']}.json": dict(record),
        state / instance.PUBLIC_DIRNAME / f"{record['service_uid']}.json": dict(public),
    }
    fail_public_once = True

    def write_json(path: Path, value: dict[str, object], mode: int) -> None:
        nonlocal fail_public_once
        path = Path(path)
        if path.parent.name == instance.PUBLIC_DIRNAME and fail_public_once:
            fail_public_once = False
            raise OSError("public write failed")
        files[path] = dict(value)

    monkeypatch.setattr(instance, "_require_root", lambda: None)
    monkeypatch.setattr(instance, "DEFAULT_HOST_STATE", state)
    monkeypatch.setattr(instance, "_host_lock", lambda _state: nullcontext())
    monkeypatch.setattr(instance, "_records", lambda _state: [record])
    monkeypatch.setattr(instance, "_port_available", lambda port, host="0.0.0.0": True)
    monkeypatch.setattr(instance, "_json_file", lambda path, private: public)
    monkeypatch.setattr(instance, "_load_bound_instance", lambda bound, _state: bound)
    monkeypatch.setattr(instance, "_write_json", write_json)

    with pytest.raises(OSError, match="public write failed"):
        instance.update_console_port(1200, 28650)

    registry_path = state / instance.REGISTRY_DIRNAME / f"{record['instance_id']}.json"
    assert files[registry_path]["console_port"] == 28642


def test_update_console_port_rejects_unavailable_and_occupied_ports(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    record = _binding_record()
    other = _binding_record(
        instance_id="c" * 30, deployer_uid=1201, service_uid=1301, console_port=28660, proxy_port=3129
    )
    monkeypatch.setattr(instance, "_require_root", lambda: None)
    monkeypatch.setattr(instance, "DEFAULT_HOST_STATE", tmp_path / "state")
    monkeypatch.setattr(instance, "_host_lock", lambda _state: nullcontext())
    monkeypatch.setattr(instance, "_records", lambda _state: [record, other])
    monkeypatch.setattr(instance, "_port_available", lambda port, host="0.0.0.0": True)
    with pytest.raises(PortUnavailableError, match="其它实例占用"):
        instance.update_console_port(1200, 28660)
    monkeypatch.setattr(instance, "_port_available", lambda port, host="0.0.0.0": False)
    with pytest.raises(PortUnavailableError, match="不可用"):
        instance.update_console_port(1200, 28661)
    # 端口不可用是 ConfigError 的子类：既有调用方的捕获口径不变。
    assert issubclass(PortUnavailableError, ConfigError)


def _free_port() -> int:
    """取一个当前空闲的端口。"""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def _local_ipv4_address() -> str | None:
    """取本机的一个非回环 IPv4 地址（取不到时返回 None）。"""
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
        try:
            sock.connect(("192.0.2.1", 9))  # TEST-NET-1：不发包，只定路由
        except OSError:
            return None
        address = sock.getsockname()[0]
    return None if address.startswith("127.") else str(address)


def test_port_available_probes_the_actual_bind_address() -> None:
    """端口探测按实际监听地址绑定，不只看回环。

    端口只在回环上可用、在控制台真实绑定的地址上已被占用时，探测必须判为
    不可用：否则就是给使用者「端口可用」的虚假承诺。
    """
    address = _local_ipv4_address()
    if address is None:  # pragma: no cover - 宿主没有非回环地址时跳过
        pytest.skip("宿主没有可用的非回环 IPv4 地址")
    port = _free_port()
    listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    listener.bind((address, port))
    listener.listen(1)
    try:
        assert instance._port_available(port, "127.0.0.1") is True
        assert instance._port_available(port, "0.0.0.0") is False
    finally:
        listener.close()


def test_port_available_supports_ipv6_and_keeps_core_port_bounds() -> None:
    """IPv6 监听地址同样支持；端口上下限与 core.validate 一致。"""
    assert instance._resolve_bind_address("::1") == (socket.AF_INET6, "::1")
    assert instance._resolve_bind_address("[::1]") == (socket.AF_INET6, "::1")
    assert instance._resolve_bind_address("0.0.0.0") == (socket.AF_INET, "0.0.0.0")
    assert instance._port_available(0, "0.0.0.0") is False
    assert instance._port_available(65536, "0.0.0.0") is False
    if not socket.has_ipv6:  # pragma: no cover - 宿主没有 IPv6 时跳过
        pytest.skip("宿主不支持 IPv6")
    port = _free_port()
    assert instance._port_available(port, "::1") is True
    listener = socket.socket(socket.AF_INET6, socket.SOCK_STREAM)
    listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    listener.bind(("::1", port))
    listener.listen(1)
    try:
        assert instance._port_available(port, "::1") is False
    finally:
        listener.close()


def test_register_instance_probes_ports_on_the_real_bind_addresses(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """注册实例时：控制台端口按控制台监听地址探测，代理端口按代理地址探测。"""
    probes: list[tuple[int, str]] = []

    def fake_port_available(port: int, host: str = "0.0.0.0") -> bool:
        probes.append((int(port), host))
        return True

    account = SimpleNamespace(pw_uid=1300, pw_name="svc", pw_gid=1300, pw_dir=str(tmp_path / "instance" / "console"))
    monkeypatch.setattr(instance, "_require_root", lambda: None)
    monkeypatch.setattr(instance, "_account", lambda uid, role: account)
    monkeypatch.setattr(instance, "_check_service_privileges", lambda uid, account: None)
    monkeypatch.setattr(instance, "_create_account_binding_group", lambda name, deployer, service: None)
    monkeypatch.setattr(instance, "_secure_directory", lambda path, mode: Path(path).mkdir(parents=True, exist_ok=True))
    monkeypatch.setattr(instance, "_ensure_root_parent_chain", lambda path: Path(path).mkdir(parents=True, exist_ok=True))
    monkeypatch.setattr(instance, "DEFAULT_HOST_STATE", tmp_path / "state")
    monkeypatch.setattr(instance, "_host_lock", lambda _state: nullcontext())
    monkeypatch.setattr(instance, "_port_available", fake_port_available)
    monkeypatch.setattr(instance.os, "chown", lambda *args: None)

    def owner_checked_json(path: Path, value: dict[str, object], mode: int) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(value), encoding="utf-8")
        path.chmod(mode)

    monkeypatch.setattr(instance, "_write_json", owner_checked_json)

    instance.register_instance(
        deployer_uid=1200,
        service_uid=1300,
        home=tmp_path / "instance",
        host_state=tmp_path / "state",
        console_host="127.0.0.1",
    )

    assert (28642, "127.0.0.1") in probes
    assert (3128, "127.0.0.1") in probes


def test_update_console_port_probes_the_requested_bind_address(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """切换端口时按调用方给的实际监听地址判定可用性。"""
    record = _binding_record()
    public = {
        "format": 1,
        "config": {"console_port": 28642, "instance_id": "a" * 30},
        "account_binding_group": record["account_binding_group"],
    }
    probes: list[tuple[int, str]] = []

    def fake_port_available(port: int, host: str = "0.0.0.0") -> bool:
        probes.append((int(port), host))
        return True

    monkeypatch.setattr(instance, "_require_root", lambda: None)
    monkeypatch.setattr(instance, "DEFAULT_HOST_STATE", tmp_path / "state")
    monkeypatch.setattr(instance, "_host_lock", lambda _state: nullcontext())
    monkeypatch.setattr(instance, "_records", lambda _state: [record])
    monkeypatch.setattr(instance, "_port_available", fake_port_available)
    monkeypatch.setattr(instance, "_json_file", lambda path, private: public)
    monkeypatch.setattr(instance, "_load_bound_instance", lambda bound, _state: bound)
    monkeypatch.setattr(instance, "_write_json", lambda path, value, mode: None)

    instance.update_console_port(1200, 28650, host="::1")

    assert (28650, "::1") in probes


def test_update_console_port_restores_both_files_when_binding_check_fails(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """写入成功但绑定校验失败：两个文件都要恢复原状，不留互相矛盾的状态。"""
    state = tmp_path / "state"
    record = _binding_record()
    public = {
        "format": 1,
        "config": {"console_port": 28642, "instance_id": "a" * 30},
        "account_binding_group": record["account_binding_group"],
    }
    files: dict[Path, dict[str, object]] = {
        state / instance.REGISTRY_DIRNAME / f"{record['instance_id']}.json": dict(record),
        state / instance.PUBLIC_DIRNAME / f"{record['service_uid']}.json": dict(public),
    }

    def write_json(path: Path, value: dict[str, object], mode: int) -> None:
        files[Path(path)] = dict(value)

    def load_bound(bound: dict[str, object], _state: Path) -> dict[str, object]:
        raise ConfigError("绑定校验失败")

    monkeypatch.setattr(instance, "_require_root", lambda: None)
    monkeypatch.setattr(instance, "DEFAULT_HOST_STATE", state)
    monkeypatch.setattr(instance, "_host_lock", lambda _state: nullcontext())
    monkeypatch.setattr(instance, "_records", lambda _state: [record])
    monkeypatch.setattr(instance, "_port_available", lambda port, host="0.0.0.0": True)
    monkeypatch.setattr(instance, "_json_file", lambda path, private: public)
    monkeypatch.setattr(instance, "_load_bound_instance", load_bound)
    monkeypatch.setattr(instance, "_write_json", write_json)

    with pytest.raises(ConfigError, match="绑定校验失败"):
        instance.update_console_port(1200, 28650)

    registry_path = state / instance.REGISTRY_DIRNAME / f"{record['instance_id']}.json"
    public_path = state / instance.PUBLIC_DIRNAME / f"{record['service_uid']}.json"
    assert files[registry_path]["console_port"] == 28642
    assert files[public_path]["config"]["console_port"] == 28642


def test_update_console_port_reports_incomplete_rollback_without_hiding_cause(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """回滚也失败时要如实报告，但不掩盖原始失败原因。"""
    state = tmp_path / "state"
    record = _binding_record()
    public = {
        "format": 1,
        "config": {"console_port": 28642, "instance_id": "a" * 30},
        "account_binding_group": record["account_binding_group"],
    }

    def write_json(path: Path, value: dict[str, object], mode: int) -> None:
        name = Path(path).parent.name
        if name == instance.REGISTRY_DIRNAME and not registry_written:
            registry_written.append(True)
            return
        raise OSError("磁盘只读")

    registry_written: list[bool] = []

    monkeypatch.setattr(instance, "_require_root", lambda: None)
    monkeypatch.setattr(instance, "DEFAULT_HOST_STATE", state)
    monkeypatch.setattr(instance, "_host_lock", lambda _state: nullcontext())
    monkeypatch.setattr(instance, "_records", lambda _state: [record])
    monkeypatch.setattr(instance, "_port_available", lambda port, host="0.0.0.0": True)
    monkeypatch.setattr(instance, "_json_file", lambda path, private: public)
    monkeypatch.setattr(instance, "_load_bound_instance", lambda bound, _state: bound)
    monkeypatch.setattr(instance, "_write_json", write_json)

    with pytest.raises(ConfigError) as error:
        instance.update_console_port(1200, 28650)

    assert "磁盘只读" in str(error.value)
    assert "回滚不完整" in str(error.value)


def test_release_instance_removes_binding_and_keeps_data_by_default(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    state = tmp_path / "state"
    home = tmp_path / "instance"
    (home / "console").mkdir(parents=True)
    (home / instance.ANCHOR_NAME).write_text("{}", encoding="utf-8")
    record = _binding_record(home=str(home), service_home=str(home / "console"))
    registry = state / instance.REGISTRY_DIRNAME / f"{record['instance_id']}.json"
    public = state / instance.PUBLIC_DIRNAME / f"{record['service_uid']}.json"
    registry.parent.mkdir(parents=True)
    public.parent.mkdir(parents=True)
    registry.write_text("{}", encoding="utf-8")
    public.write_text("{}", encoding="utf-8")
    removed_groups: list[str] = []
    monkeypatch.setattr(instance, "_require_root", lambda: None)
    monkeypatch.setattr(instance, "DEFAULT_HOST_STATE", state)
    monkeypatch.setattr(instance, "_host_lock", lambda _state: nullcontext())
    monkeypatch.setattr(instance, "_records", lambda _state: [record])
    monkeypatch.setattr(instance, "_account", lambda uid, role: SimpleNamespace(pw_name=f"{role}-{uid}"))
    monkeypatch.setattr(
        instance, "_remove_account_binding_group", lambda name, deployer, service: removed_groups.append(name)
    )

    instance.release_instance(1200)

    assert not registry.exists()
    assert not public.exists()
    assert not (home / instance.ANCHOR_NAME).exists()
    assert home.is_dir()
    assert removed_groups == [record["account_binding_group"]]


def test_release_instance_can_remove_new_empty_home(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    state = tmp_path / "state"
    home = tmp_path / "instance"
    home.mkdir()
    (home / "console").mkdir()
    (home / instance.ANCHOR_NAME).write_text("{}", encoding="utf-8")
    record = _binding_record(home=str(home), service_home=str(home / "console"))
    monkeypatch.setattr(instance, "_require_root", lambda: None)
    monkeypatch.setattr(instance, "DEFAULT_HOST_STATE", state)
    monkeypatch.setattr(instance, "_host_lock", lambda _state: nullcontext())
    monkeypatch.setattr(instance, "_records", lambda _state: [record])
    monkeypatch.setattr(instance, "_account", lambda uid, role: SimpleNamespace(pw_name=f"{role}-{uid}"))
    monkeypatch.setattr(instance, "_remove_account_binding_group", lambda name, deployer, service: None)
    monkeypatch.setattr(
        instance,
        "_load_bound_instance",
        lambda _record, _state: SimpleNamespace(home=home, service_home=home / "console"),
    )

    instance.release_instance(1200, remove_home=True)

    assert not home.exists()


def test_release_instance_refuses_unexpected_data_in_rollback_home(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    state = tmp_path / "state"
    home = tmp_path / "instance"
    service_home = home / "console"
    service_home.mkdir(parents=True)
    (home / instance.ANCHOR_NAME).write_text("{}", encoding="utf-8")
    (service_home / "user-data").write_text("preserve", encoding="utf-8")
    record = _binding_record(home=str(home), service_home=str(service_home))
    registry = state / instance.REGISTRY_DIRNAME / f"{record['instance_id']}.json"
    public = state / instance.PUBLIC_DIRNAME / f"{record['service_uid']}.json"
    registry.parent.mkdir(parents=True)
    public.parent.mkdir(parents=True)
    registry.write_text("{}", encoding="utf-8")
    public.write_text("{}", encoding="utf-8")
    monkeypatch.setattr(instance, "_require_root", lambda: None)
    monkeypatch.setattr(instance, "DEFAULT_HOST_STATE", state)
    monkeypatch.setattr(instance, "_host_lock", lambda _state: nullcontext())
    monkeypatch.setattr(instance, "_records", lambda _state: [record])
    monkeypatch.setattr(instance, "_load_bound_instance", lambda _record, _state: SimpleNamespace(home=home, service_home=service_home))

    with pytest.raises(ConfigError, match="拒绝删除"):
        instance.release_instance(1200, remove_home=True)

    assert (service_home / "user-data").read_text(encoding="utf-8") == "preserve"
    assert registry.exists() and public.exists()


def test_release_instance_refuses_dangerous_home_without_mutating_registration(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    state = tmp_path / "state"
    record = _binding_record(home="/", service_home="/console")
    registry = state / instance.REGISTRY_DIRNAME / f"{record['instance_id']}.json"
    public = state / instance.PUBLIC_DIRNAME / f"{record['service_uid']}.json"
    registry.parent.mkdir(parents=True)
    public.parent.mkdir(parents=True)
    registry.write_text("{}", encoding="utf-8")
    public.write_text("{}", encoding="utf-8")
    removed_groups: list[str] = []
    monkeypatch.setattr(instance, "_require_root", lambda: None)
    monkeypatch.setattr(instance, "DEFAULT_HOST_STATE", state)
    monkeypatch.setattr(instance, "_host_lock", lambda _state: nullcontext())
    monkeypatch.setattr(instance, "_records", lambda _state: [record])
    monkeypatch.setattr(instance, "_load_bound_instance", lambda _record, _state: SimpleNamespace(home=Path("/")))
    monkeypatch.setattr(instance, "_remove_account_binding_group", lambda *args: removed_groups.append("removed"))

    with pytest.raises(ConfigError, match="拒绝删除"):
        instance.release_instance(1200, remove_home=True)

    assert registry.exists() and public.exists()
    assert removed_groups == []


def test_release_instance_refuses_missing_home_binding(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    record = _binding_record()
    record.pop("home")
    monkeypatch.setattr(instance, "_require_root", lambda: None)
    monkeypatch.setattr(instance, "DEFAULT_HOST_STATE", tmp_path / "state")
    monkeypatch.setattr(instance, "_host_lock", lambda _state: nullcontext())
    monkeypatch.setattr(instance, "_records", lambda _state: [record])
    monkeypatch.setattr(instance, "_load_bound_instance", lambda *_args: (_ for _ in ()).throw(ConfigError("缺少绑定字段")))
    with pytest.raises(ConfigError, match="缺少绑定字段"):
        instance.release_instance(1200, remove_home=True)
