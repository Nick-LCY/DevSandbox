"""root helper 入口的工作目录回归（P4-DEF-01）。

背景：root helper 由 ``sudo`` 拉起，**继承调用方的工作目录**。控制台服务账号的
工作目录是它自己的私有目录（0700），部署者进不去；以部署者身份执行的
``find`` 收尾时回不到初始工作目录 ⇒ 退出码非 0 ⇒ 注入源探测被误判成
「注入的宿主路径不存在」。修复：helper 入口把工作目录固定为 ``/``
（对所有身份都可进入，也不泄露任何路径信息）。

本文件只测入口行为（不需要 root）：

- 工作目录重置确实把进程挪到 ``/``（在私有目录里起子进程实测）；
- helper 入口在派发任何操作**之前**调用它（源码契约，防止回归成只在
  某个分支里重置）。
"""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

HELPER_SOURCE = (
    Path(__file__).resolve().parents[1]
    / "src"
    / "sandbox_platform"
    / "_root_helper.py"
)

RESET_SNIPPET = """
import os
import sys

from sandbox_platform._root_helper import _reset_working_directory

_reset_working_directory()
sys.stdout.write(os.getcwd())
"""


def _run_in_cwd(cwd: Path, snippet: str) -> subprocess.CompletedProcess[str]:
    """在指定工作目录里跑一段 Python 代码，返回其结果。"""
    return subprocess.run(
        [sys.executable, "-c", snippet],
        cwd=str(cwd),
        capture_output=True,
        text=True,
        check=False,
        timeout=60,
    )


def test_reset_working_directory_moves_process_to_root(tmp_path: Path) -> None:
    """私有工作目录里的进程重置后落在 ``/``。"""
    private = tmp_path / "console"
    private.mkdir()
    private.chmod(0o700)

    done = _run_in_cwd(private, RESET_SNIPPET)

    assert done.returncode == 0, done.stderr
    assert done.stdout.strip() == "/"


def test_reset_working_directory_is_repeatable(tmp_path: Path) -> None:
    """重复重置不报错，仍落在 ``/``。"""
    private = tmp_path / "console"
    private.mkdir()
    private.chmod(0o700)

    done = _run_in_cwd(
        private,
        """
import os
import sys

from sandbox_platform._root_helper import _reset_working_directory

_reset_working_directory()
_reset_working_directory()
sys.stdout.write(os.getcwd())
""",
    )

    assert done.returncode == 0, done.stderr
    assert done.stdout.strip() == "/"


def test_helper_entry_resets_working_directory_before_dispatch() -> None:
    """helper 入口在派发任何操作之前重置工作目录（源码契约）。"""
    source = HELPER_SOURCE.read_text(encoding="utf-8")

    reset_at = source.index("_reset_working_directory()", source.index("def main("))
    dispatch_at = source.index("dispatch(service, op, payload)")

    assert reset_at < dispatch_at
    # 入口用的是模块内的重置函数（不是别处另写一份 chdir）
    assert 'os.chdir("/")' in source
    assert source.count('os.chdir("/")') == 1
