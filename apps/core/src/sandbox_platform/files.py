"""宿主文件注入沙箱：复制副本 + 只读挂载。

机制（创建流程里的一步，排在专属用户建立之后、沙箱容器启动之前）：

- 平台把用户声明的宿主文件**复制**到沙箱用户家目录内的暂存目录
  ``<沙箱用户家目录>/.sandbox-files/``：暂存目录与副本的属主都改成沙箱用户，
  目录权限 0700、文件权限 0600；
- 副本以**只读**方式挂进容器（容器内路径由用户在声明里给）；
- 复制是**创建时快照**：宿主原件之后的变更不会回灌到沙箱（要新鲜内容就重建沙箱）。

三条硬约束：

1. **原件零接触**：注入过程对原件只读取——不 chmod、不 chown、不修改、不删除；
2. **副本与沙箱同寿**：副本落在沙箱用户家目录里，随沙箱删除时的「回收用户家目录」
   一起消失，停止 / 启动期间保留；
3. **不走可读性预检**：用户声明挂载要过「宿主路径对沙箱用户可读且可穿过」那道
   预检，注入**不走**它——副本属主就是沙箱用户，那道预检对注入没有意义。
   符号链接一律拒绝（既不跟随、也不复制链接本身）。

信任边界（注入源可见范围）：

- 注入源由平台**以部署者身份读取**（含补充组）：服务身份与宿主 root 的权限
  都不能扩大部署者对源文件的可见范围；
- 注入源不得落在**任何沙箱用户家目录**内（含本次目标沙箱自己的家目录）；
- 命中宿主敏感清单（``/etc`` ``/proc`` ``/root`` 等、平台数据根、宿主 Docker
  套接字）一律拒绝；
- 注入源的校验是**双重**的：词法归一化（``..``、前导多斜杠）之后比一次，
  符号链接解析出的真实路径再比一次。
"""

from __future__ import annotations

import json
import logging
import os
import pwd
import shutil
import sys
import tempfile
from collections.abc import Iterable
from dataclasses import dataclass
from functools import cached_property
from pathlib import Path

from .command import CommandResult, run
from .errors import ValidationError
from .mounts import (
    MountSpec,
    is_under,
    normalize_host_path,
    reject_sensitive_host_path,
    sensitive_host_paths,
)
from .metadata import INJECTION_KIND_DIRECTORY, INJECTION_KIND_FILE
from .userspace import Privilege, SystemUser

logger = logging.getLogger(__name__)

# 暂存目录名（落在沙箱用户家目录内，点开头：不进用户家目录的普通视图）
STAGING_DIRNAME = ".sandbox-files"

# 注入副本在元数据里的角色标记（与用户声明挂载、平台套接字三者区分开）
FILE_MOUNT_ROLE = "file"

# 副本名兜底：宿主路径末段取不到时用它
DEFAULT_STAGED_NAME = "file"


@dataclass(frozen=True)
class FileSpec:
    """一条文件注入声明（宿主路径 + 容器内路径）。"""

    host_path: str
    container_path: str


@dataclass(frozen=True)
class SandboxHomeScope:
    """注入源的宿主范围限制（信任边界收口）。

    注入源不得落在**任何**沙箱用户家目录内（含本次目标沙箱自己的家目录）：
    那是沙箱账号的家，平台以特权身份把它复制进沙箱，等于替别人读了文件。

    - ``user_prefix``：未绑定实例的旧式沙箱用户名前缀；
      绑定实例账号按全局格式识别，不受此前缀限制；
    - 绑定实例的账号名为 ``i<20 位实例标识>-<9 位沙箱摘要>``。按此格式
      扫描所有实例的账号，避免遗漏其他实例的家目录；
    - 未绑定实例沿用 ``<前缀>-<沙箱名>`` 规则；
    - ``privilege``：宿主命令通道（读系统用户表用；``None`` 表示普通通道）；
    - ``strict``：**fail-closed** 开关。默认开启；任何探测失败（读不到系统
      用户表、家目录存在性判不出来）都直接拒绝，避免因受限家目录清单不全
      而放行源文件。

    家目录集合每次现查：沙箱会被创建也会被删，集合不能是启动时的快照。
    同一个 scope 实例内取一次快照（同一次声明解析里不重复查系统用户表）。
    """

    user_prefix: str
    privilege: Privilege | None = None
    strict: bool = True
    deployer_uid: int | None = None

    def homes(self) -> tuple[Path, ...]:
        """宿主上属于平台沙箱用户的家目录。"""
        return self._homes

    @cached_property
    def _homes(self) -> tuple[Path, ...]:
        """家目录快照（同一个 scope 实例内只查一次系统用户表）。"""
        return sandbox_user_homes(
            self.user_prefix, privilege=self.privilege, strict=self.strict
        )


