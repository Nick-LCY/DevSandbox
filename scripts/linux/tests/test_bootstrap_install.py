"""`scripts/linux/install.sh` 的下载、校验与安装器调用测试。

测试全部在私有临时目录与本地回环 HTTP 服务替身里进行：

- 不执行真实安装，不写 `/opt`，不启动/停止任何宿主服务或容器；
- 只用替身安装器（记录调用参数与环境）验证脚本与安装器的接口；
- 每轮测试结束清理本轮产物（临时目录、记录文件、服务替身）。

需要非 root 环境：测试运行私有脚本副本，且拒绝 root test mode。
"""

from __future__ import annotations

import hashlib
import http.server
import os
import re
import shutil
import subprocess
import tarfile
import threading
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[3]
INSTALL_SH = REPO_ROOT / "scripts" / "linux" / "install.sh"

PACKAGE_ASSET = "devsandbox-linux-x86_64.tar.gz"
CHECKSUM_ASSET = "SHA256SUMS"
ALL_DEPS = "commands,os,arch,python,systemd,docker,rootless,uv,sudo"


def _script_release_tag() -> str:
    """读安装脚本内置的发布 tag（脚本唯一版本出口）。

    用例默认走脚本内置版本，所以期望值必须跟着正式版本走，不能写死字面量。
    """
    text = INSTALL_SH.read_text(encoding="utf-8")
    match = re.search(r"^RELEASE_TAG=(['\"])(v[^'\"\n]+)\1[ \t]*\r?$", text, re.MULTILINE)
    assert match is not None, "scripts/linux/install.sh 缺少 RELEASE_TAG"
    return match.group(2)


RELEASE_TAG = _script_release_tag()
RELEASE_VERSION = RELEASE_TAG[1:]


def repo_release_version() -> str:
    """仓库当前的正式版本号（唯一来源：核心包运行时 ``__version__``）。"""
    text = (REPO_ROOT / "apps" / "core" / "src" / "sandbox_platform" / "__init__.py").read_text(
        encoding="utf-8"
    )
    match = re.search(r'^__version__\s*=\s*"([^"]+)"', text, re.MULTILINE)
    assert match is not None, "核心包缺少 __version__ 常量"
    return match.group(1)


pytestmark = pytest.mark.skipif(
    os.geteuid() == 0,
    reason="测试专用改写只存在于私有副本，root 环境跳过",
)

# 替身安装器：只把调用参数与环境写进记录文件，不做任何系统变更。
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
    "sudo_gid": os.environ.get("SUDO_GID"),
}
if record_path:
    with open(record_path, "w", encoding="utf-8") as handle:
        json.dump(payload, handle)
