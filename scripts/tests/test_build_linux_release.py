"""Linux 发布打包与发布链的自动化覆盖。

运行方式（仓库内、隔离环境）::

    uv run --no-project --with pytest pytest scripts/tests/test_build_linux_release.py

覆盖内容：
  - 发布目录固定三个产物、内容与命名
  - SHA256SUMS 覆盖安装脚本与发布包，且与实际内容一致
  - tar 内无顶层前缀、只有普通文件与目录、白名单齐全、生成文件被排除
  - VERSION / BUILD 内容正确
  - 版本不一致时中止且不产出文件
  - 出包测试：解包后 `uv sync --frozen --no-dev --no-editable --all-packages` 可用
  - 发布链：release.yml 产出三件套并在同一次 gh release 里带上，Actions 全部按 SHA 固定

说明：仓库里的 `scripts/linux/install.sh` 与 `scripts/linux/install.py` 由另一条
任务线交付；在它们就绪前，本文件用「临时仓库副本 + 等价占位安装脚本」跑通等价路径，
不改动仓库内任何文件，也不影响本机进程。
"""

from __future__ import annotations

import hashlib
import importlib.util
import os
import re
import shutil
import subprocess
import sys
import tarfile
from pathlib import Path

import pytest

sys.dont_write_bytecode = True

REPO_ROOT = Path(__file__).resolve().parents[2]
BUILD_SCRIPT = REPO_ROOT / "scripts" / "build-linux-release.py"
WORKFLOW = REPO_ROOT / ".github" / "workflows" / "release.yml"
CURRENT_TAG = "v0.7.0"
CURRENT_VERSION = "0.7.0"


