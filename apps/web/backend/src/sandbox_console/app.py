"""应用工厂：装配 API、可选自托管静态前端与生命周期钩子。

未设置 ``SANDBOX_CONSOLE_DIST`` 时维持纯 API 形态；安装器显式设置后，
同一端口额外托管可信版本目录中的前端产物。所有 ``/api`` 仍受 Bearer 保护。
"""

from __future__ import annotations

import logging
import os
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from sandbox_platform import (
    ConfigError,
    FileTransferManager,
    PlatformConfig,
    SandboxService,
    __version__,
)

from .auth import (
    CORS_ALLOWED_HEADERS,
    CORS_ALLOWED_METHODS,
    CORS_EXPOSED_HEADERS,
    TOKEN_ENV_VAR,
    WEBSOCKET_BEARER_PATHS,
    WEBSOCKET_EXEMPT_PATHS,
    BearerAuthMiddleware,
    TicketStore,
    ensure_cache_token,
    resolve_instance_token,
    resolve_token,
    token_file_path,
)
from .errors import install_exception_handlers
from .forwards import TunnelRegistry
from .routes import api_router
from .routes.voice import router as voice_router
from .sessions import prepare_sessions_dir, purge_leftover_sessions
from .static_assets import StaticSite, install_static_site
from .templates import ensure_builtin_templates, prepare_templates_dir
from .terminal import TerminalSessionManager

logger = logging.getLogger(__name__)

API_PREFIX = "/api"

# 接口文档开关：默认关闭（接口清单不外泄），显式开启才暴露
ENV_CONSOLE_DOCS = "SANDBOX_CONSOLE_DOCS"

TRUTHY_VALUES = ("1", "true", "yes", "on")


