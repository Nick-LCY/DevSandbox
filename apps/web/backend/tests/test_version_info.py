"""版本信息：版本号来源、接口版本与构建短哈希。

覆盖三件事：

- **版本号单一来源**：服务端对外报的版本号就是核心包的 ``__version__``
  （服务端不维护第二份版本号，发布时不会两处漂移）；
- **接口版本是兼容判定的唯一口径**：``api_version`` 是整数常量，不按版本号
  或构建号猜；
- **构建短哈希**：来自环境变量 ``SANDBOX_BUILD``；没注入时是开发占位值，
  注入时按短哈希原样给出（超长截断）。

本文件不触碰宿主：只测纯函数与 ``/api/health`` 的响应形状。
"""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sandbox_platform import PlatformConfig, __version__ as core_version

from sandbox_console import create_app
from sandbox_console.deps import get_service
from sandbox_console.version_info import (
    API_VERSION,
    BUILD_ENV_VAR,
    DEFAULT_BUILD,
    MAX_BUILD_LENGTH,
    current_version_info,
    resolve_build,
)

from conftest import auth_headers


class StubService:
    """只够 ``/api/health`` 用的假生命周期服务（不碰宿主）。"""

    def __init__(self, config: PlatformConfig) -> None:
        self.config = config


@pytest.fixture
def client(platform_home: Path) -> TestClient:
    """带认证的测试客户端（生命周期服务整体桩掉）。"""
    app = create_app()
    app.dependency_overrides[get_service] = lambda: StubService(PlatformConfig.from_env())
    with TestClient(app, headers=auth_headers()) as test_client:
        yield test_client


def test_api_version_is_a_positive_integer() -> None:
    """接口版本是正整数（客户端按整数比较，不按字符串）。"""
    assert isinstance(API_VERSION, int)
    assert API_VERSION >= 1


def test_build_falls_back_to_dev_placeholder_without_env(monkeypatch: pytest.MonkeyPatch) -> None:
    """没有注入构建哈希时用开发占位值（不是空串，也不是编出来的哈希）。"""
    monkeypatch.delenv(BUILD_ENV_VAR, raising=False)

    assert resolve_build() == DEFAULT_BUILD


def test_build_comes_from_env_var(monkeypatch: pytest.MonkeyPatch) -> None:
    """构建短哈希取环境变量 ``SANDBOX_BUILD``（打包流程注入）。"""
    monkeypatch.setenv(BUILD_ENV_VAR, "a1b2c3d")

    assert resolve_build() == "a1b2c3d"


def test_build_strips_whitespace_and_truncates(monkeypatch: pytest.MonkeyPatch) -> None:
    """构建标识去空白、超长截断（不把整段日志塞进界面）。"""
    monkeypatch.setenv(BUILD_ENV_VAR, "  abc123  ")
    assert resolve_build() == "abc123"

    monkeypatch.setenv(BUILD_ENV_VAR, "x" * (MAX_BUILD_LENGTH + 10))
    assert resolve_build() == "x" * MAX_BUILD_LENGTH


def test_blank_env_var_falls_back_to_placeholder(monkeypatch: pytest.MonkeyPatch) -> None:
    """环境变量存在但只有空白：同样回落占位值。"""
    monkeypatch.setenv(BUILD_ENV_VAR, "   ")

    assert resolve_build() == DEFAULT_BUILD


def test_current_version_info_uses_core_version(monkeypatch: pytest.MonkeyPatch) -> None:
    """版本信息里的版本号就是核心包的版本号（单一来源）。"""
    monkeypatch.setenv(BUILD_ENV_VAR, "deadbee")

    info = current_version_info()

    assert info.version == core_version
    assert info.api_version == API_VERSION
    assert info.build == "deadbee"


def test_health_reports_build_from_env_var(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """/api/health 的构建短哈希跟着环境变量走。"""
    monkeypatch.setenv(BUILD_ENV_VAR, "0badc0de")

    body = client.get("/api/health").json()

    assert body["build"] == "0badc0de"
    assert body["api_version"] == API_VERSION
    assert body["version"] == core_version