def sandbox_user_homes(
    user_prefix: str,
    *,
    privilege: Privilege | None = None,
    strict: bool = False,
) -> tuple[Path, ...]:
    """枚举宿主上平台沙箱用户的家目录（经 ``getent passwd``）。

    - 绑定实例账号按 ``i<20 位十六进制>-<9 位十六进制>`` 识别，覆盖所有
      实例；未绑定实例账号按 ``<前缀>-`` 识别；
    - 家目录取系统用户表里的家目录字段，**不猜固定家目录根**：宿主把沙箱
      用户的家放在别处（``/srv/homes`` 等）同样覆盖得到；
    - 家目录必须真实存在：用户条目残留但目录已删的不算。

    ``strict=True``（默认）：**探测失败即拒绝**——读不到系统用户表、
    或家目录存在性判不出来（``test -d`` 报的是错误而不是「不存在」）时抛
    :class:`ValidationError`，不返回「可能不全」的清单。
    """
    prefix = f"{user_prefix}-"
    result = run(_host_argv(privilege, ["getent", "passwd"]), check=False)
    if not result.ok:
        if strict:
            raise ValidationError(
                "读取系统用户表失败，无法确认沙箱用户家目录范围（拒绝继续）"
            )
        logger.warning(
            "读取系统用户表失败，沙箱用户家目录范围限制暂时失效：%s",
            result.output.strip(),
        )
        return ()
    homes: list[Path] = []
    seen: set[str] = set()
    for line in result.stdout.splitlines():
        fields = line.strip().split(":")
        if len(fields) < 6:
            continue
        name, home_raw = fields[0], fields[5]
        if not home_raw or (
            not _is_bound_sandbox_user(name) and not name.startswith(prefix)
        ):
            continue
        key = normalize_host_path(home_raw)
        if key in seen:
            continue
        seen.add(key)
        if not _home_dir_exists(Path(key), privilege, strict=strict):
            continue
        homes.append(Path(key))
    return tuple(homes)


def _is_bound_sandbox_user(name: str) -> bool:
    """识别全实例共享的绑定沙箱账号命名格式。"""
    if len(name) != 31 or name[0] != "i" or name[21] != "-":
        return False
    return all(char in "0123456789abcdef" for char in name[1:21] + name[22:])


def _host_argv(privilege: Privilege | None, argv: list[str]) -> list[str]:
    """宿主命令参数：给了特权通道就走特权通道，否则走普通通道。"""
    if privilege is None:
        return list(argv)
    return privilege.wrap(argv)


def _deployer_argv(
    privilege: Privilege, deployer_uid: int | None, argv: list[str]
) -> list[str]:
    """以部署者的 UID、主组和补充组执行受限的文件探测/读取命令。"""
    if deployer_uid is None:
        if os.geteuid() == 0:
            raise ValidationError("缺少部署者 UID，拒绝以 root 身份读取注入源")
        return list(argv)
    if os.geteuid() == deployer_uid:
        return list(argv)
    result = run(privilege.wrap(["getent", "passwd", str(deployer_uid)]), check=False)
    fields = result.stdout.strip().split(":") if result.ok else []
    if len(fields) < 4 or not fields[2].isdigit() or not fields[3].isdigit():
        raise ValidationError("无法解析部署者账号，拒绝读取注入源")
    gid = fields[3]
    # --init-groups 根据部署者 passwd 条目加载补充组，不沿用服务/root 的组集。
    return [
        "setpriv",
        "--reuid",
        str(deployer_uid),
        "--regid",
        gid,
        "--init-groups",
        "--",
        *argv,
    ]


def _home_dir_exists(
    home: Path, privilege: Privilege | None, *, strict: bool = False
) -> bool:
    """家目录是否存在。

    走宿主命令判定而不是 ``Path.is_dir()``：沙箱用户的家目录权限是 0700
    且属主是那个沙箱用户，服务身份（普通用户）根本 stat 不了，会把真实存在
    的家目录误判成不存在。

    ``strict=True``（刷新路径用）：``test -d`` 的退出码 **0 = 存在**、
    **1 = 不存在**、**≥2 = 判不出来**（命令本身失败、``sudo`` 拒绝等）。
    判不出来时**拒绝**（fail closed）——把「判不出来」当成「不存在」会
    让受限清单少一条，等于把那条家目录放开了。
    """
    result = run(_host_argv(privilege, ["test", "-d", str(home)]), check=False)
    if result.ok:
        return True
    if strict and (result.returncode != 1 or result.stderr.strip()):
        raise ValidationError(
            "无法确认沙箱用户家目录是否存在（拒绝继续）："
            f"{home}（探测退出码 {result.returncode}）"
        )
    return False


