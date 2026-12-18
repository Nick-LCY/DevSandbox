"""HTTP 请求与响应模型。

请求模型负责把 HTTP 载荷翻译成核心包入参，响应模型负责把核心包的数据类
翻译成 JSON 友好的结构。字段语义与一期命令行一一对应。
"""

from __future__ import annotations

import os
import shlex
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints
from sandbox_platform import (
    IMAGE_SOURCE_AUTO,
    STATE_RUNNING,
    ConnectionInfo,
    CreateRequest,
    CreateResult,
    DeleteResult,
    HostImage,
    InjectionRecord,
    ProxyRestartResult,
    ProxyStatus,
    ReclaimPlan,
    SandboxMetadata,
)
from sandbox_platform import ValidationError as PlatformValidationError

# 环境变量值的脱敏占位：详情接口只回键名
ENV_VALUE_MASK = "***"


def expand_home_prefix(
    declaration: str, home: str | os.PathLike[str] | None = None
) -> str:
    """展开挂载声明里**宿主路径段**的前导 ``~``。

    ``home`` 有值时用调用方解析出的部署者家目录；未绑定运行时保留 ``expanduser`` 口径。

    口径：

    - 宿主路径段恰为 ``~`` 或以 ``~/`` 开头：开头的 ``~`` 换成指定的家目录。
    - ``~other`` 形式不展开（原样交给核心包）。
    - 容器路径段与读写标记段不展开；环境变量值、命令、工作目录也不展开。
    - 取不到家目录时保持原样。
    """
    parts = declaration.split(":", 2)
    host = parts[0]
    expanded = _expand_home_segment(host, home)
    if expanded == host:
        return declaration
    parts[0] = expanded
    return ":".join(parts)


def expand_mounts_home_prefix(
    mounts: list[str], home: str | os.PathLike[str] | None = None
) -> list[str]:
    """批量展开挂载声明列表里宿主路径段的前导 ``~``。"""
    return [expand_home_prefix(item, home) for item in mounts]


def expand_files_home_prefix(
    files: list[str], home: str | os.PathLike[str] | None = None
) -> list[str]:
    """批量展开文件注入声明列表里宿主路径段的前导 ``~``。

    口径与挂载声明完全一致：只展开宿主路径段，容器路径段不展开。
    """
    return [expand_home_prefix(item, home) for item in files]


def _expand_home_segment(host: str, home: str | os.PathLike[str] | None = None) -> str:
    """展开单个宿主路径段的前导 ``~``（只处理 ``~`` 与 ``~/`` 两种形态）。

    先去首尾空白再判断前缀：核心包解析挂载声明时也先 strip 宿主路径段，
    两边口径必须一致（``" ~/data "`` 同样要展开）。
    """
    stripped = host.strip()
    if stripped != "~" and not stripped.startswith("~/"):
        return host
    resolved_home = os.fspath(home) if home is not None else os.path.expanduser("~")
    if not resolved_home.startswith("/"):
        # 取不到家目录（HOME 为空或不是绝对路径）：保持原样
        return host
    if stripped == "~":
        return resolved_home
    return resolved_home + stripped[1:]


