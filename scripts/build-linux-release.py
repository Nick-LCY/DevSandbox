#!/usr/bin/env python3
"""Linux 发布包构建脚本。

用法（仓库约定）::

    uv run --no-project scripts/build-linux-release.py \
        --tag v0.7.0 \
        --output DIR \
        --frontend-dist DIR

产出（写入 ``--output`` 目录，固定三个文件）::

    install.sh                        # Linux 安装脚本（从 scripts/linux/install.sh 原样复制）
    devsandbox-linux-x86_64.tar.gz    # Linux 后端包（uv 工作区子集 + 同版客户端）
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
    frontend/dist/index.html   # 同版网页客户端（静态资源整体收录）
    frontend/dist/assets/**

客户端来源：``--frontend-dist`` 必须**显式**给出一个已经构建好的前端产物目录。
脚本不构建前端，也不默认使用仓库里的 ``apps/web/frontend/dist``——那个目录
可能残留着上一次构建的旧产物，混进发布包就是「客户端与后端不同版」。

前端门禁检查入口和被引用资源、相对路径、体积、版本与构建短哈希；CI 由 Windows job 的
Vite production build 生成产物。门禁不根据压缩排版或可能出现在合法内容中的 token 字符
猜测产物有效性。


只校验前端产物（发布链的门禁用，不产出任何文件）::

    uv run --no-project scripts/build-linux-release.py \
        --verify-frontend-dist DIR --tag v0.7.0 [--build-id HASH]

白名单之外的文件（测试、缓存、构建产物、node_modules 等）一律不收录；
``__pycache__``、``*.pyc``、``.pytest_cache``、``.ruff_cache``、``*.egg-info``
这类生成文件即使落在白名单目录内也被排除。

版本门禁：构建前逐一核对仓库内的软件版本字段（Python 三份 pyproject、
uv.lock 工作区条目、前端 package.json、安装脚本 RELEASE_TAG），任一与
``--tag`` 不一致即中止，不产出任何文件。
"""

from __future__ import annotations

import argparse
import gzip
import hashlib
import io
import json
import os
import posixpath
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

# ---------------------------------------------------------------- 前端产物

#: 前端产物在发布包内的目录前缀（包根下是 frontend/dist/...）。
FRONTEND_PACKAGE_DIR = "frontend/dist"

#: 前端版本来源：前端 package.json 的 version 字段（发布时与 tag 同版本）。
FRONTEND_VERSION_FILE = "apps/web/frontend/package.json"

#: 前端官方语音端点配置：产物里必须带上这个地址，客户端语音功能才可用。
FRONTEND_ENV_FILE = "apps/web/frontend/.env.production"
FRONTEND_VOICE_ENV_KEY = "VITE_VOICE_ENDPOINT"

#: 产物里必须存在的文件（相对产物根）。
FRONTEND_REQUIRED_FILES = ("index.html",)

#: 产物体积上限：单文件、总量与入口页（防止把不该进包的东西塞进来）。
FRONTEND_MAX_FILE_BYTES = 64 * 1024 * 1024
FRONTEND_MAX_TOTAL_BYTES = 256 * 1024 * 1024
FRONTEND_MAX_INDEX_BYTES = 1024 * 1024
FRONTEND_MIN_FILE_COUNT = 2

#: 产物里不允许出现的目录名（无关目录）。
FRONTEND_FORBIDDEN_DIRECTORIES = frozenset(
    {"node_modules", "__pycache__", ".git", "coverage", ".vite"}
)

#: 产物里不允许出现的后缀（无关文件 / 源码泄漏）。
FRONTEND_FORBIDDEN_SUFFIXES = (".map", ".pyc", ".pyo")

#: 私钥头：发布产物里出现即中止（高信号，避免把密钥打进客户端）。
FRONTEND_PRIVATE_KEY_MARKER = "-----BEGIN "

#: 会被扫描文本内容的文件后缀（版本来源 / 构建短哈希 / 私钥头）。
FRONTEND_TEXT_SUFFIXES = frozenset(
    {".js", ".mjs", ".cjs", ".css", ".html", ".json", ".txt", ".svg", ".webmanifest"}
)

