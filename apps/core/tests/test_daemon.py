"""UserDaemon 的直接挂载权限判定。"""

from __future__ import annotations

from pathlib import Path

from sandbox_platform.command import CommandResult
from sandbox_platform.daemon import UserContext, UserDaemon


def test_can_access_file_checks_read_and_write_without_execute(monkeypatch, tmp_path: Path):
    path = str(tmp_path / "credential")
    daemon = UserDaemon(UserContext("sandbox", 1001, 1001, tmp_path))
    commands: list[list[str]] = []

    def run_as_user(argv, **kwargs):
        commands.append(list(argv))
        return CommandResult(tuple(argv), 1 if argv[1] == "-d" else 0, "", "")

    monkeypatch.setattr(daemon, "run_as_user", run_as_user)
    assert daemon.can_access_path(path, read_only=False)
    assert commands == [
        ["test", "-d", path],
        ["test", "-r", path],
        ["test", "-w", path],
    ]


def test_can_access_readonly_directory_requires_search(monkeypatch, tmp_path: Path):
    path = str(tmp_path / "directory")
    daemon = UserDaemon(UserContext("sandbox", 1001, 1001, tmp_path))
    commands: list[list[str]] = []

    def run_as_user(argv, **kwargs):
        commands.append(list(argv))
        return CommandResult(tuple(argv), 0, "", "")

    monkeypatch.setattr(daemon, "run_as_user", run_as_user)
    assert daemon.can_access_path(path, read_only=True)
    assert commands == [
        ["test", "-d", path],
        ["test", "-r", path],
        ["test", "-x", path],
    ]