def docs_enabled() -> bool:
    """是否开放运行时接口文档（``/docs`` 与 ``/openapi.json``）。

    默认关闭：接口清单等于给攻击者一份地图。需要时用
    ``SANDBOX_CONSOLE_DOCS=1`` 显式开启。
    """
    return os.environ.get(ENV_CONSOLE_DOCS, "").strip().lower() in TRUTHY_VALUES


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    """服务生命周期钩子：准备数据目录，清理上次遗留的终端会话与端口转发。"""
    config: PlatformConfig = app.state.platform_config

    # 显式启用时，静态目录是同源可执行内容的信任根。缺文件或不安全目录
    # 必须清楚失败启动；未配置时保持纯 API 形态。
    static_site: StaticSite | None = getattr(app.state, "static_site", None)
    if static_site is not None:
        static_site.validate()

    try:
        if config.instance_id:
            # Bound instances receive root-managed runtime directories at install time;
            # the service account may write only its own service_home.
            if not config.service_home.is_dir() or not os.access(config.service_home, os.W_OK):
                raise OSError(f"service_home 不存在或不可写：{config.service_home}")
        else:
            config.ensure_directories()
    except OSError as exc:
        hint = (
            "请确保实例 service_home 已由安装流程创建且对服务账号可写"
            if config.instance_id
            else "请确保运行用户对数据根目录可写（目录须已存在），或设置 SANDBOX_PLATFORM_HOME 指向可写目录"
        )
        raise ConfigError(
            f"平台服务数据目录不可写：{config.service_home}（{exc}）。{hint}"
        ) from exc
    logger.info("平台服务数据目录已就绪：%s", config.service_home)

    # 绑定实例忽略环境变量共享令牌，使用独立保存的实例凭据；未绑定测试配置保留环境变量注入路径。
    # 服务不会在没有令牌的状态下对外提供接口：解析失败就让服务起不来。
    try:
        source = resolve_instance_token(config) if config.instance_id else resolve_token(config)
    except OSError as exc:
        hint = (
            "请检查实例 service_home 权限"
            if config.instance_id
            else f"请确保运行用户可写入数据根，或设置 {TOKEN_ENV_VAR} 注入令牌"
        )
        raise ConfigError(
            f"访问令牌文件不可写：{token_file_path(config)}（{exc}）。{hint}"
        ) from exc
    app.state.console_token = source.token
    app.state.console_token_source = source
    # 日志只说来源与路径，不打令牌本体
    logger.info("控制台访问令牌已就绪：%s", source.describe())

    # 受限令牌（镜像缓存清单只读读径）：缺失则生成落盘；损坏 / 写入失败只打
    # WARNING，**不阻断服务启动**（受限读径随后一律 401）——与主令牌
    # 「缺了起不来」刻意不同：主令牌是唯一准入边界，受限令牌只是增益能力。
    try:
        ensure_cache_token(config)
    except Exception as exc:  # 兜底放宽到 Exception：增益能力的任何意外都不拖死服务
        logger.warning("受限令牌准备失败（不阻断服务启动，受限读径将 401）：%s", exc)

    prepare_sessions_dir(config)

    # 模板库目录与内置模板种子：准备失败只记日志，不阻断服务启动
    try:
        prepare_templates_dir(config)
        injected = ensure_builtin_templates(config)
    except Exception as exc:
        # 兜底放宽到 Exception：种子注入的任何意外都不该把服务拖挂
        logger.warning("模板库准备失败（不阻断服务启动）：%s", exc)
        injected = []
    if injected:
        logger.info("已注入内置模板：%s", "、".join(injected))

    # 终端会话管理器整个进程共用一个：伪终端与容器内进程都活在它身上
    service = getattr(app.state, "sandbox_service", None)
    if service is None:
        from .deps import _service_for
        service = _service_for(config)
        app.state.sandbox_service = service

    # 清理上次遗留的会话：宿主侧的 exec 进程按会话标识终止，容器内残留的
    # shell 按同一个标识在容器里收掉（杀宿主侧客户端收不掉容器内进程）
    removed = purge_leftover_sessions(
        config, container_killer=_container_session_killer(service)
    )
    logger.info("已清理上次遗留的终端会话记录：%d 条", len(removed))

    # 清理上次遗留的端口转发：转发容器与转发记录（与终端会话的遗留清理同处、
    # 同款语义）。核心包自带跨实例保护——属于另一个仍在运行的服务实例的转发
    # 不会被误清。清理失败不阻断服务启动（转发链路起不来只是不能用转发）。
    _purge_leftover_forwards(service)

    manager = TerminalSessionManager(config, service)
    app.state.terminal_manager = manager
    # 运行期文件传输的编排入口（能力本体在核心包 ``sandbox_platform.transfer``）：
    # 整个进程共用一个实例（与转发编排同款：生命周期服务持有，服务端只取引用）。
    app.state.transfer_manager = FileTransferManager(service=service)
    try:
        yield
    finally:
        # 服务退出：活动隧道全部关掉（对应的字节泵进程一并回收，不留僵尸进程）
        registry = getattr(app.state, "tunnel_registry", None)
        if registry is not None:
            await registry.close_all()
        # 服务重启则会话全部失效：容器内进程一并收掉
        manager.close_all()


def _purge_leftover_forwards(service: SandboxService) -> None:
    """启动时清理上次遗留的端口转发（转发容器与转发记录）。

    转发编排入口由生命周期服务持有（不另建实例）；清理失败只记日志，
    不阻断服务启动。
    """
    forwards = getattr(service, "forwards", None)
    if forwards is None:
        return
    try:
        result = forwards.purge_leftover()
    except Exception as exc:
        logger.warning("清理上次遗留的端口转发失败（不阻断服务启动）：%s", exc)
        return
    logger.info("已清理上次遗留的端口转发：%d 条", len(result.removed))


def _container_session_killer(service: SandboxService):
    """构造「在容器内按会话标识终止残留进程」的清理回调。"""

    def killer(sandbox_name: str, container_name: str, session_id: str) -> None:
        try:
            daemon = service.daemon_for(sandbox_name)
        except Exception as exc:
            logger.info("沙箱 %s 已不可用，跳过容器内会话清理：%s", sandbox_name, exc)
            return
        daemon.kill_container_session(container_name, session_id)

    return killer