def reject_sandbox_user_home(path: str | Path, scope: SandboxHomeScope) -> None:
    """注入源落在沙箱用户家目录内时拒绝（含本次目标沙箱自己的家目录）。"""
    target = Path(normalize_host_path(str(path)))
    for home in scope.homes():
        if is_under(target, home):
            raise ValidationError(
                f"注入的宿主路径落在沙箱用户家目录内，不允许注入：{target}"
                f"（含本次沙箱自己的家目录）"
            )


# ---------------------------------------------------------------- 声明解析
def parse_file_declaration(
    declaration: str,
    *,
    extra_forbidden: Iterable[str | Path] = (),
    home_scope: SandboxHomeScope | None = None,
) -> FileSpec:
    """解析单条文件注入声明。

    合法写法固定两段：``宿主路径:容器路径``。与挂载声明的差别是没有读写标记
    段（容器内一律只读），``/ro`` 这类第三段按格式非法拒绝。

    宿主路径**先归一化再校验**：敏感清单比对与家目录范围限制都用归一化后的
    路径——``/tmp/../etc/shadow`` 词法上不在 ``/etc`` 之下，却实实在在指向
    ``/etc/shadow``，用原始路径比会漏掉它；``//etc/shadow`` 同理（``normpath``
    会把两个前导斜杠原样留着，必须额外压平）。
    """
    if not declaration or not declaration.strip():
        raise ValidationError("文件注入声明不能为空")
    forbidden = sensitive_host_paths(extra_forbidden)
    parts = declaration.split(":")
    if len(parts) != 2:
        raise ValidationError(
            f"文件注入声明格式非法（应为 宿主路径:容器路径）：{declaration}"
        )

    host_raw = parts[0].strip()
    container_raw = parts[1].strip()
    if host_raw == "~" or host_raw.startswith("~/"):
        identity = home_scope.deployer_uid if home_scope is not None else None
        if identity is None:
            if os.geteuid() == 0:
                raise ValidationError("缺少部署者 UID，无法解析注入路径中的 ~")
            identity = os.getuid()
        try:
            deployer_home = Path(pwd.getpwuid(identity).pw_dir)
        except KeyError:
            raise ValidationError("无法解析部署者家目录，拒绝注入") from None
        host_raw = (
            str(deployer_home / host_raw[2:])
            if host_raw.startswith("~/")
            else str(deployer_home)
        )

    if not host_raw.startswith("/"):
        raise ValidationError(f"注入文件的宿主路径必须是绝对路径：{host_raw}")
    if "," in host_raw:
        raise ValidationError(
            f"注入路径不得包含逗号（Docker 挂载参数以逗号分段）：{host_raw}"
        )
    if not container_raw.startswith("/"):
        raise ValidationError(f"注入文件的容器内路径必须是绝对路径：{declaration}")
    if "," in container_raw:
        raise ValidationError(
            f"注入路径不得包含逗号（Docker 挂载参数以逗号分段）：{declaration}"
        )

    host_norm = normalize_host_path(host_raw)
    reject_sensitive_host_path(Path(host_norm), forbidden, action="注入文件")
    if home_scope is not None:
        reject_sandbox_user_home(host_norm, home_scope)
    return FileSpec(
        host_path=host_norm,
        container_path=normalize_host_path(container_raw),
    )


def parse_file_declarations(
    declarations: Iterable[str],
    *,
    extra_forbidden: Iterable[str | Path] = (),
    home_scope: SandboxHomeScope | None = None,
) -> list[FileSpec]:
    """解析多条文件注入声明并做整体校验。

    两条跨声明约束：宿主路径不得重复声明（同一份原件不复制两遍），
    容器内路径不得重复声明（否则容器里两个挂载点抢同一个路径）。
    """
    specs: list[FileSpec] = []
    seen_host: dict[str, str] = {}
    seen_container: dict[str, str] = {}
    for declaration in declarations or ():
        spec = parse_file_declaration(
            declaration,
            extra_forbidden=extra_forbidden,
            home_scope=home_scope,
        )
        if spec.host_path in seen_host:
            raise ValidationError(
                f"宿主路径重复声明：{spec.host_path}"
                f"（{seen_host[spec.host_path]} 与 {spec.host_path} 相同）"
            )
        if spec.container_path in seen_container:
            raise ValidationError(
                f"容器内路径重复声明：{spec.container_path}"
                f"（{seen_container[spec.container_path]} 与 {spec.host_path}）"
            )
        seen_host[spec.host_path] = spec.host_path
        seen_container[spec.container_path] = spec.host_path
        specs.append(spec)
    return specs


# ---------------------------------------------------------------- 暂存布局
def staging_root(home: str | Path) -> Path:
    """注入副本的暂存目录：``<沙箱用户家目录>/.sandbox-files``。"""
    return Path(home) / STAGING_DIRNAME


