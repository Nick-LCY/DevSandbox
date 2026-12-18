"""测试夹具：平台数据目录全部重定向到临时目录。"""

from __future__ import annotations

import ast
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

import pytest

from sandbox_platform import PlatformConfig, SandboxService

# 测试专用的镜像代理端口（与生产实例 3128 隔离）
TEST_PROXY_PORT = 33128

# 宿主级用例的标记名：这类用例会真的动宿主（建删系统用户、子 ID 段、
# systemd 用户服务、Docker 容器），只能在隔离宿主上显式点名执行。
ROOT_MARKER = "root"


def _select_root_in_positive_context(node: ast.AST, negated: bool = False) -> bool:
    """表达式里 ``root`` 是否出现在肯定语境（不在 ``not`` 之下）。"""
    if isinstance(node, ast.Name):
        return node.id == ROOT_MARKER and not negated
    if isinstance(node, ast.Call):
        func = node.func
        return (
            isinstance(func, ast.Name)
            and func.id == ROOT_MARKER
            and not negated
        )
    if isinstance(node, ast.UnaryOp) and isinstance(node.op, ast.Not):
        return _select_root_in_positive_context(node.operand, not negated)
    if isinstance(node, ast.BoolOp):
        return any(_select_root_in_positive_context(v, negated) for v in node.values)
    return False


def _root_marker_explicitly_selected(config: pytest.Config) -> bool:
    """命令行上的标记表达式是否显式点名了 ``root`` 标记。

    ``apps/core/pyproject.toml`` 里的 ``addopts = "-m 'not root'"`` 只在 pytest
    找到那份 ini 时才生效：rootdir 落空（例如在 ``apps/`` 目录下不带测试路径
    直接跑 pytest）时整条筛选会失效，root 用例就会真的动宿主。所以这里不看
    rootdir，只看有效的 ``-m`` 表达式是否在肯定语境里显式点名 ``root``：

    - ``-m root`` / ``-m 'root or slow'``：显式点名，放行；
    - ``-m 'not root'`` / ``-m 'not slow'`` / 没有 ``-m``：未显式点名，挡住。
    """
    expr = config.getoption("markexpr", None)
    if not expr:
        return False
    try:
        tree = ast.parse(expr, mode="eval")
    except SyntaxError:
        return False
    return _select_root_in_positive_context(tree.body)


def pytest_collection_modifyitems(config: pytest.Config, items: list[pytest.Item]) -> None:
    """未显式点名 ``root`` 时，把 root 标记用例一律挡住。

    挡住而不是只靠 ini 里的 ``-m 'not root'``：ini 筛选依赖 rootdir 落点，
    rootdir 一旦落空就会整条失效（历史事故：误跑 root 套件，在宿主上建了
    21 个系统用户与子 ID 段）。这里在收集阶段兜底，保证 rootdir 无论落在
    哪里都不会意外执行宿主级用例；显式执行方式不变：``-m root``。
    """
    if _root_marker_explicitly_selected(config):
        return
    for item in items:
        if item.get_closest_marker(ROOT_MARKER) is not None:
            item.add_marker(
                pytest.mark.skip(
                    reason=f"{ROOT_MARKER} 标记用例需显式 `-m {ROOT_MARKER}` 选择，未放行"
                )
            )


def _passwordless_sudo_available() -> bool:
    """宿主是否具备免密 sudo。"""
    if os.geteuid() == 0:
        return True
    if shutil.which("sudo") is None:
        return False
    return subprocess.run(["sudo", "-n", "true"], capture_output=True, check=False).returncode == 0


@pytest.fixture
def platform_home(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, request: pytest.FixtureRequest
) -> Path:
    """把平台数据根目录重定向到临时目录。

    放在 /tmp 下且全局可读：平台会往这里写镜像中转归档，
    免 root 守护进程以沙箱用户身份运行，必须能穿过该目录。

    同时把镜像代理端口改到测试专用端口：测试期间的代理容器与生产实例
    （端口 3128）互不干扰，容器名也因端口后缀而不同。
    """
    home = Path(tempfile.mkdtemp(prefix="sandbox-platform-home-", dir="/tmp"))
    home.chmod(0o755)
    monkeypatch.setenv("SANDBOX_PLATFORM_HOME", str(home))
    monkeypatch.setenv("SANDBOX_PLATFORM_PROXY_PORT", str(TEST_PROXY_PORT))
    try:
        yield home
    finally:
        _remove_test_proxy(home, allow_docker=request.node.get_closest_marker("root") is not None)
        shutil.rmtree(home, ignore_errors=True)


def _remove_test_proxy(home: Path, *, allow_docker: bool) -> None:
    """root 标记测试退出时才允许删除测试专用代理容器。"""
    if not allow_docker or not shutil.which("docker"):
        return
    name = f"sandbox-platform-registry-proxy-{TEST_PROXY_PORT}"
    subprocess.run(
        ["docker", "rm", "-f", name],
        capture_output=True,
        check=False,
    )


@pytest.fixture
def config(platform_home: Path) -> PlatformConfig:
    """按环境变量装配的平台配置。"""
    return PlatformConfig.from_env(os.environ)


@pytest.fixture
def service(config: PlatformConfig) -> SandboxService:
    """生命周期服务实例。"""
    return SandboxService(config)


@pytest.fixture
def require_root() -> None:
    """需要真实 root 权限的测试前置条件。"""
    if not _passwordless_sudo_available():
        pytest.skip("需要 root 权限或免密 sudo 才能执行宿主级操作")


@pytest.fixture
def external_dir() -> Path:
    """用户声明挂载用的宿主目录。

    放在 /tmp 下且全局可读：免 root 守护进程以沙箱用户身份运行，
    必须能穿过并读取宿主路径，否则容器无法挂载。
    """
    path = Path(tempfile.mkdtemp(prefix="sandbox-platform-ext-", dir="/tmp"))
    path.chmod(0o777)
    try:
        yield path
    finally:
        shutil.rmtree(path, ignore_errors=True)
