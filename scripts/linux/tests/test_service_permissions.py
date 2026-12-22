"""服务账号执行权限回归：umask 077 下的可信运行时与虚拟环境。

用户报告的现场：安装脚本以 ``umask 077`` 运行，uv 托管的 Python 与虚拟环境
里的可执行文件落地就是 0700；``make_world_readable`` 只放开读权限，服务账号
拿到的是 0744 —— 读得到、跑不起来，systemd 报 203/EXEC 或 Permission denied。

这里覆盖两类证据：

- **真实文件权限正反例**（:class:`SystemHost` 落在真实临时目录上）；
- **FakeHost 模拟解释器与虚拟环境**（完整跑一遍 install / 重复 install /
  升级 / 回退），核对复用路径同样被修好，且不重复 ``uv sync``。
"""

from __future__ import annotations

import json
import os
import stat
import sys
from pathlib import Path
from typing import Any

import pytest

LINUX_SCRIPTS = Path(__file__).resolve().parents[1]
if str(LINUX_SCRIPTS) not in sys.path:
    sys.path.insert(0, str(LINUX_SCRIPTS))

sys.path.insert(0, str(Path(__file__).resolve().parent))

from sysops import HostError, SystemHost  # noqa: E402  同目录模块

# 复用既有的生命周期替身（版本号等常量不在本文件硬编码，避免与版本同步冲突）。
from test_lifecycle_install import (  # noqa: E402  同目录测试模块
    DEPLOYER_UID,
    FakeHost,
    make_installer,
    make_package,
    opener_for,
)

#: 替身模拟的 uv 托管解释器（真实 uv 的目录布局）。
MANAGED_CPYTHON = "cpython-3.12.16-linux-x86_64-gnu"
#: 替身模拟的虚拟环境里的入口脚本。
VENV_SCRIPT = "console-server"
#: 替身模拟的虚拟环境里的数据文件（凭据类，不该被设成可执行）。
VENV_DATA = "lib/python3.12/site-packages/demo/credentials.json"


def _mode(path: Path) -> int:
    return stat.S_IMODE(path.stat().st_mode)


# ---------------------------------------------------------------------------
# 真实文件权限正反例
# ---------------------------------------------------------------------------


def test_executable_grants_service_execute_only_to_executable_files(tmp_path: Path) -> None:
    """可执行文件对服务账号也可执行；数据文件保持不可执行。"""
    host = SystemHost()
    tree = tmp_path / "runtime"
    (tree / "bin").mkdir(parents=True)
    (tree / "lib").mkdir()
    program = tree / "bin" / "python3.12"
    program.write_text("#!/bin/sh\n", encoding="utf-8")
    program.chmod(0o700)
    data = tree / "lib" / "credentials.json"
    data.write_text("{}\n", encoding="utf-8")
    data.chmod(0o600)
    tree.chmod(0o700)

    host.make_world_readable(tree, executable=True)

    # 属主本来就带执行位：服务账号也要能执行。
    assert _mode(program) & 0o111 == 0o111
    # 数据文件不给执行位，只给读权限。
    assert _mode(data) & 0o111 == 0
    assert _mode(data) & 0o044 == 0o044


def test_default_widening_does_not_grant_execute(tmp_path: Path) -> None:
    """默认口径（只放开读）不扩大执行权限：执行位只给受信运行时与虚拟环境。"""
    host = SystemHost()
    tree = tmp_path / "payload"
    tree.mkdir()
    program = tree / "install.py"
    program.write_text("#!/usr/bin/python3 -I\n", encoding="utf-8")
    program.chmod(0o700)

    host.make_world_readable(tree)

    assert _mode(program) & 0o111 == 0o100


