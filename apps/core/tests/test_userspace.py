"""用户与子 ID 段管理的单元测试（不触碰宿主机特权资源）。"""

from __future__ import annotations

from pathlib import Path

import pytest

from sandbox_platform import Privilege, SystemUser, UserSpaceManager
from sandbox_platform.userspace import pick_free_range


def test_pick_free_range_without_occupied() -> None:
    """没有占用区间时返回基点。"""
    assert pick_free_range([], 100000, 65536) == 100000


def test_pick_free_range_skips_overlap() -> None:
    """与已占用区间重叠时跳到占用区间末尾。"""
    assert pick_free_range([(100000, 65536)], 100000, 65536) == 165536


def test_pick_free_range_skips_multiple() -> None:
    """多个占用区间都能跳过。"""
    occupied = [(100000, 65536), (165536, 65536)]
    assert pick_free_range(occupied, 100000, 65536) == 231072


def test_pick_free_range_keeps_non_overlapping_before() -> None:
    """落在占用区间之前的区间仍可用。"""
    assert pick_free_range([(165536, 65536)], 100000, 65536) == 100000


def test_pick_free_range_never_overlaps() -> None:
    """分配结果与任何已占用区间都不重叠。"""
    occupied = [(100000, 65536), (200000, 65536)]
    start = pick_free_range(occupied, 100000, 65536)
    for other_start, other_length in occupied:
        assert not (start < other_start + other_length and other_start < start + 65536)


def test_allocate_subid_preserves_useradd_mappings(tmp_path: Path, monkeypatch) -> None:
    from sandbox_platform.config import PlatformConfig
    from sandbox_platform.userspace import SUBGID_FILE, SUBUID_FILE

    uid_file, gid_file = tmp_path / "subuid", tmp_path / "subgid"
    uid_file.write_text("sandbox-demo:700000:65536\n", encoding="utf-8")
    gid_file.write_text("sandbox-demo:700000:65536\n", encoding="utf-8")
    monkeypatch.setattr("sandbox_platform.userspace.SUBUID_FILE", uid_file)
    monkeypatch.setattr("sandbox_platform.userspace.SUBGID_FILE", gid_file)
    config = PlatformConfig(home=tmp_path / "platform")
    manager = UserSpaceManager(config)

    allocated = manager.allocate_subid_range("sandbox-demo")

    assert allocated.start == 700000
    assert uid_file.read_text(encoding="utf-8") == "sandbox-demo:700000:65536\n"
    assert gid_file.read_text(encoding="utf-8") == "sandbox-demo:700000:65536\n"


def test_allocate_subid_rejects_inconsistent_useradd_mappings(tmp_path: Path, monkeypatch) -> None:
    from sandbox_platform.config import PlatformConfig

    uid_file, gid_file = tmp_path / "subuid", tmp_path / "subgid"
    uid_file.write_text("sandbox-demo:700000:65536\n", encoding="utf-8")
    gid_file.write_text("sandbox-demo:800000:65536\n", encoding="utf-8")
    monkeypatch.setattr("sandbox_platform.userspace.SUBUID_FILE", uid_file)
    monkeypatch.setattr("sandbox_platform.userspace.SUBGID_FILE", gid_file)
    manager = UserSpaceManager(PlatformConfig(home=tmp_path / "platform"))

    from sandbox_platform.errors import SandboxError

    with pytest.raises(SandboxError, match="不一致"):
        manager.allocate_subid_range("sandbox-demo")

    assert uid_file.read_text(encoding="utf-8") == "sandbox-demo:700000:65536\n"
    assert gid_file.read_text(encoding="utf-8") == "sandbox-demo:800000:65536\n"


def test_remove_subid_range_preserves_other_user_mappings(tmp_path: Path, monkeypatch) -> None:
    from sandbox_platform.config import PlatformConfig

    uid_file, gid_file = tmp_path / "subuid", tmp_path / "subgid"
    uid_file.write_text(
        "sandbox-demo:700000:65536\nsandbox-demo:900000:65536\nother:800000:65536\n",
        encoding="utf-8",
    )
    gid_file.write_text(
        "sandbox-demo:700000:65536\nsandbox-demo:900000:65536\nother:800000:65536\n",
        encoding="utf-8",
    )
    monkeypatch.setattr("sandbox_platform.userspace.SUBUID_FILE", uid_file)
    monkeypatch.setattr("sandbox_platform.userspace.SUBGID_FILE", gid_file)
    manager = UserSpaceManager(
        PlatformConfig(home=tmp_path / "platform"), Privilege(enabled=False)
    )

    assert manager.remove_subid_range("sandbox-demo", expected=(700000, 65536))
    assert uid_file.read_text(encoding="utf-8") == "sandbox-demo:900000:65536\nother:800000:65536\n"
    assert gid_file.read_text(encoding="utf-8") == "sandbox-demo:900000:65536\nother:800000:65536\n"


def test_user_unit_path_validation_rejects_symlinked_home_child(tmp_path: Path) -> None:
    import os

    from sandbox_platform.errors import SandboxError

    home = tmp_path / "home"
    home.mkdir()
    external = tmp_path / "external"
    external.mkdir()
    (home / ".config").symlink_to(external, target_is_directory=True)
    user = SystemUser("sandbox-demo", os.getuid(), os.getgid(), home)
    manager = UserSpaceManager()

    with pytest.raises(SandboxError, match="符号链接"):
        manager._validate_user_dirs(
            user,
            (home, home / ".config", home / ".config" / "systemd"),
            allow_missing=True,
        )


def test_render_unit_contains_required_settings() -> None:
    """用户单元含 Delegate=yes 与 --rootless。"""
    manager = UserSpaceManager()
    user = SystemUser(name="sandbox-demo", uid=1001, gid=1001, home=Path("/home/sandbox-demo"))
    unit = manager.render_unit(user)
    assert "Delegate=yes" in unit
    assert "--rootless" in unit
    assert "dockerd-rootless.sh" in unit
    assert "DOCKER_HOST=unix:///run/user/1001/docker.sock" in unit
    assert "Environment=HOME=/home/sandbox-demo" in unit


def test_unit_paths_under_user_home() -> None:
    """单元文件落在用户家目录内。"""
    manager = UserSpaceManager()
    user = SystemUser(name="sandbox-demo", uid=1001, gid=1001, home=Path("/home/sandbox-demo"))
    assert manager.unit_path(user) == Path(
        "/home/sandbox-demo/.config/systemd/user/docker.service"
    )


def test_system_user_runtime_paths() -> None:
    """用户上下文派生路径正确。"""
    user = SystemUser(name="sandbox-demo", uid=1001, gid=1001, home=Path("/home/sandbox-demo"))
    assert user.runtime_dir == Path("/run/user/1001")
    assert user.socket_path == Path("/run/user/1001/docker.sock")


@pytest.mark.parametrize("name", ["sandbox-demo", "sandbox-1"])
def test_subid_entry_parsing(name: str) -> None:
    """子 ID 段条目可从宿主文件解析（只读）。"""
    manager = UserSpaceManager()
    entries = manager.read_subid_entries(name)
    assert isinstance(entries, dict)
