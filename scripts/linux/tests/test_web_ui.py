"""网页控制台同端口自托管的安装器单测（无 root、无网络、无真实系统调用）。

覆盖：

- 开关语义：首次默认 on、``--web-ui off|on`` 显式切换、配置持久化；
- 跨命令保留：升级、回退、卸载后重装、失败回滚都不丢开关；
- 产物落地：每一版 ``versions/<版本>/frontend/dist`` 受信只读、拒绝符号链接；
- 服务环境：开启时注入 ``SANDBOX_CONSOLE_DIST`` 绝对路径，关闭时清掉；
- 入口自检：开启时入口必须带后端插入的托管标记，关闭时入口必须是 404，
  产物或入口缺失都不许「假成功」；
- 摘要入口：通配地址换真实 IP、IPv6 加方括号、令牌不打印。
"""

from __future__ import annotations

import json
import os
import shutil
import stat
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest

TESTS_DIR = Path(__file__).resolve().parent
LINUX_SCRIPTS = TESTS_DIR.parent
for entry in (str(TESTS_DIR), str(LINUX_SCRIPTS)):
    if entry not in sys.path:
        sys.path.insert(0, entry)

from lifecycle import (  # noqa: E402
    CONSOLE_DIST_ENV,
    LAUNCHER_SOURCE,
    InstallError,
    access_entry,
)
from sysops import CommandResult  # noqa: E402
from test_lifecycle_install import (  # noqa: E402
    DEPLOYER_UID,
    FakeCore,
    FakeHost,
    index_opener_for,
    make_installer,
    make_package,
    not_found_index_opener,
    opener_for,
)

UNIT_NAME = f"sandbox-console@{DEPLOYER_UID}.service"


def _installer(tmp_path: Path, **kwargs: Any):
    """构造安装器：网页控制台为关时，入口按 404 应答（纯 API 形态）。

    开关没显式给时，看已持久化的配置：存量开关是关的，入口就按 404 应答。
    """
    installer = make_installer(tmp_path, **kwargs)
    web_ui = kwargs.get("web_ui")
    if web_ui is None:
        config_path = tmp_path / "opt" / str(DEPLOYER_UID) / "etc" / "config.json"
        if config_path.exists():
            web_ui = json.loads(config_path.read_text(encoding="utf-8")).get("web_ui", True)
    if web_ui is False:
        installer.index_opener = not_found_index_opener()
    return installer


def _config(tmp_path: Path) -> dict[str, Any]:
    path = tmp_path / "opt" / str(DEPLOYER_UID) / "etc" / "config.json"
    return json.loads(path.read_text(encoding="utf-8"))


def _state(tmp_path: Path) -> dict[str, Any]:
    path = tmp_path / "opt" / str(DEPLOYER_UID) / "etc" / "state.json"
    return json.loads(path.read_text(encoding="utf-8"))


def _dist_dir(tmp_path: Path, version: str = "0.7.0") -> Path:
    return tmp_path / "opt" / str(DEPLOYER_UID) / "versions" / version / "frontend" / "dist"


# --------------------------------------------------------------------- 开关


def test_first_install_defaults_to_web_ui_on(tmp_path: Path) -> None:
    """首次安装默认开网页控制台，并把开关写进配置。"""
    installer = _installer(tmp_path)
    summary = installer.install()

    assert _config(tmp_path)["web_ui"] is True
    assert summary["web_ui"] is True
    assert summary["web_ui_url"] == summary["url"]


def test_install_with_web_ui_off_persists_the_switch(tmp_path: Path) -> None:
    """显式关掉网页控制台：配置里落盘 false。"""
    installer = _installer(tmp_path, web_ui=False)
    summary = installer.install()

    assert _config(tmp_path)["web_ui"] is False
    assert summary["web_ui"] is False
    assert summary["web_ui_url"] == ""