class CreateSandboxRequest(BaseModel):
    """创建沙箱的请求体。"""

    model_config = ConfigDict(extra="forbid")

    name: str = Field(description="沙箱名（小写字母、数字、连字符、下划线）")
    image: Annotated[
        str,
        StringConstraints(strip_whitespace=True, min_length=1),
    ] = Field(description="沙箱镜像（必填：默认镜像已退役，必须显式指定）")
    image_source: Literal["auto", "host"] = Field(
        default=IMAGE_SOURCE_AUTO,
        description=(
            "镜像来源：auto（默认，先经镜像代理拉取，失败再回退宿主副本注入）"
            "/ host（强制从宿主注入，不经代理）"
        ),
    )
    mounts: list[str] = Field(
        default_factory=list,
        description="用户声明挂载，格式 宿主路径:容器路径[:ro]；平台不创建也不删除宿主目录",
    )
    files: list[str] = Field(
        default_factory=list,
        description=(
            "注入文件声明，格式 宿主路径:容器路径；"
            "平台复制到沙箱用户家目录后以只读方式挂进容器"
        ),
    )
    command: str | list[str] | None = Field(
        default=None, description="容器启动命令（覆盖镜像默认入口）"
    )
    env: dict[str, str] = Field(default_factory=dict, description="容器环境变量")
    workdir: str | None = Field(default=None, description="容器工作目录")
    network: str | None = Field(
        default=None, description="网桥网络名（缺省 <沙箱名>-net；用户指定的网络平台不回收）"
    )

    def to_core_request(
        self, *, deployer_home: str | os.PathLike[str] | None = None
    ) -> CreateRequest:
        """转成核心包的创建入参。

        挂载声明与文件注入声明的宿主路径段在这里展开 ``~``：绑定实例传入部署者家目录，
        未绑定配置保留当前账户家目录的既有口径。
        容器路径、环境变量、命令与工作目录一律不展开。
        """
        return CreateRequest(
            name=self.name,
            image=self.image,
            mount_declarations=tuple(expand_mounts_home_prefix(self.mounts, deployer_home)),
            files=tuple(expand_files_home_prefix(self.files, deployer_home)),
            command=self._command_tuple(),
            env=dict(self.env),
            workdir=self.workdir,
            network_name=self.network,
            image_source=self.image_source,
        )

    def _command_tuple(self) -> tuple[str, ...] | None:
        """命令统一成参数元组（字符串按 shell 引号规则切分，与命令行一致）。

        引号不配对时抛平台 :class:`ValidationError`（映射为 400），
        不让 ``shlex`` 的原始异常穿透成 500。
        """
        if self.command is None:
            return None
        if isinstance(self.command, str):
            try:
                return tuple(shlex.split(self.command))
            except ValueError as exc:
                raise PlatformValidationError(
                    f"容器启动命令的引号不配对：{self.command}"
                ) from exc
        return tuple(self.command)


class StopSandboxRequest(BaseModel):
    """停止沙箱的请求体（可省略）。"""

    model_config = ConfigDict(extra="forbid")

    stop_dependencies: bool = Field(default=True, description="是否一并停止依赖容器")


class MountInfo(BaseModel):
    """用户声明挂载。"""

    host_path: str
    container_path: str
    read_only: bool
    role: str


def _injection_read_only(metadata: SandboxMetadata, record: InjectionRecord) -> bool:
    """注入副本在容器内是否只读。

    以 ``files`` 清单里对应的那一份挂载为准（注入通道**恒为只读挂载**）；
    清单里对不上时**按只读报**（保守：宁可贵不可刷，不给「可写」的错误暗示）。
    """
    for mount in metadata.files or []:
        if (
            mount.host_path == record.staged_path
            and mount.container_path == record.container_path
        ):
            return bool(mount.read_only)
    return True


class InjectionInfo(BaseModel):
    """一条注入声明（**只暴露元数据**：无正文、无托管副本内部路径、无 inode）。

    字段口径：

    - ``entry_id``：条目标识（**刷新端点的唯一入参**）；
    - ``source_path``：已校验的宿主源绝对路径；
    - ``container_path``：容器内目标路径（**只读挂载**）；
    - ``kind``：``file`` / ``directory``；
    - ``read_only``：容器内是否只读（注入通道**恒为只读**）；
    - ``can_refresh``：当前沙箱状态下这条**能否刷新**（沙箱运行中才可刷）。

    **不暴露**：托管副本的宿主路径（``staged_path``）、副本的文件身份
    （``dev`` / ``ino``）、源文件的正文——刷新请求**只按 ``entry_id`` 定位**，
    路径一律由服务端从实例元数据查得。
    """

    entry_id: str
    source_path: str
    container_path: str
    kind: str
    read_only: bool
    can_refresh: bool


class SandboxSummary(BaseModel):
    """列表项：名字 / 状态 / 镜像 / 创建时间。"""

    name: str
    state: str
    state_label: str
    image: str
    created_at: str

    @classmethod
    def from_metadata(cls, metadata: SandboxMetadata) -> SandboxSummary:
        """由沙箱元数据生成列表项。"""
        return cls(
            name=metadata.name,
            state=metadata.state,
            state_label=metadata.state_label,
            image=metadata.image,
            created_at=metadata.created_at,
        )


