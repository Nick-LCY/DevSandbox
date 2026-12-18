#!/usr/bin/env python3
"""Linux 发布包构建脚本。

用法（仓库约定）::

    uv run --no-project scripts/build-linux-release.py --tag v0.7.0 --output DIR

产出（写入 ``--output`` 目录，固定三个文件）::

    install.sh                        # Linux 安装脚本（从 scripts/linux/install.sh 原样复制）
    devsandbox-linux-x86_64.tar.gz    # Linux 后端包（uv 工作区子集）
    SHA256SUMS                       # 覆盖上面两个文件

包内布局（无顶层前缀，只有普通文件与目录）::

    VERSION                    # 纯版本号 + 换行，例如 "0.7.0\\n"
    BUILD                      # git 短哈希 + 换行
    apps/pyproject.toml
    apps/.python-version
    apps/uv.lock
    apps/core/pyproject.toml
    apps/core/src/**
    apps/core/root/**
    apps/web/backend/pyproject.toml
    apps/web/backend/src/**
    scripts/linux/*.py

白名单之外的文件（测试、缓存、构建产物、node_modules 等）一律不收录；
``__pycache__``、``*.pyc``、``.pytest_cache``、``.ruff_cache``、``*.egg-info``
这类生成文件即使落在白名单目录内也被排除。

版本门禁：构建前逐一核对仓库内的软件版本字段（Python 三份 pyproject、
uv.lock 工作区条目、安装脚本 RELEASE_TAG），任一与 ``--tag`` 不一致即中止，
不产出任何文件。
"""

from __future__ import annotations

import argparse
import gzip
import hashlib
import io
import os
import re
import shutil
import subprocess
import sys
import tarfile
from pathlib import Path

# ---------------------------------------------------------------- 约定常量

TAR_NAME = "devsandbox-linux-x86_64.tar.gz"
INSTALL_SCRIPT_NAME = "install.sh"
CHECKSUM_NAME = "SHA256SUMS"

TAG_PATTERN = re.compile(r"^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$")

#: 仓库内逐个文件收录的成员。
WHITELIST_FILES = (
    "apps/pyproject.toml",
    "apps/.python-version",
    "apps/uv.lock",
    "apps/core/pyproject.toml",
    "apps/web/backend/pyproject.toml",
)

#: 仓库内整目录收录的成员（目录下的生成文件会被排除）。
WHITELIST_DIRS = (
    "apps/core/src",
    "apps/core/root",
    "apps/web/backend/src",
)

#: 仓库内按 glob 收录的成员。
WHITELIST_GLOBS = ("scripts/linux/*.py",)

#: 安装脚本与其 Python 入口的相对路径（缺失即中止构建）。
INSTALL_SCRIPT_RELATIVE = "scripts/linux/install.sh"
INSTALL_PY_RELATIVE = "scripts/linux/install.py"

#: 生成文件排除名单（按目录名或后缀判定）。
EXCLUDED_DIRECTORY_NAMES = frozenset(
    {
        "__pycache__",
        ".pytest_cache",
        ".ruff_cache",
        ".mypy_cache",
        ".git",
        ".venv",
        "node_modules",
        "dist",
        "build",
    }
)
EXCLUDED_SUFFIXES = (".pyc", ".pyo", ".pyd", ".egg-info")

#: 版本门禁要核对的字段：相对路径 + 读取方式。
VERSION_FIELD_FILES = (
    "apps/pyproject.toml",
    "apps/core/pyproject.toml",
    "apps/web/backend/pyproject.toml",
)

#: 核心包的运行时版本号（对外展示的唯一来源）。
CORE_VERSION_FILE = "apps/core/src/sandbox_platform/__init__.py"
CORE_VERSION_CONSTANT = "__version__"

#: uv.lock 里工作区成员的版本条目（包名 -> 期望版本）。
UV_LOCK_PACKAGES = (
    "sandbox-apps",
    "sandbox-console-backend",
    "sandbox-platform-core",
)


class BuildError(RuntimeError):
    """构建期错误：消息面向使用者，直接打印后退出。"""


# ---------------------------------------------------------------- 小工具


def log(message: str) -> None:
    print(message, flush=True)