def test_same_version_reinstall_toggles_the_switch_and_restarts(tmp_path: Path) -> None:
    """同版本重装可以来回切开关；环境变量是启动时注入的，必须重启服务。"""
    installer = _installer(tmp_path)
    installer.install()

    off = _installer(tmp_path, host=installer.host, core=installer.fake_core, web_ui=False)  # type: ignore[attr-defined]
    off.install()
    assert _config(tmp_path)["web_ui"] is False
    assert ("restart", UNIT_NAME) in installer.host.systemctl_calls

    on = _installer(tmp_path, host=installer.host, core=installer.fake_core, web_ui=True)  # type: ignore[attr-defined]
    on.install()
    assert _config(tmp_path)["web_ui"] is True
    assert ("restart", UNIT_NAME) in installer.host.systemctl_calls


def test_reinstall_without_the_flag_keeps_the_switch(tmp_path: Path) -> None:
    """不传 --web-ui 时沿用配置里的值，不动服务。"""
    installer = _installer(tmp_path, web_ui=False)
    installer.install()

    again = _installer(tmp_path, host=installer.host, core=installer.fake_core)  # type: ignore[attr-defined]
    summary = again.install()

    assert _config(tmp_path)["web_ui"] is False
    assert summary["web_ui"] is False
    assert ("restart", UNIT_NAME) not in installer.host.systemctl_calls


def test_upgrade_keeps_the_web_ui_switch(tmp_path: Path) -> None:
    """升级保留开关：不传 --web-ui 就不改。"""
    installer = _installer(tmp_path, web_ui=False)
    installer.install()

    package = make_package(tmp_path, version="0.8.0", build="def5678")
    upgraded = _installer(
        tmp_path,
        package=package,
        host=installer.host,
        core=installer.fake_core,  # type: ignore[attr-defined]
        web_ui=False,
    )
    upgraded.health_opener = opener_for({"status": "ok", "version": "0.8.0", "build": "def5678"})
    upgraded.upgrade()

    assert _state(tmp_path)["current_version"] == "0.8.0"
    assert _config(tmp_path)["web_ui"] is False


def test_rollback_keeps_the_web_ui_switch(tmp_path: Path) -> None:
    """回退保留开关。"""
    installer = _installer(tmp_path, web_ui=False)
    installer.install()

    package = make_package(tmp_path, version="0.8.0", build="def5678")
    upgraded = _installer(
        tmp_path,
        package=package,
        host=installer.host,
        core=installer.fake_core,  # type: ignore[attr-defined]
    )
    upgraded.health_opener = opener_for({"status": "ok", "version": "0.8.0", "build": "def5678"})
    upgraded.upgrade()

    rolled = _installer(
        tmp_path,
        package=make_package(tmp_path, version="0.7.0", build="abc1234"),
        host=installer.host,
        core=installer.fake_core,  # type: ignore[attr-defined]
    )
    rolled.health_opener = opener_for({"status": "ok", "version": "0.7.0", "build": "abc1234"})
    rolled.rollback()

    assert _state(tmp_path)["current_version"] == "0.7.0"
    assert _config(tmp_path)["web_ui"] is False


def test_reinstall_after_uninstall_restores_the_web_ui_switch(tmp_path: Path) -> None:
    """卸载后重装：开关随配置一起恢复。"""
    installer = _installer(tmp_path, web_ui=False)
    installer.install()
    installer.uninstall()

    again = _installer(tmp_path, host=installer.host, core=installer.fake_core)  # type: ignore[attr-defined]
    again.install()

    assert _config(tmp_path)["web_ui"] is False


def test_failed_first_install_leaves_no_switch_behind(tmp_path: Path) -> None:
    """首装失败：配置不落盘，开关不会漏进下一次安装。"""
    host = FakeHost()
    core = FakeCore()
    installer = _installer(tmp_path, host=host, core=core)
    host.uv_result = CommandResult(1, "", "resolution failed")

    with pytest.raises(InstallError):
        installer.install()

    assert not (tmp_path / "opt" / str(DEPLOYER_UID) / "etc" / "config.json").exists()