def staged_path(home: str | Path, index: int, host_path: str | Path) -> Path:
    """单个副本的落盘路径：``<暂存目录>/<序号>-<原件名>``。

    原件名取宿主路径的末段；取不到（路径以斜杠结尾等）时兜底为 ``file``。
    序号前缀让同一批副本互不覆盖，也让人一眼看出是第几份。
    """
    name = Path(host_path).name or DEFAULT_STAGED_NAME
    return staging_root(home) / f"{index}-{name}"


# ---------------------------------------------------------------- 宿主探测
#: 宿主路径探测失败的原因分类。
#:
#: 三类分开是必须的：「探测命令失败」不等于「路径不存在」——把两者混成同一句
#: 报错，会让真实故障（探测命令跑不起来、路径对部署者不可达）被说成
#: 「路径不存在」，既误导用户，也把故障排查带偏（P4-DEF-01 就是这样被掩盖的）。
PROBE_MISSING = "missing"
#: 路径在部署者够不着的地方（父目录不可穿过）。
PROBE_INACCESSIBLE = "inaccessible"
#: 判不出来：探测命令本身失败。
PROBE_FAILED = "failed"


def _test_flag(
    privilege: Privilege,
    flag: str,
    path: str,
    *,
    deployer_uid: int | None = None,
) -> bool | None:
    """以部署者身份跑一条 ``test`` 判定：``True`` 成立 / ``False`` 不成立 / ``None`` 判不出来。

    退出码口径与 :func:`_home_dir_exists` 一致：**0 = 成立**、
    **1 = 不成立**、**≥2 = 判不出来**（命令本身失败、``sudo`` 拒绝等）。
    """
    result = run(
        _deployer_argv(privilege, deployer_uid, ["test", flag, path]),
        check=False,
    )
    if result.ok:
        return True
    if result.returncode == 1:
        return False
    return None


def _probe_failure_reason(
    privilege: Privilege, path: str, *, deployer_uid: int | None = None
) -> str:
    """探测命令失败后判定失败原因（只用退出码，不解析报错文案）。

    - 路径**存在**（``test -e`` 成立）⇒ 探测命令本身失败（:data:`PROBE_FAILED`）；
    - 父目录**可穿过**（``test -x`` 成立）⇒ 路径确实不在其中
      （:data:`PROBE_MISSING`）；
    - 父目录**在但穿不过**（``test -d`` 成立、``test -x`` 不成立）⇒ 路径对
      部署者不可达（:data:`PROBE_INACCESSIBLE`）；
    - 父目录**不在** ⇒ 路径也不在（:data:`PROBE_MISSING`）。
    """
    if _test_flag(privilege, "-e", path, deployer_uid=deployer_uid) is True:
        return PROBE_FAILED
    parent = str(Path(path).parent)
    if _test_flag(privilege, "-x", parent, deployer_uid=deployer_uid) is True:
        return PROBE_MISSING
    if _test_flag(privilege, "-d", parent, deployer_uid=deployer_uid) is True:
        return PROBE_INACCESSIBLE
    return PROBE_MISSING


def _probe_detail(result: CommandResult) -> str:
    """探测失败的简短原因（退出码 + 首行报错），不带上完整命令输出。"""
    stderr = result.stderr.strip().splitlines()
    head = stderr[0].strip()[:120] if stderr else ""
    if head:
        return f"退出码 {result.returncode}：{head}"
    return f"退出码 {result.returncode}"


def probe_host_path(
    privilege: Privilege,
    path: str,
    *,
    extra_forbidden: Iterable[str | Path] = (),
    home_scope: SandboxHomeScope | None = None,
    deployer_uid: int | None = None,
) -> str:
    """探测宿主路径的类型：``f``（普通文件）或 ``d``（目录）。

    先用 ``find -printf %y`` 判类型（悬空符号链接也判得出「符号链接」，
    不误报成「不存在」），命令失败才报失败——但**失败不等于不存在**：
    命令跑不起来、路径对部署者不可达，都会被区分成各自的报错，不再一律
    说成「注入的宿主路径不存在」。符号链接一律拒绝：跟随会带出非预期内容，
    复制链接本身又会留下一条断链。

    末尾再做一次**真实路径复核**：``readlink -f`` 解析出符号链接指向的实际
    位置，对真实路径重跑一遍敏感清单与家目录范围校验。词法归一化管不到
    「中间路径段是符号链接」的情况——``/tmp/link/secret``（``link`` 指向
    ``/home/sandbox-x``）词法上既不在 ``/etc`` 之下也不在任何家目录之下，
    只有解析后的真实路径才看得穿。
    """
    identity = (
        deployer_uid
        if deployer_uid is not None
        else (home_scope.deployer_uid if home_scope is not None else None)
    )
    kind = run(
        _deployer_argv(
            privilege, identity, ["find", path, "-maxdepth", "0", "-printf", "%y\n"]
        ),
        check=False,
    )
    output = kind.stdout.strip()
    if not kind.ok:
        # 探测命令失败：分清「确实不存在」「够不着」「命令本身失败」三类，
        # 不能一律说成「路径不存在」——那句话会把真实故障掩盖掉（P4-DEF-01）
        reason = _probe_failure_reason(privilege, path, deployer_uid=identity)
        if reason == PROBE_MISSING:
            raise ValidationError(
                f"注入的宿主路径不存在（平台不会代为创建）：{path}"
            )
        if reason == PROBE_INACCESSIBLE:
            raise ValidationError(
                f"注入的宿主路径对部署者不可访问（拒绝注入）：{path}"
            )
        raise ValidationError(
            f"无法探测注入的宿主路径（探测命令失败，拒绝注入）：{path}"
            f"（{_probe_detail(kind)}）"
        )
    if output == "l":
        raise ValidationError(
            f"注入的宿主路径是符号链接，文件注入不支持符号链接：{path}"
        )
    if output == "d":
        _reject_directory_content(privilege, path, deployer_uid=identity)
        detected = "d"
    elif output == "f":
        detected = "f"
    elif output:
        raise ValidationError(f"注入的宿主路径不是普通文件或目录：{path}")
    else:
        raise ValidationError(
            f"无法探测注入的宿主路径类型（探测命令没有产出结果，拒绝注入）：{path}"
        )
    _reject_resolved_restricted(privilege, path, extra_forbidden, home_scope, identity)
    return detected