def test_widening_never_grants_write_or_privileged_bits(tmp_path: Path) -> None:
    """任何口径都不给组/其他写位，也不放开 setuid/setgid 特权位。"""
    host = SystemHost()
    tree = tmp_path / "runtime"
    tree.mkdir()
    program = tree / "tool"
    program.write_text("x\n", encoding="utf-8")
    program.chmod(0o6755)
    data = tree / "data"
    data.write_text("x\n", encoding="utf-8")
    data.chmod(0o666)

    host.make_world_readable(tree, executable=True)

    # 补执行位时不留 setuid/setgid：世界可执行的特权文件就是提权路径。
    assert _mode(program) & 0o6000 == 0
    assert _mode(program) & 0o022 == 0
    assert _mode(data) & 0o022 == 0
    assert _mode(data) & 0o6000 == 0


def test_executable_widening_does_not_modify_external_target(tmp_path: Path) -> None:
    """树外链接的目标（系统解释器）只校验可信度，不改它的权限。"""
    system_python = Path("/usr/bin/python3")
    if not system_python.exists():  # pragma: no cover - 宿主没有系统 Python 时跳过
        pytest.skip("宿主缺少 /usr/bin/python3")
    before = stat.S_IMODE(system_python.stat().st_mode)
    host = SystemHost()
    tree = tmp_path / "venv"
    (tree / "bin").mkdir(parents=True)
    (tree / "bin" / "python").symlink_to(system_python)
    (tree / "bin" / "tool").write_text("x\n", encoding="utf-8")
    (tree / "bin" / "tool").chmod(0o700)

    host.make_world_readable(tree, executable=True)

    assert stat.S_IMODE(system_python.stat().st_mode) == before
    assert (tree / "bin" / "python").is_symlink()


def test_executable_widening_keeps_internal_symlink_target_executable(tmp_path: Path) -> None:
    """树内链接（lib64 -> lib）：真实目标同样放开执行位，链接本身不改。"""
    host = SystemHost()
    tree = tmp_path / "runtime"
    (tree / "lib").mkdir(parents=True)
    target = tree / "lib" / "tool"
    target.write_text("x\n", encoding="utf-8")
    target.chmod(0o700)
    (tree / "lib64").symlink_to("lib")

    host.make_world_readable(tree, executable=True)

    assert _mode(target) & 0o111 == 0o111
    assert (tree / "lib64").is_symlink()


# ---------------------------------------------------------------------------
# FakeHost 模拟解释器与虚拟环境
# ---------------------------------------------------------------------------


class RuntimeHost(FakeHost):
    """FakeHost 之上模拟 uv 托管的 Python 与虚拟环境（umask 077 口径）。

    真实 uv 在 ``umask 077`` 下把托管解释器与虚拟环境里的可执行文件落成
    0700、数据文件落成 0600；这里照此复刻，让安装流程面对同一现场。
    """

    def run(self, argv, *, env=None, cwd=None, stdin=None, check=False):  # type: ignore[override]
        result = super().run(argv, env=env, cwd=cwd, stdin=stdin, check=check)
        if result.ok and argv and Path(argv[0]).name == "uv" and cwd is not None:
            self._materialize_runtime(Path(cwd), dict(env or {}))
        return result

    def _materialize_runtime(self, apps: Path, env: dict[str, str]) -> None:
        python_root = env.get("UV_PYTHON_INSTALL_DIR")
        if python_root:
            runtime = Path(python_root) / MANAGED_CPYTHON
            (runtime / "bin").mkdir(parents=True, exist_ok=True)
            interpreter = runtime / "bin" / "python3.12"
            interpreter.write_text("#!/bin/sh\n", encoding="utf-8")
            interpreter.chmod(0o700)
            alias = Path(python_root) / "cpython-3.12-linux-x86_64-gnu"
            if not alias.exists():
                alias.symlink_to(MANAGED_CPYTHON)
        venv = apps / ".venv"
        (venv / "bin").mkdir(parents=True, exist_ok=True)
        script = venv / "bin" / VENV_SCRIPT
        script.write_text("#!/bin/sh\n", encoding="utf-8")
        script.chmod(0o700)
        data = venv / VENV_DATA
        data.parent.mkdir(parents=True, exist_ok=True)
        data.write_text("{}\n", encoding="utf-8")
        data.chmod(0o600)
        link = venv / "bin" / "python"
        if not link.exists():
            # 真实 uv 的 bin/python 指向托管解释器；此处指向系统解释器，
            # 避免测试依赖 root 属主的树外目标。
            system_python = Path("/usr/bin/python3")
            if system_python.exists():
                link.symlink_to(system_python)


