"""Regression coverage for release version parsing across checkout line endings."""

from __future__ import annotations

import importlib.util
import json
import re
import subprocess
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
BUILD_SCRIPT = REPO_ROOT / "scripts" / "build-linux-release.py"
LOCK_ENTRIES = [
    ("apps/desktop/src-tauri/Cargo.lock", "sandbox-console-desktop"),
    ("apps/uv.lock", "sandbox-apps"),
    ("apps/uv.lock", "sandbox-console-backend"),
    ("apps/uv.lock", "sandbox-platform-core"),
]
INSTALL_SCRIPT = "scripts/linux/install.sh"


def load_build_module():
    """按文件路径加载发布构建脚本模块（脚本名带连字符，不能直接 import）。"""
    spec = importlib.util.spec_from_file_location("build_linux_release", BUILD_SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def to_crlf(text: str) -> str:
    """把 LF 文本转成 CRLF（模拟 Windows checkout 的行尾转换）。"""
    return text.replace("\r\n", "\n").replace("\n", "\r\n")


def run_node(script: str, *args: str) -> str:
    """跑一段 node ESM 片段并返回标准输出。"""
    completed = subprocess.run(
        ["node", "--input-type=module", "-e", script, *args],
        capture_output=True,
        text=True,
        cwd=REPO_ROOT,
        check=True,
    )
    return completed.stdout


def repo_release_version() -> str:
    """仓库当前的发布版本号（唯一来源：核心包 ``__version__`` 常量）。

    期望值随正式版本走，不写死字面量：发新版时这里自动跟着变。
    """
    text = (REPO_ROOT / "apps" / "core" / "src" / "sandbox_platform" / "__init__.py").read_text(
        encoding="utf-8"
    )
    match = re.search(r'^__version__\s*=\s*"([^"]+)"', text, re.MULTILINE)
    assert match is not None, "核心包缺少 __version__ 常量"
    return match.group(1)


def repo_release_tag() -> str:
    """仓库当前的发布 tag（带 ``v`` 前缀，与安装脚本 RELEASE_TAG 同口径）。"""
    return f"v{repo_release_version()}"


@pytest.mark.parametrize("line_ending", ["lf", "crlf"])
@pytest.mark.parametrize(("relative_path", "package_name"), LOCK_ENTRIES)
def test_lock_package_version_accepts_lf_and_crlf(
    tmp_path: Path, line_ending: str, relative_path: str, package_name: str
) -> None:
    """Cargo.lock and uv.lock entries remain readable after Windows checkout conversion."""
    source = (REPO_ROOT / relative_path).read_bytes()
    # Ensure both variants derive from the same LF source, then write an isolated copy.
    normalized = source.replace(b"\r\n", b"\n")
    payload = normalized if line_ending == "lf" else normalized.replace(b"\n", b"\r\n")
    lock_copy = tmp_path / Path(relative_path).name
    lock_copy.write_bytes(payload)

    script = (
        "import { readFile } from 'node:fs/promises'; "
        "import { readLockPackageVersion } from './scripts/release-version-fields.mjs'; "
        "const text = await readFile(process.argv[1], 'utf8'); "
        "console.log(readLockPackageVersion(text, process.argv[2]) ?? '<missing>');"
    )
    completed = subprocess.run(
        ["node", "--input-type=module", "-e", script, str(lock_copy), package_name],
        capture_output=True,
        text=True,
        cwd=REPO_ROOT,
        check=True,
    )
    assert completed.stdout.strip() == repo_release_version()


@pytest.mark.parametrize("line_ending", ["lf", "crlf"])
def test_lock_package_version_replace_keeps_file_intact(
    tmp_path: Path, line_ending: str
) -> None:
    """改写锁文件版本只动目标那一行：其余字节与行尾都保持原样。

    CRLF 下曾经把偏移算到归一化文本上，结果版本串被插进 URL 里、锁文件被写坏。
    """
    source = (REPO_ROOT / "apps/uv.lock").read_bytes()
    normalized = source.replace(b"\r\n", b"\n")
    payload = normalized if line_ending == "lf" else normalized.replace(b"\n", b"\r\n")
    lock_copy = tmp_path / "uv.lock"
    lock_copy.write_bytes(payload)

    script = (
        "import { readFile, writeFile } from 'node:fs/promises'; "
        "import { readLockPackageVersion, replaceLockPackageVersion } "
        "from './scripts/release-version-fields.mjs'; "
        "const path = process.argv[1]; "
        "const text = await readFile(path, 'utf8'); "
        "const updated = replaceLockPackageVersion(text, 'sandbox-apps', '9.9.9'); "
        "await writeFile(path, updated, 'utf8'); "
        "console.log(readLockPackageVersion(updated, 'sandbox-apps'));"
    )
    assert run_node(script, str(lock_copy)).strip() == "9.9.9"

    updated = lock_copy.read_bytes()
    original_lines = payload.decode("utf-8").splitlines(keepends=True)
    updated_lines = updated.decode("utf-8").splitlines(keepends=True)
    assert len(original_lines) == len(updated_lines)
    changed = [index for index, (before, after) in enumerate(zip(original_lines, updated_lines)) if before != after]
    assert len(changed) == 1, f"只有目标版本行应当变化，实际变了 {len(changed)} 行"
    assert 'version = "9.9.9"' in updated_lines[changed[0]]
    # 行尾风格保持：整份文件要么全 LF，要么全 CRLF。
    assert updated.count(b"\r\n") == (0 if line_ending == "lf" else updated.count(b"\n"))


@pytest.mark.parametrize("line_ending", ["lf", "crlf"])
def test_install_script_tag_pattern_matches_and_keeps_blank_line(
    tmp_path: Path, line_ending: str
) -> None:
    """安装脚本的 RELEASE_TAG 行在 LF/CRLF 下都能匹配，且改写不吞掉后面的空行。

    ``\\s*$`` 会把换行和随后的空行一起吃掉，``[ \\t]*$`` 只认行内空白。
    """
    source = (REPO_ROOT / INSTALL_SCRIPT).read_text(encoding="utf-8")
    text = source if line_ending == "lf" else to_crlf(source)
    script_copy = tmp_path / "install.sh"
    script_copy.write_text(text, encoding="utf-8", newline="")

    script = (
        "import { readFile } from 'node:fs/promises'; "
        "import { readInstallScriptTag, replaceInstallScriptTag, countInstallScriptTags } "
        "from './scripts/release-version-fields.mjs'; "
        "const text = await readFile(process.argv[1], 'utf8'); "
        "const replaced = replaceInstallScriptTag(text, 'v9.9.9'); "
        "const lines = replaced.split('\\n'); "
        "const tagIndex = lines.findIndex((line) => line.includes('RELEASE_TAG=')); "
        "console.log(JSON.stringify({ "
        "tag: readInstallScriptTag(text), "
        "count: countInstallScriptTags(text), "
        "lines: text.split('\\n').length, "
        "replacedLines: lines.length, "
        "blankAfterTag: lines[tagIndex + 1].replace('\\r', '') === '', "
        "}));"
    )
    payload = json.loads(run_node(script, str(script_copy)))
    assert payload["count"] == 1
    assert payload["tag"] == repo_release_tag()
    # 行数不变，且 RELEASE_TAG 之后的空行仍在：说明没有把换行/空行吞掉。
    assert payload["replacedLines"] == payload["lines"]
    assert payload["blankAfterTag"] is True


@pytest.mark.parametrize("line_ending", ["lf", "crlf"])
def test_python_release_tag_readers_accept_crlf(line_ending: str) -> None:
    """Python 侧的版本读取口径与 JS 侧一致：CRLF 下也能读出 tag。

    Python 的 ``re.MULTILINE`` 下 ``$`` 不认 ``\\r``，需要显式容忍。
    这里跑的是发布链真实使用的读取函数，不是另抄一份正则。
    """
    source = (REPO_ROOT / INSTALL_SCRIPT).read_text(encoding="utf-8")
    text = source if line_ending == "lf" else to_crlf(source)
    build = load_build_module()
    assert build.install_script_tag(text) == repo_release_tag()

    core_text = (REPO_ROOT / "apps/core/src/sandbox_platform/__init__.py").read_text(
        encoding="utf-8"
    )
    core_text = core_text if line_ending == "lf" else to_crlf(core_text)
    assert build.python_constant_version(core_text, "__version__", "core") == repo_release_version()