def _reject_resolved_restricted(
    privilege: Privilege,
    path: str,
    extra_forbidden: Iterable[str | Path],
    home_scope: SandboxHomeScope | None,
    deployer_uid: int | None,
) -> None:
    """符号链接解析后的真实路径复核：落在受限范围里就拒绝。

    受限范围有两层：宿主敏感清单（固定清单 + 调用方追加项，如平台数据根）
    与沙箱用户家目录。
    """
    real = _resolve_real_path(privilege, path, deployer_uid=deployer_uid)
    if real is None:
        raise ValidationError(f"无法解析注入的宿主路径真实位置（拒绝注入）：{path}")
    forbidden = sensitive_host_paths(extra_forbidden)
    try:
        reject_sensitive_host_path(Path(real), forbidden, action="注入文件")
    except ValidationError:
        raise ValidationError(
            f"注入的宿主路径经符号链接解析后落在受限范围：{real}（声明路径 {path}）"
        ) from None
    if home_scope is None:
        return
    try:
        reject_sandbox_user_home(real, home_scope)
    except ValidationError:
        raise ValidationError(
            f"注入的宿主路径经符号链接解析后落在受限范围：{real}（声明路径 {path}）"
        ) from None


def _resolve_real_path(
    privilege: Privilege, path: str, *, deployer_uid: int | None = None
) -> str | None:
    """解析宿主路径的真实位置（跟随全部路径段上的符号链接）。

    ``readlink -f`` 走特权通道：别的用户的家目录普通身份读不了，中间的
    符号链接也穿不过去。解析不出来（命令失败）时返回 ``None``：不做判定。
    """
    result = run(
        _deployer_argv(privilege, deployer_uid, ["readlink", "-f", "--", path]),
        check=False,
    )
    if not result.ok:
        return None
    real = result.stdout.strip()
    if not real:
        return None
    return normalize_host_path(real)


def _reject_directory_content(
    privilege: Privilege, path: str, *, deployer_uid: int | None = None
) -> None:
    """目录内容探测：符号链接与非常规文件一律拒绝。

    - 目录里有符号链接：复制会把断链或预期外的内容带进沙箱；
    - 目录里有 FIFO / 设备 / 套接字：它们在容器里没有意义，
      复制时还可能阻塞（读 FIFO 会一直等下去）。
    """
    links = run(
        _deployer_argv(
            privilege, deployer_uid, ["find", path, "-type", "l", "-print", "-quit"]
        ),
        check=False,
    )
    if not links.ok:
        raise ValidationError(f"无法探测注入目录里的符号链接：{path}")
    found = links.stdout.strip()
    if found:
        raise ValidationError(
            f"注入的宿主路径里有符号链接，文件注入不支持符号链接：{found}"
        )
    irregular = run(
        _deployer_argv(
            privilege,
            deployer_uid,
            ["find", path, "!", "-type", "f", "!", "-type", "d", "-print", "-quit"],
        ),
        check=False,
    )
    if not irregular.ok:
        raise ValidationError(f"无法探测注入目录里的非常规文件：{path}")
    entry = irregular.stdout.strip()
    if entry:
        raise ValidationError(
            f"注入的宿主目录里含非常规文件（FIFO/设备/套接字），不支持注入：{entry}"
        )