def create_app(config: PlatformConfig | None = None) -> FastAPI:
    """构造应用。

    参数
    ----
    config : 平台配置，缺省按环境变量装配

    连接层的两道闸在这里装上：外层跨源放行（CORS，任意来源）、内层令牌认证
    （只拦 ``/api`` 前缀）。

    ``SANDBOX_CONSOLE_DIST`` 未设置或为空时保持纯 API 形态；显式设置为可信
    ``frontend/dist`` 后，在同一端口托管静态前端。显式路径不安全或缺入口页时，
    生命周期启动检查会抛出清楚的配置错误。

    生命周期服务不在这里注入：路由通过依赖注入取整个进程共用的实例，
    测试用 ``dependency_overrides`` 替换。
    """
    docs_on = docs_enabled()
    app = FastAPI(
        title="沙箱平台控制台服务",
        version=__version__,
        lifespan=lifespan,
        docs_url="/docs" if docs_on else None,
        redoc_url="/redoc" if docs_on else None,
        openapi_url="/openapi.json" if docs_on else None,
    )
    app.state.platform_config = config if config is not None else _default_platform_config()
    app.state.ticket_store = TicketStore()
    # 活动转发隧道登记表：服务退出时统一关掉（字节泵进程一并回收）
    app.state.tunnel_registry = TunnelRegistry()
    install_exception_handlers(app)
    app.include_router(api_router, prefix=API_PREFIX)
    # 语音模块自带 /voice 前缀；与其余 API 同挂 /api 下并由 Bearer 中间件保护。
    app.include_router(voice_router, prefix=API_PREFIX)
    static_site = StaticSite.from_env()
    if static_site is not None:
        app.state.static_site = static_site
        install_static_site(app, static_site)
    _install_connection_middleware(app)
    return app


def _default_platform_config() -> PlatformConfig:
    """Default ASGI startup requires the root-published binding."""
    from sandbox_platform.instance import service_config

    return service_config()


def _install_connection_middleware(app: FastAPI) -> None:
    """挂连接层中间件：外层跨源放行，内层令牌认证。

    顺序要紧：跨源放行在外层，预检请求（``OPTIONS``）由它直接应答，不会落到
    内层的令牌认证上——预检请求本来就不带 ``Authorization`` 头。

    两道闸各管一段：令牌认证只拦 ``/api`` 前缀（根路径与静态产物不拦——浏览器
    加载入口和资源时还没有令牌，前端随后在 API 请求上带 Bearer），跨源放行只
    管来源（**任意来源都放行**，2026-11-03 用户决策：来源不是安全边界，准入
    边界只有令牌与票据）。

    令牌闸对 WebSocket 是 **fail-closed**：两份清单（豁免清单 = 路由自己鉴权；
    Bearer 清单 = 中间件校验令牌）里显式登记的 WS 路由才放行到路由层，
    其余一律拒握手——将来新增 WS 路由忘了写鉴权时，默认被拒而不是裸奔。
    """
    app.add_middleware(
        BearerAuthMiddleware,
        api_prefix=API_PREFIX,
        websocket_exempt_paths=WEBSOCKET_EXEMPT_PATHS,
        websocket_bearer_paths=WEBSOCKET_BEARER_PATHS,
    )
    app.add_middleware(
        CORSMiddleware,
        # 任意来源放行（2026-11-03 用户决策）：响应头是
        # ``Access-Control-Allow-Origin: *``。不用 Cookie 认证
        # （``allow_credentials=False``），凭据走显式的 ``Authorization`` 头，
        # 与通配符不冲突。
        allow_origins=["*"],
        allow_credentials=False,
        allow_methods=list(CORS_ALLOWED_METHODS),
        allow_headers=list(CORS_ALLOWED_HEADERS),
        # 下载接口的文件名走 `Content-Disposition`：不 expose 的话跨源时
        # 浏览器不会把这个头交给前端 JS（文件名解析会一直是死代码）。
        expose_headers=list(CORS_EXPOSED_HEADERS),
    )