class SandboxDetail(BaseModel):
    """单个沙箱的详情。

    ``env`` 只回键名，值固定为 ``***``：环境变量里常有凭据，不进 HTTP 响应。
    ``files`` 是注入文件的只读副本挂载（结构同 ``mounts``，不进 ``mounts``）。
    """

    name: str
    state: str
    state_label: str
    image: str
    image_source: str
    created_at: str
    updated_at: str
    system_user: str
    uid: int
    gid: int
    home: str
    subid_start: int
    subid_length: int
    socket_path: str
    socket_mount_path: str
    container_name: str
    container_id: str
    network_name: str
    network_owned: bool
    unit_path: str
    mounts: list[MountInfo]
    files: list[MountInfo]
    #: 注入声明（**additive**：旧实例缺省为空列表，既有字段零回归）
    injections: list[InjectionInfo]
    dependency_containers: list[str]
    command: list[str]
    env: dict[str, str]
    workdir: str

    @classmethod
    def from_metadata(cls, metadata: SandboxMetadata) -> SandboxDetail:
        """由沙箱元数据生成详情。"""
        return cls(
            name=metadata.name,
            state=metadata.state,
            state_label=metadata.state_label,
            image=metadata.image,
            image_source=metadata.image_source,
            created_at=metadata.created_at,
            updated_at=metadata.updated_at,
            system_user=metadata.system_user,
            uid=metadata.uid,
            gid=metadata.gid,
            home=metadata.home,
            subid_start=metadata.subid_start,
            subid_length=metadata.subid_length,
            socket_path=metadata.socket_path,
            socket_mount_path=metadata.socket_mount_path,
            container_name=metadata.container_name,
            container_id=metadata.container_id,
            network_name=metadata.network_name,
            network_owned=metadata.network_owned,
            unit_path=metadata.unit_path,
            mounts=[
                MountInfo(
                    host_path=mount.host_path,
                    container_path=mount.container_path,
                    read_only=mount.read_only,
                    role=mount.role,
                )
                for mount in metadata.mounts
            ],
            files=[
                MountInfo(
                    host_path=mount.host_path,
                    container_path=mount.container_path,
                    read_only=mount.read_only,
                    role=mount.role,
                )
                for mount in metadata.files
            ],
            injections=[
                InjectionInfo(
                    entry_id=item.entry_id,
                    source_path=item.source_path,
                    container_path=item.container_path,
                    kind=item.kind,
                    read_only=_injection_read_only(metadata, item),
                    can_refresh=metadata.state == STATE_RUNNING,
                )
                for item in (metadata.injections or [])
            ],
            dependency_containers=list(metadata.dependency_containers),
            command=list(metadata.command),
            env={key: ENV_VALUE_MASK for key in metadata.env},
            workdir=metadata.workdir,
        )


class ConnectionModel(BaseModel):
    """沙箱连接方式与命令提示。"""

    socket_path: str
    container_name: str
    exec_command: str
    docker_command: str
    notes: list[str]

    @classmethod
    def from_connection(cls, connection: ConnectionInfo) -> ConnectionModel:
        """由核心包的连接信息生成。"""
        return cls(
            socket_path=connection.socket_path,
            container_name=connection.container_name,
            exec_command=connection.exec_command,
            docker_command=connection.docker_command,
            notes=list(connection.notes),
        )


class CreateSandboxResponse(BaseModel):
    """创建沙箱的结果。"""

    metadata: SandboxDetail
    connection: ConnectionModel
    steps: list[str]

    @classmethod
    def from_result(cls, result: CreateResult) -> CreateSandboxResponse:
        """由核心包的创建结果生成。"""
        return cls(
            metadata=SandboxDetail.from_metadata(result.metadata),
            connection=ConnectionModel.from_connection(result.connection),
            steps=list(result.steps),
        )