def _runtime_paths(installer: Any) -> tuple[Path, Path, Path, Path]:
    """返回（托管解释器、虚拟环境入口脚本、虚拟环境数据文件、虚拟环境目录）。"""
    install_root = installer.install_root
    interpreter = install_root / "python" / MANAGED_CPYTHON / "bin" / "python3.12"
    venv = install_root / "versions" / installer._load_state_or_none().current_version / "apps" / ".venv"
    return interpreter, venv / "bin" / VENV_SCRIPT, venv / VENV_DATA, venv


def _installed_version(installer: Any) -> str:
    """当前已安装版本号（跟随安装器状态，不写死字面量）。"""
    state = installer._load_state_or_none()
    assert state is not None and state.current_version
    return state.current_version


def _next_version(version: str) -> str:
    """给定版本的下一个版本号（升级目标，不写死字面量）。"""
    major, minor, patch = version.split(".")
    return f"{major}.{minor}.{int(patch) + 1}"


def _package_identity(package: Path) -> tuple[str, str]:
    """读安装包里的版本号与构建标识（不写死字面量）。"""
    version = package.joinpath("VERSION").read_text(encoding="utf-8").strip()
    build = package.joinpath("BUILD").read_text(encoding="utf-8").strip()
    return version, build


def _upgrade_installer(
    tmp_path: Path,
    installer: Any,
    host: Any,
    core: Any,
) -> tuple[Any, str, str]:
    """造一个升级到下一版本的安装器，返回（安装器、目标版本、构建标识）。

    升级包另起一个目录：``make_package`` 固定写到 ``<root>/package``，
    共用目录会把基线安装包覆盖掉。
    """
    base = _installed_version(installer)
    target = _next_version(base)
    build = "def5678"
    package = make_package(tmp_path / "upgrade", version=target, build=build)
    upgraded = make_installer(tmp_path, package=package, host=host, core=core)
    upgraded.health_opener = opener_for({"status": "ok", "version": target, "build": build})
    return upgraded, target, build


def test_install_makes_runtime_and_venv_executable_for_service_account(tmp_path: Path) -> None:
    """安装后：托管解释器与虚拟环境入口脚本服务账号可执行，数据文件不可执行。"""
    installer = make_installer(tmp_path, host=RuntimeHost())
    installer.install()

    interpreter, script, data, _venv = _runtime_paths(installer)
    assert interpreter.is_file()
    assert _mode(interpreter) & 0o111 == 0o111
    assert _mode(interpreter) & 0o022 == 0
    assert _mode(script) & 0o111 == 0o111
    assert _mode(data) & 0o111 == 0
    assert _mode(data) & 0o022 == 0


def test_reinstall_repairs_degraded_permissions_without_resync(tmp_path: Path) -> None:
    """重复安装（复用已有虚拟环境）：把 0744 的解释器修回可执行，且不重复 uv sync。"""
    installer = make_installer(tmp_path, host=RuntimeHost())
    installer.install()
    interpreter, script, _data, _venv = _runtime_paths(installer)
    # 模拟旧安装器留下的现场：只可读、不可执行。
    interpreter.chmod(0o744)
    script.chmod(0o744)
    uv_calls = len([call for call in installer.host.commands if call[0][0] == "uv"])

    again = make_installer(tmp_path, host=installer.host, core=installer.fake_core)  # type: ignore[attr-defined]
    again.install()

    assert len([call for call in installer.host.commands if call[0][0] == "uv"]) == uv_calls
    assert _mode(interpreter) & 0o111 == 0o111
    assert _mode(script) & 0o111 == 0o111


