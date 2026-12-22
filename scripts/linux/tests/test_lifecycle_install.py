"""安装生命周期单测：无 root、无网络、无真实系统调用。

测试用 :class:`FakeHost` 替换全部宿主副作用（systemd、账号、sudoers、helper
RPC、容器、uv），用 :class:`FakeCore` 替换核心包的实例注册模块，因此可以在
临时目录里完整跑一遍安装、升级、回退、卸载，并核对：

- 失败只回滚本次创建的资源；
- 升级失败自动回退；
- 卸载保留可恢复数据；
- 端口冲突复用 ``register_instance`` 的分配结果；
- 令牌只输出安全查看命令，不输出明文；
- 不触碰其它实例的资源。
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from health import probe  # noqa: E402
from lifecycle import InstallError, Installer, Options  # noqa: E402
from sysops import CommandResult, HostError, SystemHost  # noqa: E402


class PortUnavailableError(Exception):
    """核心包的端口不可用异常（替身，与核心包同名）。"""

DEPLOYER_UID = 1001
OTHER_UID = 1002


# --------------------------------------------------------------------- 替身
class FakeHost(SystemHost):
    """把宿主副作用换成记录与内存状态；文件操作仍然走真实临时目录。"""

    def __init__(self) -> None:
        super().__init__()
        self.commands: list[tuple[list[str], dict[str, str], Path | None]] = []
        self.systemctl_calls: list[tuple[str, ...]] = []
        self.accounts: dict[str, dict[str, object]] = {}
        self.helper_calls: list[tuple[str, dict[str, Any]]] = []
        self.helper_responses: dict[str, dict[str, Any]] = {}
        self.containers: set[str] = set()
        self.container_labels: dict[str, dict[str, str]] = {}
        self.uv_result = CommandResult(0)
        self.visudo_ok = True
        self.ownership: dict[str, tuple[int, int]] = {}
        self.services: dict[str, dict[str, bool]] = {}

    # 身份：测试以 root 视角运行安装器逻辑。
    def euid(self) -> int:
        return 0

    def run(self, argv, *, env=None, cwd=None, stdin=None, check=False):  # type: ignore[override]
        argv = list(argv)
        self.commands.append((argv, dict(env or {}), cwd))
        if argv and Path(argv[0]).name == "uv":
            result = self.uv_result
            if result.ok and cwd is not None:
                # uv sync 成功后虚拟环境存在，模拟器补上这个目录。
                (Path(cwd) / ".venv" / "bin").mkdir(parents=True, exist_ok=True)
        elif len(argv) >= 5 and argv[:2] == ["docker", "inspect"]:
            name = argv[-1]
            labels = self.container_labels.get(name)
            result = CommandResult(0, json.dumps(labels)) if labels is not None else CommandResult(1, "", "No such object")
        else:
            result = CommandResult(0)
        if check and not result.ok:
            raise HostError(f"命令失败：{' '.join(argv)}：{result.describe()}")
        return result

    def systemctl(self, *args: str) -> CommandResult:
        self.systemctl_calls.append(args)
        return self._systemctl_apply(args)

    def _systemctl_apply(self, args: tuple[str, ...]) -> CommandResult:
        """模拟 systemd：跟踪单元的运行与启用状态。"""
        if not args or args[0] in ("daemon-reload", "reset-failed"):
            return CommandResult(0)
        action = args[0]
        unit = args[-1]
        state = self.services.setdefault(unit, {"active": False, "enabled": False})
        if action == "is-active":
            active = state["active"]
            return CommandResult(0 if active else 3, "active" if active else "inactive")
        if action == "is-enabled":
            enabled = state["enabled"]
            return CommandResult(0 if enabled else 1, "enabled" if enabled else "disabled")
        if action == "enable":
            state["enabled"] = True
            if "--now" in args:
                state["active"] = True
        elif action == "disable":
            state["enabled"] = False
        elif action == "start":
            state["active"] = True
        elif action == "stop":
            state["active"] = False
        elif action == "restart":
            state["active"] = True
        return CommandResult(0)

    def account(self, name: str) -> dict[str, object] | None:
        return self.accounts.get(name)

    def create_service_account(self, name: str, home: Path) -> int:
        uid = 30000 + len(self.accounts)
        self.accounts[name] = {"uid": uid, "gid": uid, "home": str(home), "shell": "/usr/sbin/nologin"}
        return uid

    def delete_service_account(self, name: str) -> None:
        self.accounts.pop(name, None)

    def validate_sudoers(self, path: Path) -> CommandResult:
        if not self.visudo_ok:
            return CommandResult(1, "", "syntax error")
        return CommandResult(0)

    def helper_call(self, helper: Path, service_uid: int, op: str, payload) -> dict:
        self.helper_calls.append((op, dict(payload)))
        return self.helper_responses.get(op, {"ok": True, "data": []})

    def stop_container(self, name: str) -> CommandResult:
        if name in self.containers:
            self.containers.discard(name)
            return CommandResult(0)
        return CommandResult(1, "", f"No such container: {name}")

    def chown(self, path: Path, uid: int, gid: int) -> None:
        # 测试不是 root，不能真的改属主；记录即可。
        self.ownership[str(path)] = (uid, gid)


class FailingHost(FakeHost):
    """在指定 systemctl 动作上抛出宿主错误，用于故障注入。"""

    def __init__(self, *, fail_on: str, error: Exception) -> None:
        super().__init__()
        self.fail_on = fail_on
        self.error = error

    def systemctl(self, *args: str) -> CommandResult:
        self.systemctl_calls.append(args)
        if args and args[0] == self.fail_on:
            raise self.error
        return self._systemctl_apply(args)


class FakeCore:
    """核心包实例注册模块的替身。"""

    def __init__(self, *, busy_ports: set[int] | None = None) -> None:
        self.busy_ports = set(busy_ports or ())
        self.port_owner: dict[int, int] = {}
        self.registrations: dict[int, SimpleNamespace] = {}
        self.calls: list[tuple] = []

    def register_instance(
        self,
        *,
        deployer_uid,
        service_uid,
        home,
        console_port,
        proxy_port,
        console_host: str | None = None,
        **kwargs,
    ):
        self.calls.append(("register", deployer_uid, console_host))
        port = int(console_port)
        while port in self.busy_ports:
            port += 1
        self.busy_ports.add(port)
        self.port_owner[port] = int(deployer_uid)
        config = SimpleNamespace(
            console_port=port,
            proxy_port=int(proxy_port),
            service_uid=int(service_uid),
            deployer_uid=int(deployer_uid),
            home=Path(home),
            instance_id=f"{int(deployer_uid):030d}",
            proxy_container_name=f"sandbox-platform-proxy-{int(deployer_uid)}",
        )
        self.registrations[int(deployer_uid)] = config
        return config

    def instance_for_deployer(self, deployer_uid: int):
        self.calls.append(("lookup", deployer_uid))
        config = self.registrations.get(int(deployer_uid))
        if config is None:
            raise RuntimeError(f"部署者 UID 没有唯一实例绑定：{deployer_uid}")
        return config

    def update_console_port(self, deployer_uid: int, console_port: int, host: str | None = None):
        self.calls.append(("port", deployer_uid, console_port, host))
        config = self.registrations[int(deployer_uid)]
        if config.console_port == int(console_port):
            # 与核心包一致：端口没变时直接返回，不做可用性判定。
            return config
        owner = self.port_owner.get(int(console_port))
        foreign = owner is not None and owner != int(deployer_uid)
        unowned_but_busy = owner is None and int(console_port) in self.busy_ports
        if foreign or unowned_but_busy:
            raise PortUnavailableError(f"控制台端口已被其它实例占用：{console_port}")
        config.console_port = int(console_port)
        return config

    def release_instance(self, deployer_uid: int, *, remove_home: bool = False) -> None:
        self.calls.append(("release", deployer_uid))
        config = self.registrations.pop(int(deployer_uid), None)
        if config is not None and remove_home:
            import shutil

            shutil.rmtree(Path(config.home), ignore_errors=True)


class FakeResponse:
    def __init__(self, payload: dict[str, Any], status: int = 200) -> None:
        self.status = status
        self._body = json.dumps(payload).encode("utf-8")

    def read(self) -> bytes:
        return self._body

    def __enter__(self) -> "FakeResponse":
        return self

    def __exit__(self, *args: object) -> bool:
        return False


def opener_for(payload: dict[str, Any], status: int = 200):
    def _open(request, timeout=None):  # noqa: ANN001 - 与 urllib 同形
        return FakeResponse(payload, status)

    return _open


def version_switching_opener(new_version: str, old_version: str, old_build: str):
    """健康应答替身：先报新版本（构建不符 → 升级健康检查失败），之后报旧版本。

    真实链路里升级失败后服务被回退到旧版本，``/api/health`` 随之报旧版本。
    固定只报一个版本的替身，会让「回退后旧服务是否健康」这道核对永远
    不成立（升级失败与回退失败被混成一件事）。
    """
    calls = {"count": 0}

    def _open(request, timeout=None):  # noqa: ANN001 - 与 urllib 同形
        calls["count"] += 1
        if calls["count"] == 1:
            return FakeResponse({"status": "ok", "version": new_version, "build": "wrong"})
        return FakeResponse({"status": "ok", "version": old_version, "build": old_build})

    return _open


class FakeIndexResponse:
    """网页控制台入口的替身响应。"""

    def __init__(self, body: str, status: int = 200) -> None:
        self.status = status
        self._body = body.encode("utf-8")

    def read(self, *_args: object) -> bytes:
        return self._body

    def __enter__(self) -> "FakeIndexResponse":
        return self

    def __exit__(self, *args: object) -> bool:
        return False


#: 后端插入的托管标记（安装器按属性判定，不按整串字面量）。
HOSTING_META = '<meta name="sandbox-hosting" content="self">'


def index_opener_for(body: str = HOSTING_META, status: int = 200):
    """入口探测替身：按请求路径返回固定响应。"""

    def _open(request, timeout=None):  # noqa: ANN001 - 与 urllib 同形
        return FakeIndexResponse(body, status)

    return _open


def not_found_index_opener():
    """入口探测替身：一律 404（网页控制台关闭时的形态）。"""

    def _open(request, timeout=None):  # noqa: ANN001 - 与 urllib 同形
        return FakeIndexResponse("not found", 404)

    return _open


# ------------------------------------------------------------------- 夹具
def make_package(root: Path, version: str = "0.7.0", build: str = "abc1234") -> Path:
    """构造一个最小的安装包（结构与真实发布物一致）。"""
    package = root / "package"
    (package / "apps" / "core" / "root").mkdir(parents=True, exist_ok=True)
    (package / "apps" / "core" / "src" / "sandbox_platform").mkdir(parents=True, exist_ok=True)
    (package / "apps" / "web" / "backend" / "src").mkdir(parents=True, exist_ok=True)
    (package / "scripts" / "linux").mkdir(parents=True, exist_ok=True)
    (package / "VERSION").write_text(f"{version}\n", encoding="utf-8")
    (package / "BUILD").write_text(f"{build}\n", encoding="utf-8")
    (package / "apps" / "core" / "pyproject.toml").write_text("[project]\nname='x'\n", encoding="utf-8")
    (package / "apps" / "core" / "root" / "sandbox-helper").write_text("#!/usr/bin/python3 -I\n", encoding="utf-8")
    (package / "apps" / "core" / "src" / "sandbox_platform" / "__init__.py").write_text("", encoding="utf-8")
    (package / "apps" / "web" / "backend" / "pyproject.toml").write_text("[project]\nname='y'\n", encoding="utf-8")
    (package / "scripts" / "linux" / "install.py").write_text("#!/usr/bin/python3 -I\n", encoding="utf-8")
    (package / "scripts" / "linux" / "lifecycle.py").write_text("# module\n", encoding="utf-8")
    # 网页控制台静态产物：与真实发布包一致（包根 frontend/dist/...）。
    (package / "frontend" / "dist" / "assets").mkdir(parents=True, exist_ok=True)
    (package / "frontend" / "dist" / "index.html").write_text(
        "<!doctype html><html><head>" + HOSTING_META + "</head><body></body></html>\n",
        encoding="utf-8",
    )
    (package / "frontend" / "dist" / "assets" / "app.js").write_text("console.log(1)\n", encoding="utf-8")
    return package


def make_installer(
    tmp_path: Path,
    *,
    package: Path | None = None,
    host: FakeHost | None = None,
    core: FakeCore | None = None,
    **options: Any,
) -> Installer:
    host = host or FakeHost()
    core = core or FakeCore()
    payload = package or make_package(tmp_path)
    merged = Options(
        deployer_uid=DEPLOYER_UID,
        install_root=str(tmp_path / "opt"),
        unit_dir=str(tmp_path / "systemd"),
        sudoers_dir=str(tmp_path / "sudoers.d"),
        data_root=str(tmp_path / "data"),
        **options,
    )
    installer = Installer(
        host,
        merged,
        env={},
        package_root=payload,
        health_opener=opener_for({"status": "ok", "version": "0.7.0", "build": "abc1234"}),
        index_opener=index_opener_for(),
    )
    installer._core = core  # 替换核心包实例模块，避免触碰真实宿主注册表
    installer.fake_core = core  # type: ignore[attr-defined]
    return installer


# ------------------------------------------------------------------- 用例
def test_install_creates_instance_resources_without_plaintext_token(tmp_path: Path) -> None:
    installer = make_installer(tmp_path)
    summary = installer.install()

    install_root = tmp_path / "opt" / str(DEPLOYER_UID)
    config = json.loads((install_root / "etc" / "config.json").read_text(encoding="utf-8"))
    state = json.loads((install_root / "etc" / "state.json").read_text(encoding="utf-8"))

    assert config["deployer_uid"] == DEPLOYER_UID
    assert config["host"] == "0.0.0.0"
    assert config["port"] == 28642
    assert config["data_root"] == str(tmp_path / "data")
    assert state["current_version"] == "0.7.0"
    assert state["installed_versions"] == ["0.7.0"]

    # 服务单元按部署者 UID 分片，且不授予宽泛权限。
    unit = (tmp_path / "systemd" / f"sandbox-console@{DEPLOYER_UID}.service").read_text(encoding="utf-8")
    assert f"User=sandbox-console-{DEPLOYER_UID}" in unit
    assert "NOPASSWD: ALL" not in unit
    assert "docker" not in unit.lower()

    # sudoers 只放行固定路径、空参数的受限 helper。
    sudoers = (tmp_path / "sudoers.d" / f"sandbox-console-{DEPLOYER_UID}").read_text(encoding="utf-8")
    assert sudoers.startswith(f"# sandbox-platform-managed uid={DEPLOYER_UID}\n")
    assert f"sandbox-console-{DEPLOYER_UID} ALL=(root) NOPASSWD: " in sudoers
    assert sudoers.rstrip().endswith(f'{install_root / "bin" / "sandbox-helper"} ""')

    # 令牌落盘且权限收紧，但输出里只有查看命令。
    token_path = tmp_path / "data" / "console" / "console-token.json"
    token = json.loads(token_path.read_text(encoding="utf-8"))["token"]
    assert token_path.stat().st_mode & 0o777 == 0o600
    assert summary["token_command"] == f"sudo cat {token_path}"
    assert token not in json.dumps(summary, ensure_ascii=False)

    # 管理脚本保留在固定位置，卸载时无需网络即可再执行。
    assert (install_root / "scripts" / "linux" / "install.py").is_file()

    # 服务被启用并启动。
    assert ("enable", "--now", f"sandbox-console@{DEPLOYER_UID}.service") in installer.host.systemctl_calls


def test_install_reuses_register_instance_port_on_conflict(tmp_path: Path) -> None:
    core = FakeCore(busy_ports={28642, 28643})
    installer = make_installer(tmp_path, core=core)
    summary = installer.install()
    # 冲突端口由 register_instance 分配，本安装器不再自行挑端口。
    assert summary["port"] == 28644
    config = json.loads(
        (tmp_path / "opt" / str(DEPLOYER_UID) / "etc" / "config.json").read_text(encoding="utf-8")
    )
    assert config["port"] == 28644


def test_install_is_idempotent_and_keeps_single_registration(tmp_path: Path) -> None:
    installer = make_installer(tmp_path)
    installer.install()
    uv_calls = [call for call in installer.host.commands if call[0][0] == "uv"]
    second = make_installer(tmp_path, host=installer.host, core=installer.fake_core)  # type: ignore[attr-defined]
    second.install()
    assert len([call for call in installer.host.commands if call[0][0] == "uv"]) == len(uv_calls)
    registrations = [call for call in installer.fake_core.calls if call[0] == "register"]  # type: ignore[attr-defined]
    assert len(registrations) == 1
    assert len(installer.host.accounts) == 1


def test_reinstall_keeps_current_port_when_requested_port_is_occupied(tmp_path: Path) -> None:
    """重装时请求的端口被其它实例占用：保留本实例当前端口，不让整次安装失败。"""
    core = FakeCore(busy_ports={28642})
    installer = make_installer(tmp_path, core=core)
    installer.install()
    current_port = installer.fake_core.registrations[DEPLOYER_UID].console_port  # type: ignore[attr-defined]
    assert current_port != 28642

    again = make_installer(
        tmp_path, host=installer.host, core=installer.fake_core, port=28642  # type: ignore[attr-defined]
    )
    summary = again.install()

    assert summary["status"] == "installed"
    assert summary["port"] == current_port
    assert any("28642" in warning for warning in summary["warnings"])
    config = json.loads(
        (tmp_path / "opt" / str(DEPLOYER_UID) / "etc" / "config.json").read_text(encoding="utf-8")
    )
    assert config["port"] == current_port


def test_data_root_cannot_be_migrated_after_first_install(tmp_path: Path) -> None:
    installer = make_installer(tmp_path)
    installer.install()
    moved = make_installer(tmp_path, host=installer.host, core=installer.fake_core)  # type: ignore[attr-defined]
    moved.options.data_root = str(tmp_path / "other-data")
    with pytest.raises(InstallError, match="数据根"):
        moved.install()


def test_failed_install_rolls_back_only_this_run(tmp_path: Path) -> None:
    host = FakeHost()
    core = FakeCore()
    installer = make_installer(tmp_path, host=host, core=core)
    host.uv_result = CommandResult(1, "", "resolution failed")

    with pytest.raises(InstallError, match="uv sync 失败"):
        installer.install()

    install_root = tmp_path / "opt" / str(DEPLOYER_UID)
    # 本次创建的账号、实例注册、版本目录、单元与 sudoers 片段都被撤销。
    assert host.accounts == {}
    assert core.registrations == {}
    assert not (install_root / "versions" / "0.7.0").exists()
    assert not (tmp_path / "systemd" / f"sandbox-console@{DEPLOYER_UID}.service").exists()
    assert not (tmp_path / "sudoers.d" / f"sandbox-console-{DEPLOYER_UID}").exists()
    assert not (tmp_path / "data").exists()
    # 首次安装失败不留空实例目录。
    assert not (tmp_path / "opt" / str(DEPLOYER_UID)).exists()


def test_failed_install_keeps_other_instances_untouched(tmp_path: Path) -> None:
    host = FakeHost()
    core = FakeCore()
    other_root = tmp_path / "opt" / str(OTHER_UID)
    (other_root / "etc").mkdir(parents=True)
    (other_root / "etc" / "config.json").write_text('{"deployer_uid": 1002}\n', encoding="utf-8")
    (tmp_path / "systemd").mkdir(parents=True, exist_ok=True)
    other_unit = tmp_path / "systemd" / f"sandbox-console@{OTHER_UID}.service"
    other_unit.write_text("[Unit]\n", encoding="utf-8")

    installer = make_installer(tmp_path, host=host, core=core)
    host.uv_result = CommandResult(1, "", "boom")
    with pytest.raises(InstallError):
        installer.install()

    assert (other_root / "etc" / "config.json").read_text(encoding="utf-8") == '{"deployer_uid": 1002}\n'
    assert other_unit.read_text(encoding="utf-8") == "[Unit]\n"


def test_upgrade_switches_version_and_keeps_data(tmp_path: Path) -> None:
    installer = make_installer(tmp_path)
    installer.install()
    token_before = (tmp_path / "data" / "console" / "console-token.json").read_text(encoding="utf-8")

    new_package = make_package(tmp_path, version="0.8.0", build="def5678")
    upgraded = make_installer(
        tmp_path,
        package=new_package,
        host=installer.host,
        core=installer.fake_core,  # type: ignore[attr-defined]
    )
    upgraded.health_opener = opener_for({"status": "ok", "version": "0.8.0", "build": "def5678"})
    summary = upgraded.upgrade()

    install_root = tmp_path / "opt" / str(DEPLOYER_UID)
    state = json.loads((install_root / "etc" / "state.json").read_text(encoding="utf-8"))
    assert state["current_version"] == "0.8.0"
    assert state["previous_version"] == "0.7.0"
    assert set(state["installed_versions"]) == {"0.7.0", "0.8.0"}
    # 旧版本目录保留，数据与令牌不变。
    assert (install_root / "versions" / "0.7.0").is_dir()
    assert (tmp_path / "data" / "console" / "console-token.json").read_text(encoding="utf-8") == token_before
    assert summary["version"] == "0.8.0"


def test_upgrade_failure_auto_rolls_back(tmp_path: Path) -> None:
    installer = make_installer(tmp_path)
    installer.install()

    new_package = make_package(tmp_path, version="0.8.0", build="def5678")
    upgraded = make_installer(
        tmp_path,
        package=new_package,
        host=installer.host,
        core=installer.fake_core,  # type: ignore[attr-defined]
    )
    # 新版本健康检查失败（构建对不上）；回退后服务报回旧版本。
    upgraded.health_opener = version_switching_opener("0.8.0", "0.7.0", "abc1234")

    with pytest.raises(InstallError, match="自动回退"):
        upgraded.upgrade()

    state = json.loads(
        (tmp_path / "opt" / str(DEPLOYER_UID) / "etc" / "state.json").read_text(encoding="utf-8")
    )
    assert state["current_version"] == "0.7.0"
    assert state["previous_version"] == ""
    assert state["build"] == "abc1234"
    assert json.loads((tmp_path / "opt" / str(DEPLOYER_UID) / "etc" / "config.json").read_text())[
        "build"
    ] == "abc1234"
    assert (tmp_path / "opt" / str(DEPLOYER_UID) / "versions" / "0.8.0").exists() is False


def test_upgrade_failure_restores_port_config_state_and_helper_files(tmp_path: Path) -> None:
    installer = make_installer(tmp_path)
    installer.install()
    root = tmp_path / "opt" / str(DEPLOYER_UID)
    config_before = (root / "etc" / "config.json").read_text(encoding="utf-8")
    unit_before = (tmp_path / "systemd" / f"sandbox-console@{DEPLOYER_UID}.service").read_text(encoding="utf-8")
    helper_before = (root / "bin" / "sandbox-helper").read_text(encoding="utf-8")
    core = installer.fake_core  # type: ignore[attr-defined]

    package = make_package(tmp_path, version="0.8.0", build="def5678")
    upgraded = make_installer(tmp_path, package=package, host=installer.host, core=core)
    upgraded.options.port = 28650
    upgraded.health_opener = version_switching_opener("0.8.0", "0.7.0", "abc1234")
    with pytest.raises(InstallError, match="已自动回退"):
        upgraded.upgrade()

    assert core.registrations[DEPLOYER_UID].console_port == 28642
    assert ("port", DEPLOYER_UID, 28650, "0.0.0.0") in core.calls
    assert core.calls[-1] == ("port", DEPLOYER_UID, 28642, "0.0.0.0")
    assert (root / "etc" / "config.json").read_text(encoding="utf-8") == config_before
    assert (tmp_path / "systemd" / f"sandbox-console@{DEPLOYER_UID}.service").read_text(encoding="utf-8") == unit_before
    assert (root / "bin" / "sandbox-helper").read_text(encoding="utf-8") == helper_before
    state = json.loads((root / "etc" / "state.json").read_text(encoding="utf-8"))
    assert state["current_version"] == "0.7.0"
    assert state["build"] == "abc1234"


def test_same_version_upgrade_does_not_sync_running_venv_or_drift_build(tmp_path: Path) -> None:
    installer = make_installer(tmp_path)
    installer.install()
    commands_before = len(installer.host.commands)
    second = make_installer(tmp_path, host=installer.host, core=installer.fake_core)  # type: ignore[attr-defined]
    second.upgrade()
    assert len(installer.host.commands) == commands_before

    drift = make_package(tmp_path, version="0.7.0", build="different")
    rejected = make_installer(tmp_path, package=drift, host=installer.host, core=installer.fake_core)  # type: ignore[attr-defined]
    with pytest.raises(InstallError, match="身份漂移"):
        rejected.upgrade()
    assert len(installer.host.commands) == commands_before


def test_same_version_upgrade_checks_health_instead_of_reporting_fake_success(tmp_path: Path) -> None:
    """同版本升级遇已装载荷：健康检查失败就是失败，不许报成功。"""
    installer = make_installer(tmp_path)
    installer.install()
    second = make_installer(tmp_path, host=installer.host, core=installer.fake_core)  # type: ignore[attr-defined]
    second.health_opener = opener_for({"status": "ok", "version": "0.7.0", "build": "wrong"})

    with pytest.raises(InstallError, match="健康检查"):
        second.upgrade()


def test_same_version_upgrade_starts_stopped_service_without_resync(tmp_path: Path) -> None:
    """同版本升级：服务没在跑就拉起来；不重跑 uv sync。"""
    installer = make_installer(tmp_path)
    installer.install()
    unit = f"sandbox-console@{DEPLOYER_UID}.service"
    installer.host.services[unit]["active"] = False
    commands_before = len(installer.host.commands)

    second = make_installer(tmp_path, host=installer.host, core=installer.fake_core)  # type: ignore[attr-defined]
    summary = second.upgrade()

    assert summary["version"] == "0.7.0"
    assert installer.host.services[unit]["active"] is True
    assert ("enable", "--now", unit) in installer.host.systemctl_calls
    assert not any(call[0][0] == "uv" for call in installer.host.commands[commands_before:])


def test_same_version_upgrade_does_not_restart_healthy_service(tmp_path: Path) -> None:
    """同版本升级：服务已经在跑且健康时不重启（不打断正在跑的会话）。"""
    installer = make_installer(tmp_path)
    installer.install()
    calls_before = len(installer.host.systemctl_calls)

    second = make_installer(tmp_path, host=installer.host, core=installer.fake_core)  # type: ignore[attr-defined]
    second.upgrade()

    new_calls = installer.host.systemctl_calls[calls_before:]
    assert not any(call[0] in ("restart", "stop", "start") for call in new_calls)


def test_upgrade_failure_restarts_previous_version_before_claiming_rollback(tmp_path: Path) -> None:
    """升级失败：回退要把服务拉回旧版本（重启，不是只 start）。"""
    installer = make_installer(tmp_path)
    installer.install()
    unit = f"sandbox-console@{DEPLOYER_UID}.service"
    package = make_package(tmp_path, version="0.8.0", build="def5678")
    upgraded = make_installer(tmp_path, package=package, host=installer.host, core=installer.fake_core)  # type: ignore[attr-defined]
    upgraded.health_opener = version_switching_opener("0.8.0", "0.7.0", "abc1234")

    with pytest.raises(InstallError, match="已自动回退"):
        upgraded.upgrade()

    assert ("restart", unit) in installer.host.systemctl_calls


def test_upgrade_failure_reports_unhealthy_rollback_instead_of_claiming_success(tmp_path: Path) -> None:
    """升级失败且回退后旧服务也不健康：如实报回退失败，不许说「已自动回退」。"""
    installer = make_installer(tmp_path)
    installer.install()
    package = make_package(tmp_path, version="0.8.0", build="def5678")
    upgraded = make_installer(tmp_path, package=package, host=installer.host, core=installer.fake_core)  # type: ignore[attr-defined]
    # 服务始终报新版本：升级健康检查失败，回退后旧版本也核对不过。
    upgraded.health_opener = opener_for({"status": "ok", "version": "0.8.0", "build": "wrong"})

    with pytest.raises(InstallError) as excinfo:
        upgraded.upgrade()

    message = str(excinfo.value)
    assert "回退后旧服务健康检查未通过" in message
    assert "已自动回退" not in message


def test_upgrade_to_previously_installed_version_keeps_its_venv(tmp_path: Path) -> None:
    """回退后再升级到同一旧版本：不重写该版本的虚拟环境，也不改写它的构建标识。"""
    installer = make_installer(tmp_path)
    installer.install()
    package = make_package(tmp_path, version="0.8.0", build="def5678")
    upgraded = make_installer(tmp_path, package=package, host=installer.host, core=installer.fake_core)  # type: ignore[attr-defined]
    upgraded.health_opener = opener_for({"status": "ok", "version": "0.8.0", "build": "def5678"})
    upgraded.upgrade()

    old_package = make_package(tmp_path, version="0.7.0", build="abc1234")
    rolled = make_installer(tmp_path, package=old_package, host=installer.host, core=installer.fake_core)  # type: ignore[attr-defined]
    rolled.health_opener = opener_for({"status": "ok", "version": "0.7.0", "build": "abc1234"})
    rolled.rollback()

    venv = tmp_path / "opt" / str(DEPLOYER_UID) / "versions" / "0.7.0" / "apps" / ".venv"
    marker = venv / "marker"
    marker.write_text("kept", encoding="utf-8")
    commands_before = len(installer.host.commands)

    again = make_installer(tmp_path, package=old_package, host=installer.host, core=installer.fake_core)  # type: ignore[attr-defined]
    again.health_opener = opener_for({"status": "ok", "version": "0.7.0", "build": "abc1234"})
    summary = again.upgrade()

    assert summary["version"] == "0.7.0"
    assert marker.read_text(encoding="utf-8") == "kept"
    assert not any(call[0][0] == "uv" for call in installer.host.commands[commands_before:])


def test_host_error_during_service_start_rolls_back_install(tmp_path: Path) -> None:
    """宿主错误（systemd 报错）也要回滚本次资源，而不是留下半装状态。"""
    host = FailingHost(fail_on="enable", error=HostError("systemd 不可用"))
    installer = make_installer(tmp_path, host=host)
    with pytest.raises(InstallError):
        installer.install()

    install_root = tmp_path / "opt" / str(DEPLOYER_UID)
    assert host.accounts == {}
    assert installer.fake_core.registrations == {}  # type: ignore[attr-defined]
    assert not (install_root / "versions" / "0.7.0").exists()
    assert not (tmp_path / "systemd" / f"sandbox-console@{DEPLOYER_UID}.service").exists()
    assert not (tmp_path / "sudoers.d" / f"sandbox-console-{DEPLOYER_UID}").exists()


def test_os_error_during_payload_copy_rolls_back_install(tmp_path: Path) -> None:
    """文件系统错误同样要回滚，且不能把半份载荷留在版本目录里。"""
    host = FakeHost()
    installer = make_installer(tmp_path, host=host)
    original = host.copy_tree

    def failing(source: Path, target: Path, *, ignore=()):
        raise OSError("磁盘写入失败")

    host.copy_tree = failing  # type: ignore[assignment]
    with pytest.raises(InstallError):
        installer.install()
    host.copy_tree = original  # type: ignore[assignment]

    install_root = tmp_path / "opt" / str(DEPLOYER_UID)
    assert not (install_root / "versions" / "0.7.0").exists()
    assert host.accounts == {}
    assert installer.fake_core.registrations == {}  # type: ignore[attr-defined]


def test_state_installed_versions_are_not_shared_between_runs(tmp_path: Path) -> None:
    """状态里的版本列表不能跨运行共享：否则一次升级会污染后续实例状态。"""
    installer = make_installer(tmp_path)
    installer.install()
    root = tmp_path / "opt" / str(DEPLOYER_UID)
    state_path = root / "etc" / "state.json"

    package = make_package(tmp_path, version="0.8.0", build="def5678")
    upgraded = make_installer(tmp_path, package=package, host=installer.host, core=installer.fake_core)  # type: ignore[attr-defined]
    upgraded.health_opener = opener_for({"status": "ok", "version": "0.8.0", "build": "def5678"})
    upgraded.upgrade()

    first = json.loads(state_path.read_text(encoding="utf-8"))
    assert first["installed_versions"] == ["0.7.0", "0.8.0"]
    # 旧快照不被后续升级污染
    assert installer._load_state_or_none().installed_versions == ["0.7.0", "0.8.0"]


def test_uninstall_refuses_foreign_systemd_unit(tmp_path: Path) -> None:
    """卸载不得接管不属于本安装器的 systemd 单元或 sudoers 片段。"""
    installer = make_installer(tmp_path)
    installer.install()
    unit = tmp_path / "systemd" / f"sandbox-console@{DEPLOYER_UID}.service"
    unit.write_text("[Unit]\nDescription=别人的单元\n", encoding="utf-8")

    with pytest.raises(InstallError, match="拒绝卸载"):
        installer.uninstall()
    assert unit.is_file()


def test_uninstall_keeps_proxy_container_of_other_instance(tmp_path: Path) -> None:
    """代理容器归属不明时不得盲停同名容器。"""
    host = FakeHost()
    installer = make_installer(tmp_path, host=host)
    installer.install()
    registered = installer.fake_core.registrations[DEPLOYER_UID]  # type: ignore[attr-defined]
    host.containers.add(registered.proxy_container_name)
    # 标签指向另一个实例：容器同名但不属于本实例。
    host.container_labels[registered.proxy_container_name] = {
        "sandbox.platform/instance-id": "0" * 30,
        "sandbox.platform/deployer-uid": str(DEPLOYER_UID),
    }

    summary = installer.uninstall()
    assert registered.proxy_container_name in host.containers
    assert any("未停止" in warning for warning in summary["warnings"])


def test_uninstall_stops_sandboxes_and_proxy_of_this_instance(tmp_path: Path) -> None:
    """卸载确实停掉本实例的沙箱与代理容器。"""
    host = FakeHost()
    installer = make_installer(tmp_path, host=host)
    installer.install()
    registered = installer.fake_core.registrations[DEPLOYER_UID]  # type: ignore[attr-defined]
    host.containers.add(registered.proxy_container_name)
    host.container_labels[registered.proxy_container_name] = {
        "sandbox.platform/instance-id": registered.instance_id,
        "sandbox.platform/deployer-uid": str(DEPLOYER_UID),
    }
    host.helper_responses["list"] = {"ok": True, "data": [{"name": "demo"}]}

    summary = installer.uninstall()
    assert [call[0] for call in host.helper_calls] == ["list", "stop"]
    assert registered.proxy_container_name not in host.containers
    assert not summary["warnings"]


def test_uninstall_rollback_restores_unit_and_service_state(tmp_path: Path) -> None:
    """卸载中途失败要回滚：单元、sudoers 与服务启用状态保持原样。"""
    host = FailingHost(fail_on="disable", error=HostError("systemd 拒绝禁用"))
    installer = make_installer(tmp_path, host=host)
    installer.install()
    unit = tmp_path / "systemd" / f"sandbox-console@{DEPLOYER_UID}.service"
    sudoers = tmp_path / "sudoers.d" / f"sandbox-console-{DEPLOYER_UID}"
    unit_before = unit.read_text(encoding="utf-8")
    sudoers_before = sudoers.read_text(encoding="utf-8")

    with pytest.raises(InstallError):
        installer.uninstall()

    assert unit.read_text(encoding="utf-8") == unit_before
    assert sudoers.read_text(encoding="utf-8") == sudoers_before
    assert ("enable", f"sandbox-console@{DEPLOYER_UID}.service") in host.systemctl_calls


def test_rollback_failure_reports_explicit_error(tmp_path: Path) -> None:
    """回退失败必须给出明确结论，不能静默留下半切换状态。"""
    installer = make_installer(tmp_path)
    installer.install()
    package = make_package(tmp_path, version="0.8.0", build="def5678")
    upgraded = make_installer(tmp_path, package=package, host=installer.host, core=installer.fake_core)  # type: ignore[attr-defined]
    upgraded.health_opener = opener_for({"status": "ok", "version": "0.8.0", "build": "def5678"})
    upgraded.upgrade()

    rolled = make_installer(tmp_path, package=installer.package_root, host=installer.host, core=installer.fake_core)  # type: ignore[attr-defined]
    rolled.health_opener = opener_for({"status": "ok", "version": "0.7.0", "build": "wrong"})
    with pytest.raises(InstallError, match="回退到 0.7.0 失败"):
        rolled.rollback()

    state = json.loads(
        (tmp_path / "opt" / str(DEPLOYER_UID) / "etc" / "state.json").read_text(encoding="utf-8")
    )
    assert state["current_version"] == "0.8.0"


def test_token_read_refuses_symlinked_token_file(tmp_path: Path) -> None:
    """令牌文件被换成符号链接时不得读取：服务账号可写数据根。"""
    installer = make_installer(tmp_path)
    installer.install()
    token_path = tmp_path / "data" / "console" / "console-token.json"
    token_path.unlink()
    secret = tmp_path / "secret.txt"
    secret.write_text('{"token": "stolen"}\n', encoding="utf-8")
    token_path.symlink_to(secret)

    with pytest.raises(InstallError, match="令牌文件"):
        installer._read_token(installer._require_existing_config())


def test_rollback_switches_to_previous_version(tmp_path: Path) -> None:
    installer = make_installer(tmp_path)
    installer.install()
    new_package = make_package(tmp_path, version="0.8.0", build="def5678")
    upgraded = make_installer(
        tmp_path,
        package=new_package,
        host=installer.host,
        core=installer.fake_core,  # type: ignore[attr-defined]
    )
    upgraded.health_opener = opener_for({"status": "ok", "version": "0.8.0", "build": "def5678"})
    upgraded.upgrade()

    rolled = make_installer(
        tmp_path,
        package=installer.package_root,
        host=installer.host,
        core=installer.fake_core,  # type: ignore[attr-defined]
    )
    rolled.health_opener = opener_for({"status": "ok", "version": "0.7.0", "build": "abc1234"})
    summary = rolled.rollback()

    state = json.loads(
        (tmp_path / "opt" / str(DEPLOYER_UID) / "etc" / "state.json").read_text(encoding="utf-8")
    )
    assert state["current_version"] == "0.7.0"
    assert summary["version"] == "0.7.0"


def test_uninstall_stops_service_and_preserves_recoverable_data(tmp_path: Path) -> None:
    host = FakeHost()
    installer = make_installer(tmp_path, host=host)
    installer.install()
    host.helper_responses["list"] = {"ok": True, "data": [{"name": "demo"}, {"name": "other"}]}
    registered = installer.fake_core.registrations[DEPLOYER_UID]  # type: ignore[attr-defined]
    host.containers.add(registered.proxy_container_name)
    host.container_labels[registered.proxy_container_name] = {
        "sandbox.platform/instance-id": registered.instance_id,
        "sandbox.platform/deployer-uid": str(DEPLOYER_UID),
    }
    summary = installer.uninstall()

    install_root = tmp_path / "opt" / str(DEPLOYER_UID)
    # 服务单元与 sudoers 片段被撤下。
    assert not (tmp_path / "systemd" / f"sandbox-console@{DEPLOYER_UID}.service").exists()
    assert not (tmp_path / "sudoers.d" / f"sandbox-console-{DEPLOYER_UID}").exists()
    assert ("stop", f"sandbox-console@{DEPLOYER_UID}.service") in host.systemctl_calls
    # 沙箱通过受限 helper 停止。
    assert [call[0] for call in host.helper_calls] == ["list", "stop", "stop"]
    # 数据、令牌、脚本与注册都保留，重装后可恢复。
    assert (tmp_path / "data" / "console" / "console-token.json").is_file()
    assert (install_root / "scripts" / "linux" / "install.py").is_file()
    assert summary["status"] == "uninstalled"
    assert str(tmp_path / "data") in summary["preserved"]
    assert registered.proxy_container_name not in host.containers


class ServiceWritingHost(FakeHost):
    """服务启动后像真实控制台那样往数据根里写会话表目录。

    真实失败首装里，服务已经启动过就会在 ``console/terminal-sessions/``
    下留内容；这正是「数据根不再为空、整块删除会删到东西」的现场。
    """

    def __init__(self, data_root: Path) -> None:
        super().__init__()
        self.data_root = data_root

    def systemctl(self, *args: str) -> CommandResult:
        self.systemctl_calls.append(args)
        if args and args[0] == "enable" and "--now" in args:
            target = self.data_root / "console" / "terminal-sessions" / "templates"
            target.mkdir(parents=True, exist_ok=True)
            (target / "session.json").write_text("{}", encoding="utf-8")
        return self._systemctl_apply(args)


def test_failed_first_install_keeps_binding_and_retry_succeeds(tmp_path: Path) -> None:
    """首装失败（服务已启动并写过数据）后，重试必须能装成功。

    失败回滚既不能删掉服务写入的数据，也不能做「删了注册、只剩孤儿根」的
    半回滚：绑定、配置与状态保留下来，重试直接续装。
    """
    data_root = tmp_path / "data"
    host = ServiceWritingHost(data_root)
    core = FakeCore()
    installer = make_installer(tmp_path, host=host, core=core)
    installer.health_opener = opener_for({"detail": "unauthorized"}, status=401)
    installer.options.health_timeout = 1.0

    with pytest.raises(InstallError, match="健康检查"):
        installer.install()

    # 服务写入的内容保留，注册、账号与实例配置也保留。
    written = data_root / "console" / "terminal-sessions" / "templates" / "session.json"
    assert written.is_file()
    assert DEPLOYER_UID in core.registrations
    assert host.accounts != {}
    install_root = tmp_path / "opt" / str(DEPLOYER_UID)
    assert (install_root / "etc" / "config.json").is_file()
    assert (install_root / "etc" / "owner.json").is_file()
    state = json.loads((install_root / "etc" / "state.json").read_text(encoding="utf-8"))
    assert state["status"] == "failed"
    # 服务没有留下持续重启的单元。
    assert ("stop", f"sandbox-console@{DEPLOYER_UID}.service") in host.systemctl_calls

    # 重试：续装成功，不重新注册、不新建账号。
    again = make_installer(tmp_path, host=host, core=core)
    summary = again.install()

    assert summary["status"] == "installed"
    registrations = [call for call in core.calls if call[0] == "register"]
    assert len(registrations) == 1
    assert len(host.accounts) == 1
    assert written.is_file()
    state = json.loads((install_root / "etc" / "state.json").read_text(encoding="utf-8"))
    assert state["status"] == "installed"


def test_failed_first_install_without_service_content_rolls_back_completely(tmp_path: Path) -> None:
    """服务没写过任何内容时：彻底回滚，不留绑定与半装目录。"""
    host = FakeHost()
    core = FakeCore()
    installer = make_installer(tmp_path, host=host, core=core)
    host.uv_result = CommandResult(1, "", "resolution failed")

    with pytest.raises(InstallError, match="uv sync 失败"):
        installer.install()

    assert core.registrations == {}
    assert host.accounts == {}
    assert not (tmp_path / "data").exists()
    assert not (tmp_path / "opt" / str(DEPLOYER_UID)).exists()


def test_repeated_install_with_new_port_restarts_service(tmp_path: Path) -> None:
    """改端口后必须实际重启：enable --now 不会重启运行中的单元。"""
    installer = make_installer(tmp_path)
    installer.install()
    host = installer.host
    unit = f"sandbox-console@{DEPLOYER_UID}.service"

    again = make_installer(tmp_path, host=host, core=installer.fake_core, port=28650)  # type: ignore[attr-defined]
    summary = again.install()

    assert summary["port"] == 28650
    assert ("restart", unit) in host.systemctl_calls
    config = json.loads(
        (tmp_path / "opt" / str(DEPLOYER_UID) / "etc" / "config.json").read_text(encoding="utf-8")
    )
    assert config["port"] == 28650


def test_repeated_install_with_new_host_restarts_service(tmp_path: Path) -> None:
    """改监听地址后同样要实际重启，否则旧地址继续对外服务。"""
    installer = make_installer(tmp_path)
    installer.install()
    host = installer.host
    unit = f"sandbox-console@{DEPLOYER_UID}.service"

    again = make_installer(tmp_path, host=installer.host, core=installer.fake_core)  # type: ignore[attr-defined]
    again.options.host = "127.0.0.1"
    summary = again.install()

    assert summary["host"] == "127.0.0.1"
    assert ("restart", unit) in host.systemctl_calls


def test_repeated_install_without_endpoint_change_does_not_restart(tmp_path: Path) -> None:
    """同版同配置的重复安装不重启：不打断正在跑的会话。"""
    installer = make_installer(tmp_path)
    installer.install()
    host = installer.host
    unit = f"sandbox-console@{DEPLOYER_UID}.service"

    again = make_installer(tmp_path, host=host, core=installer.fake_core)  # type: ignore[attr-defined]
    again.install()

    assert ("restart", unit) not in host.systemctl_calls


def test_port_switch_uses_the_actual_bind_address(tmp_path: Path) -> None:
    """端口可用性按改动后的实际监听地址判定，不只看回环。"""
    installer = make_installer(tmp_path)
    installer.install()
    core = installer.fake_core  # type: ignore[attr-defined]

    again = make_installer(tmp_path, host=installer.host, core=core, port=28651)  # type: ignore[attr-defined]
    again.install()

    assert ("port", DEPLOYER_UID, 28651, "0.0.0.0") in core.calls


def test_registration_probes_the_console_bind_address(tmp_path: Path) -> None:
    """注册实例时按控制台监听地址探测端口可用性。"""
    installer = make_installer(tmp_path)
    installer.options.host = "127.0.0.1"
    installer.install()

    registrations = [call for call in installer.fake_core.calls if call[0] == "register"]  # type: ignore[attr-defined]
    assert registrations and registrations[0][2] == "127.0.0.1"


class LowercaseDockerErrorHost(FakeHost):
    """docker inspect 的报错文案是小写的 no such object（新版 CLI 口径）。"""

    def run(self, argv, *, env=None, cwd=None, stdin=None, check=False):  # type: ignore[override]
        argv = list(argv)
        if len(argv) >= 2 and argv[:2] == ["docker", "inspect"]:
            self.commands.append((argv, dict(env or {}), cwd))
            return CommandResult(1, "", f"error: no such object: {argv[-1]}")
        return super().run(argv, env=env, cwd=cwd, stdin=stdin, check=check)


def test_uninstall_without_proxy_container_emits_no_warning(tmp_path: Path) -> None:
    """代理容器本来就不存在时：不算告警（docker 报错文案大小写各版本不一）。"""
    host = LowercaseDockerErrorHost()
    installer = make_installer(tmp_path, host=host)
    installer.install()

    summary = installer.uninstall()

    assert summary["status"] == "uninstalled"
    assert summary["warnings"] == []


class NotLoadedResetFailedHost(FakeHost):
    """单元文件已移除时 systemd 报「Unit ... not loaded」。"""

    def systemctl(self, *args: str) -> CommandResult:
        self.systemctl_calls.append(args)
        if args and args[0] == "reset-failed":
            unit = args[-1]
            return CommandResult(1, "", f"Failed to reset failed state of unit {unit}: Unit {unit} not loaded.")
        return self._systemctl_apply(args)


def test_uninstall_tolerates_reset_failed_when_unit_is_unloaded(tmp_path: Path) -> None:
    """卸载时单元文件已移除：reset-failed 报「not loaded」不算失败。"""
    host = NotLoadedResetFailedHost()
    installer = make_installer(tmp_path, host=host)
    installer.install()

    summary = installer.uninstall()

    assert summary["status"] == "uninstalled"
    assert not (tmp_path / "systemd" / f"sandbox-console@{DEPLOYER_UID}.service").exists()
    # 数据保留，重装可恢复。
    assert (tmp_path / "data" / "console" / "console-token.json").is_file()


def test_reinstall_after_uninstall_restores_service(tmp_path: Path) -> None:

    installer = make_installer(tmp_path)
    installer.install()
    installer.uninstall()
    token_before = (tmp_path / "data" / "console" / "console-token.json").read_text(encoding="utf-8")

    again = make_installer(tmp_path, host=installer.host, core=installer.fake_core)  # type: ignore[attr-defined]
    summary = again.install()

    assert summary["status"] == "installed"
    assert (tmp_path / "systemd" / f"sandbox-console@{DEPLOYER_UID}.service").is_file()
    # 既有令牌不重新生成。
    assert (tmp_path / "data" / "console" / "console-token.json").read_text(encoding="utf-8") == token_before


def test_install_refuses_existing_foreign_instance(tmp_path: Path) -> None:
    core = FakeCore()
    core.registrations[DEPLOYER_UID] = SimpleNamespace(console_port=28642, proxy_port=3128, service_uid=22001)
    installer = make_installer(tmp_path, core=core)
    install_root = tmp_path / "opt" / str(DEPLOYER_UID)
    (install_root / "etc").mkdir(parents=True)
    (install_root / "etc" / "config.json").write_text(
        json.dumps({"deployer_uid": DEPLOYER_UID, "service_uid": 22001, "service_name": "x",
                    "data_root": str(tmp_path / "data"), "port": 28642}),
        encoding="utf-8",
    )
    with pytest.raises(InstallError, match="归属不明"):
        installer.install()


def test_health_check_requires_authorized_version(tmp_path: Path) -> None:
    installer = make_installer(tmp_path)
    installer.install()
    # 未授权（401）不算健康。
    denied = probe("0.0.0.0", 28642, "token", opener=opener_for({"detail": "unauthorized"}, status=401))
    assert denied.ok is False
    # 版本不符也不算健康。
    mismatched = probe("0.0.0.0", 28642, "token", opener=opener_for({"version": "0.1.0"}))
    assert mismatched.ok is True
    result = installer._verify_health
    with pytest.raises(InstallError, match="版本不符"):
        result(mismatched, version="0.7.0", build="abc1234")


def test_launcher_executes_current_version_with_build_and_host(tmp_path: Path) -> None:
    """固定路径启动器：按状态里的当前版本拉起，并注入构建标识与监听地址。"""
    import os
    import subprocess

    python3 = "/usr/bin/python3"
    if not Path(python3).exists():  # pragma: no cover - 宿主没有系统 Python 时跳过
        pytest.skip("宿主缺少 /usr/bin/python3")

    install_root = tmp_path / "opt" / str(DEPLOYER_UID)
    (install_root / "etc").mkdir(parents=True)
    (install_root / "versions" / "0.7.0" / "apps" / ".venv" / "bin").mkdir(parents=True)
    (install_root / "etc" / "state.json").write_text(
        json.dumps({"current_version": "0.7.0"}), encoding="utf-8"
    )
    (install_root / "etc" / "config.json").write_text(
        json.dumps({"host": "0.0.0.0"}), encoding="utf-8"
    )
    (install_root / "versions" / "0.7.0" / "BUILD").write_text("abc1234\n", encoding="utf-8")
    fake_python = install_root / "versions" / "0.7.0" / "apps" / ".venv" / "bin" / "python"
    fake_python.write_text(
        "#!/usr/bin/python3\n"
        "import os, sys\n"
        "print(os.environ.get('SANDBOX_BUILD', ''))\n"
        "print(os.environ.get('SANDBOX_CONSOLE_HOST', ''))\n"
        "print(' '.join(sys.argv[1:]))\n",
        encoding="utf-8",
    )
    fake_python.chmod(0o755)

    from lifecycle import LAUNCHER_SOURCE

    launcher = install_root / "bin" / "sandbox-console"
    launcher.parent.mkdir(parents=True, exist_ok=True)
    launcher.write_text(LAUNCHER_SOURCE, encoding="utf-8")
    launcher.chmod(0o755)

    result = subprocess.run(
        [python3, "-I", str(launcher)],
        capture_output=True,
        text=True,
        env={"PATH": os.environ.get("PATH", "")},
        check=False,
    )
    assert result.returncode == 0, result.stderr
    assert result.stdout.splitlines() == ["abc1234", "0.0.0.0", "-m sandbox_console"]


def test_root_test_mode_is_rejected_and_nonroot_roots_can_redirect(tmp_path: Path) -> None:
    fake_root = tmp_path / "fake"
    env = {
        "DEVSANDBOX_INSTALL_TEST_MODE": "1",
        "DEVSANDBOX_INSTALL_TEST_ROOT": str(fake_root),
    }
    with pytest.raises(InstallError, match="拒绝 root"):
        Installer(
            FakeHost(), Options(deployer_uid=DEPLOYER_UID), env=env,
            package_root=make_package(tmp_path),
        )

    nonroot = FakeHost()
    nonroot.euid = lambda: 1000  # type: ignore[method-assign]
    redirected = Installer(
        nonroot, Options(deployer_uid=DEPLOYER_UID), env=env,
        package_root=make_package(tmp_path),
    )
    assert redirected.install_root == fake_root / "opt" / "sandbox-platform" / str(DEPLOYER_UID)
    assert redirected._unit_dir == fake_root / "etc" / "systemd" / "system"


def test_instance_directory_chain_is_traversable_for_service_account(tmp_path: Path) -> None:
    """实例目录链必须可穿越：安装脚本以 umask 077 运行，父级不能是 0700。"""
    previous_umask = os.umask(0o077)
    try:
        installer = make_installer(tmp_path)
        installer.install()
    finally:
        os.umask(previous_umask)

    for path in (
        tmp_path / "opt",
        tmp_path / "opt" / str(DEPLOYER_UID),
        tmp_path / "opt" / str(DEPLOYER_UID) / "versions",
        tmp_path / "opt" / str(DEPLOYER_UID) / "bin",
    ):
        mode = path.stat().st_mode & 0o777
        assert mode & 0o055 == 0o055, f"{path} 不可穿越：{oct(mode)}"


def test_failed_install_stops_and_disables_service_unit(tmp_path: Path) -> None:
    """安装失败回滚时停用本实例单元：不留持续重启的单元与启用链接。"""
    host = FakeHost()
    core = FakeCore()
    installer = make_installer(tmp_path, host=host, core=core)
    # 服务已启动但健康检查不通过：回滚必须先停用单元。
    installer.health_opener = opener_for({"detail": "unauthorized"}, status=401)
    installer.options.health_timeout = 1.0

    with pytest.raises(InstallError):
        installer.install()

    unit = f"sandbox-console@{DEPLOYER_UID}.service"
    assert ("enable", "--now", unit) in host.systemctl_calls
    assert ("stop", unit) in host.systemctl_calls
    assert ("disable", unit) in host.systemctl_calls


def test_service_unit_keeps_etc_writable_for_restricted_helper(tmp_path: Path) -> None:
    """服务单元不得把 /etc 只读化：受限 helper 要管宿主账号与子 ID 映射。

    helper 继承本单元的挂载命名空间，/etc 只读时 useradd 报
    「cannot lock /etc/passwd」，沙箱创建整条链路不可用。
    """
    installer = make_installer(tmp_path)
    installer.install()

    unit_path = tmp_path / "systemd" / f"sandbox-console@{DEPLOYER_UID}.service"
    unit = unit_path.read_text(encoding="utf-8")

    assert "ProtectSystem=full" not in unit
    assert "ReadOnlyPaths=/usr" in unit
    # 数据根仍是唯一显式可写路径
    assert f"ReadWritePaths={tmp_path / 'data'}" in unit