class ReclaimPlanModel(BaseModel):
    """删除前的回收清单。"""

    sandbox_name: str
    items: list[str]
    untouched_note: str
    user_mounts: list[str]
    incomplete: bool

    @classmethod
    def from_plan(cls, plan: ReclaimPlan) -> ReclaimPlanModel:
        """由核心包的回收清单生成。"""
        return cls(
            sandbox_name=plan.sandbox_name,
            items=list(plan.items),
            untouched_note=plan.untouched_note,
            user_mounts=list(plan.user_mounts),
            incomplete=plan.incomplete,
        )


class DeleteSandboxResponse(BaseModel):
    """删除沙箱的结果。"""

    name: str
    existed: bool
    removed: list[str]
    failed: list[str]
    plan: ReclaimPlanModel | None

    @classmethod
    def from_result(cls, result: DeleteResult) -> DeleteSandboxResponse:
        """由核心包的删除结果生成。"""
        return cls(
            name=result.name,
            existed=result.existed,
            removed=list(result.removed),
            failed=list(result.failed),
            plan=None if result.plan is None else ReclaimPlanModel.from_plan(result.plan),
        )


class HealthResponse(BaseModel):
    """服务自检。

    不回显宿主平台数据根的绝对路径（属敏感信息），只给「数据根是否就绪」。

    **版本三件套**（客户端按这组信息展示与判兼容）：

    - ``version``：软件版本号，与发布 tag 同版本（取核心包的版本号）；
    - ``api_version``：接口版本，**兼容判定的唯一口径**（不按版本号或构建号猜）；
    - ``build``：构建短哈希（打包流程注入 ``SANDBOX_BUILD``，开发环境为占位值）。
    """

    status: str
    version: str
    data_root_configured: bool
    api_version: int
    build: str


class AuthTicketResponse(BaseModel):
    """一次性票据。

    票据 30 秒内有效、用过即废：浏览器拿它换 WebSocket 连接，连上即作废。
    """

    ticket: str
    expires_in: int


class HostImageModel(BaseModel):
    """宿主本地镜像的一项。"""

    reference: str
    image_id: str
    size_bytes: int
    created_at: str

    @classmethod
    def from_core(cls, image: HostImage) -> HostImageModel:
        """由核心包的镜像项生成。"""
        return cls(
            reference=image.reference,
            image_id=image.image_id,
            size_bytes=image.size_bytes,
            created_at=image.created_at,
        )


class ProxyContainerStatusModel(BaseModel):
    """代理容器的存在与运行状态。"""

    exists: bool
    running: bool


class ProxyStatusModel(BaseModel):
    """镜像代理的完整状态（设置页展示用）。"""

    container: ProxyContainerStatusModel
    healthy: bool
    tcp_ok: bool
    ca_fetchable: bool
    detail: str
    cache_size_bytes: int
    certificate_ready: bool
    proxy_url: str

    @classmethod
    def from_core(cls, status: ProxyStatus) -> ProxyStatusModel:
        """由核心包的代理状态生成。"""
        return cls(
            container=ProxyContainerStatusModel(
                exists=status.container.exists,
                running=status.container.running,
            ),
            healthy=status.healthy,
            tcp_ok=status.tcp_ok,
            ca_fetchable=status.ca_fetchable,
            detail=status.detail,
            cache_size_bytes=status.cache_size_bytes,
            certificate_ready=status.certificate_ready,
            proxy_url=status.proxy_url,
        )


class ProxyRestartModel(ProxyStatusModel):
    """重启代理的结果：状态字段 + ``ca_changed`` 与中文结论。"""

    restarted: bool
    ca_changed: bool
    ca_reinstalled: bool
    message: str
    reinstalled_users: list[str]
    failed_users: list[str]

    @classmethod
    def from_core(
        cls, status: ProxyStatus, result: ProxyRestartResult
    ) -> ProxyRestartModel:
        """由核心包的代理状态与重启结果生成。"""
        base = ProxyStatusModel.from_core(status)
        return cls(
            **base.model_dump(),
            restarted=result.success,
            ca_changed=result.ca_changed,
            ca_reinstalled=result.ca_reinstalled,
            message=result.message,
            reinstalled_users=list(result.reinstalled_users),
            failed_users=list(result.failed_users),
        )


