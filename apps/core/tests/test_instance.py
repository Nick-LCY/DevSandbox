"""实例配置与宿主端口分配的单元测试。"""

from __future__ import annotations

import json
import socket
from contextlib import nullcontext
from pathlib import Path
from types import SimpleNamespace
from concurrent.futures import ThreadPoolExecutor

import pytest

from sandbox_platform import ConfigError, PlatformConfig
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
    monkeypatch.setattr(instance, "_port_available", lambda port: port == 28644)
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
    monkeypatch.setattr(instance, "_port_available", lambda port: port in {28642, 28643, 3128, 3129})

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
    monkeypatch.setattr(instance, "_port_available", lambda port: True)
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
    monkeypatch.setattr(instance, "_port_available", lambda port: True)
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
    monkeypatch.setattr(instance, "_port_available", lambda port: True)
    with pytest.raises(ConfigError, match="拒绝接管"):
        instance.register_instance(
            deployer_uid=1200,
            service_uid=1300,
            home=home,
            host_state=tmp_path / "state",
        )