def test_failed_upgrade_restores_the_web_ui_switch(tmp_path: Path) -> None:
    """升级失败回滚：开关回到升级前的值。"""
    installer = _installer(tmp_path, web_ui=False)
    installer.install()

    package = make_package(tmp_path, version="0.8.0", build="def5678")
    upgraded = _installer(
        tmp_path,
        package=package,
        host=installer.host,
        core=installer.fake_core,  # type: ignore[attr-defined]
        web_ui=True,
    )
    upgraded.health_opener = opener_for({"status": "ok", "version": "0.8.0", "build": "wrong"})

    with pytest.raises(InstallError):
        upgraded.upgrade()

    assert _config(tmp_path)["web_ui"] is False
    assert _state(tmp_path)["current_version"] == "0.7.0"


# --------------------------------------------------------------------- 产物


def test_frontend_dist_is_placed_readonly_in_the_version_directory(tmp_path: Path) -> None:
    """每一版都有一份受信只读的静态产物：目录 0555、文件 0444、无符号链接。"""
    installer = _installer(tmp_path)
    installer.install()

    dist = _dist_dir(tmp_path)
    assert (dist / "index.html").is_file()
    assert (dist / "assets" / "app.js").is_file()

    for path in [dist, dist / "assets"]:
        assert stat.S_IMODE(path.stat().st_mode) == 0o555
    for path in [dist / "index.html", dist / "assets" / "app.js"]:
        assert stat.S_IMODE(path.stat().st_mode) == 0o444
    # 服务账号要能读与穿越：其它用户有读与执行位。
    assert stat.S_IMODE((dist / "index.html").stat().st_mode) & 0o004
    assert stat.S_IMODE(dist.stat().st_mode) & 0o001
    # 树内不得有符号链接（禁止穿透）。
    for current, dirnames, filenames in os.walk(dist):
        for name in list(dirnames) + list(filenames):
            assert not (Path(current) / name).is_symlink()


def test_symlink_inside_frontend_dist_is_rejected(tmp_path: Path) -> None:
    """产物里的符号链接一律拒绝：静态站不能穿透到树外。"""
    package = make_package(tmp_path)
    secret = tmp_path / "secret.txt"
    secret.write_text("top secret\n", encoding="utf-8")
    (package / "frontend" / "dist" / "escape.txt").symlink_to(secret)

    installer = _installer(tmp_path, package=package)
    with pytest.raises(InstallError, match="符号链接"):
        installer.install()

    assert not _dist_dir(tmp_path).exists()


def test_missing_frontend_dist_fails_when_web_ui_is_on(tmp_path: Path) -> None:
    """开关为 on 而产物缺失：安装失败，不许假成功。"""
    package = make_package(tmp_path)
    shutil.rmtree(package / "frontend")

    installer = _installer(tmp_path, package=package)
    with pytest.raises(InstallError, match="产物缺失"):
        installer.install()

    assert not (tmp_path / "opt" / str(DEPLOYER_UID) / "versions" / "0.7.0").exists()


def test_every_installed_version_keeps_its_own_dist(tmp_path: Path) -> None:
    """升级后每一版都有自己的静态产物：回退到哪一版都拿得到。"""
    installer = _installer(tmp_path)
    installer.install()

    package = make_package(tmp_path, version="0.8.0", build="def5678")
    upgraded = _installer(
        tmp_path,
        package=package,
        host=installer.host,
        core=installer.fake_core,  # type: ignore[attr-defined]
    )
    upgraded.health_opener = opener_for({"status": "ok", "version": "0.8.0", "build": "def5678"})
    upgraded.upgrade()

    assert (_dist_dir(tmp_path, "0.7.0") / "index.html").is_file()
    assert (_dist_dir(tmp_path, "0.8.0") / "index.html").is_file()


def test_missing_frontend_dist_is_tolerated_when_web_ui_is_off(tmp_path: Path) -> None:
    """开关为 off 时产物可有可无：装成纯 API 形态并给出提示。"""
    package = make_package(tmp_path)
    shutil.rmtree(package / "frontend")

    installer = _installer(tmp_path, package=package, web_ui=False)
    summary = installer.install()

    assert summary["status"] == "installed"
    assert summary["web_ui"] is False
    assert any("没有网页控制台静态产物" in warning for warning in summary["warnings"])


