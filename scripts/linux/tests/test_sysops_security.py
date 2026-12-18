from __future__ import annotations

import os
import stat
import sys
from pathlib import Path
from types import SimpleNamespace
from urllib.error import HTTPError

import pytest

LINUX_SCRIPTS = Path(__file__).resolve().parents[1]
if str(LINUX_SCRIPTS) not in sys.path:
    sys.path.insert(0, str(LINUX_SCRIPTS))

import health  # noqa: E402  同目录模块
from sysops import HostError, SystemHost  # noqa: E402  同目录模块

# 安装器按真实导入链加载（install -> lifecycle -> health/sysops）：
# 与 install.sh 的实际运行路径一致，不再用替身模块绕过 lifecycle 的导入。
import install  # noqa: E402  同目录模块


def test_write_text_uses_private_random_temporary_and_replaces_safely(tmp_path: Path) -> None:
    host = SystemHost()
    target = tmp_path / "state.json"
    host.write_text(target, "first", 0o600)
    assert target.read_text() == "first"
    assert stat.S_IMODE(target.stat().st_mode) == 0o600
    host.write_text(target, "second", 0o640)
    assert target.read_text() == "second"
    assert stat.S_IMODE(target.stat().st_mode) == 0o640
    assert list(tmp_path.glob("*.tmp")) == []


def test_write_text_refuses_symlink_destination(tmp_path: Path) -> None:
    host = SystemHost()
    protected = tmp_path / "protected"
    protected.write_text("untouched")
    target = tmp_path / "config.json"
    target.symlink_to(protected)
    with pytest.raises(HostError, match="拒绝覆盖"):
        host.write_text(target, "changed", 0o600)
    assert protected.read_text() == "untouched"
    assert target.is_symlink()