# ---------------------------------------------------------------- 刷新：源的严格复核
def probe_refresh_source(
    privilege: Privilege,
    path: str,
    *,
    extra_forbidden: Iterable[str | Path] = (),
    home_scope: SandboxHomeScope | None = None,
) -> str:
    """刷新前对**实际源**做一次严格复核，返回当前种类（``f`` / ``d``）。

    与创建时的 :func:`probe_host_path` 同档（敏感清单、家目录范围、符号
    链接、非常规文件），但**两处口径刻意不同**：

    - **探测失败即拒绝（fail closed）**：创建路径上「读不到系统用户表」
      「解析不出真实路径」只记日志并放行（那是老口径，本轮**不改**）；
      刷新是显式写动作，判不出来就**拒绝**——在受限清单不全的情况下动
      副本不行；
    - 返回**当前**的种类：调用方拿它与元数据里记的种类比对，根类型改变
      （文件 ↔ 目录）时拒绝刷新（副本形态与挂载形态不可变）。

    任一判定失败抛 :class:`ValidationError`（调用方转成刷新前置校验失败）。
    """
    raw = str(path).strip()
    if not raw.startswith("/"):
        raise ValidationError(f"注入的宿主路径必须是绝对路径：{raw}")
    normalized = normalize_host_path(raw)
    forbidden = sensitive_host_paths(extra_forbidden)
    reject_sensitive_host_path(Path(normalized), forbidden, action="注入文件")
    if home_scope is not None:
        reject_sandbox_user_home(normalized, home_scope)

    identity = home_scope.deployer_uid if home_scope is not None else None
    kind = run(
        _deployer_argv(
            privilege,
            identity,
            ["find", normalized, "-maxdepth", "0", "-printf", "%y\n"],
        ),
        check=False,
    )
    if not kind.ok:
        # 与创建路径同档分类：探测失败分「不存在」「够不着」「命令失败」，
        # 不把命令失败说成「路径不存在」
        reason = _probe_failure_reason(
            privilege, normalized, deployer_uid=identity
        )
        if reason == PROBE_MISSING:
            raise ValidationError(f"注入的宿主路径不存在（拒绝刷新）：{normalized}")
        if reason == PROBE_INACCESSIBLE:
            raise ValidationError(
                f"注入的宿主路径对部署者不可访问（拒绝刷新）：{normalized}"
            )
        raise ValidationError(
            f"无法探测注入的宿主路径类型（拒绝刷新）：{normalized}"
            f"（探测未成功：{_probe_detail(kind)}）"
        )
    detected = kind.stdout.strip()
    if detected == "l":
        raise ValidationError(
            f"注入的宿主路径是符号链接，文件注入不支持符号链接：{normalized}"
        )
    if detected == "d":
        _reject_directory_content_strict(privilege, normalized, deployer_uid=identity)
        detected = "d"
    elif detected != "f":
        raise ValidationError(f"注入的宿主路径不存在或不是普通文件或目录：{normalized}")

    # 真实路径复核：解析不出来就是**判不出来** ⇒ 拒绝（不拿不全的结论放行）
    real = _resolve_real_path_strict(privilege, normalized, deployer_uid=identity)
    if real is not None:
        try:
            reject_sensitive_host_path(Path(real), forbidden, action="注入文件")
        except ValidationError:
            raise ValidationError(
                f"注入的宿主路径经符号链接解析后落在受限范围：{real}"
                f"（声明路径 {normalized}）"
            ) from None
        if home_scope is not None:
            try:
                reject_sandbox_user_home(real, home_scope)
            except ValidationError:
                raise ValidationError(
                    f"注入的宿主路径经符号链接解析后落在受限范围：{real}"
                    f"（声明路径 {normalized}）"
                ) from None
    return detected


def _reject_directory_content_strict(
    privilege: Privilege, path: str, *, deployer_uid: int | None = None
) -> None:
    """目录内容探测（严格版）：探测命令失败即拒绝。"""
    links = run(
        _deployer_argv(
            privilege, deployer_uid, ["find", path, "-type", "l", "-print", "-quit"]
        ),
        check=False,
    )
    if not links.ok:
        raise ValidationError(f"无法探测注入目录里的符号链接（拒绝刷新）：{path}")
    found = links.stdout.strip()
    if found:
        raise ValidationError(
            f"注入的宿主路径里有符号链接，文件注入不支持符号链接：{found}"
        )
    irregular = run(
        _deployer_argv(
            privilege,
            deployer_uid,
            ["find", path, "!", "-type", "f", "!", "-type", "d", "-print", "-quit"],
        ),
        check=False,
    )
    if not irregular.ok:
        raise ValidationError(f"无法探测注入目录里的非常规文件（拒绝刷新）：{path}")
    entry = irregular.stdout.strip()
    if entry:
        raise ValidationError(
            f"注入的宿主目录里含非常规文件（FIFO/设备/套接字），不支持注入：{entry}"
        )


