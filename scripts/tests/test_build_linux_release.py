"""Linux 发布打包与发布链的自动化覆盖。

运行方式（仓库内、隔离环境）::

    uv run --no-project --with pytest pytest scripts/tests/test_build_linux_release.py

覆盖内容：
  - 发布目录固定三个产物、内容与命名
  - SHA256SUMS 覆盖安装脚本与发布包，且与实际内容一致
  - tar 内无顶层前缀、只有普通文件与目录、白名单齐全、生成文件被排除
  - VERSION / BUILD 内容正确
  - 同版客户端：``frontend/dist/index.html`` 与全部必要静态资产随包发布
  - 前端产物门禁：版本来源、依赖、路径、体积、私钥头及必需语音端点
  - 版本不一致时中止且不产出文件
  - 出包测试：解包后 `uv sync --frozen --no-dev --no-editable --all-packages` 可用
  - 发布链：release.yml 产出三件套并在同一次 gh release 里带上，Actions 全部按 SHA 固定

仓库内真实安装脚本已纳入副本；前端产物用小型临时 dist 夹具覆盖门禁边界，真实 Vite production
产物由发布集成检查单独验证。所有临时文件均由 pytest 临时目录管理。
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


def _repo_release_tag() -> str:
    """读仓库当前的发布 tag（安装脚本内置版本即发布版本出口）。

    版本期望随正式版本走：这里动态读取，避免每发一版都要改测试里的字面量。
    """
    text = (REPO_ROOT / "scripts" / "linux" / "install.sh").read_text(encoding="utf-8")
    match = re.search(r"^RELEASE_TAG=(['\"])(v[^'\"\n]+)\1[ \t]*\r?$", text, re.MULTILINE)
    assert match is not None, "scripts/linux/install.sh 缺少 RELEASE_TAG"
    return match.group(2)


CURRENT_TAG = _repo_release_tag()
CURRENT_VERSION = CURRENT_TAG[1:]
VOICE_ENDPOINT = "https://dev.sankabox.com/edge/stt"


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
    """真实仓库发布相关文件的隔离副本，缺失安装入口时才使用占位文件。

    副本包含打包白名单、全部 ``scripts/linux/*.py``、前端版本来源与语音端点配置。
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
    for relative in (BUILD.FRONTEND_VERSION_FILE, BUILD.FRONTEND_ENV_FILE):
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

    # 发布包按 scripts/linux/*.py 收录；测试副本必须同样齐全，否则会漏掉
    # health/lifecycle/sysops 这类被安装脚本调用的模块。
    for source in sorted((REPO_ROOT / "scripts" / "linux").glob("*.py")):
        shutil.copy2(source, linux_dir / source.name)
    if not (linux_dir / "install.py").is_file():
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


def write_minimal_dist(
    dist: Path,
    version: str = CURRENT_VERSION,
    build_id: str = "0badc0de",
    *,
    voice_endpoint: str = VOICE_ENDPOINT,
) -> Path:
    """写一份最小的前端产物夹具（只放在临时目录里）。

    内容与真实构建产物同构：入口页引用静态资源，资源里带版本号、构建短哈希
    与官方语音端点（构建期注入的字面量）。
    """
    assets = dist / "assets"
    assets.mkdir(parents=True, exist_ok=True)
    (dist / "index.html").write_text(
        "<!doctype html>\n"
        '<html lang="zh-CN"><head><meta charset="UTF-8" />'
        '<script type="module" crossorigin src="./assets/app.js"></script>'
        '<link rel="stylesheet" crossorigin href="./assets/app.css" />'
        '</head><body><div id="root"></div></body></html>\n',
        encoding="utf-8",
    )
    (assets / "app.js").write_text(
        f'const v="{version}",b="{build_id}",e="{voice_endpoint}";export{{v,b,e}};\n',
        encoding="utf-8",
    )
    (assets / "app.css").write_text("body{margin:0}\n", encoding="utf-8")
    return dist


@pytest.fixture
def frontend_dist(source_root: Path, tmp_path: Path) -> Path:
    """小体积前端产物夹具：版本与构建短哈希都对得上这次构建。"""
    build_id = run_git(["rev-parse", "--short", "HEAD"], source_root)
    return write_minimal_dist(tmp_path / "frontend-dist", CURRENT_VERSION, build_id)


def run_build(
    source_root: Path,
    output: Path,
    tag: str = CURRENT_TAG,
    extra: list[str] | None = None,
    frontend_dist: Path | None = None,
):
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
    if frontend_dist is not None:
        command.extend(["--frontend-dist", str(frontend_dist)])
    if extra:
        command.extend(extra)
    return subprocess.run(command, capture_output=True, text=True, cwd=str(source_root))


def run_verify(
    source_root: Path,
    dist: Path,
    tag: str = CURRENT_TAG,
    build_id: str | None = None,
):
    command = [
        sys.executable,
        str(BUILD_SCRIPT),
        "--verify-frontend-dist",
        str(dist),
        "--tag",
        tag,
        "--source-root",
        str(source_root),
    ]
    if build_id is not None:
        command.extend(["--build-id", build_id])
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


def test_build_produces_exactly_three_artifacts(
    source_root: Path, frontend_dist: Path, tmp_path: Path
) -> None:
    output = tmp_path / "release"
    result = run_build(source_root, output, frontend_dist=frontend_dist)
    assert result.returncode == 0, result.stderr

    produced = sorted(path.name for path in output.iterdir())
    assert produced == ["SHA256SUMS", "devsandbox-linux-x86_64.tar.gz", "install.sh"]
    for path in output.iterdir():
        assert path.stat().st_size > 0, f"{path.name} 是空文件"


def test_install_script_is_copied_verbatim(
    source_root: Path, frontend_dist: Path, tmp_path: Path
) -> None:
    output = tmp_path / "release"
    assert run_build(source_root, output, frontend_dist=frontend_dist).returncode == 0
    shipped = output / "install.sh"
    assert shipped.read_bytes() == (source_root / "scripts/linux/install.sh").read_bytes()
    assert os.access(shipped, os.X_OK), "install.sh 必须可执行"


def test_sha256sums_covers_script_and_package(
    source_root: Path, frontend_dist: Path, tmp_path: Path
) -> None:
    output = tmp_path / "release"
    assert run_build(source_root, output, frontend_dist=frontend_dist).returncode == 0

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


def test_tarball_layout_has_no_top_level_prefix(
    source_root: Path, frontend_dist: Path, tmp_path: Path
) -> None:
    output = tmp_path / "release"
    assert run_build(source_root, output, frontend_dist=frontend_dist).returncode == 0

    with tarfile.open(output / "devsandbox-linux-x86_64.tar.gz", mode="r:gz") as archive:
        members = archive.getmembers()
        names = [member.name for member in members]

        assert all(member.isfile() or member.isdir() for member in members), "包里只允许普通文件与目录"
        assert not any(name.startswith("/") for name in names)
        assert not any(".." in Path(name).parts for name in names)

        top_level = {Path(name).parts[0] for name in names}
        assert top_level == {"VERSION", "BUILD", "apps", "scripts", "frontend"}

        assert "VERSION" in names
        assert "BUILD" in names
        assert "apps/pyproject.toml" in names
        assert "apps/.python-version" in names
        assert "apps/uv.lock" in names
        assert "apps/core/pyproject.toml" in names
        assert "apps/web/backend/pyproject.toml" in names
        for script in ("install.py", "health.py", "lifecycle.py", "sysops.py"):
            assert f"scripts/linux/{script}" in names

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


def test_tarball_version_and_build_files(
    source_root: Path, frontend_dist: Path, tmp_path: Path
) -> None:
    output = tmp_path / "release"
    assert run_build(source_root, output, frontend_dist=frontend_dist).returncode == 0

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


def test_build_is_reproducible(
    source_root: Path, frontend_dist: Path, tmp_path: Path
) -> None:
    first = tmp_path / "first"
    second = tmp_path / "second"
    assert run_build(source_root, first, frontend_dist=frontend_dist).returncode == 0
    assert run_build(source_root, second, frontend_dist=frontend_dist).returncode == 0
    assert sha256_of(first / "devsandbox-linux-x86_64.tar.gz") == sha256_of(
        second / "devsandbox-linux-x86_64.tar.gz"
    )


# ---------------------------------------------------------------- 同版客户端


def test_frontend_dist_must_be_given_explicitly(source_root: Path, tmp_path: Path) -> None:
    """不显式给前端产物目录就必须中止（防止误用仓库里残留的旧产物）。"""
    output = tmp_path / "release"
    result = run_build(source_root, output)
    assert result.returncode != 0
    assert "--frontend-dist" in result.stderr
    assert not output.exists() or not list(output.iterdir()), "缺前端产物时不得产出文件"


def test_tarball_contains_same_version_client(
    source_root: Path, frontend_dist: Path, tmp_path: Path
) -> None:
    """包内必须有 frontend/dist/index.html 与全部必要静态资产。"""
    output = tmp_path / "release"
    assert run_build(source_root, output, frontend_dist=frontend_dist).returncode == 0

    with tarfile.open(output / "devsandbox-linux-x86_64.tar.gz", mode="r:gz") as archive:
        names = archive.getnames()
        index_member = archive.extractfile("frontend/dist/index.html")
        assert index_member is not None
        index_payload = index_member.read().decode("utf-8")

    assert "frontend/dist/index.html" in names
    assert "frontend/dist/assets/app.js" in names
    assert "frontend/dist/assets/app.css" in names
    assert "./assets/app.js" in index_payload, "入口页必须引用包内的静态资源"

    # 客户端与后端同版：产物里的版本号与构建短哈希都要在。
    app_member = tarfile.open(output / "devsandbox-linux-x86_64.tar.gz", mode="r:gz")
    try:
        payload = app_member.extractfile("frontend/dist/assets/app.js")
        assert payload is not None
        text = payload.read().decode("utf-8")
    finally:
        app_member.close()
    assert CURRENT_VERSION in text
    assert run_git(["rev-parse", "--short", "HEAD"], source_root) in text


def test_frontend_dist_missing_index_aborts(
    source_root: Path, frontend_dist: Path, tmp_path: Path
) -> None:
    (frontend_dist / "index.html").unlink()
    output = tmp_path / "release"
    result = run_build(source_root, output, frontend_dist=frontend_dist)
    assert result.returncode != 0
    assert "index.html" in result.stderr


def test_frontend_dist_version_mismatch_aborts(
    source_root: Path, frontend_dist: Path, tmp_path: Path
) -> None:
    """产物里不是这一版（版本号对不上）必须中止。"""
    app_js = frontend_dist / "assets" / "app.js"
    app_js.write_text(
        app_js.read_text(encoding="utf-8").replace(CURRENT_VERSION, "0.6.0"),
        encoding="utf-8",
    )
    output = tmp_path / "release"
    result = run_build(source_root, output, frontend_dist=frontend_dist)
    assert result.returncode != 0
    assert "版本号" in result.stderr


def test_frontend_dist_build_id_mismatch_aborts(
    source_root: Path, frontend_dist: Path, tmp_path: Path
) -> None:
    """产物不是这一次构建出来的（构建短哈希对不上）必须中止。"""
    output = tmp_path / "release"
    result = run_build(
        source_root,
        output,
        frontend_dist=frontend_dist,
        extra=["--build-id", "0123456"],
    )
    assert result.returncode != 0
    assert "构建短哈希" in result.stderr


def test_frontend_dist_hidden_file_aborts(
    source_root: Path, frontend_dist: Path, tmp_path: Path
) -> None:
    (frontend_dist / ".hidden").write_text("x", encoding="utf-8")
    output = tmp_path / "release"
    result = run_build(source_root, output, frontend_dist=frontend_dist)
    assert result.returncode != 0
    assert "隐藏文件" in result.stderr


def test_frontend_dist_missing_dependency_aborts(
    source_root: Path, frontend_dist: Path, tmp_path: Path
) -> None:
    """入口页引用的资源不在产物里 = 坏包，必须中止。"""
    (frontend_dist / "assets" / "app.js").unlink()
    output = tmp_path / "release"
    result = run_build(source_root, output, frontend_dist=frontend_dist)
    assert result.returncode != 0
    assert "缺少被引用的文件" in result.stderr


def test_frontend_dist_private_key_aborts(
    source_root: Path, frontend_dist: Path, tmp_path: Path
) -> None:
    """产物里混进私钥必须中止（只认高信号 PEM 头，不扫描普通 token 文案）。"""
    (frontend_dist / "assets" / "app.js").write_text(
        f'const v="{CURRENT_VERSION}";const k="-----BEGIN RSA PRIVATE KEY-----";\n',
        encoding="utf-8",
    )
    output = tmp_path / "release"
    result = run_build(source_root, output, frontend_dist=frontend_dist)
    assert result.returncode != 0
    assert "私钥头" in result.stderr


def test_frontend_dist_voice_endpoint_required(
    source_root: Path, frontend_dist: Path, tmp_path: Path
) -> None:
    """客户端必须带上官方语音端点（语音依赖）。"""
    app_js = frontend_dist / "assets" / "app.js"
    app_js.write_text(
        app_js.read_text(encoding="utf-8").replace(VOICE_ENDPOINT, ""),
        encoding="utf-8",
    )
    output = tmp_path / "release"
    result = run_build(source_root, output, frontend_dist=frontend_dist)
    assert result.returncode != 0
    assert "语音端点" in result.stderr


def test_collect_frontend_entries_excludes_unrelated(frontend_dist: Path) -> None:
    """无关文件（隐藏文件、无关目录、源码映射、空文件）不进包。"""
    (frontend_dist / ".hidden").write_text("x", encoding="utf-8")
    (frontend_dist / "assets" / "app.js.map").write_text("{}", encoding="utf-8")
    (frontend_dist / "assets" / "empty.txt").write_text("", encoding="utf-8")
    node_modules = frontend_dist / "node_modules" / "pkg"
    node_modules.mkdir(parents=True)
    (node_modules / "index.js").write_text("x", encoding="utf-8")

    included, excluded = BUILD.collect_frontend_entries(frontend_dist)
    included_names = {relative for relative, _ in included}
    assert included_names == {"index.html", "assets/app.js", "assets/app.css"}
    assert {name.rstrip("/") for name in excluded} == {
        ".hidden",
        "assets/app.js.map",
        "assets/empty.txt",
        "node_modules",
    }


def test_frontend_dist_can_be_built_without_git_history(
    source_root: Path, frontend_dist: Path, tmp_path: Path
) -> None:
    """checkout/artifact 没有 git 历史时，用 CI 显式 BUILD 与 tag 环境仍可打包。"""
    detached = tmp_path / "detached-source"
    shutil.copytree(source_root, detached, ignore=shutil.ignore_patterns(".git"))
    assert not (detached / ".git").exists()
    build_id = run_git(["rev-parse", "--short", "HEAD"], source_root)
    output = tmp_path / "release"
    env = os.environ.copy()
    env["GITHUB_REF_NAME"] = CURRENT_TAG
    command = [
        sys.executable,
        str(BUILD_SCRIPT),
        "--output",
        str(output),
        "--source-root",
        str(detached),
        "--frontend-dist",
        str(frontend_dist),
        "--build-id",
        build_id,
    ]
    built = subprocess.run(command, capture_output=True, text=True, cwd=detached, env=env)
    assert built.returncode == 0, built.stdout + built.stderr

    verified = subprocess.run(
        [
            sys.executable,
            str(BUILD_SCRIPT),
            "--verify-frontend-dist",
            str(frontend_dist),
            "--source-root",
            str(detached),
            "--build-id",
            build_id,
        ],
        capture_output=True,
        text=True,
        cwd=detached,
        env=env,
    )
    assert verified.returncode == 0, verified.stdout + verified.stderr



def test_verify_frontend_dist_mode_passes_and_fails(
    source_root: Path, frontend_dist: Path, tmp_path: Path
) -> None:
    """只校验模式：好产物通过，坏产物失败，且不产出任何文件。"""
    build_id = run_git(["rev-parse", "--short", "HEAD"], source_root)
    passed = run_verify(source_root, frontend_dist, build_id=build_id)
    assert passed.returncode == 0, passed.stderr

    stale = write_minimal_dist(tmp_path / "stale", "0.6.0", build_id)
    failed = run_verify(source_root, stale, build_id=build_id)
    assert failed.returncode != 0
    assert "版本号" in failed.stderr
    assert not (tmp_path / "release").exists()


# ---------------------------------------------------------------- 版本门禁


def test_tag_version_mismatch_aborts(
    source_root: Path, frontend_dist: Path, tmp_path: Path
) -> None:
    output = tmp_path / "release"
    result = run_build(source_root, output, tag="v9.9.9", frontend_dist=frontend_dist)
    assert result.returncode != 0
    assert "版本不一致" in result.stderr
    assert not output.exists() or not list(output.iterdir()), "版本不一致时不得产出文件"


def test_frontend_package_version_mismatch_aborts(
    source_root: Path, frontend_dist: Path, tmp_path: Path
) -> None:
    """前端版本与 tag 不一致（客户端与后端不同版）必须中止。"""
    package_json = source_root / BUILD.FRONTEND_VERSION_FILE
    original = package_json.read_text(encoding="utf-8")
    try:
        package_json.write_text(
            original.replace(f'"version": "{CURRENT_VERSION}"', '"version": "0.6.0"'),
            encoding="utf-8",
        )
        output = tmp_path / "release"
        result = run_build(source_root, output, frontend_dist=frontend_dist)
        assert result.returncode != 0
        assert "版本不一致" in result.stderr
    finally:
        package_json.write_text(original, encoding="utf-8")


def test_install_script_tag_mismatch_aborts(
    source_root: Path, frontend_dist: Path, tmp_path: Path
) -> None:
    install_sh = source_root / "scripts" / "linux" / "install.sh"
    original = install_sh.read_text(encoding="utf-8")
    try:
        install_sh.write_text(original.replace(CURRENT_TAG, "v0.6.0"), encoding="utf-8")
        output = tmp_path / "release"
        result = run_build(source_root, output, frontend_dist=frontend_dist)
        assert result.returncode != 0
        assert "RELEASE_TAG" in result.stderr
    finally:
        install_sh.write_text(original, encoding="utf-8")


def test_missing_install_script_aborts(
    source_root: Path, frontend_dist: Path, tmp_path: Path
) -> None:
    install_sh = source_root / "scripts" / "linux" / "install.sh"
    backup = install_sh.read_bytes()
    try:
        install_sh.unlink()
        output = tmp_path / "release"
        result = run_build(source_root, output, frontend_dist=frontend_dist)
        assert result.returncode != 0
        assert "install.sh" in result.stderr
    finally:
        install_sh.write_bytes(backup)


def test_core_runtime_version_mismatch_aborts(
    source_root: Path, frontend_dist: Path, tmp_path: Path
) -> None:
    core_init = source_root / "apps" / "core" / "src" / "sandbox_platform" / "__init__.py"
    original = core_init.read_text(encoding="utf-8")
    patched, count = re.subn(
        r'^__version__\s*=\s*"[^"]+"',
        '__version__ = "0.1.0"',
        original,
        count=1,
        flags=re.MULTILINE,
    )
    assert count == 1, "核心包缺少 __version__ 常量"
    try:
        core_init.write_text(patched, encoding="utf-8")
        output = tmp_path / "release"
        result = run_build(source_root, output, frontend_dist=frontend_dist)
        assert result.returncode != 0
        assert "__version__" in result.stderr
    finally:
        core_init.write_text(original, encoding="utf-8")


def test_invalid_tag_is_rejected(source_root: Path, frontend_dist: Path, tmp_path: Path) -> None:
    result = run_build(source_root, tmp_path / "release", tag=CURRENT_VERSION, frontend_dist=frontend_dist)
    assert result.returncode != 0
    assert "vX.Y.Z" in result.stderr


# ---------------------------------------------------------------- 出包测试


@pytest.mark.skipif(
    os.environ.get("DEVSBANDBOX_SKIP_SLOW") == "1",
    reason="DEVSBANDBOX_SKIP_SLOW=1 跳过出包测试（需要联网解析依赖）",
)
def test_extracted_package_can_be_synced_with_uv(
    source_root: Path, frontend_dist: Path, tmp_path: Path
) -> None:
    """出包测试：解包后 uv sync --frozen --no-dev --no-editable --all-packages 可用。"""
    output = tmp_path / "release"
    assert run_build(source_root, output, frontend_dist=frontend_dist).returncode == 0

    extracted = tmp_path / "extracted"
    extracted.mkdir()
    with tarfile.open(output / "devsandbox-linux-x86_64.tar.gz", mode="r:gz") as archive:
        archive.extractall(extracted, filter="data")

    project = extracted / "apps"
    assert (project / "pyproject.toml").is_file()
    assert (extracted / "frontend" / "dist" / "index.html").is_file(), "包内必须带同版静态页"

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


def test_windows_build_is_independent_of_linux_artifact() -> None:
    text = WORKFLOW.read_text(encoding="utf-8")
    windows_job = text.split("build-windows:", 1)[1].split("build-linux-release:", 1)[0]

    assert "needs:" not in windows_job
    assert "linux-x86_64-release" not in windows_job
    assert "download-artifact" not in windows_job
    assert "pnpm run build" in windows_job
    assert "name: web-frontend-dist" in windows_job


def test_linux_ci_runs_the_full_non_root_script_suites() -> None:
    text = WORKFLOW.read_text(encoding="utf-8")
    linux_job = text.split("build-linux-release:", 1)[1].split("deploy-worker:", 1)[0]
    assert "scripts/linux/tests scripts/tests" in linux_job
    assert "-m 'not root'" in linux_job
    # 安装器测试会留下只读临时目录；EXIT trap 必须先恢复权限再清理。
    assert "chmod -R u+rwX" in linux_job
    assert "trap cleanup EXIT" in linux_job



def test_release_workflow_builds_and_ships_linux_assets() -> None:
    text = WORKFLOW.read_text(encoding="utf-8")

    assert "build-linux-release.py" in text, "发布链必须调用 Linux 打包脚本"
    assert 'SANDBOX_BUILD=$(git rev-parse --short=12 HEAD)' in text
    assert '$build = (git rev-parse --short=12 HEAD).Trim()' in text
    assert '--build-id "$SANDBOX_BUILD"' in text
    assert "needs: [build-windows, build-linux-release]" in text
    for name in ("install.sh", "devsandbox-linux-x86_64.tar.gz", "SHA256SUMS"):
        assert name in text, f"发布链必须处理资产 {name}"

    create_release = text.split("create-release:", 1)[1]
    assert "gh release create" in create_release
    for name in ("install.sh", "devsandbox-linux-x86_64.tar.gz", "SHA256SUMS"):
        assert name in create_release, f"同一次 gh release 必须带上 {name}"


def test_release_workflow_reuses_windows_frontend_artifact() -> None:
    """Linux 包必须复用 Windows job 已验收上传的同一份前端产物。"""
    text = WORKFLOW.read_text(encoding="utf-8")
    linux_job = text.split("build-linux-release:", 1)[1].split("deploy-worker:", 1)[0]

    assert "needs: build-windows" in linux_job, "Linux job 必须等 Windows job 的产物"
    assert "web-frontend-dist" in linux_job, "Linux job 必须下载 Windows job 上传的产物"
    assert "--frontend-dist frontend-dist" in linux_job, "Linux job 必须显式指明前端产物目录"
    assert "apps/web/frontend/dist" not in linux_job, "不得直接打包仓库里的本机 dist"


def test_release_workflow_gates_frontend_dist() -> None:
    """前端产物门禁必须在 Linux job 与 deploy-worker 里都跑，且用真实变量。"""
    text = WORKFLOW.read_text(encoding="utf-8")
    assert text.count("--verify-frontend-dist") >= 3, "校验前端产物的门禁至少要出现在三处"

    deploy_worker = text.split("deploy-worker:", 1)[1].split("create-release:", 1)[0]
    assert "web-frontend-dist" in deploy_worker
    assert '--tag "$GITHUB_REF_NAME"' in deploy_worker, "门禁必须用真实的 tag 变量"
    assert '--build-id "$(git rev-parse --short=12 HEAD)"' in deploy_worker
    assert "uv run --no-project scripts/build-linux-release.py" in deploy_worker

    # 线上客户端必须是下载的那份，不许在 deploy 侧重新合成。
    assert "vite build" not in deploy_worker
    assert "pnpm run build" not in deploy_worker
    assert "pnpm run deploy" not in deploy_worker
    assert "pnpm exec wrangler deploy" in deploy_worker


def test_release_workflow_checks_packaged_client() -> None:
    """CI 必须核对包内的同版静态页与后端可导入（含语音依赖）。"""
    text = WORKFLOW.read_text(encoding="utf-8")
    linux_job = text.split("build-linux-release:", 1)[1].split("deploy-worker:", 1)[0]
    assert '--verify-frontend-dist "$check_dir/frontend/dist"' in linux_job
    assert "import sandbox_platform" in linux_job
    assert "walk_packages" in linux_job, "后端模块（含语音模块）必须逐个导入"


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


def test_release_tag_anchors_to_core_runtime_version() -> None:
    """安装脚本内置版本必须与核心包运行时版本一致（版本期望随正式版本走）。"""
    core_init = (REPO_ROOT / "apps" / "core" / "src" / "sandbox_platform" / "__init__.py").read_text(
        encoding="utf-8"
    )
    match = re.search(r'^__version__\s*=\s*"([^"]+)"', core_init, re.MULTILINE)
    assert match is not None, "核心包缺少 __version__ 常量"
    assert match.group(1) == CURRENT_VERSION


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