'''


class ReleaseServer:
    """本地回环 HTTP 服务替身：只提供测试自造的发布资产。"""

    def __init__(self, root: Path) -> None:
        self.root = root
        self.requested: list[str] = []
        server = self

        class Handler(http.server.SimpleHTTPRequestHandler):
            def __init__(self, *args, **kwargs):
                super().__init__(*args, directory=str(server.root), **kwargs)

            def log_message(self, *args):  # noqa: ARG002 —— 静音访问日志
                pass

            def do_GET(self):  # noqa: N802 —— BaseHTTPRequestHandler 约定
                server.requested.append(self.path)
                super().do_GET()

        self._httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self._httpd.daemon_threads = True
        self._thread = threading.Thread(target=self._httpd.serve_forever, daemon=True)
        self._thread.start()

    @property
    def base_url(self) -> str:
        host, port = self._httpd.server_address[:2]
        return f"http://127.0.0.1:{port}"

    def close(self) -> None:
        self._httpd.shutdown()
        self._httpd.server_close()
        self._thread.join(timeout=5)


def build_package(
    root: Path,
    version: str = RELEASE_VERSION,
    *,
    version_content: str | None = None,
    extra_member=None,
) -> Path:
    """构造一个假的 Linux 后端包，返回 tar.gz 路径。"""
    root.mkdir(parents=True, exist_ok=True)
    source = root / "pkg-src" / "devsandbox-linux-x86_64"
    (source / "apps" / "core").mkdir(parents=True, exist_ok=True)
    (source / "apps" / "core" / "README.md").write_text("fake\n", encoding="utf-8")
    (source / "scripts" / "linux").mkdir(parents=True, exist_ok=True)
    (source / "scripts" / "linux" / "install.py").write_text(RECORDER_SOURCE, encoding="utf-8")
    (source / "BUILD").write_text("test-build\n", encoding="utf-8")
    (source / "VERSION").write_text(
        version if version_content is None else version_content,
        encoding="utf-8",
    )
    archive = root / PACKAGE_ASSET
    with tarfile.open(archive, "w:gz") as tar:
        tar.add(source, arcname="devsandbox-linux-x86_64")
        if extra_member is not None:
            extra_member(tar)
    return archive


def publish_release(root: Path, version: str, archive: Path, *, digest: str | None = None) -> None:
    """把假包与 SHA256SUMS 发布到本地服务的版本目录。"""
    target = root / version
    target.mkdir(parents=True, exist_ok=True)
    shutil.copy2(archive, target / PACKAGE_ASSET)
    if digest is None:
        digest = hashlib.sha256(archive.read_bytes()).hexdigest()
    (target / CHECKSUM_ASSET).write_text(
        f"{digest}  {PACKAGE_ASSET}\n",
        encoding="utf-8",
    )


@pytest.fixture
def sandbox(tmp_path: Path):
    """私有沙箱：临时根、临时目录、发布服务替身。"""

    class Sandbox:
        def __init__(self) -> None:
            self.root = tmp_path
            self.install_sh = isolated_installer(tmp_path)
            self.fake_root = tmp_path / "fakeroot"
            self.tmpdir = tmp_path / "tmpdir"
            self.releases = tmp_path / "releases"
            self.record = tmp_path / "record.json"
            self.fake_root.mkdir()
            self.tmpdir.mkdir()
            self.releases.mkdir()
            self.server = ReleaseServer(self.releases)

        def env(self, **overrides: str) -> dict[str, str]:
            env = dict(os.environ)
            env.update(
                {
                    "DEVSANDBOX_INSTALL_TEST_MODE": "1",
                    "DEVSANDBOX_INSTALL_TEST_ROOT": str(self.fake_root),
                    "DEVSANDBOX_INSTALL_TEST_SUDO_UID": "1234",
                    "DEVSANDBOX_INSTALL_TEST_PRESENT_DEPS": ALL_DEPS,
                    "DEVSANDBOX_INSTALL_TEST_RELEASE_BASE_URL": self.server.base_url,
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
            import json

            return json.loads(self.record.read_text(encoding="utf-8"))

    box = Sandbox()
    try:
        yield box
    finally:
        box.server.close()


def test_install_defaults_to_script_version(sandbox) -> None:
    """默认模式是 install，默认版本取脚本内置版本，选项按固定顺序传给安装器。"""
    archive = build_package(sandbox.root)
    publish_release(sandbox.releases, RELEASE_TAG, archive)

    result = sandbox.run([])

    assert result.returncode == 0, result.stderr
    payload = sandbox.record_payload()
    assert payload["argv"] == ["install", "--version", RELEASE_TAG]
    # 固定解释器与隔离模式：/usr/bin/python3 -I
    assert payload["executable"] == "/usr/bin/python3"
    assert payload["isolated"] is True
    # 部署者身份只取 sudo 部署者，且原样传给安装器
    assert payload["sudo_uid"] == "1234"
    assert f"/{RELEASE_TAG}/{PACKAGE_ASSET}" in sandbox.server.requested
    assert f"/{RELEASE_TAG}/{CHECKSUM_ASSET}" in sandbox.server.requested


def test_install_forwards_overrides_before_version(sandbox) -> None:
    """参数覆盖按 --host/--port/--data-root 顺序传递，--version 固定在最后。"""
    archive = build_package(sandbox.root)
    publish_release(sandbox.releases, RELEASE_TAG, archive)

    result = sandbox.run(
        ["install", "--host", "127.0.0.1", "--port", "39217", "--data-root", "/tmp/ds-root"]
    )

    assert result.returncode == 0, result.stderr
    assert sandbox.record_payload()["argv"] == [
        "install",
        "--host",
        "127.0.0.1",
        "--port",
        "39217",
        "--data-root",
        "/tmp/ds-root",
        "--version",
        RELEASE_TAG,
    ]


def test_explicit_version_downloads_from_matching_tag(sandbox) -> None:
    """指定版本时下载来源固定到该版本 tag，不经过 latest。"""
    archive = build_package(sandbox.root)
    publish_release(sandbox.releases, RELEASE_TAG, archive)
    older = build_package(sandbox.root / "older", version="0.6.0")
    publish_release(sandbox.releases, "v0.6.0", older)

    result = sandbox.run(["install", "--version", "v0.6.0"])

    assert result.returncode == 0, result.stderr
    assert sandbox.record_payload()["argv"] == ["install", "--version", "v0.6.0"]
    assert f"/v0.6.0/{PACKAGE_ASSET}" in sandbox.server.requested
    assert f"/{RELEASE_TAG}/{PACKAGE_ASSET}" not in sandbox.server.requested


@pytest.mark.parametrize(
    "version",
    [RELEASE_VERSION, "v0.7", "v0.7.0-rc1", "v0.7.0+build", "v0.07.0", "latest", "v0.7.0/../x", ""],
)
def test_invalid_version_is_rejected(sandbox, version: str) -> None:
    """非法版本一律拒绝，且不触发任何下载。"""
    result = sandbox.run(["install", "--version", version])

    assert result.returncode == 2, result.stderr
    assert "版本格式非法" in result.stderr
    assert not sandbox.record.exists()
    assert sandbox.server.requested == []


def test_checksum_mismatch_aborts_before_install(sandbox) -> None:
    """校验不通过即中止：不调用安装器、不落地任何实例文件。"""
    archive = build_package(sandbox.root)
    publish_release(sandbox.releases, RELEASE_TAG, archive, digest="0" * 64)

    result = sandbox.run(["install"])

    assert result.returncode == 4, result.stderr
    assert "校验失败" in result.stderr
    assert "期望 sha256" in result.stderr
    assert "实际 sha256" in result.stderr
    assert f"/{RELEASE_TAG}/{PACKAGE_ASSET}" in result.stderr
    assert not sandbox.record.exists()
    # 临时目录与解包产物已清理
    assert list(sandbox.tmpdir.iterdir()) == []


def test_missing_checksum_entry_aborts(sandbox) -> None:
    """SHA256SUMS 里没有对应资产条目时中止。"""
    archive = build_package(sandbox.root)
    publish_release(sandbox.releases, RELEASE_TAG, archive)
    (sandbox.releases / RELEASE_TAG / CHECKSUM_ASSET).write_text(
        f"{'1' * 64}  other-asset.tar.gz\n",
        encoding="utf-8",
    )

    result = sandbox.run(["install"])

    assert result.returncode == 4, result.stderr
    assert "没有" in result.stderr
    assert not sandbox.record.exists()


def test_tarball_with_symlink_is_rejected(sandbox) -> None:
    """归档里出现符号链接等非普通文件时拒绝解包。"""

    def add_symlink(tar: tarfile.TarFile) -> None:
        info = tarfile.TarInfo("devsandbox-linux-x86_64/evil-link")
        info.type = tarfile.SYMTYPE
        info.linkname = "/etc/passwd"
        tar.addfile(info)

    archive = build_package(sandbox.root, extra_member=add_symlink)
    publish_release(sandbox.releases, RELEASE_TAG, archive)

    result = sandbox.run(["install"])

    assert result.returncode == 4, result.stderr
    assert "非普通文件或目录条目" in result.stderr
    assert not sandbox.record.exists()
    assert list(sandbox.tmpdir.iterdir()) == []


def test_tarball_with_path_traversal_is_rejected(sandbox) -> None:
    """归档里出现越界路径时拒绝解包。"""

    def add_traversal(tar: tarfile.TarFile) -> None:
        payload = b"escaped\n"
        info = tarfile.TarInfo("../escaped.txt")
        info.size = len(payload)
        import io

        tar.addfile(info, io.BytesIO(payload))

    archive = build_package(sandbox.root, extra_member=add_traversal)
    publish_release(sandbox.releases, RELEASE_TAG, archive)

    result = sandbox.run(["install"])

    assert result.returncode == 4, result.stderr
    assert "路径非法" in result.stderr
    assert not sandbox.record.exists()


def test_version_file_mismatch_aborts(sandbox) -> None:
    """包内 VERSION 与目标版本不一致时中止。"""
    archive = build_package(sandbox.root, version_content="9.9.9\n")
    publish_release(sandbox.releases, RELEASE_TAG, archive)

    result = sandbox.run(["install"])

    assert result.returncode == 4, result.stderr
    assert "VERSION" in result.stderr
    assert not sandbox.record.exists()


def test_package_missing_required_entries_aborts(sandbox) -> None:
    """包内缺少 BUILD / apps / install.py 时中止。"""
    source = sandbox.root / "pkg-src" / "devsandbox-linux-x86_64"
    (source / "scripts" / "linux").mkdir(parents=True, exist_ok=True)
    (source / "VERSION").write_text(f"{RELEASE_VERSION}\n", encoding="utf-8")
    archive = sandbox.root / PACKAGE_ASSET
    with tarfile.open(archive, "w:gz") as tar:
        tar.add(source, arcname="devsandbox-linux-x86_64")
    publish_release(sandbox.releases, RELEASE_TAG, archive)

    result = sandbox.run(["install"])

    assert result.returncode == 4, result.stderr
    assert "缺少" in result.stderr
    assert not sandbox.record.exists()


def test_temporary_directory_is_cleaned_on_success(sandbox) -> None:
    """成功后临时目录与解包产物都被清理。"""
    archive = build_package(sandbox.root)
    publish_release(sandbox.releases, RELEASE_TAG, archive)

    result = sandbox.run(["install"])

    assert result.returncode == 0, result.stderr
    assert list(sandbox.tmpdir.iterdir()) == []


def test_hostile_path_is_ignored(sandbox, tmp_path: Path) -> None:
    """用户可写 PATH 里的同名二进制不会被执行：脚本固定使用可信系统 PATH。"""
    archive = build_package(sandbox.root)
    publish_release(sandbox.releases, RELEASE_TAG, archive)

    hostile = tmp_path / "hostile-bin"
    hostile.mkdir()
    marker = tmp_path / "marker.txt"
    for name in ("python3", "docker", "uv"):
        script = hostile / name
        script.write_text(
            f"#!/bin/sh\ntouch '{marker}'\nexit 1\n",
            encoding="utf-8",
        )
        script.chmod(0o755)

    result = sandbox.run(["install"], PATH=str(hostile))

    assert result.returncode == 0, result.stderr
    assert not marker.exists()
    assert sandbox.record_payload()["executable"] == "/usr/bin/python3"


def test_requires_elevation_outside_test_mode(sandbox, tmp_path: Path) -> None:
    """非测试模式下没有 sudo 提权时明确失败，且不联网。"""
    env = dict(os.environ)
    env.pop("DEVSANDBOX_INSTALL_TEST_MODE", None)
    env.pop("SUDO_UID", None)
    env["TMPDIR"] = str(sandbox.tmpdir)

    result = subprocess.run(
        ["/bin/bash", str(INSTALL_SH), "install"],
        env=env,
        capture_output=True,
        text=True,
        timeout=180,
        cwd=str(tmp_path),
    )

    assert result.returncode == 2, result.stderr
    assert "提权" in result.stderr or "sudo" in result.stderr
    assert sandbox.server.requested == []


@pytest.mark.parametrize(
    "host",
    ["not-an-ip", "127.0.0.256", "localhost"],
)
def test_invalid_host_is_rejected(sandbox, host: str) -> None:
    """监听地址只接受字面 IP。"""
    result = sandbox.run(["install", "--host", host])

    assert result.returncode == 2, result.stderr
    assert "监听地址" in result.stderr
    assert not sandbox.record.exists()


@pytest.mark.parametrize("port", ["0", "65536", "abc", "-1"])
def test_invalid_port_is_rejected(sandbox, port: str) -> None:
    """端口必须是 1-65535 的整数。"""
    result = sandbox.run(["install", "--port", port])

    assert result.returncode == 2, result.stderr
    assert "端口" in result.stderr
    assert not sandbox.record.exists()


def test_relative_data_root_is_rejected(sandbox) -> None:
    """数据根必须是绝对路径。"""
    result = sandbox.run(["install", "--data-root", "relative/path"])

    assert result.returncode == 2, result.stderr
    assert "绝对路径" in result.stderr
    assert not sandbox.record.exists()


@pytest.mark.parametrize("value", ["on", "off"])
def test_web_ui_option_is_forwarded_to_the_installer(sandbox, value: str) -> None:
    """网页控制台开关原样传给安装器（不传时安装器自己按默认值处理）。"""
    archive = build_package(sandbox.root)
    publish_release(sandbox.releases, RELEASE_TAG, archive)

    result = sandbox.run(["install", "--web-ui", value])

    assert result.returncode == 0, result.stderr
    assert sandbox.record_payload()["argv"] == ["install", "--web-ui", value, "--version", RELEASE_TAG]


def test_web_ui_equals_form_is_forwarded(sandbox) -> None:
    """--web-ui=off 与空格写法等价。"""
    archive = build_package(sandbox.root)
    publish_release(sandbox.releases, RELEASE_TAG, archive)

    result = sandbox.run(["install", "--web-ui=off"])

    assert result.returncode == 0, result.stderr
    assert sandbox.record_payload()["argv"] == ["install", "--web-ui", "off", "--version", RELEASE_TAG]


@pytest.mark.parametrize("value", ["yes", "no", "1", "ON ", "on|off", ""])
def test_invalid_web_ui_value_is_rejected(sandbox, value: str) -> None:
    """开关只接受 on / off：其它值一律拒绝，且不触发下载。"""
    result = sandbox.run(["install", "--web-ui", value])

    assert result.returncode == 2, result.stderr
    assert "on 或 off" in result.stderr
    assert not sandbox.record.exists()
    assert sandbox.server.requested == []


def test_web_ui_without_value_is_rejected(sandbox) -> None:
    """--web-ui 缺参数直接拒绝。"""
    result = sandbox.run(["install", "--web-ui"])

    assert result.returncode == 2, result.stderr
    assert "--web-ui 需要参数" in result.stderr
    assert not sandbox.record.exists()
    assert sandbox.server.requested == []


def test_help_documents_modes_and_defaults(sandbox) -> None:
    """--help 无交互退出，并写明模式与默认值。"""
    result = sandbox.run(["--help"])

    assert result.returncode == 0, result.stderr
    for token in ("install", "upgrade", "rollback", "uninstall", "--version", "--host", "--port", "--data-root"):
        assert token in result.stdout
    assert "28642" in result.stdout
    assert "0.0.0.0" in result.stdout


def test_help_documents_the_web_ui_switch(sandbox) -> None:
    """--help 写明网页控制台开关与首次默认值。"""
    result = sandbox.run(["--help"])

    assert result.returncode == 0, result.stderr
    assert "--web-ui" in result.stdout
    assert "on|off" in result.stdout
    assert "默认 on" in result.stdout


def test_no_start_option_is_not_supported(sandbox) -> None:
    """本轮不做「安装后不启动」开关：未知选项直接拒绝。"""
    result = sandbox.run(["install", "--no-start"])

    assert result.returncode == 2, result.stderr
    assert "未知选项" in result.stderr
    assert not sandbox.record.exists()


def test_script_declares_single_release_tag() -> None:
    """源码内只有唯一版本行，供发布链核对安装脚本版本字段。"""
    text = INSTALL_SH.read_text(encoding="utf-8")
    tags = [line for line in text.splitlines() if line.startswith("RELEASE_TAG=")]
    assert len(tags) == 1, tags
    value = tags[0].split("=", 1)[1].strip().strip("'\"")
    assert value.startswith("v")
    parts = value[1:].split(".")
    assert len(parts) == 3
    assert all(part.isdigit() for part in parts)
    # 版本号不得在脚本其它位置重复出现
    assert text.count(value) == 1
    # 脚本内置版本必须与仓库正式版本一致（发布链门禁之外的兜底断言）
    assert RELEASE_VERSION == repo_release_version()


# ---------------------------------------------------------------------------
# Host Docker and per-sandbox Rootless Docker preflight
# ---------------------------------------------------------------------------


def test_shipped_script_has_no_environment_test_backdoor() -> None:
    text = INSTALL_SH.read_text(encoding="utf-8")
    assert "DEVSANDBOX_INSTALL_TEST_MODE" not in text
    assert "DEVSANDBOX_INSTALL_TEST_ROOT" not in text
    assert "TEST_RELEASE_BASE_URL" not in text
    for name in ("DOCKER_HOST", "DOCKER_CONTEXT", "DOCKER_CONFIG", "TMPDIR"):
        assert name in text


def test_rootless_preflight_checks_tools_without_daemon_or_group_requirement() -> None:
    text = INSTALL_SH.read_text(encoding="utf-8")
    probe = text.split("probe_rootless_docker() {", 1)[1].split("\n}", 1)[0]
    for tool in ("dockerd-rootless.sh", "dockerd-rootless-setuptool.sh", "rootlesskit", "slirp4netns", "newuidmap", "newgidmap"):
        assert tool in probe
    assert "docker info" not in probe
    assert "groups" not in probe
    assert "不要求部署者自己的 daemon 或 Docker 组" in text


def test_system_uv_preflight_explains_trusted_install_location() -> None:
    text = INSTALL_SH.read_text(encoding="utf-8")
    assert "/usr/local/bin/uv" in text
    assert "~/.local/bin/uv" in text
    assert 'path_trusted "$uv_path"' in text
