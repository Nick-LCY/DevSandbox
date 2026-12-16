from __future__ import annotations

from pathlib import Path
from dataclasses import replace
import os
from unittest.mock import Mock

import pytest

from sandbox_platform.config import PlatformConfig
from sandbox_platform.errors import SandboxConflictError
from sandbox_platform.lifecycle import SandboxService
from sandbox_platform.metadata import SandboxMetadata
from sandbox_platform.hoststate import HostState
from sandbox_platform.userspace import SystemUser


class FakeHostState:
    def __init__(self, record: dict) -> None:
        self.record = record

    class _Lock:
        def __enter__(self):
            return None

        def __exit__(self, *args):
            return False

    def locked(self):
        return self._Lock()

    def read(self):
        key = f"{self.record['instance_id']}/{self.record['name']}"
        return {"sandboxes": {key: self.record}}


def test_host_lock_is_opened_read_only_and_shared(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    lock_path = tmp_path / "coordination.lock"
    lock_path.touch()
    lock_path.chmod(0o644)
    state = HostState(tmp_path / "state.json", lock_path)
    original_open = os.open
    seen_flags: list[int] = []

    def inspect_open(path, flags, *args, **kwargs):
        seen_flags.append(flags)
        return original_open(path, flags, *args, **kwargs)

    monkeypatch.setattr("sandbox_platform.hoststate.os.open", inspect_open)

    class RootOwnedStat:
        def __init__(self, result) -> None:
            self._result = result
            self.st_uid = 0

        def __getattr__(self, name: str):
            return getattr(self._result, name)

    original_fstat = os.fstat
    monkeypatch.setattr("sandbox_platform.hoststate.os.fstat", lambda fd: RootOwnedStat(original_fstat(fd)))
    with state.locked():
        pass
    assert seen_flags
    assert seen_flags[0] & os.O_ACCMODE == os.O_RDONLY


def test_bound_metadata_requires_instance_and_account_identity(tmp_path: Path) -> None:
    config = PlatformConfig(home=tmp_path / "home")
    service = SandboxService(config)
    service.config = replace(config, instance_id="a" * 30)
    service.host_state = FakeHostState({
        "instance_id": "a" * 30,
        "name": "demo",
        "system_user": "i" + "a" * 30,
        "uid": 1001,
        "gid": 1001,
        "home": "/home/sandbox-demo",
    })
    service.userspace.lookup_user = Mock(return_value=SystemUser(
        "i" + "a" * 30, 1001, 1001, Path("/home/sandbox-demo")
    ))
    metadata = SandboxMetadata(
        name="demo", system_user="i" + "a" * 30, uid=1001, gid=1001,
        home="/home/sandbox-demo", subid_start=200000, subid_length=65536,
        image="busybox", socket_path="/run/user/1001/docker.sock",
        socket_mount_path="/var/run/docker.sock", container_name="sandbox-demo",
        container_id="b" * 64, network_name="demo-net", unit_path="/unit",
        instance_id="a" * 30,
    )

    service._verify_metadata_owner(metadata)
    metadata.instance_id = "c" * 30
    with pytest.raises(SandboxConflictError, match="不属于当前实例"):
        service._verify_metadata_owner(metadata)
