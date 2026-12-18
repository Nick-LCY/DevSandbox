"""`scripts/linux/install.sh` 的预检与卸载路径测试。

测试全部在私有临时目录里进行：预检只读探测，卸载只调用替身安装器，
不写 `/opt`、不启停宿主服务、不改动宿主依赖。

需要非 root 环境：测试运行私有脚本副本，且拒绝 root test mode。
"""

from __future__ import annotations

import json
import os
import subprocess
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[3]
INSTALL_SH = REPO_ROOT / "scripts" / "linux" / "install.sh"

ALL_DEPS = "commands,os,arch,python,systemd,docker,rootless,uv,sudo"
DEPLOYER_UID = "1234"

pytestmark = pytest.mark.skipif(
    os.geteuid() == 0,
    reason="测试专用改写只存在于私有副本，root 环境跳过",
)

TEST_HARNESS = r"""
# Injected only into a private temporary copy by pytest. Never shipped.
if [ "${BASH_SOURCE[0]}" = "${0}" ]; then
  if [ "${DEVSANDBOX_INSTALL_TEST_MODE:-}" != "1" ] || [ "$(id -u)" -eq 0 ]; then
    printf '%s\n' 'isolated test harness requires non-root test mode' >&2
    exit 6
  fi
  TEST_ROOT="${DEVSANDBOX_INSTALL_TEST_ROOT:?}"
  TEST_UID="${DEVSANDBOX_INSTALL_TEST_SUDO_UID:-$(id -u)}"
  TEST_DEPS="${DEVSANDBOX_INSTALL_TEST_PRESENT_DEPS:-}"
  RELEASE_BASE_URL="${DEVSANDBOX_INSTALL_TEST_RELEASE_BASE_URL:-http://127.0.0.1:1}"
  sanitize_env() { export PATH="$TRUSTED_PATH" IFS=$'\n\t'; }
  platform_root() { printf '%s/opt/sandbox-platform' "$TEST_ROOT"; }
  platform_chain_base() { printf '%s/opt' "$TEST_ROOT"; }
  trusted_owner_uid() { id -u; }
  export_sudo_env() { export SUDO_UID="$TEST_UID" SUDO_GID="$(id -g)"; }
  detect_deployer() { SUDO_UID_VALUE="$TEST_UID"; }
  dep_present() { case ",${TEST_DEPS}," in *",$1,"*) return 0;; *) return 1;; esac; }
  probe_system_commands() { dep_present commands; }
  probe_os() { dep_present os; }
  probe_arch() { dep_present arch; }
  probe_python() { dep_present python; }
  probe_systemd() { dep_present systemd; }
  probe_docker() { dep_present docker; }
  probe_rootless_docker() { dep_present rootless; }
  probe_uv() { dep_present uv; }
  probe_sudo() { dep_present sudo; }
  validate_release_base() { return 0; }
fi
"""


def isolated_installer(tmp_path: Path) -> Path:
    """Create a private test copy; test knobs are absent from the shipped installer."""
    target = tmp_path / "install-under-test.sh"
    source = INSTALL_SH.read_text(encoding="utf-8")
    source = source.replace(
        'if [ "${BASH_SOURCE[0]}" = "${0}" ]; then\n  main "$@"\nfi\n',
        TEST_HARNESS + '\nif [ "${BASH_SOURCE[0]}" = "${0}" ]; then\n  main "$@"\nfi\n',
    )
    assert "Injected only into a private temporary copy" in source
    target.write_text(source, encoding="utf-8")
    target.chmod(0o755)
    return target


RECORDER_SOURCE = '''"""测试替身安装器：只记录调用参数与环境，不做任何系统变更。"""

import json
import os
import sys

record_path = os.environ.get("DEVSANDBOX_TEST_RECORD_PATH", "")
payload = {
    "argv": sys.argv[1:],
    "executable": sys.executable,
    "isolated": bool(sys.flags.isolated),
    "sudo_uid": os.environ.get("SUDO_UID"),
}
if record_path:
    with open(record_path, "w", encoding="utf-8") as handle:
        json.dump(payload, handle)
'''