# ----------------------------------------------------------------- 服务环境


def _run_launcher(tmp_path: Path, web_ui: bool | None, with_dist: bool = True) -> list[str]:
    """跑一次固定路径启动器，返回它打印的环境变量。"""
    install_root = tmp_path / "opt" / str(DEPLOYER_UID)
    (install_root / "etc").mkdir(parents=True, exist_ok=True)
    (install_root / "versions" / "0.7.0" / "apps" / ".venv" / "bin").mkdir(parents=True, exist_ok=True)
    (install_root / "etc" / "state.json").write_text(
        json.dumps({"current_version": "0.7.0"}), encoding="utf-8"
    )
    config: dict[str, Any] = {"host": "0.0.0.0"}
    if web_ui is not None:
        config["web_ui"] = web_ui
    (install_root / "etc" / "config.json").write_text(json.dumps(config), encoding="utf-8")
    (install_root / "versions" / "0.7.0" / "BUILD").write_text("abc1234\n", encoding="utf-8")
    if with_dist:
        dist = install_root / "versions" / "0.7.0" / "frontend" / "dist"
        dist.mkdir(parents=True, exist_ok=True)
        (dist / "index.html").write_text("<html></html>\n", encoding="utf-8")
    fake_python = install_root / "versions" / "0.7.0" / "apps" / ".venv" / "bin" / "python"
    fake_python.write_text(
        "#!/usr/bin/python3\n"
        "import os\n"
        "print(os.environ.get('SANDBOX_CONSOLE_DIST', ''))\n",
        encoding="utf-8",
    )
    fake_python.chmod(0o755)

    launcher = install_root / "bin" / "sandbox-console"
    launcher.parent.mkdir(parents=True, exist_ok=True)
    launcher.write_text(LAUNCHER_SOURCE, encoding="utf-8")
    launcher.chmod(0o755)

    result = subprocess.run(
        ["/usr/bin/python3", "-I", str(launcher)],
        capture_output=True,
        text=True,
        env={"PATH": os.environ.get("PATH", "")},
        check=False,
    )
    assert result.returncode == 0, result.stderr
    return result.stdout.splitlines()


def test_launcher_injects_the_console_dist_path_when_enabled(tmp_path: Path) -> None:
    """开关为 on：服务拿到产物目录的绝对路径。"""
    lines = _run_launcher(tmp_path, True)
    expected = str(tmp_path / "opt" / str(DEPLOYER_UID) / "versions" / "0.7.0" / "frontend" / "dist")
    assert lines == [expected]
    assert Path(lines[0]).is_absolute()
    # 环境变量名是安装器与后端之间的契约，两边必须一致。
    assert CONSOLE_DIST_ENV in LAUNCHER_SOURCE
    assert CONSOLE_DIST_ENV == "SANDBOX_CONSOLE_DIST"


def test_launcher_clears_the_console_dist_when_disabled(tmp_path: Path) -> None:
    """开关为 off：变量不存在（不是空串，是没有）。"""
    lines = _run_launcher(tmp_path, False)
    assert lines == [""]


def test_launcher_without_the_key_keeps_the_service_startable(tmp_path: Path) -> None:
    """老配置没有这个键：按默认开启处理，产物路径照样交给后端。"""
    lines = _run_launcher(tmp_path, None, with_dist=False)
    expected = str(tmp_path / "opt" / str(DEPLOYER_UID) / "versions" / "0.7.0" / "frontend" / "dist")
    assert lines == [expected]


def test_launcher_keeps_the_service_alive_when_the_product_is_missing(tmp_path: Path) -> None:
    """产物缺失不拖死服务：启动器照样拉起后端，由后端自己降级。"""
    lines = _run_launcher(tmp_path, True, with_dist=False)
    expected = str(tmp_path / "opt" / str(DEPLOYER_UID) / "versions" / "0.7.0" / "frontend" / "dist")
    assert lines == [expected]


# ----------------------------------------------------------------- 入口自检