def load_build_module():
    """按文件路径加载构建脚本模块（脚本名带连字符，不能直接 import）。"""
    spec = importlib.util.spec_from_file_location("build_linux_release", BUILD_SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


BUILD = load_build_module()


PLACEHOLDER_INSTALL_SH = """#!/usr/bin/env bash
# 测试占位安装脚本：只保留发布链需要的 RELEASE_TAG 唯一版本出口。
set -euo pipefail

RELEASE_TAG='{tag}'

echo "placeholder installer for {tag}"
"""

PLACEHOLDER_INSTALL_PY = '''"""测试占位安装入口。"""

RELEASE_VERSION = "{version}"


def main() -> int:
    print("placeholder installer")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
'''


def run_git(args: list[str], cwd: Path) -> str:
    completed = subprocess.run(
        ["git", *args],
        cwd=cwd,
        check=True,
        capture_output=True,
        text=True,
    )
    return completed.stdout.strip()


@pytest.fixture(scope="module")
def source_root(tmp_path_factory) -> Path:
    """真实仓库的发布相关子集副本 + 等价占位安装脚本。

    副本只包含构建脚本白名单覆盖到的路径，加上占位的
    scripts/linux/install.sh 与 scripts/linux/install.py。
    仓库内真实文件不被改动。
    """
    root = tmp_path_factory.mktemp("linux-release-source")

    def copy(relative: str) -> None:
        source = REPO_ROOT / relative
        target = root / relative
        if source.is_dir():
            shutil.copytree(
                source,
                target,
                ignore=shutil.ignore_patterns("__pycache__", "*.pyc", ".pytest_cache", ".ruff_cache"),
            )
        else:
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(source, target)

    for relative in BUILD.WHITELIST_FILES:
        copy(relative)
    for relative in BUILD.WHITELIST_DIRS:
        copy(relative)

    linux_dir = root / "scripts" / "linux"
    linux_dir.mkdir(parents=True, exist_ok=True)
    install_sh = linux_dir / "install.sh"
    real_install_sh = REPO_ROOT / "scripts" / "linux" / "install.sh"
    if real_install_sh.is_file():
        # 仓库里已经有真实安装脚本时直接用真实文件。
        shutil.copy2(real_install_sh, install_sh)
    else:
        install_sh.write_text(PLACEHOLDER_INSTALL_SH.format(tag=CURRENT_TAG), encoding="utf-8")
    install_sh.chmod(0o755)

    real_install_py = REPO_ROOT / "scripts" / "linux" / "install.py"
    if real_install_py.is_file():
        shutil.copy2(real_install_py, linux_dir / "install.py")
    else:
        (linux_dir / "install.py").write_text(
            PLACEHOLDER_INSTALL_PY.format(version=CURRENT_VERSION), encoding="utf-8"
        )

    # 让构建脚本能取到 git 短哈希（BUILD 文件内容）。
    run_git(["init", "--quiet"], root)
    run_git(["add", "-A"], root)
    run_git(
        [
            "-c",
            "user.email=tests@example.invalid",
            "-c",
            "user.name=release-tests",
            "commit",
            "--quiet",
            "-m",
            "release test fixture",
        ],
        root,
    )
    return root


def run_build(source_root: Path, output: Path, tag: str = CURRENT_TAG, extra: list[str] | None = None):
    command = [
        sys.executable,
        str(BUILD_SCRIPT),
        "--tag",
        tag,
        "--output",
        str(output),
        "--source-root",
        str(source_root),
    ]
    if extra:
        command.extend(extra)
    return subprocess.run(command, capture_output=True, text=True, cwd=str(source_root))


def sha256_of(path: Path) -> str:
    digest = hashlib.sha256()
    digest.update(path.read_bytes())
    return digest.hexdigest()


def read_checksums(path: Path) -> dict[str, str]:
    entries: dict[str, str] = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        digest, name = line.split(None, 1)
        entries[name.strip()] = digest
    return entries


# ---------------------------------------------------------------- 产物


def test_build_produces_exactly_three_artifacts(source_root: Path, tmp_path: Path) -> None:
    output = tmp_path / "release"
    result = run_build(source_root, output)
    assert result.returncode == 0, result.stderr

    produced = sorted(path.name for path in output.iterdir())
    assert produced == ["SHA256SUMS", "devsandbox-linux-x86_64.tar.gz", "install.sh"]
    for path in output.iterdir():
        assert path.stat().st_size > 0, f"{path.name} 是空文件"


def test_install_script_is_copied_verbatim(source_root: Path, tmp_path: Path) -> None:
    output = tmp_path / "release"
    assert run_build(source_root, output).returncode == 0
    shipped = output / "install.sh"
    assert shipped.read_bytes() == (source_root / "scripts/linux/install.sh").read_bytes()
    assert os.access(shipped, os.X_OK), "install.sh 必须可执行"


def test_sha256sums_covers_script_and_package(source_root: Path, tmp_path: Path) -> None:
    output = tmp_path / "release"
    assert run_build(source_root, output).returncode == 0

    entries = read_checksums(output / "SHA256SUMS")
    assert set(entries) == {"install.sh", "devsandbox-linux-x86_64.tar.gz"}
    assert entries["install.sh"] == sha256_of(output / "install.sh")
    assert entries["devsandbox-linux-x86_64.tar.gz"] == sha256_of(
        output / "devsandbox-linux-x86_64.tar.gz"
    )

    if shutil.which("sha256sum"):
        verified = subprocess.run(
            ["sha256sum", "-c", "SHA256SUMS"],
            cwd=str(output),
            capture_output=True,
            text=True,
        )
        assert verified.returncode == 0, verified.stdout + verified.stderr


# ---------------------------------------------------------------- tar 布局


def test_tarball_layout_has_no_top_level_prefix(source_root: Path, tmp_path: Path) -> None:
    output = tmp_path / "release"
    assert run_build(source_root, output).returncode == 0

    with tarfile.open(output / "devsandbox-linux-x86_64.tar.gz", mode="r:gz") as archive:
        members = archive.getmembers()
        names = [member.name for member in members]

        assert all(not member.isfile() or member.isfile() for member in members)
        assert all(member.isfile() or member.isdir() for member in members), "包里只允许普通文件与目录"
        assert not any(name.startswith("/") for name in names)
        assert not any(".." in Path(name).parts for name in names)

        top_level = {Path(name).parts[0] for name in names}
        assert top_level == {"VERSION", "BUILD", "apps", "scripts"}

        assert "VERSION" in names
        assert "BUILD" in names
        assert "apps/pyproject.toml" in names
        assert "apps/.python-version" in names
        assert "apps/uv.lock" in names
        assert "apps/core/pyproject.toml" in names
        assert "apps/web/backend/pyproject.toml" in names
        assert "scripts/linux/install.py" in names

        core_sources = [name for name in names if name.startswith("apps/core/src/")]
        backend_sources = [name for name in names if name.startswith("apps/web/backend/src/")]
        assert core_sources, "核心包源码必须收录"
        assert backend_sources, "服务端源码必须收录"

        forbidden = [
            name
            for name in names
            if "__pycache__" in name
            or name.endswith(".pyc")
            or "node_modules" in name
            or "/tests/" in name
            or name.endswith(".egg-info")
            or ".pytest_cache" in name
        ]
        assert not forbidden, f"包里混进了无关或生成文件：{forbidden}"


def test_tarball_version_and_build_files(source_root: Path, tmp_path: Path) -> None:
    output = tmp_path / "release"
    assert run_build(source_root, output).returncode == 0

    with tarfile.open(output / "devsandbox-linux-x86_64.tar.gz", mode="r:gz") as archive:
        version_member = archive.extractfile("VERSION")
        build_member = archive.extractfile("BUILD")
        assert version_member is not None and build_member is not None
        version_payload = version_member.read().decode("utf-8")
        build_payload = build_member.read().decode("utf-8")

    assert version_payload == f"{CURRENT_VERSION}\n", "VERSION 只放版本号加换行"
    expected_build = run_git(["rev-parse", "--short", "HEAD"], source_root)
    assert build_payload.strip() == expected_build
    assert re.fullmatch(r"[0-9a-f]{7,40}", build_payload.strip())


def test_build_is_reproducible(source_root: Path, tmp_path: Path) -> None:
    first = tmp_path / "first"
    second = tmp_path / "second"
    assert run_build(source_root, first).returncode == 0
    assert run_build(source_root, second).returncode == 0
    assert sha256_of(first / "devsandbox-linux-x86_64.tar.gz") == sha256_of(
        second / "devsandbox-linux-x86_64.tar.gz"
    )


# ---------------------------------------------------------------- 版本门禁


def test_tag_version_mismatch_aborts(source_root: Path, tmp_path: Path) -> None:
    output = tmp_path / "release"
    result = run_build(source_root, output, tag="v9.9.9")
    assert result.returncode != 0
    assert "版本不一致" in result.stderr
    assert not output.exists() or not list(output.iterdir()), "版本不一致时不得产出文件"


def test_install_script_tag_mismatch_aborts(source_root: Path, tmp_path: Path) -> None:
    install_sh = source_root / "scripts" / "linux" / "install.sh"
    original = install_sh.read_text(encoding="utf-8")
    try:
        install_sh.write_text(original.replace(CURRENT_TAG, "v0.6.0"), encoding="utf-8")
        output = tmp_path / "release"
        result = run_build(source_root, output)
        assert result.returncode != 0
        assert "RELEASE_TAG" in result.stderr
    finally:
        install_sh.write_text(original, encoding="utf-8")


def test_missing_install_script_aborts(source_root: Path, tmp_path: Path) -> None:
    install_sh = source_root / "scripts" / "linux" / "install.sh"
    backup = install_sh.read_bytes()
    try:
        install_sh.unlink()
        output = tmp_path / "release"
        result = run_build(source_root, output)
        assert result.returncode != 0
        assert "install.sh" in result.stderr
    finally:
        install_sh.write_bytes(backup)


def test_core_runtime_version_mismatch_aborts(source_root: Path, tmp_path: Path) -> None:
    core_init = source_root / "apps" / "core" / "src" / "sandbox_platform" / "__init__.py"
    original = core_init.read_text(encoding="utf-8")
    try:
        core_init.write_text(original.replace('__version__ = "0.7.0"', '__version__ = "0.1.0"'), encoding="utf-8")
        output = tmp_path / "release"
        result = run_build(source_root, output)
        assert result.returncode != 0
        assert "__version__" in result.stderr
    finally:
        core_init.write_text(original, encoding="utf-8")


def test_invalid_tag_is_rejected(source_root: Path, tmp_path: Path) -> None:
    result = run_build(source_root, tmp_path / "release", tag="0.7.0")
    assert result.returncode != 0
    assert "vX.Y.Z" in result.stderr


# ---------------------------------------------------------------- 出包测试


@pytest.mark.skipif(
    os.environ.get("DEVSBANDBOX_SKIP_SLOW") == "1",
    reason="DEVSBANDBOX_SKIP_SLOW=1 跳过出包测试（需要联网解析依赖）",
)
def test_extracted_package_can_be_synced_with_uv(source_root: Path, tmp_path: Path) -> None:
    """出包测试：解包后 uv sync --frozen --no-dev --no-editable --all-packages 可用。"""
    output = tmp_path / "release"
    assert run_build(source_root, output).returncode == 0

    extracted = tmp_path / "extracted"
    extracted.mkdir()
    with tarfile.open(output / "devsandbox-linux-x86_64.tar.gz", mode="r:gz") as archive:
        archive.extractall(extracted, filter="data")

    project = extracted / "apps"
    assert (project / "pyproject.toml").is_file()

    synced = subprocess.run(
        [
            "uv",
            "sync",
            "--frozen",
            "--no-dev",
            "--no-editable",
            "--all-packages",
        ],
        cwd=str(project),
        capture_output=True,
        text=True,
    )
    assert synced.returncode == 0, synced.stdout + synced.stderr

    imported = subprocess.run(
        [
            str(project / ".venv" / "bin" / "python"),
            "-c",
            "import sandbox_platform, sandbox_console; print('ok')",
        ],
        cwd=str(project),
        capture_output=True,
        text=True,
    )
    assert imported.returncode == 0, imported.stdout + imported.stderr


# ---------------------------------------------------------------- 发布链


def test_release_workflow_builds_and_ships_linux_assets() -> None:
    text = WORKFLOW.read_text(encoding="utf-8")

    assert "build-linux-release.py" in text, "发布链必须调用 Linux 打包脚本"
    assert 'SANDBOX_BUILD=$(git rev-parse --short HEAD)' in text
    assert '$build = (git rev-parse --short HEAD).Trim()' in text
    assert '--build-id "$SANDBOX_BUILD"' in text
    assert "needs: [build-windows, build-linux-release]" in text
    for name in ("install.sh", "devsandbox-linux-x86_64.tar.gz", "SHA256SUMS"):
        assert name in text, f"发布链必须处理资产 {name}"

    create_release = text.split("create-release:", 1)[1]
    assert "gh release create" in create_release
    for name in ("install.sh", "devsandbox-linux-x86_64.tar.gz", "SHA256SUMS"):
        assert name in create_release, f"同一次 gh release 必须带上 {name}"


def test_release_workflow_pins_actions_by_sha() -> None:
    text = WORKFLOW.read_text(encoding="utf-8")
    uses_lines = [line.strip() for line in text.splitlines() if line.strip().startswith("uses:")]
    assert uses_lines, "发布链里应当有 actions 依赖"
    for line in uses_lines:
        reference = line[len("uses:") :].strip().strip("'\"")
        assert "@" in reference
        _, sha = reference.rsplit("@", 1)
        assert re.fullmatch(r"[0-9a-f]{40}", sha), f"action 必须按完整 SHA 固定：{reference}"


def test_repository_version_fields_are_unified() -> None:
    """仓库内软件版本字段必须与当前目标版本一致。"""
    completed = subprocess.run(
        [
            "node",
            str(REPO_ROOT / "scripts" / "verify-release-version.mjs"),
            CURRENT_TAG,
            "--skip-linux",
        ],
        capture_output=True,
        text=True,
        cwd=str(REPO_ROOT),
    )
    assert completed.returncode == 0, completed.stdout + completed.stderr
    assert "matches" in completed.stdout


def test_set_release_version_check_mode_passes() -> None:
    completed = subprocess.run(
        [
            "node",
            str(REPO_ROOT / "scripts" / "set-release-version.mjs"),
            CURRENT_VERSION,
            "--check",
        ],
        capture_output=True,
        text=True,
        cwd=str(REPO_ROOT),
    )
    assert completed.returncode == 0, completed.stdout + completed.stderr


def test_strict_linux_gate_reports_missing_install_script() -> None:
    """Linux 安装脚本未就绪时，严格门禁必须明确报错而不是静默放行。"""
    install_sh = REPO_ROOT / "scripts" / "linux" / "install.sh"
    completed = subprocess.run(
        ["node", str(REPO_ROOT / "scripts" / "verify-release-version.mjs"), CURRENT_TAG],
        capture_output=True,
        text=True,
        cwd=str(REPO_ROOT),
    )
    if install_sh.exists():
        assert completed.returncode == 0, completed.stdout + completed.stderr
    else:
        assert completed.returncode != 0
        assert "install.sh" in completed.stdout + completed.stderr