def test_upgrade_makes_new_version_venv_executable(tmp_path: Path) -> None:
    """升级到新版本：新版本的虚拟环境同样对服务账号可执行。"""
    installer = make_installer(tmp_path, host=RuntimeHost())
    installer.install()
    upgraded, target, _build = _upgrade_installer(
        tmp_path, installer, installer.host, installer.fake_core
    )

    upgraded.upgrade()

    venv = tmp_path / "opt" / str(DEPLOYER_UID) / "versions" / target / "apps" / ".venv"
    assert _mode(venv / "bin" / VENV_SCRIPT) & 0o111 == 0o111
    assert _mode(venv / VENV_DATA) & 0o111 == 0


def test_rollback_repairs_previous_version_runtime(tmp_path: Path) -> None:
    """回退到旧版本：旧版本虚拟环境的执行位被修好（回退复用路径）。"""
    installer = make_installer(tmp_path, host=RuntimeHost())
    installer.install()
    base = _installed_version(installer)
    upgraded, _target, _build = _upgrade_installer(
        tmp_path, installer, installer.host, installer.fake_core
    )
    upgraded.upgrade()

    install_root = tmp_path / "opt" / str(DEPLOYER_UID)
    old_script = install_root / "versions" / base / "apps" / ".venv" / "bin" / VENV_SCRIPT
    old_interpreter = install_root / "python" / MANAGED_CPYTHON / "bin" / "python3.12"
    old_script.chmod(0o744)
    old_interpreter.chmod(0o744)

    rolled = make_installer(
        tmp_path, package=installer.package_root, host=installer.host, core=installer.fake_core  # type: ignore[attr-defined]
    )
    base_version, base_build = _package_identity(Path(installer.package_root))
    rolled.health_opener = opener_for({"status": "ok", "version": base_version, "build": base_build})
    rolled.rollback()

    assert _mode(old_script) & 0o111 == 0o111
    assert _mode(old_interpreter) & 0o111 == 0o111


def test_token_permissions_unchanged_by_runtime_widening(tmp_path: Path) -> None:
    """执行位修复不碰令牌与配置：令牌仍是 0600，配置仍是 0644。"""
    installer = make_installer(tmp_path, host=RuntimeHost())
    installer.install()

    token = tmp_path / "data" / "console" / "console-token.json"
    config = tmp_path / "opt" / str(DEPLOYER_UID) / "etc" / "config.json"
    assert _mode(token) == 0o600
    assert _mode(config) == 0o644
    assert json.loads(token.read_text(encoding="utf-8"))["token"].startswith("sbx_")


def test_installed_runtime_is_not_world_writable(tmp_path: Path) -> None:
    """整棵受信运行时与虚拟环境都不给组/其他写位。"""
    installer = make_installer(tmp_path, host=RuntimeHost())
    installer.install()
    interpreter, script, data, venv = _runtime_paths(installer)

    for path in (interpreter, script, data, venv):
        assert _mode(path) & 0o022 == 0, f"{path} 可被组/其他用户写：{oct(_mode(path))}"


def test_umask_strict_environment_installs_with_executable_runtime(tmp_path: Path) -> None:
    """安装脚本以 umask 077 运行时，安装照样成功且运行时可执行。"""
    previous = os.umask(0o077)
    try:
        installer = make_installer(tmp_path, host=RuntimeHost())
        installer.install()
    finally:
        os.umask(previous)

    interpreter, script, _data, _venv = _runtime_paths(installer)
    assert _mode(interpreter) & 0o111 == 0o111
    assert _mode(script) & 0o111 == 0o111


# ---------------------------------------------------------------------------
# 同版本升级：补权限、保服务在跑、健康检查不放水
# ---------------------------------------------------------------------------