#: html 里引用的资源属性。
HTML_REFERENCE_PATTERN = re.compile(
    r"""(?:src|href)\s*=\s*(?:"([^"]*)"|'([^']*)')""",
    re.IGNORECASE,
)

#: 样式表里引用的资源（url(...)）。
CSS_URL_PATTERN = re.compile(
    r"""url\(\s*(?:"([^"]*)"|'([^']*)'|([^)'"\s]+))\s*\)""",
    re.IGNORECASE,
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
        rf'^{constant}[ \t]*=[ \t]*"([^"]+)"[ \t]*\r?$',
        text,
        re.MULTILINE,
    )
    if match is None:
        raise BuildError(f"{path_label} 里没有 {constant} 常量")
    return match.group(1)


def json_version(text: str, path_label: str) -> str:
    """读取 JSON 文件顶层的 version 字段。"""
    try:
        data = json.loads(text)
    except json.JSONDecodeError as error:
        raise BuildError(f"{path_label} 不是合法 JSON：{error}") from error
    if not isinstance(data, dict):
        raise BuildError(f"{path_label} 的顶层不是对象")
    version = data.get("version")
    if not isinstance(version, str) or not version.strip():
        raise BuildError(f"{path_label} 没有 version 字段")
    return version.strip()


def install_script_tag(text: str) -> str:
    """读取安装脚本里唯一的 RELEASE_TAG。"""
    matches = re.findall(r"^RELEASE_TAG=(['\"])(v[^'\"\n]+)\1[ \t]*\r?$", text, re.MULTILINE)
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

    # 前端客户端版本：与后端同版本发布，必须一起核对。
    frontend_version = json_version(
        read_text(source_root / FRONTEND_VERSION_FILE), FRONTEND_VERSION_FILE
    )
    if frontend_version != version:
        raise BuildError(
            f"版本不一致：{FRONTEND_VERSION_FILE} 的版本是 {frontend_version}，"
            f"期望 {version}（tag {tag}）"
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


# ---------------------------------------------------------------- 前端产物


def frontend_voice_endpoint(source_root: Path) -> str | None:
    """读前端配置的官方语音端点；没有配置就返回 None（跳过该项检查）。"""
    env_path = source_root / FRONTEND_ENV_FILE
    if not env_path.is_file():
        return None
    for raw_line in env_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        name, _, value = line.partition("=")
        if name.strip() != FRONTEND_VOICE_ENV_KEY:
            continue
        endpoint = value.strip().strip('"').strip("'")
        return endpoint or None
    return None


def walk_frontend_files(dist_dir: Path) -> list[Path]:
    """遍历产物目录里的文件（不跟随符号链接目录），返回文件与符号链接。"""
    collected: list[Path] = []
    pending = [dist_dir]
    while pending:
        current = pending.pop()
        for entry in sorted(current.iterdir(), key=lambda item: item.name):
            if entry.is_symlink():
                collected.append(entry)
                continue
            if entry.is_dir():
                pending.append(entry)
                continue
            if entry.is_file():
                collected.append(entry)
    return sorted(collected)


def collect_frontend_entries(dist_dir: Path) -> tuple[list[tuple[str, Path]], list[str]]:
    """收集要打进包的前端产物文件。

    返回 ``(收录, 排除)``：收录是 (相对产物根的路径, 绝对路径) 列表，
    排除是无关文件（隐藏文件、无关目录、源码映射、空文件）的相对路径。

    正常流程里 :func:`verify_frontend_dist` 已经先拦下这些内容；这里是第二道防线，
    保证「无关文件不进包」这条规则不依赖门禁的严格程度。
    """
    included: list[tuple[str, Path]] = []
    excluded: list[str] = []

    def walk(current: Path, prefix: str) -> None:
        for entry in sorted(current.iterdir(), key=lambda item: item.name):
            relative = f"{prefix}{entry.name}"
            if entry.is_symlink():
                excluded.append(relative)
                continue
            if entry.is_dir():
                if entry.name.startswith(".") or entry.name in FRONTEND_FORBIDDEN_DIRECTORIES:
                    excluded.append(relative + "/")
                    continue
                walk(entry, relative + "/")
                continue
            if not entry.is_file():
                excluded.append(relative)
                continue
            if entry.name.startswith(".") or entry.suffix.lower() in FRONTEND_FORBIDDEN_SUFFIXES:
                excluded.append(relative)
                continue
            if entry.stat().st_size == 0:
                excluded.append(relative)
                continue
            included.append((relative, entry))

    walk(dist_dir, "")
    return sorted(included), sorted(excluded)


def _frontend_text_files(files: list[tuple[str, Path]]) -> list[tuple[str, Path]]:
    return [
        (relative, path)
        for relative, path in files
        if path.suffix.lower() in FRONTEND_TEXT_SUFFIXES
    ]


def _find_literal(files: list[tuple[str, Path]], literal: str) -> bool:
    """在文本产物里搜一个字面量（构建期注入的版本号 / 构建短哈希等）。"""
    if not literal:
        return False
    pattern = re.compile(
        r"(?<![0-9A-Za-z._])" + re.escape(literal) + r"(?![0-9A-Za-z._])"
    )
    for _relative, path in _frontend_text_files(files):
        try:
            text = path.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            continue
        if pattern.search(text):
            return True
    return False


def _resolve_reference(base_relative: str, reference: str) -> str | None:
    """把产物里的相对引用解析成产物内的相对路径；外链 / 锚点返回 None。"""
    value = reference.strip()
    if not value or value.startswith("#"):
        return None
    if value.startswith("//") or "://" in value or value.startswith("data:"):
        return None
    value = value.split("#", 1)[0].split("?", 1)[0]
    if not value:
        return None
    base = posixpath.dirname(base_relative)
    joined = posixpath.normpath(posixpath.join(base, value))
    if joined.startswith("/") or joined == ".." or joined.startswith("../"):
        return None
    return joined


def _check_frontend_dependencies(
    dist_dir: Path, files: list[tuple[str, Path]]
) -> None:
    """产物里被引用的资源必须都在产物内（缺一个就是坏包）。"""
    known = {relative for relative, _ in files}
    references: list[tuple[str, str]] = []

    for relative, path in files:
        if path.suffix.lower() not in {".html", ".css"}:
            continue
        try:
            text = path.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            continue
        if path.suffix.lower() == ".html":
            for match in HTML_REFERENCE_PATTERN.finditer(text):
                reference = match.group(1) if match.group(1) is not None else match.group(2)
                references.append((relative, reference or ""))
        else:
            for match in CSS_URL_PATTERN.finditer(text):
                reference = (
                    match.group(1)
                    if match.group(1) is not None
                    else match.group(2) if match.group(2) is not None else match.group(3)
                )
                references.append((relative, reference or ""))

    for base_relative, reference in references:
        resolved = _resolve_reference(base_relative, reference)
        if resolved is None:
            continue
        if resolved not in known:
            raise BuildError(
                f"前端产物缺少被引用的文件：{base_relative} → {reference}（解析为 {resolved}）"
            )
        if not (dist_dir / resolved).is_file():
            raise BuildError(f"前端产物缺少被引用的文件：{resolved}")


def _check_frontend_private_key(files: list[tuple[str, Path]]) -> None:
    """产物里不得混入私钥。只认 PEM 头，避免把普通 token 文案误判为泄漏。"""
    for relative, path in _frontend_text_files(files):
        try:
            text = path.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            continue
        if FRONTEND_PRIVATE_KEY_MARKER in text:
            raise BuildError(f"前端产物里出现私钥头：{relative}")


def verify_frontend_dist(
    dist_dir: Path,
    *,
    version: str,
    build_id: str = "",
    source_root: Path | None = None,
) -> list[tuple[str, Path]]:
    """前端产物门禁：完整性 / 版本来源 / 依赖 / 路径 / 体积 / 私钥头 / 语音端点。

    返回 (相对产物根的路径, 绝对路径) 列表（已排序）。
    """
    dist_dir = Path(dist_dir)
    if dist_dir.is_symlink():
        raise BuildError(f"前端产物目录不能是符号链接：{dist_dir}")
    if not dist_dir.is_dir():
        raise BuildError(f"前端产物目录不存在：{dist_dir}")

    files: list[tuple[str, Path]] = []
    for path in walk_frontend_files(dist_dir):
        relative = path.relative_to(dist_dir)
        relative_posix = relative.as_posix()
        if path.is_symlink():
            raise BuildError(f"前端产物里不接受符号链接：{relative_posix}")
        for part in relative.parts:
            if part.startswith("."):
                raise BuildError(f"前端产物里出现隐藏文件：{relative_posix}")
            if part in FRONTEND_FORBIDDEN_DIRECTORIES:
                raise BuildError(f"前端产物里出现无关目录：{relative_posix}")
        if relative.suffix.lower() in FRONTEND_FORBIDDEN_SUFFIXES:
            raise BuildError(f"前端产物里出现无关文件（源码映射等）：{relative_posix}")
        if any(ord(character) < 32 for character in relative_posix):
            raise BuildError(f"前端产物里的路径含控制字符：{relative_posix!r}")
        if path.stat().st_size == 0:
            raise BuildError(f"前端产物里出现空文件：{relative_posix}")
        files.append((relative_posix, path))

    known = {relative for relative, _ in files}
    for required in FRONTEND_REQUIRED_FILES:
        if required not in known:
            raise BuildError(f"前端产物缺少必需文件：{required}")
    if len(files) < FRONTEND_MIN_FILE_COUNT:
        raise BuildError(f"前端产物文件过少：{len(files)} 个")

    total_bytes = 0
    for relative, path in files:
        size = path.stat().st_size
        if size > FRONTEND_MAX_FILE_BYTES:
            raise BuildError(f"前端产物单文件过大：{relative}（{size} 字节）")
        total_bytes += size
    if total_bytes > FRONTEND_MAX_TOTAL_BYTES:
        raise BuildError(f"前端产物体积过大：{total_bytes} 字节")
    index_size = (dist_dir / FRONTEND_REQUIRED_FILES[0]).stat().st_size
    if index_size == 0:
        raise BuildError("前端产物的 index.html 是空文件")
    if index_size > FRONTEND_MAX_INDEX_BYTES:
        raise BuildError(f"前端产物的 index.html 过大：{index_size} 字节")

    _check_frontend_dependencies(dist_dir, files)
    _check_frontend_private_key(files)

    # 版本来源：客户端必须与后端同版本、同一次构建。
    if source_root is not None:
        frontend_version = json_version(
            read_text(source_root / FRONTEND_VERSION_FILE), FRONTEND_VERSION_FILE
        )
        if frontend_version != version:
            raise BuildError(
                f"版本不一致：{FRONTEND_VERSION_FILE} 的版本是 {frontend_version}，期望 {version}"
            )
    if not _find_literal(files, version):
        raise BuildError(
            f"前端产物里找不到版本号 {version}：这份产物不是这一版构建出来的"
        )
    if build_id and build_id != "dev" and not _find_literal(files, build_id):
        raise BuildError(
            f"前端产物里找不到构建短哈希 {build_id}：这份产物不是这一次构建出来的"
        )
    if source_root is not None:
        endpoint = frontend_voice_endpoint(source_root)
        if endpoint and not _find_literal(files, endpoint):
            raise BuildError(f"前端产物里找不到官方语音端点：{endpoint}（语音依赖缺失）")

    return files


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
    frontend_index = f"{FRONTEND_PACKAGE_DIR}/{FRONTEND_REQUIRED_FILES[0]}"
    if frontend_index not in expected:
        raise BuildError(f"包内缺少客户端入口：{frontend_index}")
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
    parser.add_argument("--tag", default=None, help="发布 tag，形如 v0.7.0（缺省取环境变量 GITHUB_REF_NAME）")
    parser.add_argument("--output", default=None, help="发布目录，产出三个文件")
    parser.add_argument(
        "--frontend-dist",
        default=None,
        help="前端产物目录（必须显式给出：防止误用仓库里残留的旧产物）",
    )
    parser.add_argument(
        "--verify-frontend-dist",
        default=None,
        help="只校验前端产物目录（发布链门禁用），不产出任何文件",
    )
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


def resolve_source_root(args: argparse.Namespace) -> Path:
    source_root = (
        Path(args.source_root).resolve()
        if args.source_root
        else Path(__file__).resolve().parent.parent
    )
    if not source_root.is_dir():
        raise BuildError(f"源码根目录不存在：{source_root}")
    return source_root


def resolve_tag(args: argparse.Namespace) -> str:
    tag = args.tag or os.environ.get("GITHUB_REF_NAME", "").strip()
    if not tag:
        raise BuildError("必须给出 --tag（或设置环境变量 GITHUB_REF_NAME）")
    if not TAG_PATTERN.match(tag):
        raise BuildError(f"tag 必须形如 vX.Y.Z：{tag}")
    return tag


def run_verify_frontend_only(args: argparse.Namespace) -> int:
    """只校验前端产物：发布链的门禁（不构建、不产出文件）。"""
    tag = resolve_tag(args)
    source_root = resolve_source_root(args)
    version = tag[1:]
    build_id = args.build_id or os.environ.get("SANDBOX_BUILD", "").strip()

    dist_dir = Path(args.verify_frontend_dist).resolve()
    files = verify_frontend_dist(
        dist_dir,
        version=version,
        build_id=build_id,
        source_root=source_root,
    )
    total_bytes = sum(path.stat().st_size for _relative, path in files)
    log(
        f"前端产物门禁通过：{len(files)} 个文件，{total_bytes} 字节，"
        f"版本 {version}，构建 {build_id or '(未提供)'}"
    )
    return 0


def run(argv: list[str]) -> int:
    args = parse_args(argv)

    if args.verify_frontend_dist:
        return run_verify_frontend_only(args)

    tag = resolve_tag(args)
    if not args.output:
        raise BuildError("必须给出 --output（发布目录）")
    if not args.frontend_dist:
        raise BuildError(
            "必须给出 --frontend-dist（前端产物目录）："
            "客户端必须与后端同版，不能默认使用仓库里残留的旧产物"
        )

    source_root = resolve_source_root(args)

    version = verify_versions(source_root, tag)
    log(f"版本门禁通过：{tag} 与仓库内软件版本字段一致")

    entries = collect_files(source_root)
    check_regular_files(entries)
    log(f"白名单收集完成：{len(entries)} 个文件")

    dist_dir = Path(args.frontend_dist).resolve()
    build_id = args.build_id
    if build_id is None:
        build_id, timestamp = resolve_build_metadata(source_root)
    else:
        env_epoch = os.environ.get("SOURCE_DATE_EPOCH")
        timestamp = int(env_epoch) if env_epoch else 0

    frontend_files = verify_frontend_dist(
        dist_dir,
        version=version,
        build_id=build_id,
        source_root=source_root,
    )
    frontend_entries, excluded = collect_frontend_entries(dist_dir)
    if excluded:
        log(f"前端产物排除 {len(excluded)} 个无关文件：{excluded[:10]}")
    frontend_entries = [
        (relative, path)
        for relative, path in frontend_entries
        if relative in {name for name, _ in frontend_files}
    ]
    entries = entries + [
        (f"{FRONTEND_PACKAGE_DIR}/{relative}", path) for relative, path in frontend_entries
    ]
    check_regular_files(entries)
    total_bytes = sum(path.stat().st_size for _relative, path in frontend_entries)
    log(
        f"客户端收录完成：{len(frontend_entries)} 个文件，{total_bytes} 字节，"
        f"版本 {version}，构建 {build_id}"
    )

    if args.check_only:
        log("check-only 模式：不产出文件")
        return 0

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