def _resolve_real_path_strict(
    privilege: Privilege, path: str, *, deployer_uid: int | None = None
) -> str | None:
    """解析宿主路径的真实位置；**解析不出来即拒绝**。

    与 :func:`_resolve_real_path` 的差别只在失败语义：老路径解析不出来时
    返回 ``None``（不判定），严格路径直接拒绝。
    """
    result = run(
        _deployer_argv(privilege, deployer_uid, ["readlink", "-f", "--", path]),
        check=False,
    )
    if not result.ok:
        raise ValidationError(f"无法解析注入的宿主路径真实位置（拒绝刷新）：{path}")
    real = result.stdout.strip()
    if not real:
        raise ValidationError(f"无法解析注入的宿主路径真实位置（拒绝刷新）：{path}")
    return normalize_host_path(real)


def _copy_source_as_deployer(
    privilege: Privilege,
    source: str,
    target: Path,
    deployer_uid: int | None,
    user: SystemUser,
    kind: str,
    forbidden_roots: Iterable[str | Path],
) -> None:
    """Read as deployer and create the staged copy as the sandbox identity.

    The helper streams source bytes through a private spool and writes via
    directory/file descriptors after dropping to the sandbox UID. Root never
    copies from a deployer controlled path or writes into the staged tree.
    """
    if deployer_uid is None and os.geteuid() == 0:
        raise ValidationError("缺少部署者 UID，拒绝以 root 身份读取注入源")
    if kind not in ("f", "d"):
        raise ValidationError(f"注入源类型非法：{kind}")
    prefix = (
        []
        if (os.geteuid(), os.getegid()) == (user.uid, user.gid)
        else privilege.user_prefix(user.name, user.uid, user.gid)
    )
    create = ["install", "-m", "0600", "/dev/null", str(target)] if kind == "f" else [
        "mkdir", "-m", "0700", "--", str(target)
    ]
    run([*prefix, *create], check=True)
    dev, ino = staged_identity(privilege, target)
    spool_root = Path(tempfile.mkdtemp(prefix="sandbox-injection-spool-"))
    try:
        payload = {
            "source_path": source,
            "staged_path": str(target),
            "kind": "file" if kind == "f" else "directory",
            "staged_dev": dev,
            "staged_ino": ino,
            "uid": user.uid,
            "gid": user.gid,
            "deployer_uid": deployer_uid,
            "forbidden_roots": [str(item) for item in forbidden_roots],
            "spool_root": str(spool_root),
        }
        helper = Path(__file__).with_name("_refresh_helper.py")
        result = run(
            privilege.wrap([sys.executable, "-I", str(helper)]),
            stdin_text=json.dumps(payload),
            check=False,
            timeout=900,
        )
        try:
            response = json.loads(result.stdout.strip())
        except ValueError:
            response = {}
        if result.returncode != 0 or response.get("code") != "OK":
            raise ValidationError("无法安全复制注入源；部署者读取或沙箱用户写入失败")
    finally:
        shutil.rmtree(spool_root, ignore_errors=True)


# ---------------------------------------------------------------- 副本准备
@dataclass(frozen=True)
class StagedInjection:
    """一条已落盘的注入副本（含副本的**文件身份**）。

    ``mount`` 是既有 ``files`` 清单里的那一条（语义不变）；``kind`` /
    ``dev`` / ``ino`` 是刷新轮新增的**实例事实**（副本的种类与身份），
    供元数据记录、供刷新时核对目标。
    """

    spec: FileSpec
    mount: MountSpec
    kind: str
    dev: int
    ino: int


#: 探测结果（``find -printf %y``）→ 注入条目的种类
_KIND_BY_PROBE = {"f": INJECTION_KIND_FILE, "d": INJECTION_KIND_DIRECTORY}


def injection_kind_of(probe: str) -> str:
    """探测结果（``f`` / ``d``）→ 注入条目的种类（``file`` / ``directory``）。"""
    return _KIND_BY_PROBE.get(probe, "file")


def staged_identity(privilege: Privilege, path: str | Path) -> tuple[int, int]:
    """取托管副本根的 ``(st_dev, st_ino)``。

    走受限特权通道的 ``stat``：副本目录是 0700 且属主是沙箱用户，普通服务
    身份根本 stat 不了。``stat -c '%d %i'`` 的两个值与 Python 的
    ``os.stat().st_dev`` / ``st_ino`` 同源同值（同一个 ``stat`` 结构体），
    刷新时 helper 用 ``fstat`` 核对的就是这两个值。
    """
    target = str(path)
    result = run(privilege.wrap(["stat", "-c", "%d %i", "--", target]), check=False)
    if not result.ok:
        raise ValidationError(f"无法读取注入副本的文件身份：{target}")
    parts = result.stdout.split()
    if len(parts) != 2:
        raise ValidationError(f"无法读取注入副本的文件身份：{target}")
    try:
        return int(parts[0]), int(parts[1])
    except ValueError as exc:
        raise ValidationError(f"无法读取注入副本的文件身份：{target}") from exc