@pytest.fixture
def sandbox(tmp_path: Path):
    """私有沙箱：临时根、临时目录、记录文件。"""

    class Sandbox:
        def __init__(self) -> None:
            self.root = tmp_path
            self.install_sh = isolated_installer(tmp_path)
            self.fake_root = tmp_path / "fakeroot"
            self.tmpdir = tmp_path / "tmpdir"
            self.record = tmp_path / "record.json"
            self.fake_root.mkdir()
            self.tmpdir.mkdir()
            self.instance = self.fake_root / "opt" / "sandbox-platform" / DEPLOYER_UID

        def install_instance(self, *, mode: int = 0o644) -> Path:
            """造一个可信的实例目录与替身安装器。"""
            directories = [
                self.fake_root / "opt",
                self.fake_root / "opt" / "sandbox-platform",
                self.instance,
                self.instance / "scripts",
                self.instance / "scripts" / "linux",
            ]
            for directory in directories:
                directory.mkdir(parents=True, exist_ok=True)
                # 显式收紧权限：宿主 umask 可能是 002，目录默认会组可写。
                directory.chmod(0o755)
            installer = self.instance / "scripts" / "linux" / "install.py"
            installer.write_text(RECORDER_SOURCE, encoding="utf-8")
            installer.chmod(mode)
            return installer

        def env(self, **overrides: str) -> dict[str, str]:
            env = dict(os.environ)
            env.update(
                {
                    "DEVSANDBOX_INSTALL_TEST_MODE": "1",
                    "DEVSANDBOX_INSTALL_TEST_ROOT": str(self.fake_root),
                    "DEVSANDBOX_INSTALL_TEST_SUDO_UID": DEPLOYER_UID,
                    "DEVSANDBOX_INSTALL_TEST_PRESENT_DEPS": ALL_DEPS,
                    "DEVSANDBOX_TEST_RECORD_PATH": str(self.record),
                    "TMPDIR": str(self.tmpdir),
                }
            )
            env.update(overrides)
            return env

        def run(self, args: list[str], **overrides: str) -> subprocess.CompletedProcess[str]:
            return subprocess.run(
                ["/bin/bash", str(self.install_sh), *args],
                env=self.env(**overrides),
                capture_output=True,
                text=True,
                timeout=180,
                cwd=str(self.root),
            )

        def record_payload(self) -> dict:
            return json.loads(self.record.read_text(encoding="utf-8"))

    return Sandbox()


def test_preflight_reports_all_missing_deps_with_links(sandbox) -> None:
    """预检一次性汇总输出，缺失项各附官方文档链接。"""
    result = sandbox.run(
        ["install"],
        DEVSANDBOX_INSTALL_TEST_PRESENT_DEPS="os,arch,python",
    )

    assert result.returncode == 3, result.stderr
    assert "预检发现" in result.stderr
    # 缺失项与官方链接
    assert "Rootless Docker" in result.stdout
    assert "https://docs.docker.com/engine/security/rootless/" in result.stdout
    assert "https://docs.docker.com/engine/install/ubuntu/" in result.stdout
    assert "https://docs.astral.sh/uv/getting-started/installation/" in result.stdout
    assert "https://www.freedesktop.org/software/systemd/" in result.stdout
    assert "https://www.sudo.ws/" in result.stdout
    # 通过项也要出现在汇总里
    assert "[通过] 发行版与版本" in result.stdout
    # 预检不代装：没有调用安装器，也没往实例目录写任何东西
    assert not sandbox.record.exists()
    assert not (sandbox.fake_root / "opt").exists()


def test_preflight_failure_does_not_download(sandbox) -> None:
    """预检不通过时不进入下载阶段。"""
    result = sandbox.run(
        ["install"],
        DEVSANDBOX_INSTALL_TEST_PRESENT_DEPS="",
    )

    assert result.returncode == 3, result.stderr
    assert "下载" not in result.stdout


def test_uninstall_calls_installer_directly(sandbox) -> None:
    """卸载不联网、不做依赖预检，直接调用实例内的安装器。"""
    sandbox.install_instance()

    result = sandbox.run(
        ["uninstall"],
        DEVSANDBOX_INSTALL_TEST_PRESENT_DEPS="",
        DEVSANDBOX_INSTALL_TEST_RELEASE_BASE_URL="http://127.0.0.1:1",
    )

    assert result.returncode == 0, result.stderr
    payload = sandbox.record_payload()
    # 卸载只传 uninstall，不带版本与监听参数
    assert payload["argv"] == ["uninstall"]
    assert payload["executable"] == "/usr/bin/python3"
    assert payload["isolated"] is True
    assert payload["sudo_uid"] == DEPLOYER_UID


def test_uninstall_rejects_untrusted_path(sandbox) -> None:
    """路径链不可信时拒绝卸载，不执行安装器。"""
    sandbox.install_instance(mode=0o775)

    result = sandbox.run(["uninstall"])

    assert result.returncode == 5, result.stderr
    assert "不可信" in result.stderr
    assert not sandbox.record.exists()


def test_uninstall_rejects_missing_instance(sandbox) -> None:
    """实例目录不存在时明确失败。"""
    result = sandbox.run(["uninstall"])

    assert result.returncode == 5, result.stderr
    assert "不可信" in result.stderr
    assert not sandbox.record.exists()


def test_rollback_requires_explicit_version(sandbox) -> None:
    """rollback 必须显式指定目标版本。"""
    result = sandbox.run(["rollback"])

    assert result.returncode == 2, result.stderr
    assert "--version" in result.stderr
    assert not sandbox.record.exists()


def test_rollback_accepts_explicit_version(sandbox) -> None:
    """rollback 带 --version 时按目标版本继续（下载失败也要给可定位结论）。"""
    result = sandbox.run(["rollback", "--version", "v0.6.0"])

    # 没有任何发布服务时下载失败，退出码必须是下载类而不是用法类
    assert result.returncode == 4, result.stderr
    assert "下载失败" in result.stderr
    assert not sandbox.record.exists()


def test_only_one_mode_allowed(sandbox) -> None:
    """一次只能指定一个模式。"""
    result = sandbox.run(["install", "upgrade"])

    assert result.returncode == 2, result.stderr
    assert "只能指定一个模式" in result.stderr