class ForwardCreateRequest(BaseModel):
    """建立端口转发的请求体。

    ``extra="forbid"``：多传字段直接 400，不静默吞掉。
    ``port`` 是**容器端口**（转发目标）；用户机本机的监听端口由桌面端持有，
    不进平台记录（后端宿主零端口）。
    """

    model_config = ConfigDict(extra="forbid")

    sandbox: str = Field(description="沙箱名（转发挂在哪个沙箱上）")
    port: int = Field(description="容器端口（转发目标端口）")


class ForwardModel(BaseModel):
    """一条端口转发记录。

    **没有宿主端口字段**：链路两点化后后端宿主不持有任何转发端口。
    """

    id: str
    sandbox: str
    container_port: int
    state: str = Field(description="转发状态：running（可用）/ stopped（已随沙箱停止）")
    created_at: str
    updated_at: str

    @classmethod
    def from_record(cls, record: Any) -> ForwardModel:
        """由核心包的转发记录生成。"""
        return cls(
            id=record.id,
            sandbox=record.sandbox,
            container_port=record.container_port,
            state=record.state,
            created_at=record.created_at,
            updated_at=record.updated_at,
        )


class ForwardDeleteResponse(BaseModel):
    """停止端口转发的结果。

    ``removed`` 是确实处理掉的条目，``failed`` 是尝试过但没成功的条目
    （带原因，如实上报，不吞掉）。
    """

    id: str
    removed: list[str]
    failed: list[str]


class FileUploadResponse(BaseModel):
    """上传的结果。

    ``bytes`` 是**实际写入的字节数**（与写入容器的字节数一致）；``path`` 是
    容器内的目标路径。
    """

    model_config = ConfigDict(extra="forbid")

    path: str = Field(description="容器内的目标路径")
    bytes: int = Field(description="实际写入的字节数")


class FileListEntry(BaseModel):
    """目录列表的一条目。

    ``kind`` 取 ``file`` / ``dir`` / ``special``（特殊文件：FIFO·设备·套接字·
    其它）——目录列表**不做类型过滤**，特殊文件也列出来（前端自行决定怎么画）。
    ``mtime`` 是**修改时间**（Unix epoch 秒）。
    """

    model_config = ConfigDict(extra="forbid")

    name: str = Field(description="条目名称")
    kind: str = Field(description="条目类型：file / dir / special")
    size: int = Field(description="字节数（目录与特殊文件为 0）")
    mtime: int = Field(description="修改时间（Unix epoch 秒）")


class TerminalSessionCreateRequest(BaseModel):
    """新建终端会话的请求体。"""

    model_config = ConfigDict(extra="forbid")

    sandbox: str = Field(description="沙箱名（走一期白名单校验）")
    cols: int = Field(default=80, ge=1, le=1000, description="初始窗口宽度（列）")
    rows: int = Field(default=24, ge=1, le=1000, description="初始窗口高度（行）")


class TerminalSessionResponse(BaseModel):
    """新建终端会话的结果。"""

    session_id: str
    sandbox: str
    container_name: str
    cols: int
    rows: int
    state: str
    created_at: str

    @classmethod
    def from_session(cls, session: Any) -> TerminalSessionResponse:
        """由终端会话生成。"""
        record = session.record
        return cls(
            session_id=record.session_id,
            sandbox=record.sandbox_name,
            container_name=record.container_name,
            cols=record.cols,
            rows=record.rows,
            state=record.state,
            created_at=record.created_at,
        )


class TerminalSessionDeleteResponse(BaseModel):
    """删除终端会话的结果。"""

    session_id: str
    state: str = Field(description="移除前的会话状态（running / exited）")
    closed: bool = Field(
        description=(
            "关闭流程是否走完：true = 完整走完（运行中的会话走完整关闭，"
            "已退出的会话走完收尾）；false = 记录已删，但关闭流程未走完"
        )
    )
    removed: bool = Field(description="会话记录文件是否确实删掉了")

    @classmethod
    def from_removal(cls, removal: Any) -> TerminalSessionDeleteResponse:
        """由会话移除结果生成。"""
        return cls(
            session_id=removal.session_id,
            state=removal.state,
            closed=removal.closed,
            removed=removal.removed,
        )