def stage_file_copies(
    specs: list[FileSpec],
    *,
    user: SystemUser,
    privilege: Privilege,
    extra_forbidden: Iterable[str | Path] = (),
    home_scope: SandboxHomeScope | None = None,
    deployer_uid: int | None = None,
) -> list[MountSpec]:
    """把宿主文件复制成沙箱用户拥有的副本，并生成只读挂载声明。

    薄封装：真正的动作在 :func:`stage_file_copies_detailed`（那份还带上
    副本的种类与文件身份）。既有调用方拿挂载声明即可，语义不变。
    """
    return [
        item.mount
        for item in stage_file_copies_detailed(
            specs,
            user=user,
            privilege=privilege,
            extra_forbidden=extra_forbidden,
            home_scope=home_scope,
            deployer_uid=deployer_uid,
        )
    ]


def stage_file_copies_detailed(
    specs: list[FileSpec],
    *,
    user: SystemUser,
    privilege: Privilege,
    extra_forbidden: Iterable[str | Path] = (),
    home_scope: SandboxHomeScope | None = None,
    deployer_uid: int | None = None,
) -> list[StagedInjection]:
    """把宿主文件复制成沙箱用户拥有的副本，并生成只读挂载声明与副本身份。

    六步：清掉既有暂存目录 → 建暂存目录 → 逐条复探类型并复制 → 改属主
    → 目录 0700 → 文件 0600。属主与主组都设成沙箱用户（用 uid / gid 数值，
    不依赖「主组与用户同名」的假设），免 root 守护进程以该用户身份运行，
    能穿过暂存目录把副本挂进容器。

    每条复制前**就地复探一次**类型：预检与复制之间的时间窗里宿主文件
    可能被换掉，不信任早期探测结果。

    **副本身份在收尾之后取**（chown / chmod 做完再 ``stat``）：写进元数据的
    ``st_dev`` / ``st_ino`` 必须是**最终落盘**的那份副本——刷新时 helper 会
    拿它核对目标，防写穿到冒名副本。

    任一步失败先删掉整个暂存目录再抛原异常：不留半截副本在宿主上。
    """
    if not specs:
        return []
    staging = staging_root(user.home)
    user_prefix = (
        []
        if (os.geteuid(), os.getegid()) == (user.uid, user.gid)
        else privilege.user_prefix(user.name, user.uid, user.gid)
    )
    kinds: list[str] = []
    try:
        # 清理、建立和后续写入均使用沙箱身份；特权进程不操作用户可变路径。
        run([*user_prefix, "rm", "-rf", "--", str(staging)], check=False)
        run([*user_prefix, "install", "-d", "-m", "0700", str(staging)], check=True)
        for index, spec in enumerate(specs):
            # 复制前就地复探一次：预检与复制之间宿主文件可能被换掉
            probed = probe_host_path(
                privilege,
                spec.host_path,
                extra_forbidden=extra_forbidden,
                home_scope=home_scope,
                deployer_uid=deployer_uid,
            )
            target = staged_path(user.home, index, spec.host_path)
            # 目标位置先清干净：目录已存在时 cp 会把原件复制进目录里（多一层目录名）
            run([*user_prefix, "rm", "-rf", "--", str(target)], check=False)
            _copy_source_as_deployer(
                privilege,
                spec.host_path,
                target,
                deployer_uid
                if deployer_uid is not None
                else (home_scope.deployer_uid if home_scope is not None else None),
                user,
                probed,
                [
                    *sensitive_host_paths(extra_forbidden),
                    *(
                        [str(home) for home in home_scope.homes()]
                        if home_scope is not None
                        else []
                    ),
                ],
            )
            kinds.append(_KIND_BY_PROBE.get(probed, "file"))
    except Exception:
        cleanup = run([*user_prefix, "rm", "-rf", "--", str(staging)], check=False)
        if not cleanup.ok:
            logger.error(
                "删除注入文件暂存目录失败：%s（%s）", staging, cleanup.output.strip()
            )
        raise
    result: list[StagedInjection] = []
    for index, spec in enumerate(specs):
        mount = MountSpec(
            host_path=str(staged_path(user.home, index, spec.host_path)),
            container_path=spec.container_path,
            read_only=True,
            role=FILE_MOUNT_ROLE,
        )
        dev, ino = staged_identity(privilege, mount.host_path)
        result.append(
            StagedInjection(
                spec=spec,
                mount=mount,
                kind=kinds[index] if index < len(kinds) else INJECTION_KIND_FILE,
                dev=dev,
                ino=ino,
            )
        )
    return result