def read_text(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8")
    except FileNotFoundError as error:
        raise BuildError(f"缺少必需文件：{path}") from error


def toml_project_version(text: str, path_label: str) -> str:
    """读取 TOML 的 ``[project]`` 段里的 version。"""
    in_project = False
    for raw_line in text.splitlines():
        stripped = raw_line.strip()
        if stripped.startswith("["):
            in_project = stripped == "[project]"
            continue
        if in_project:
            match = re.match(r'^version\s*=\s*"([^"]+)"', stripped)
            if match is not None:
                return match.group(1)
    raise BuildError(f"{path_label} 的 [project] 段里没有 version 字段")


def lock_package_version(text: str, package_name: str) -> str:
    """读取 uv.lock 里某个包的版本。"""
    current_name: str | None = None
    for raw_line in text.splitlines():
        stripped = raw_line.strip()
        if stripped.startswith("[["):
            current_name = None
            continue
        name_match = re.match(r'^name\s*=\s*"([^"]+)"', stripped)
        if name_match is not None:
            current_name = name_match.group(1)
            continue
        if current_name != package_name:
            continue
        version_match = re.match(r'^version\s*=\s*"([^"]+)"', stripped)
        if version_match is not None:
            return version_match.group(1)
    raise BuildError(f"apps/uv.lock 里找不到包 {package_name}")


def python_constant_version(text: str, constant: str, path_label: str) -> str:
    """读取 Python 模块里的版本常量。"""
    match = re.search(
        rf'^{constant}[ \t]*=[ \t]*"([^"]+)"[ \t]*$',
        text,
        re.MULTILINE,
    )
    if match is None:
        raise BuildError(f"{path_label} 里没有 {constant} 常量")
    return match.group(1)


def install_script_tag(text: str) -> str:
    """读取安装脚本里唯一的 RELEASE_TAG。"""
    matches = re.findall(r"^RELEASE_TAG=(['\"])(v[^'\"\n]+)\1\s*$", text, re.MULTILINE)
    if len(matches) == 0:
        raise BuildError(f"{INSTALL_SCRIPT_RELATIVE} 里没有 RELEASE_TAG 赋值")
    if len(matches) > 1:
        raise BuildError(
            f"{INSTALL_SCRIPT_RELATIVE} 里出现 {len(matches)} 处 RELEASE_TAG 赋值，必须唯一"
        )
    return matches[0][1]


def sha256_of(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


# ---------------------------------------------------------------- 版本门禁


def verify_versions(source_root: Path, tag: str) -> str:
    """核对仓库内的软件版本字段，任一不一致即中止。返回版本号（不含 v）。"""
    version = tag[1:]

    for relative_path in VERSION_FIELD_FILES:
        actual = toml_project_version(read_text(source_root / relative_path), relative_path)
        if actual != version:
            raise BuildError(
                f"版本不一致：{relative_path} 的版本是 {actual}，期望 {version}（tag {tag}）"
            )

    lock_text = read_text(source_root / "apps/uv.lock")
    for package_name in UV_LOCK_PACKAGES:
        actual = lock_package_version(lock_text, package_name)
        if actual != version:
            raise BuildError(
                f"版本不一致：apps/uv.lock 的 {package_name} 版本是 {actual}，期望 {version}"
            )

    script_text = read_text(source_root / INSTALL_SCRIPT_RELATIVE)
    actual_tag = install_script_tag(script_text)
    if actual_tag != tag:
        raise BuildError(
            f"版本不一致：{INSTALL_SCRIPT_RELATIVE} 的 RELEASE_TAG 是 {actual_tag}，期望 {tag}"
        )

    core_version = python_constant_version(
        read_text(source_root / CORE_VERSION_FILE),
        CORE_VERSION_CONSTANT,
        CORE_VERSION_FILE,
    )
    if core_version != version:
        raise BuildError(
            f"版本不一致：{CORE_VERSION_FILE} 的 {CORE_VERSION_CONSTANT} 是 {core_version}，期望 {version}"
        )

    return version


# ---------------------------------------------------------------- 文件收集


def is_excluded(relative_path: Path) -> bool:
    """判断路径是否属于生成文件 / 无关文件。"""
    for part in relative_path.parts:
        if part in EXCLUDED_DIRECTORY_NAMES:
            return True
        if part.endswith(EXCLUDED_SUFFIXES):
            return True
    name = relative_path.name
    if name in {".DS_Store", "Thumbs.db"}:
        return True
    return False


def collect_files(source_root: Path) -> list[tuple[str, Path]]:
    """按白名单收集要收录的文件，返回 (归档内相对路径, 源文件路径) 列表。"""
    collected: dict[str, Path] = {}

    for relative_path in WHITELIST_FILES:
        absolute = source_root / relative_path
        if not absolute.is_file():
            raise BuildError(f"缺少必需文件：{relative_path}")
        collected[relative_path] = absolute

    for relative_dir in WHITELIST_DIRS:
        directory = source_root / relative_dir
        if not directory.is_dir():
            raise BuildError(f"缺少必需目录：{relative_dir}")
        for path in sorted(directory.rglob("*")):
            if not path.is_file():
                continue
            relative_path = path.relative_to(source_root)
            if is_excluded(relative_path):
                continue
            collected[relative_path.as_posix()] = path

    for pattern in WHITELIST_GLOBS:
        matched = sorted(source_root.glob(pattern))
        if not matched:
            raise BuildError(f"没有匹配到任何文件：{pattern}")
        for path in matched:
            if not path.is_file():
                continue
            relative_path = path.relative_to(source_root)
            if is_excluded(relative_path):
                continue
            collected[relative_path.as_posix()] = path

    if INSTALL_PY_RELATIVE not in collected:
        raise BuildError(f"缺少必需文件：{INSTALL_PY_RELATIVE}")

    return sorted(collected.items())


def check_regular_files(entries: list[tuple[str, Path]]) -> None:
    """拒绝符号链接等非常规文件，保证包内只有普通文件与目录。"""
    for relative_path, absolute in entries:
        if absolute.is_symlink():
            raise BuildError(f"不接受符号链接：{relative_path}")
        if not absolute.is_file():
            raise BuildError(f"不是普通文件：{relative_path}")


# ---------------------------------------------------------------- 归档


def resolve_build_metadata(source_root: Path) -> tuple[str, int]:
    """确定 BUILD 内容（git 短哈希）与归档时间戳（用于可复现构建）。"""
    try:
        completed = subprocess.run(
            ["git", "rev-parse", "--short", "HEAD"],
            cwd=source_root,
            check=True,
            capture_output=True,
            text=True,
        )
    except (OSError, subprocess.CalledProcessError) as error:
        raise BuildError(f"无法读取 git 短哈希：{error}") from error

    short_hash = completed.stdout.strip()
    if not short_hash:
        raise BuildError("git rev-parse --short HEAD 返回空值")

    epoch_override = os.environ.get("SOURCE_DATE_EPOCH")
    if epoch_override:
        return short_hash, int(epoch_override)

    try:
        committed = subprocess.run(
            ["git", "log", "-1", "--format=%ct"],
            cwd=source_root,
            check=True,
            capture_output=True,
            text=True,
        )
        timestamp = int(committed.stdout.strip())
    except (OSError, subprocess.CalledProcessError, ValueError):
        timestamp = 0

    return short_hash, timestamp


def write_tarball(
    output_path: Path,
    entries: list[tuple[str, Path]],
    version: str,
    build_id: str,
    timestamp: int,
) -> None:
    """写出 tar.gz：无顶层前缀，只含普通文件与目录。"""
    directories = sorted(
        {
            str(Path(relative_path).parent.as_posix())
            for relative_path, _ in entries
            if str(Path(relative_path).parent.as_posix()) != "."
        }
    )

    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w", format=tarfile.GNU_FORMAT) as archive:
        for directory in directories:
            info = tarfile.TarInfo(name=directory)
            info.type = tarfile.DIRTYPE
            info.mode = 0o755
            info.mtime = timestamp
            info.uid = 0
            info.gid = 0
            info.uname = ""
            info.gname = ""
            archive.addfile(info)

        def add_bytes(name: str, payload: bytes, mode: int) -> None:
            info = tarfile.TarInfo(name=name)
            info.size = len(payload)
            info.mode = mode
            info.mtime = timestamp
            info.uid = 0
            info.gid = 0
            info.uname = ""
            info.gname = ""
            archive.addfile(info, io.BytesIO(payload))

        add_bytes("VERSION", f"{version}\n".encode("utf-8"), 0o644)
        add_bytes("BUILD", f"{build_id}\n".encode("utf-8"), 0o644)

        for relative_path, absolute in entries:
            payload = absolute.read_bytes()
            executable = os.access(absolute, os.X_OK)
            mode = 0o755 if executable else 0o644
            add_bytes(relative_path, payload, mode)

    with output_path.open("wb") as raw:
        with gzip.GzipFile(filename="", mode="wb", fileobj=raw, mtime=timestamp) as compressed:
            compressed.write(buffer.getvalue())


def verify_tarball(output_path: Path, entries: list[tuple[str, Path]], version: str) -> None:
    """自检：包内无顶层前缀，只含普通文件与目录，必需文件齐全。"""
    expected = {relative_path for relative_path, _ in entries} | {"VERSION", "BUILD"}
    with tarfile.open(output_path, mode="r:gz") as archive:
        names = archive.getnames()
        for member in archive.getmembers():
            if member.isdir():
                continue
            if not member.isfile():
                raise BuildError(f"包内出现非常规文件：{member.name}")
        for name in names:
            if name.startswith("/") or ".." in Path(name).parts:
                raise BuildError(f"包内路径不安全：{name}")
        top_level = {Path(name).parts[0] for name in names if Path(name).parts}
        allowed_top_level = {"VERSION", "BUILD"} | {
            Path(relative_path).parts[0] for relative_path, _ in entries
        }
        unexpected = top_level - allowed_top_level
        if unexpected:
            raise BuildError(f"包内出现顶层前缀：{sorted(unexpected)}")
        missing = expected - set(names)
        if missing:
            raise BuildError(f"包内缺少文件：{sorted(missing)}")
        extra = set(names) - expected - set(directories_of(names))
        if extra:
            raise BuildError(f"包内出现白名单之外的文件：{sorted(extra)}")
        version_member = archive.extractfile("VERSION")
        if version_member is None:
            raise BuildError("包内缺少 VERSION")
        payload = version_member.read().decode("utf-8")
        if payload != f"{version}\n":
            raise BuildError(f"包内 VERSION 内容是 {payload!r}，期望 {version + chr(10)!r}")


def directories_of(names: list[str]) -> set[str]:
    result: set[str] = set()
    for name in names:
        parts = Path(name).parts
        for index in range(1, len(parts)):
            result.add("/".join(parts[:index]))
    return result


# ---------------------------------------------------------------- 主流程


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        prog="build-linux-release.py",
        description="构建 Linux 发布物（install.sh / devsandbox-linux-x86_64.tar.gz / SHA256SUMS）。",
    )
    parser.add_argument("--tag", required=True, help="发布 tag，形如 v0.7.0")
    parser.add_argument("--output", required=True, help="发布目录，产出三个文件")
    parser.add_argument(
        "--source-root",
        default=None,
        help="源码根目录，默认取本脚本所在仓库根",
    )
    parser.add_argument(
        "--build-id",
        default=None,
        help="BUILD 文件内容，默认取 git 短哈希",
    )
    parser.add_argument(
        "--check-only",
        action="store_true",
        help="只跑版本门禁与文件收集自检，不产出文件",
    )
    return parser.parse_args(argv)


def run(argv: list[str]) -> int:
    args = parse_args(argv)

    if not TAG_PATTERN.match(args.tag):
        raise BuildError(f"tag 必须形如 vX.Y.Z：{args.tag}")

    source_root = (
        Path(args.source_root).resolve()
        if args.source_root
        else Path(__file__).resolve().parent.parent
    )
    if not source_root.is_dir():
        raise BuildError(f"源码根目录不存在：{source_root}")

    version = verify_versions(source_root, args.tag)
    log(f"版本门禁通过：{args.tag} 与仓库内软件版本字段一致")

    entries = collect_files(source_root)
    check_regular_files(entries)
    log(f"白名单收集完成：{len(entries)} 个文件")

    if args.check_only:
        log("check-only 模式：不产出文件")
        return 0

    build_id = args.build_id
    if build_id is None:
        build_id, timestamp = resolve_build_metadata(source_root)
    else:
        env_epoch = os.environ.get("SOURCE_DATE_EPOCH")
        timestamp = int(env_epoch) if env_epoch else 0

    output_dir = Path(args.output).resolve()
    output_dir.mkdir(parents=True, exist_ok=True)

    install_script_source = source_root / INSTALL_SCRIPT_RELATIVE
    install_script_target = output_dir / INSTALL_SCRIPT_NAME
    shutil.copyfile(install_script_source, install_script_target)
    install_script_target.chmod(0o755)

    tarball_path = output_dir / TAR_NAME
    write_tarball(tarball_path, entries, version, build_id, timestamp)
    verify_tarball(tarball_path, entries, version)

    checksum_path = output_dir / CHECKSUM_NAME
    lines = [
        f"{sha256_of(install_script_target)}  {INSTALL_SCRIPT_NAME}",
        f"{sha256_of(tarball_path)}  {TAR_NAME}",
    ]
    checksum_path.write_text("\n".join(lines) + "\n", encoding="utf-8")

    log(f"发布目录：{output_dir}")
    for name in (INSTALL_SCRIPT_NAME, TAR_NAME, CHECKSUM_NAME):
        path = output_dir / name
        log(f"  {name}  {path.stat().st_size} 字节  sha256={sha256_of(path)}")

    extra = sorted(
        entry.name for entry in output_dir.iterdir() if entry.name not in (
            INSTALL_SCRIPT_NAME,
            TAR_NAME,
            CHECKSUM_NAME,
        )
    )
    if extra:
        log(f"  注意：发布目录里还有其它文件：{extra}")

    return 0


def main(argv: list[str] | None = None) -> int:
    try:
        return run(list(sys.argv[1:] if argv is None else argv))
    except BuildError as error:
        print(f"构建失败：{error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