class TerminalSessionModel(BaseModel):
    """终端会话表的一行（会话元数据）。"""

    session_id: str
    sandbox_name: str
    container_name: str
    system_user: str
    created_at: str
    last_attached_at: str
    state: str
    exit_code: int | None
    pid: int
    cols: int
    rows: int
    attached_count: int
    host_pid: int
    # 会话结束的原因（未结束为空）：见 SESSION_EXIT_REASON_* 常量
    exit_reason: str | None = None

    @classmethod
    def from_record(cls, record: Any) -> TerminalSessionModel:
        """由会话表记录生成。"""
        return cls(
            session_id=record.session_id,
            sandbox_name=record.sandbox_name,
            container_name=record.container_name,
            system_user=record.system_user,
            created_at=record.created_at,
            last_attached_at=record.last_attached_at,
            state=record.state,
            exit_code=record.exit_code,
            pid=record.pid,
            cols=record.cols,
            rows=record.rows,
            attached_count=record.attached_count,
            host_pid=getattr(record, "host_pid", 0),
            exit_reason=getattr(record, "exit_reason", None),
        )


# ---------------------------------------------------------------- 启动模板
class TemplateConfig(BaseModel):
    """启动模板的配置体（七项全选填）。

    开了 ``extra="forbid"``：多传字段直接 400，不静默吞掉。
    落盘只导出用户真正填过的字段——「字段缺失」与「字段填了空值」不混同
    （模板应用语义是「出现字段整体替换、缺失字段保持现状」）。
    """

    model_config = ConfigDict(extra="forbid")

    image: str | None = Field(default=None, description="沙箱镜像（留空则创建时须另行指定）")
    mounts: list[str] = Field(
        default_factory=list,
        description="用户声明挂载，格式 宿主路径:容器路径[:ro]；平台不创建也不删除宿主目录",
    )
    files: list[str] = Field(
        default_factory=list,
        description=(
            "注入文件声明，格式 宿主路径:容器路径；"
            "平台复制到沙箱用户家目录后以只读方式挂进容器"
        ),
    )
    command: str | list[str] | None = Field(
        default=None, description="容器启动命令（覆盖镜像默认入口）"
    )
    workdir: str | None = Field(default=None, description="容器工作目录")
    env: dict[str, str] = Field(default_factory=dict, description="容器环境变量")
    network: str | None = Field(
        default=None, description="网桥网络名（缺省 <沙箱名>-net；用户指定的网络平台不回收）"
    )


class TemplateCreateRequest(BaseModel):
    """创建启动模板的请求体。"""

    model_config = ConfigDict(extra="forbid")

    name: str = Field(description="模板名称（零限制：不 strip、不限长、不校验字符集）")
    config: TemplateConfig = Field(default_factory=TemplateConfig, description="模板配置体")


class TemplateRenameRequest(BaseModel):
    """重命名启动模板的请求体。"""

    model_config = ConfigDict(extra="forbid")

    name: str = Field(description="模板新名称（零限制：不 strip、不限长、不校验字符集）")


class TemplateResponse(BaseModel):
    """启动模板的一条记录。

    ``config`` 原样透传：用户没填过的字段就是没有，不是空值。
    """

    id: str
    name: str
    config: dict[str, Any] = Field(description="模板配置体（原样透传）")
    created_at: str
    updated_at: str

    @classmethod
    def from_record(cls, record: Any) -> TemplateResponse:
        """由模板记录生成。"""
        return cls(
            id=record.id,
            name=record.name,
            config=dict(record.config),
            created_at=record.created_at,
            updated_at=record.updated_at,
        )


class TemplateDeleteResponse(BaseModel):
    """删除启动模板的结果。"""

    id: str
    deleted: bool = Field(description="模板记录文件是否确实删掉了")