def test_chmod_chown_refuse_symlink_target(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    host = SystemHost()
    protected = tmp_path / "system-file"
    protected.write_text("unchanged")
    link = tmp_path / "service-writable-link"
    link.symlink_to(protected)
    chown_calls: list[object] = []
    monkeypatch.setattr(os, "chown", lambda *args, **kwargs: chown_calls.append(args))
    with pytest.raises(HostError, match="拒绝修改"):
        host.chmod(link, 0o600)
    with pytest.raises(HostError, match="拒绝修改"):
        host.chown(link, 1234, 1234)
    assert protected.read_text() == "unchanged"
    assert chown_calls == []


def test_make_world_readable_removes_group_and_other_write(tmp_path: Path) -> None:
    host = SystemHost()
    tree = tmp_path / "trusted"
    tree.mkdir(mode=0o777)
    leaf = tree / "payload"
    leaf.write_text("data")
    tree.chmod(0o777)
    leaf.chmod(0o666)
    host.make_world_readable(tree)
    assert stat.S_IMODE(tree.stat().st_mode) & 0o022 == 0
    assert stat.S_IMODE(leaf.stat().st_mode) & 0o022 == 0


def test_make_world_readable_rejects_symlink_in_trusted_tree(tmp_path: Path) -> None:
    host = SystemHost()
    tree = tmp_path / "trusted"
    tree.mkdir()
    protected = tmp_path / "system-file"
    protected.write_text("data")
    protected.chmod(0o644)
    (tree / "linked").symlink_to(protected)
    with pytest.raises(HostError, match="符号链接"):
        host.make_world_readable(tree)
    assert stat.S_IMODE(protected.stat().st_mode) == 0o644


def test_make_world_readable_allows_internal_symlink(tmp_path: Path) -> None:
    """虚拟环境里的 lib64 -> lib 必须放行：真实目标就在本目录树内。"""
    host = SystemHost()
    tree = tmp_path / "trusted"
    (tree / "lib").mkdir(parents=True)
    (tree / "lib" / "payload.py").write_text("x = 1")
    (tree / "lib").chmod(0o700)
    (tree / "lib64").symlink_to("lib")
    host.make_world_readable(tree)
    assert stat.S_IMODE((tree / "lib").stat().st_mode) & 0o022 == 0
    assert (tree / "lib64").is_symlink()


def test_make_world_readable_allows_root_owned_external_symlink(tmp_path: Path) -> None:
    """虚拟环境的 bin/python -> 系统解释器必须放行（目标属主 root 且不可被组/其他用户写）。"""
    host = SystemHost()
    tree = tmp_path / "trusted"
    (tree / "bin").mkdir(parents=True)
    (tree / "bin" / "python").symlink_to("/bin/sh")
    host.make_world_readable(tree)
    assert (tree / "bin" / "python").is_symlink()


def test_make_world_readable_rejects_symlink_to_world_writable_path(tmp_path: Path) -> None:
    """指向用户可写位置的链接必须拒绝：服务账号能读到什么决定它能加载什么代码。"""
    host = SystemHost()
    tree = tmp_path / "trusted"
    tree.mkdir()
    shared = tmp_path / "shared"
    shared.mkdir()
    shared.chmod(0o777)
    (tree / "linked").symlink_to(shared)
    with pytest.raises(HostError, match="符号链接"):
        host.make_world_readable(tree)


def test_make_world_readable_rejects_symlink_to_missing_target(tmp_path: Path) -> None:
    host = SystemHost()
    tree = tmp_path / "trusted"
    tree.mkdir()
    (tree / "dangling").symlink_to(tmp_path / "absent")
    with pytest.raises(HostError, match="符号链接"):
        host.make_world_readable(tree)


def test_subprocess_gets_minimal_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    captured: dict[str, object] = {}

    def fake_run(argv: list[str], **kwargs: object) -> SimpleNamespace:
        captured.update(kwargs)
        return SimpleNamespace(returncode=0, stdout="", stderr="")

    monkeypatch.setenv("SECRET_INHERITED", "must-not-pass")
    monkeypatch.setattr("sysops.subprocess.run", fake_run)
    result = SystemHost().run(
        ["true"], env={"UV_CACHE_DIR": "/tmp/cache", "LD_PRELOAD": "/tmp/evil.so", "PATH": "/tmp/bin"}
    )
    assert result.ok
    assert captured["env"] == {
        "PATH": SystemHost()._path,
        "LANG": "C.UTF-8",
        "LC_ALL": "C.UTF-8",
        "UV_CACHE_DIR": "/tmp/cache",
    }


def test_health_target_is_loopback_only_and_ipv6_is_bracketed() -> None:
    assert health._connect_host("0.0.0.0") == "127.0.0.1"
    assert health._connect_host("::") == "::1"
    assert health._connect_host("::1") == "::1"
    with pytest.raises(ValueError, match="非本机"):
        health._connect_host("192.0.2.4")
    seen: list[str] = []

    class Response:
        status = 200

        def __enter__(self) -> "Response":
            return self

        def __exit__(self, *_args: object) -> None:
            return None

        def read(self) -> bytes:
            return b'{"version":"1.2.3"}'

    def opener(request: object, **_kwargs: object) -> Response:
        seen.append(request.full_url)  # type: ignore[attr-defined]
        return Response()

    result = health.probe("::1", 28642, "secret", opener=opener)
    assert result.ok
    assert seen == ["http://[::1]:28642/api/health"]


def test_health_does_not_follow_redirect_or_use_proxy(monkeypatch: pytest.MonkeyPatch) -> None:
    handlers: list[object] = []

    class Opener:
        def open(self, request: object, timeout: float) -> object:
            raise HTTPError(request.full_url, 302, "redirect", {}, None)  # type: ignore[attr-defined]

    def build_opener(*items: object) -> Opener:
        handlers.extend(items)
        return Opener()

    monkeypatch.setattr(health.urllib.request, "build_opener", build_opener)
    result = health.probe("127.0.0.1", 28642, "secret")
    assert not result.ok and result.status == 302
    assert any(isinstance(handler, health.urllib.request.ProxyHandler) for handler in handlers)
    assert any(isinstance(handler, health._NoRedirect) for handler in handlers)


def test_cli_rejects_uid_override_and_invalid_values(monkeypatch: pytest.MonkeyPatch) -> None:
    with pytest.raises(SystemExit):
        install.build_parser().parse_args(["install", "--deployer-uid", "1234"])
    with pytest.raises(SystemExit):
        install.build_parser().parse_args(["install", "--port", "65536"])
    with pytest.raises(SystemExit):
        install.build_parser().parse_args(["install", "--data-root", "/"])
    monkeypatch.delenv("SUDO_UID", raising=False)
    with pytest.raises(SystemExit):
        install.main(["uninstall"])