def test_install_fails_when_the_index_has_no_hosting_meta(tmp_path: Path) -> None:
    """入口能打开但没有后端插入的托管标记：不算装好。"""
    installer = _installer(tmp_path)
    installer.index_opener = index_opener_for("<html><head></head><body></body></html>")

    with pytest.raises(InstallError, match="托管标记"):
        installer.install()


def test_install_fails_when_the_index_is_not_reachable(tmp_path: Path) -> None:
    """开关为 on 而入口 404：不算装好。"""
    installer = _installer(tmp_path)
    installer.index_opener = not_found_index_opener()

    with pytest.raises(InstallError, match="入口不可访问"):
        installer.install()


def test_install_fails_when_the_console_is_still_hosted_while_disabled(tmp_path: Path) -> None:
    """开关为 off 而网页控制台仍在托管：开关没生效，不算装好。"""
    installer = _installer(tmp_path, web_ui=False)
    installer.index_opener = index_opener_for()

    with pytest.raises(InstallError, match="仍在托管网页控制台"):
        installer.install()


def test_install_warns_when_the_root_path_is_a_backend_landing_page(tmp_path: Path) -> None:
    """开关为 off 且根路径是后端自己的落地页：只提示，不阻断安装。"""
    installer = _installer(tmp_path, web_ui=False)
    installer.index_opener = index_opener_for("<html><body>API</body></html>")

    summary = installer.install()
    assert summary["status"] == "installed"
    assert any("仍返回 200" in warning for warning in summary["warnings"])


def test_install_succeeds_when_disabled_and_the_index_is_404(tmp_path: Path) -> None:
    """开关为 off 且入口 404：装成纯 API 形态。"""
    installer = _installer(tmp_path, web_ui=False)
    installer.index_opener = not_found_index_opener()

    summary = installer.install()
    assert summary["status"] == "installed"
    assert summary["web_ui"] is False


def test_index_meta_detection_is_tolerant_to_attribute_order() -> None:
    """托管标记按属性判定：属性顺序与引号形式不影响结论。"""
    from health import has_sandbox_hosting_meta

    assert has_sandbox_hosting_meta('<meta name="sandbox-hosting" content="self">')
    assert has_sandbox_hosting_meta("<meta content='self' name='sandbox-hosting'>")
    assert has_sandbox_hosting_meta('<META NAME="sandbox-hosting" CONTENT="self">')
    assert not has_sandbox_hosting_meta('<meta name="sandbox-hosting" content="other">')
    assert not has_sandbox_hosting_meta('<meta name="other" content="self">')
    assert not has_sandbox_hosting_meta("<html></html>")


# --------------------------------------------------------------- 摘要与入口


def test_access_entry_uses_a_real_address_for_the_wildcard_host(monkeypatch) -> None:
    """通配监听地址不是可访问地址：摘要给真实 IP，并说明监听范围。"""
    monkeypatch.setattr("lifecycle.local_addresses", lambda: ["192.168.1.10", "fd00::1"])
    url, notes = access_entry("0.0.0.0", 28642)
    assert url == "http://192.168.1.10:28642"
    assert any("全部网卡" in note for note in notes)
    assert any("fd00::1" in note for note in notes)


def test_access_entry_brackets_ipv6_hosts(monkeypatch) -> None:
    """IPv6 字面量要加方括号。"""
    monkeypatch.setattr("lifecycle.local_addresses", lambda: [])
    url, _notes = access_entry("::1", 28642)
    assert url == "http://[::1]:28642"


def test_summary_reports_the_bind_address_and_never_the_token(tmp_path: Path) -> None:
    """摘要给出监听地址与访问入口；令牌只给查看命令。"""
    installer = _installer(tmp_path)
    summary = installer.install()

    token = json.loads(
        (tmp_path / "data" / "console" / "console-token.json").read_text(encoding="utf-8")
    )["token"]
    assert token not in json.dumps(summary, ensure_ascii=False)
    assert summary["token_command"].startswith("sudo cat ")
    assert summary["bind"].endswith(":28642")
