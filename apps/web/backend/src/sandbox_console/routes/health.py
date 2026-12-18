"""服务自检路由。"""

from __future__ import annotations

import os

from fastapi import APIRouter, Depends
from sandbox_platform import SandboxService

from ..deps import get_service
from ..schemas import HealthResponse
from ..version_info import current_version_info

router = APIRouter(tags=["服务"])


@router.get("/health", response_model=HealthResponse, summary="服务自检")
def health(service: SandboxService = Depends(get_service)) -> HealthResponse:
    """服务是否在跑、版本、数据根是否就绪。

    平台数据根的绝对路径不回显（宿主路径属敏感信息），只给「是否就绪」；
    代理是否健康由二期任务 02 的代理状态接口提供，本接口不重复探测宿主。

    版本信息三件套（``version`` / ``api_version`` / ``build``）由
    ``version_info`` 统一给出：版本号取核心包（单一来源），接口版本是兼容
    判定的唯一口径，构建短哈希取环境变量 ``SANDBOX_BUILD``。
    """
    home = service.config.service_home
    data_root_configured = home.is_dir() and os.access(home, os.W_OK)
    info = current_version_info()
    return HealthResponse(
        status="ok",
        version=info.version,
        data_root_configured=data_root_configured,
        api_version=info.api_version,
        build=info.build,
    )
