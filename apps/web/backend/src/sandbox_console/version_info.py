"""版本与构建信息。

**版本号只有一个来源**：核心包的 ``sandbox_platform.__version__``（发布时与
tag 同版本统一更新，见 ``docs/conventions/release-process.md``）。服务端
不再自己维护第二份版本号，避免两处漂移。

**接口版本**（``api_version``）是**独立的兼容口径**：客户端按它判断能不能
跟这个后端对话，与版本号、构建号、发布时间都无关。接口版本只增不改：
新增接口字段不改它，破坏性改动才加。

**构建短哈希**来自环境变量 ``SANDBOX_BUILD``：打包 / 发布流程把当次构建的
短哈希（git short sha 一类）注入进去；开发环境没有注入时用占位值 ``dev``。
"""

from __future__ import annotations

import os
from dataclasses import dataclass

from sandbox_platform import __version__ as CORE_VERSION

#: 本服务端实现的接口版本（客户端按这个口径判兼容）。
API_VERSION = 1

#: 构建短哈希的环境变量名（前端构建用同一个变量名）。
BUILD_ENV_VAR = "SANDBOX_BUILD"

#: 开发环境的构建占位值（没有注入构建哈希时用这个）。
DEFAULT_BUILD = "dev"

#: 构建标识的最大长度（短哈希用；超长截断，避免把整段日志塞进界面）。
MAX_BUILD_LENGTH = 64


@dataclass(frozen=True)
class VersionInfo:
    """对外暴露的一组版本信息。"""

    #: 软件版本号（与发布 tag 同版本）。
    version: str
    #: 接口版本（兼容判定的唯一口径）。
    api_version: int
    #: 构建短哈希。
    build: str


def resolve_build() -> str:
    """取构建短哈希。

    来源是环境变量 ``SANDBOX_BUILD``（打包 / 发布流程注入）；没有注入时用
    开发占位值 ``dev``——**不猜、不按时间戳编**：构建信息要么是真的，要么
    明确是开发占位。
    """
    raw = os.environ.get(BUILD_ENV_VAR, "").strip()
    if not raw:
        return DEFAULT_BUILD
    return raw[:MAX_BUILD_LENGTH]


def current_version_info() -> VersionInfo:
    """当前这份服务端的版本信息。

    版本号取核心包（单一来源），接口版本取本模块常量，构建短哈希取环境变量。
    """
    return VersionInfo(
        version=CORE_VERSION,
        api_version=API_VERSION,
        build=resolve_build(),
    )