def test_same_version_upgrade_repairs_permissions_and_starts_service(tmp_path: Path) -> None:
    """同版本升级遇已装载荷：补执行权限、拉起停掉的服务，且不重跑 uv sync。"""
    installer = make_installer(tmp_path, host=RuntimeHost())
    installer.install()
    interpreter, script, _data, _venv = _runtime_paths(installer)
    # 模拟旧安装器留下的现场：只可读、不可执行。
    interpreter.chmod(0o744)
    script.chmod(0o744)
    unit = f"sandbox-console@{DEPLOYER_UID}.service"
    installer.host.services[unit]["active"] = False
    uv_calls = len([call for call in installer.host.commands if call[0][0] == "uv"])

    again = make_installer(tmp_path, host=installer.host, core=installer.fake_core)  # type: ignore[attr-defined]
    summary = again.upgrade()

    assert summary["version"] == _installed_version(installer)
    assert _mode(interpreter) & 0o111 == 0o111
    assert _mode(script) & 0o111 == 0o111
    assert installer.host.services[unit]["active"] is True
    # 不重跑 uv sync：已装载荷直接复用。
    assert len([call for call in installer.host.commands if call[0][0] == "uv"]) == uv_calls


def test_upgrade_repairs_previous_version_runtime_for_later_rollback(tmp_path: Path) -> None:
    """升级前修好**当前版本**的运行时：升级失败回退（或日后回退到旧版）时旧服务起得来。

    回退到旧版会执行旧版自带的安装逻辑（旧版不修执行位）：旧版能不能
    起来，取决于共享运行时与旧版本虚拟环境是否已被新版修好。
    """
    installer = make_installer(tmp_path, host=RuntimeHost())
    installer.install()
    base = _installed_version(installer)
    install_root = tmp_path / "opt" / str(DEPLOYER_UID)
    old_script = install_root / "versions" / base / "apps" / ".venv" / "bin" / VENV_SCRIPT
    old_interpreter = install_root / "python" / MANAGED_CPYTHON / "bin" / "python3.12"
    old_script.chmod(0o744)
    old_interpreter.chmod(0o744)

    upgraded, _target, _build = _upgrade_installer(tmp_path, installer, installer.host, installer.fake_core)
    upgraded.upgrade()

    # 共享运行时（uv 托管的解释器）与旧版本虚拟环境都被修好。
    assert _mode(old_interpreter) & 0o111 == 0o111
    assert _mode(old_script) & 0o111 == 0o111


# ---------------------------------------------------------------------------
# 收紧口径：失败一律上抛、特权位收敛
# ---------------------------------------------------------------------------


def test_permission_widening_fails_closed_when_tree_cannot_be_walked(tmp_path: Path) -> None:
    """目录遍历失败必须报错：漏掉一部分树等于修复看起来成功、服务照样起不来。"""
    if os.geteuid() == 0:  # pragma: no cover - root 能穿过任何目录权限
        pytest.skip("root 读权限不受限，无法复现遍历失败")
    host = SystemHost()
    tree = tmp_path / "runtime"
    (tree / "locked").mkdir(parents=True)
    (tree / "locked" / "tool").write_text("x\n", encoding="utf-8")
    (tree / "locked").chmod(0o000)
    try:
        with pytest.raises(HostError, match="遍历失败"):
            host.make_world_readable(tree, executable=True)
    finally:
        (tree / "locked").chmod(0o755)


def test_special_bits_are_converged_by_permission_widening(tmp_path: Path) -> None:
    """setuid/setgid/sticky 一律收敛：特权位不能留在服务账号能碰到的文件上。"""
    host = SystemHost()
    tree = tmp_path / "runtime"
    tree.mkdir()
    program = tree / "tool"
    program.write_text("x\n", encoding="utf-8")
    program.chmod(0o6755)
    data = tree / "data"
    data.write_text("x\n", encoding="utf-8")
    data.chmod(0o4644)
    directory = tree / "lib"
    directory.mkdir()
    directory.chmod(0o2755)

    host.make_world_readable(tree, executable=True)

    assert _mode(program) & 0o7000 == 0
    assert _mode(data) & 0o7000 == 0
    assert _mode(directory) & 0o6000 == 0
