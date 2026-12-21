# 控制面核心模块接口

一期由 `apps/cli/sandboxctl.py` 调用；二期将由**同一批模块**暴露为 FastAPI 路由，行为与一期等价。

约定：

- 核心模块只返回数据与抛异常，不做参数解析、不直接输出。
- 所有宿主特权操作通过 `Privilege` 包装：进程本身是 root 时直接执行，否则走免密 `sudo`。
- 以某个系统用户身份执行命令时，前缀按运行身份分两种（行为等价）：
  非 root 走 `sudo -n -u <用户>`；进程本身是 root 走 `setpriv --reuid <uid> --regid <gid> --clear-groups`
  （root 环境下 `sudo` 未必存在，省掉前缀会产出非法命令行）。
- 数据根目录由环境变量 `SANDBOX_PLATFORM_HOME` 决定，默认 `/var/lib/sandbox-platform`。

---

## 1. `config.py` —— 平台配置

### `PlatformConfig`

冻结数据类，字段如下。

| 字段 | 类型 | 默认值 | 环境变量 | 说明 |
|---|---|---|---|---|
| `home` | `Path` | `/var/lib/sandbox-platform` | `SANDBOX_PLATFORM_HOME` | 平台数据根目录 |
| `user_prefix` | `str` | `sandbox` | `SANDBOX_PLATFORM_USER_PREFIX` | 沙箱系统用户名前缀 |
| `subid_base` | `int` | `100000` | `SANDBOX_PLATFORM_SUBID_BASE` | 子 ID 段最小起点 |
| `subid_length` | `int` | `65536` | `SANDBOX_PLATFORM_SUBID_LENGTH` | 子 ID 段长度 |
| `socket_mount_path` | `str` | `/var/run/docker.sock` | `SANDBOX_PLATFORM_SOCKET_MOUNT` | 套接字在容器内的路径 |
| `proxy_image` | `str` | `rpardini/docker-registry-proxy:0.8.0` | `SANDBOX_PLATFORM_PROXY_IMAGE` | 统一镜像代理镜像 |
| `proxy_port` | `int` | `3128` | `SANDBOX_PLATFORM_PROXY_PORT` | 代理在宿主回环上的监听端口 |
| `proxy_address` | `str` | `127.0.0.1` | `SANDBOX_PLATFORM_PROXY_ADDRESS` | 沙箱守护进程访问代理用的地址（见下注） |
| `proxy_registries` | `tuple[str, ...]` | `docker.io ghcr.io quay.io gcr.io registry.k8s.io mcr.microsoft.com` | `SANDBOX_PLATFORM_PROXY_REGISTRIES` | 代理拦截并缓存的仓库清单（空格分隔） |
| `system_ca_bundle` | `Path` | `/etc/ssl/certs/ca-certificates.crt` | `SANDBOX_PLATFORM_SYSTEM_CA_BUNDLE` | 宿主系统 CA 束（与代理 CA 合并成单个文件） |
| `forward_image` | `str` | `alpine/socat:1.8.1.3@sha256:466c8a0383e16463fabdb7df01008292fb78d07da60224a46cb5d3142ce122ed` | `SANDBOX_PLATFORM_FORWARD_IMAGE` | 端口转发的转发镜像（**钉 digest**；镜像的 ENTRYPOINT 是 `socat`） |
| `forward_container_template` | `str` | `{sandbox}-fwd-{port}` | `SANDBOX_PLATFORM_FORWARD_CONTAINER_TEMPLATE` | 转发容器名模板；必须同时含 `{sandbox}` 与 `{port}` 占位符（其它占位符在配置校验时就报错） |

> **转发侧没有端口区间配置**：链路两点化后后端宿主零端口，宿主侧不再有平台分配的转发端口（ADR 0014 第二次修订）。

> **默认镜像已退役**（镜像退役轮）：平台不再有默认沙箱镜像，`default_image` 字段与
> `SANDBOX_PLATFORM_IMAGE` 环境变量已彻底删除（不留环境变量口子）。创建沙箱必须
> 显式指定镜像；命令行的 `--image` 是必填参数，服务端缺 `image` 字段回 422。
>
> **镜像前缀机制已下线**：`local_image_prefixes` 字段与
> `SANDBOX_PLATFORM_LOCAL_IMAGE_PREFIXES` 环境变量已删除。镜像来源不再按命名前缀
> 判定，只看「宿主本地有没有这个镜像」这一条事实。

> 代理地址默认为 `127.0.0.1`：`dockerd-rootless.sh` 默认启用 `--detach-netns`，
> 免 root 守护进程进程本身留在宿主网络命名空间（只有容器在 slirp4netns 命名空间里），
> 所以守护进程用宿主回环地址访问代理；slirp 网关 `10.0.2.2` 只在沙箱容器内可达。
> 若宿主上把守护进程放进 slirp 命名空间运行，需把该地址改成 `10.0.2.2`。

| 函数 | 签名 | 说明 |
|---|---|---|
| 构造 | `PlatformConfig.from_env(env: dict[str, str] \| None = None) -> PlatformConfig` | 按环境变量装配并校验 |
| 覆盖 | `PlatformConfig.with_overrides(**kwargs) -> PlatformConfig` | 返回覆盖部分字段的新配置 |
| 校验 | `PlatformConfig.validate() -> None` | 非法取值抛 `ConfigError` |
| 路径 | `sandbox_root` / `lock_root` / `temp_root` / `proxy_root` / `proxy_cache_dir` / `proxy_ca_dir` / `forward_root` / `sandbox_dir(name)` / `metadata_path(name)` | 数据目录布局 |
| 命名 | `system_user_name(sandbox_name: str) -> str` | 沙箱名 → 系统用户名 |
| 准备 | `ensure_directories() -> None` | 创建数据目录（幂等）；**转发记录目录单独收紧到 `0700`** |

---

## 2. `mounts.py` —— 挂载解析与容器参数

| 函数 | 签名 | 说明 |
|---|---|---|
| 解析单条 | `parse_mount_declaration(declaration: str, *, extra_forbidden: Iterable[str \| Path] = ()) -> MountSpec` | 解析 `宿主路径:容器路径[:ro]`；宿主路径必须已存在且是绝对路径，平台不代为创建；路径含逗号一律拒绝；命中敏感清单（`/etc` `/proc` `/sys` `/dev` `/boot` `/root`、宿主 Docker 套接字、追加项如平台数据根）一律拒绝（**先归一化再比对**：`/tmp/../etc` 与 `//etc` 都绕不过去） |
| 解析多条 | `parse_mounts(declarations: list[str] \| tuple[str, ...] \| None, *, extra_forbidden: Iterable[str \| Path] = ()) -> list[MountSpec]` | 逐条解析并校验容器内路径不重复 |
| 敏感清单 | `sensitive_host_paths(extra: Iterable[str \| Path] = ()) -> tuple[str, ...]` | 固定敏感清单 + 调用方追加项（平台数据根由调用方追加） |
| 路径归一化 | `normalize_host_path(raw: str) -> str` | 宿主路径的**唯一**归一化口径（`mounts.py` 与 `files.py` 共用）：折叠 `.` / `..`，并把前导多斜杠压成一个。`os.path.normpath` 按 POSIX 规则把**恰好两个**前导斜杠原样留着（`//etc`），`pathlib` 又把 `//etc` 当成独立根，不额外压平就能绕开按 `/etc` 根的清单比对 |
| 固定挂载 | `socket_mount(socket_path: str, container_path: str) -> MountSpec` | 平台唯一固定挂载（角色 `socket`） |
| 转参数 | `MountSpec.to_docker_args() -> list[str]` | 生成 `--mount type=bind,src=…,dst=…[,readonly]` |
| 拼参数 | `mounts_to_docker_args(mounts: list[MountSpec]) -> list[str]` | 多条挂载拼成一段参数 |
| 文本化 | `describe_mounts(mounts: list[MountSpec]) -> str` | 人类可读清单 |

`MountSpec` 字段：`host_path: str`、`container_path: str`、`read_only: bool`、`role: str`（`socket` / `user`）。

---

## 2bis. `files.py` —— 文件注入解析与副本准备

文件注入是「把宿主文件复制进沙箱」的机制：创建沙箱时声明 `宿主路径:容器路径`，
平台把宿主文件**复制**一份到沙箱用户家目录内的暂存目录，属主改成沙箱用户，
再以只读方式挂进容器。

**信任边界（两条口径）**：

- 注入源由平台**以特权身份读取**：控制台 / 命令行的调用者被视为平台受信主体，
  文件注入**不提供跨账号隔离**；
- 源路径不得位于**任何沙箱用户家目录**内（含目标沙箱自己的家目录）。

| 函数 | 签名 | 说明 |
|---|---|---|
| 解析单条 | `parse_file_declaration(declaration: str, *, extra_forbidden: Iterable[str \| Path] = (), home_scope: SandboxHomeScope \| None = None) -> FileSpec` | 解析 `宿主路径:容器路径`（**固定两段**，没有读写标记段）；宿主路径必须是绝对路径、不得含逗号、不得命中敏感清单（与挂载同一套清单）；容器路径必须是绝对路径。**宿主路径先归一化再校验**（`/tmp/../etc/passwd` 与 `//etc/shadow` 都绕不过敏感清单） |
| 解析多条 | `parse_file_declarations(declarations: Iterable[str], *, extra_forbidden: Iterable[str \| Path] = (), home_scope: SandboxHomeScope \| None = None) -> list[FileSpec]` | 逐条解析并做跨声明校验：宿主路径不得重复、容器内路径不得重复 |
| 家目录范围 | `SandboxHomeScope(user_prefix: str, privilege: Privilege \| None = None)` | 注入源的宿主范围限制：`user_prefix` 是平台沙箱用户名前缀（取自配置的 `user_prefix`），系统用户名形如 `<前缀>-<沙箱名>`；`privilege` 是读系统用户表的宿主命令通道（`None` 表示普通通道）。家目录集合**每次现查**，不是启动时的快照 |
| 家目录枚举 | `sandbox_user_homes(user_prefix: str, *, privilege: Privilege \| None = None) -> tuple[Path, ...]` | 经 `getent passwd` 枚举平台沙箱用户的家目录：只认系统用户名以 `<前缀>-` 开头的条目，家目录取 passwd 的家目录字段（**不扫 `/home` 固定根**，宿主把家目录放在别处同样覆盖得到），且家目录必须真实存在（条目残留但目录已删的不算） |
| 家目录拒绝 | `reject_sandbox_user_home(path: str \| Path, scope: SandboxHomeScope) -> None` | 注入源落在**任何**沙箱用户家目录内时拒绝（含本次目标沙箱自己的家目录） |
| 暂存目录 | `staging_root(home: str \| Path) -> Path` | 暂存目录：`<沙箱用户家目录>/.sandbox-files` |
| 副本路径 | `staged_path(home: str \| Path, index: int, host_path: str \| Path) -> Path` | 单个副本：`<暂存目录>/<序号>-<原件名>`（原件名取不到时兜底为 `file`） |
| 宿主探测 | `probe_host_path(privilege: Privilege, path: str, *, extra_forbidden: Iterable[str \| Path] = (), home_scope: SandboxHomeScope \| None = None) -> str` | 特权探测宿主路径：返回 `f`（普通文件）或 `d`（目录）；先 `find -printf %y` 判类型（悬空符号链接判「符号链接」而非「不存在」）；**探测命令失败按三类分开报**（确实不存在 / 对部署者不可访问 / 探测命令失败），判定只看退出码、不解析报错文案；路径是符号链接、目录里有符号链接、目录里有 FIFO / 设备 / 套接字，一律报错；末尾再按 `readlink -f` 解析出的**真实路径**复核一遍受限范围 |
| 副本准备 | `stage_file_copies(specs: list[FileSpec], *, user: SystemUser, privilege: Privilege, extra_forbidden: Iterable[str \| Path] = (), home_scope: SandboxHomeScope \| None = None) -> list[MountSpec]` | 清掉既有暂存目录 → 建暂存目录 → 逐条**复探类型后**复制 → 改属主（uid / gid 数值）→ 目录 0700 → 文件 0600；任一步失败先删暂存目录再抛原异常 |

`FileSpec` 字段：`host_path: str`、`container_path: str`。

四条口径：

| 口径 | 说明 |
|---|---|
| 暂存目录 | 副本落在沙箱用户家目录内的 `.sandbox-files` 目录（属主沙箱用户、权限 0700），**随沙箱删除时的家目录回收一起消失**，停止 / 启动期间保留 |
| 权限位 | 副本文件 0600、副本目录 0700，属主与主组都是沙箱用户（用 uid / gid 数值设置，不依赖「主组与用户同名」）；原件的权限位、属主、内容、mtime 一律不变（**原件零接触**） |
| 只读挂载 | 副本以 `readonly` 方式挂进容器，容器内一律不可写，也不支持容器写回宿主 |
| 不走可读性预检 | 用户声明挂载要过「宿主路径对沙箱用户可读且可穿过」那道预检，文件注入**不走**它——副本属主就是沙箱用户，那道预检对注入没有意义。符号链接一律拒绝（既不跟随、也不复制链接本身）；**路径段上的符号链接**（中间某一段是链接）由 `readlink -f` 真实路径复核兜住 |

三条边界：

| 边界 | 说明 |
|---|---|
| 源路径范围 | 注入源不得落在**任何沙箱用户家目录**内（含本次目标沙箱自己的家目录）；家目录集合经 `getent passwd` 现查（只认系统用户名以平台沙箱用户名前缀开头的条目，家目录取 passwd 字段，必须真实存在）；命中即拒绝，文案为「注入的宿主路径落在沙箱用户家目录内，不允许注入：{路径}（含本次沙箱自己的家目录）」 |
| 双重校验 | 受限范围查**两遍**：① 词法归一化后比一遍（折叠 `.` / `..`、压平前导多斜杠）；② `readlink -f` 解析出符号链接指向的真实路径后再比一遍。中间路径段是符号链接的情况（`/tmp/link/secret`，`link` 指向受限目录）词法上看不出来，只有真实路径看得穿；命中即拒绝，文案为「注入的宿主路径经符号链接解析后落在受限范围：{真实路径}（声明路径 {声明路径}）」 |
| 非常规文件 | 注入的目录里含 FIFO / 设备 / 套接字时拒绝（复制它们在容器里没有意义，读 FIFO 还会阻塞）；文案为「注入的宿主目录里含非常规文件（FIFO/设备/套接字），不支持注入：{条目}」 |
| 启动前副本存在性 | 已运行时跳过。原地启动或新建前逐条特权检查托管副本，缺失则报错，防止 Docker 将空目录挂进容器 |

> 复制是**创建时快照**。启停不会重新复制宿主原件。运行中的沙箱可对已保存的注入条目显式刷新副本，见第 18 章。

---

## 3. `metadata.py` —— 沙箱元数据

### `SandboxMetadata`

| 字段 | 类型 | 说明 |
|---|---|---|
| `name` | `str` | 沙箱名 |
| `system_user` / `uid` / `gid` / `home` | `str` / `int` / `int` / `str` | 沙箱专属用户 |
| `subid_start` / `subid_length` | `int` | 子 UID/GID 段 |
| `image` | `str` | 沙箱镜像 |
| `socket_path` / `socket_mount_path` | `str` | 宿主套接字路径 / 容器内挂载点 |
| `container_name` / `container_id` / `network_name` | `str` | 沙箱容器与网桥网络 |
| `unit_path` | `str` | systemd 用户单元路径 |
| `state` | `str` | `running` / `stopped` / `deleted` |
| `network_owned` | `bool` | 网络是否平台自建：`False` 表示用户指定，只接入不回收 |
| `mounts` | `list[MountSpec]` | 用户声明挂载 |
| `files` | `list[MountSpec]` | 注入文件的只读副本挂载（**不进** `mounts`：那一份是「平台不回收」的口径，注入副本随家目录回收） |
| `dependency_containers` | `list[str]` | 已知依赖容器名 |
| `command` / `env` / `workdir` | `list[str]` / `dict[str, str]` / `str` | 新建主容器时使用的声明。原地启动沿用已有配置 |
| `created_at` / `updated_at` | `str` | 时间戳 |

### `MetadataStore`

| 函数 | 签名 | 说明 |
|---|---|---|
| 构造 | `MetadataStore(config: PlatformConfig)` | 仓库入口 |
| 路径 | `root` / `sandbox_dir(name)` / `path_for(name)` | 元数据目录布局；`sandbox_dir` 带兜底断言：沙箱名不得含路径分隔符 |
| 写入 | `save(metadata: SandboxMetadata) -> Path` | 原子写入 `<home>/sandboxes/<name>/metadata.json`，文件权限 `0600` |
| 读取 | `load(name: str) -> SandboxMetadata \| None` | 不存在返回 `None` |
| 列表 | `list_all() -> list[SandboxMetadata]` | 按名称排序，损坏文件跳过 |
| 删除 | `delete(name: str) -> bool` | 删除整个沙箱元数据目录 |

---

## 4. `userspace.py` —— 系统用户与子 ID 段

| 函数 | 签名 | 说明 |
|---|---|---|
| 分配空闲段 | `pick_free_range(ranges: list[tuple[int, int]], base: int, length: int) -> int` | 纯函数：挑一段不重叠的区间起点 |
| 特权前缀 | `Privilege.prefix()` / `Privilege.wrap(argv)` | 宿主特权命令前缀：进程本身是 root 时直接执行，否则走免密 `sudo` |
| 身份切换前缀 | `Privilege.user_prefix(user: str, uid: int, gid: int) -> list[str]` | 「切到某个系统用户」的前缀：非 root 是 `sudo -n -u <用户>`；进程本身是 root 是 `setpriv --reuid <uid> --regid <gid> --clear-groups`（root 环境下 `sudo` 未必存在，省掉前缀会产出非法命令行） |
| 用户查询 | `UserSpaceManager.lookup_user(name: str) -> SystemUser \| None` | 读 uid/gid/家目录 |
| 用户存在 | `UserSpaceManager.user_exists(name: str) -> bool` | — |
| 建用户 | `UserSpaceManager.ensure_user(name: str) -> SystemUser` | 已存在则沿用（返回值的 `created=False`）；新建带家目录（`created=True`）。**只有 `created=True` 的用户允许进回滚清单** |
| 登记段 | `UserSpaceManager.allocate_subid_range(user_name: str) -> SubIdRange` | 动态分配不重叠段，写入 `/etc/subuid` 与 `/etc/subgid`；已有合规段则沿用（文件锁保护并发） |
| 回收段 | `UserSpaceManager.remove_subid_range(user_name: str) -> bool` | 清除两个文件里的条目；与分配路径共用 `subid.lock`，读—改—写整段在临界区内 |
| 读条目 | `UserSpaceManager.read_subid_entries(user_name: str) -> dict[str, tuple[int, int]]` | 只读查询 |
| 写单元 | `UserSpaceManager.write_docker_unit(user: SystemUser) -> Path` | 写 `~/.config/systemd/user/docker.service`（含 `Delegate=yes` 与 `--rootless`），目录与文件属主必须是沙箱用户 |
| 单元内容 | `UserSpaceManager.render_unit(user: SystemUser) -> str` | 纯函数：渲染单元文本 |
| 保活 | `enable_linger(user_name) -> bool` / `disable_linger(user_name) -> bool` | `loginctl enable-linger` |
| 保活状态 | `UserSpaceManager.linger_state(user_name: str) -> bool \| None` | 查 linger 是否开启；查不到返回 `None` |
| 终止会话 | `UserSpaceManager.terminate_user(user_name: str, uid: int \| None = None) -> bool` | 删用户前必须先做；返回**真实结果**：进程全部退出才为 `True`。常规终止超时后升级处置（停 `user@<uid>.service` → `kill -9` 残留进程） |
| 等待回收 | `UserSpaceManager.wait_for_runtime_gone(uid: int, timeout: int = 30) -> bool` | 等 `/run/user/<uid>` 消失，避免 uid 复用竞态 |
| 删用户 | `UserSpaceManager.remove_user(user: SystemUser, remove_home: bool = True) -> bool` | 终止会话 → `userdel -r` → 兜底清家目录；返回 `True` 表示用户与家目录都已回收，进程未清空时保留家目录并返回 `False` |

`SystemUser` 字段：`name`、`uid`、`gid`、`home`、`created`（本次是否新建）；派生属性 `runtime_dir`（`/run/user/<uid>`）、`socket_path`。
`SubIdRange` 字段：`start`、`length`；派生属性 `end`、`spec`。

---

## 5. `daemon.py` —— 用户级守护进程与容器操作

`UserContext`：`user`、`uid`、`gid`、`home`；派生 `runtime_dir`、`socket_path`、`env()`。

`UserDaemon(context: UserContext, privilege: Privilege | None = None)` 全部方法都以沙箱用户身份执行：非 root 走 `sudo -n -u <用户> env -i …`，进程本身是 root 走 `setpriv --reuid <uid> --regid <gid> --clear-groups env -i …`；两种形态都带 `XDG_RUNTIME_DIR` 与 `DOCKER_HOST`。

| 方法 | 签名 | 说明 |
|---|---|---|
| 执行 | `run_as_user(argv, *, check=False, timeout=300) -> CommandResult` | 以沙箱用户身份执行任意命令 |
| 用户级 systemd | `systemctl(args, *, check=False, timeout=120) -> CommandResult` | `systemctl --user …` |
| 重试 | `systemctl_retry(args, *, attempts=5, delay=1.0) -> CommandResult` | 用户级管理器未就绪时重试（默认最多 5 次） |
| 守护进程状态 | `is_active() -> bool` / `is_enabled() -> bool` / `socket_ready() -> bool` | — |
| 等待 | `wait_for_runtime_dir(timeout=60) -> bool` / `wait_for_socket(timeout=90) -> bool` | — |
| 用户管理器 | `ensure_user_manager(timeout=120) -> CommandResult` | 从系统级显式启动 `user@<uid>.service`（带 `--no-block`，不阻塞等待就绪），规避 uid 复用时的启动竞态 |
| 单元动作 | `daemon_reload()` / `enable_daemon()` / `disable_daemon()` / `start_daemon()` / `stop_daemon()` / `restart_daemon()` | 返回 `CommandResult`；`start_daemon` 带 `--no-block`，就绪判定统一交给 `wait_for_socket` |
| 镜像 | `image_exists(image) -> bool` / `pull_image(image) -> CommandResult` / `load_image(tar_path) -> CommandResult` / `image_id(image) -> str \| None` | — |
| 容器 | `container_exists(name) -> bool` / `container_id(name) -> str \| None` / `container_running(name) -> bool` / `list_containers(all_containers=True) -> list[dict]` | — |
| 主容器状态 | `inspect_container_state(name) -> tuple[str, bool] \| None` | 一次读取完整 ID 与运行标志。仅明确报告该容器不存在时返回 `None`，连接、权限或解析失败抛 `CommandError` |
| 容器标签 | `container_labels(name) -> dict[str, str]` | 取容器标签（取不到返回空字典）；转发容器的重建判定靠它比对转发标识 |
| 按标签枚举 | `container_names_by_label(label) -> list[str]` | `docker ps -a --filter label=<label>`；枚举平台自建资源用（转发容器回收） |
| 网络容器 | `containers_on_network(network) -> list[str] \| None` | 探测失败返回 `None`（与「确实没有容器」区分开），调用方据此判断清单是否完整 |
| 起容器 | `run_container(*, name, image, mounts, network=None, command=None, env=None, labels=None, workdir=None) -> CommandResult` | `docker run -d -i`；给了 `command` 时用 `--entrypoint ""` 覆盖镜像入口；`-i` 保持标准输入打开，镜像入口里的交互式 shell 才不会立即退出 |
| 停删容器 | `stop_container(name)` / `start_container(name)` / `remove_container(name, force=True)` | — |
| 强停容器 | `kill_container(name) -> CommandResult` | `docker kill`：**不等宽限期**。转发容器的 PID 1 是 busybox `tail -f /dev/null`，不响应 SIGTERM，`docker stop` 会白等 10 秒宽限期且期间占着容器名 |
| 容器内执行 | `exec_in_container(name, argv, *, check=False, timeout=120) -> CommandResult` | — |
| 流式执行 | `spawn_stream(argv) -> subprocess.Popen[bytes]` | 以沙箱用户身份起**管道**子进程（不给伪终端）：字节泵场景（`docker exec -i` 的 stdin/stdout 直接搬字节）；命令行必须自带程序名；子进程**自带新会话**（`start_new_session=True`），关闭时能按进程组整体回收 |
| 网络 | `network_exists(name) -> bool` / `create_network(name)` / `remove_network(name)` / `connect_network(name, network)` | — |
| 路径可见性 | `can_access_path(path) -> bool` | 宿主路径对沙箱用户是否可读可穿过 |
| 伪终端 | `exec_pty(argv, *, cols=80, rows=24) -> PtyProcess` | 以沙箱用户身份在伪终端里执行命令（复用 `user_argv` 的执行身份与环境变量） |
| 容器内交互式 shell | `exec_pty_shell(container, *, session_id, cols=80, rows=24, shell="bash") -> PtyProcess` | 容器内进程拿到真实 TTY；会话标识同时注入容器内环境变量与宿主侧进程命令行 |
| 容器内 shell | `container_shell(name) -> str` | 探测容器内可用的交互式 shell（优先 `bash`，退回 `sh`） |

---

## 6. `images.py` —— 镜像可用性

平台不再维护离线镜像包（ADR 0008）：沙箱免 root 守护进程自己的 `docker pull`
经统一镜像代理完成，平台只管两条路径。

| 函数 | 签名 | 说明 |
|---|---|---|
| 枚举宿主镜像 | `ImageManager.list_host_images() -> list[HostImage]` | 实时枚举宿主 root 守护进程里的本地镜像（含用户自己本地构建、任何仓库都没有的镜像）；悬空镜像（`<none>:<none>`）不进列表；结果按镜像引用排序 |
| 保证可用 | `ImageManager.ensure_image(image: str, daemon: UserDaemon) -> str` | 顺序：沙箱守护进程已有 → 交由沙箱守护进程经统一镜像代理拉取（缓存命中走本地）→ 代理拉取失败且宿主本地有该镜像则由宿主导出注入 → 两条途径都失败抛 `ImageNotFoundError`（文案说明两种途径均失败，**不降级直连**）；返回来源标记（`present` / `remote` / `injected`）。**不再按命名前缀判定**（前缀机制已下线） |
| 按来源准备 | `ImageManager.ensure_image_from_source(image: str, daemon: UserDaemon, source: str = "auto", *, require_host_image: bool = True) -> str` | `auto` 同上；`host` 强制从宿主注入（见下方「镜像来源的判定语义」）；非法来源抛 `ValidationError`，**不静默降级成 auto** |
| 镜像引用摘要 | `image_digest(image: str) -> str` | 镜像引用的 sha256 前 16 位；注入中转归档的文件名用它（按字符替换分隔符会让 `a/b:1` 与 `a_b:1` 撞名） |
| 宿主镜像 | `ImageManager.host_image_exists(image: str) -> bool` | 宿主 root 守护进程里是否已有该镜像 |
| 导出注入 | `ImageManager.inject_from_host(image: str, daemon: UserDaemon) -> str` | `docker save` → `docker load` 注入沙箱守护进程，失败抛 `ImageError` |

`HostImage` 字段：`reference`（`仓库:标签` 形式的镜像引用）、`image_id`（镜像 ID）、`size_bytes`（体积，字节）、`created_at`（创建时间，RFC 3339 文本，取不到时为空串）。

#### 镜像来源的判定语义

`host` 模式的「宿主必须有该镜像」要求分两条路径：

| 路径 | 调用 | 判定 |
|---|---|---|
| 创建 | `ensure_image_from_source(..., "host")`（`require_host_image=True`） | 宿主必须有该镜像，否则抛 `ImageNotFoundError`；**不经镜像代理拉取** |
| 启动时确认主容器缺失 | `ensure_image_from_source(..., "host", require_host_image=False)` | 优先使用沙箱守护进程已有的镜像，缺失时从宿主注入，两边都没有则报 `ImageNotFoundError`。复用主容器跳过此步 |

---

## 6bis. `proxy.py` —— 统一镜像代理

代理用上游项目 `rpardini/docker-registry-proxy`（版本钉在 0.8.0），以宿主 root
守护进程容器方式运行，监听宿主回环 `127.0.0.1:3128`；缓存与 CA 目录落在
`<home>/registry-proxy/` 下（`SANDBOX_PLATFORM_HOME` 重定向时跟随）。

| 函数 | 签名 | 说明 |
|---|---|---|
| 容器名 | `proxy_container_name(port: int) -> str` | 默认端口用固定名 `sandbox-platform-registry-proxy`，其它端口加后缀避免抢端口 |
| CA 束路径 | `ca_bundle_path(user_home: str \| Path) -> Path` | 沙箱用户家目录里「系统 CA 束 + 代理 CA」合并文件的路径 |
| 构造 | `RegistryProxyManager(config: PlatformConfig \| None = None, privilege: Privilege \| None = None)` | 代理管理入口 |
| 目录 | `ensure_directories() -> None` | 创建缓存目录与 CA 目录（幂等） |
| 镜像 | `ensure_image() -> bool` | 宿主上无代理镜像时拉取一次（首启自动拉取） |
| 拉起 | `ensure_running(timeout: int = 120) -> bool` | 幂等拉起并等到健康；并发调用由文件锁串行化；失败返回 `False`（**调用方必须直接失败，不降级直连**） |
| 重启 | `restart(timeout: int = 120) -> bool` | 容器存在则重启（**挂载与当前配置不一致时删除后按首次启动路径重建**），不存在则先拉起，随后轮询健康检查直到通过；失败返回 `False` 并把原因写进 `last_error`（**不做降级直连**）；与 `ensure_running` 共用同一把文件锁 |
| 容器状态 | `container_status() -> ProxyContainerStatus` | 容器是否存在 / 是否运行中 |
| 缓存占用 | `cache_size_bytes() -> int` | 缓存目录占用字节数；目录不存在按 0 计，统计失败只记日志并返回 0（`du` 超时按 30 秒封顶，路径用 `--` 隔开） |
| 证书就绪 | `certificate_ready() -> bool` | 代理 CA 证书是否存在且可读 |
| 完整状态 | `status() -> ProxyStatus` | 容器状态 + 健康状态 + 缓存占用 + 证书就绪 + 代理访问地址（设置页展示用）；**永不抛异常**：宿主命令失败、命令超时、证书读不出来都降级成「不健康 + 明细」，状态接口不会变成 500 |
| CA 指纹 | `ca_cert_digest() -> str` | 代理 CA 证书内容的 sha256 前 16 位（**先做空白归一化再哈希**，换行差异不算变更）；取不到证书时返回空串 |
| 健康 | `probe() -> ProxyProbe` / `health_check() -> bool` | TCP 可连 + 能从 `http://127.0.0.1:<port>/ca.crt` 取到证书才算健康 |
| CA | `read_ca_certificate() -> str` / `read_system_ca_bundle() -> str` | 读代理 CA / 系统 CA 束，缺失或不是合法 UTF-8 文本时抛 `ProxyError` |
| 合并 CA 束 | `install_ca_bundle(user: SystemUser) -> Path` | 「系统 CA 束 + 代理 CA」合并成单个文件，装到沙箱用户家目录（属主沙箱用户、权限 0644） |
| 权限 | `harden_ca_permissions() -> None` | CA 私钥 `0600`、证书 `0644` |
| 停止/删除 | `stop() -> bool` / `remove() -> bool` | 停止 / 删除代理容器（缓存与 CA 目录保留） |

`ProxyProbe` 字段：`tcp`、`http`、`detail`；属性 `healthy`。

`ProxyContainerStatus` 字段：`exists`、`running`。

`ProxyStatus` 字段：`container`（`ProxyContainerStatus`）、`healthy`、`tcp_ok`、`ca_fetchable`、`detail`（健康明细）、`cache_size_bytes`、`certificate_ready`、`proxy_url`。

---

## 6ter. `forwarding.py` —— 端口转发编排

机制依据：ADR 0014（第二次修订，决策 C）——**链路两点化、后端宿主机零端口**。

- 转发只建立在「沙箱 ⇄ 用户机」之间：后端宿主是纯中继，**既不发布端口也不监听端口**。
- 转发容器是**平台自建资源**：由**沙箱自己的免 root 守护进程**启动、接入沙箱网络；
  **不发布任何端口**（启动参数里没有 `-p`）、容器主进程**常驻空转**（不监听任何端口）。
  镜像里的 `socat` 二进制**专供 exec 字节泵使用**。
- 字节通道唯一路径：`docker exec -i <转发容器> socat - TCP:<沙箱容器>:<端口>`
  （在沙箱守护进程下执行）；宿主特权交互全部收敛在本模块，调用方只拼参数与搬字节。
- 转发记录落 `<平台数据根>/forwards/<id>.json`（`0600`，原子替换），
  **没有 `host_port` 字段**（宿主侧不再有平台分配的转发端口）。
- 容器探测是**三态**（`probe_container` → `PROBE_EXISTS` / `PROBE_MISSING` /
  `PROBE_FAILED`）：沙箱守护进程不可达时**探测失败 ≠ 容器不存在**，不得据此宣称
  「容器已删除」（那会把没删掉的容器说成已回收）。探测按 `docker ps` 是否成功
  退出判定：成功退出才算探测成功。

### 数据类

| 名称 | 字段 | 说明 |
|---|---|---|
| `ForwardRecord` | `id`、`sandbox`、`container_port`、`state`、`host_pid`、`created_at`、`updated_at` | 单条转发记录；**无 `host_port`**。`state` 取 `running` / `stopped`。`host_pid` 是建这条记录的**服务进程号**（跨实例清理保护用） |
| `ForwardOpResult` | `removed`、`failed` | 转发操作结果（回收清单式）：`removed` 是确实处理掉的条目，`failed` 是尝试过但没成功的条目（带原因，如实上报） |
| `BytePump` | `process`、`forward_id`、`pid` | 字节泵进程句柄：一条 TCP 连接对应一个 exec 进程；构造时**校验子进程句柄的接口**（缺成员当场报清缺哪个，不吞异常）；`close()` **立即回收**该进程（按**进程组**回收，不留僵尸 exec 进程与孤儿孙进程）；`close_stdin()` **只关写入侧**，读取侧仍可读（上传收尾用它，让容器内的 `cat` 收到干净 EOF 后再 `mv`）；是**上下文管理器**（`with` 退出即回收，异常路径也回收） |

### `PortForwardManager`

| 方法 | 签名 | 说明 |
|---|---|---|
| 构造 | `PortForwardManager(config: PlatformConfig \| None = None, privilege: Privilege \| None = None, service: SandboxRuntime \| None = None)` | 转发编排入口；`service` 是沙箱侧能力（生命周期服务实现 `get` / `daemon_for` / `list`），缺失时只做记录层操作 |
| 容器名 | `container_name(sandbox: str, container_port: int) -> str` | `<沙箱名>-fwd-<容器端口>`（模板取 `config.forward_container_template`） |
| 容器标签 | `container_labels(record: ForwardRecord) -> dict[str, str]` | 见下方「容器命名与标签」 |
| 启动参数 | `run_args(record: ForwardRecord, *, network: str) -> list[str]` | `docker run` 子命令形式（见下方「容器规格」）；**无 `-p`** |
| exec 命令 | `exec_command(record: ForwardRecord) -> list[str]` | 字节泵命令（见下方「exec 命令构造口径」） |
| 查询 | `find(forward_id) -> ForwardRecord \| None` / `get(forward_id) -> ForwardRecord` / `list(sandbox: str \| None = None) -> list[ForwardRecord]` | 不存在抛 `NotFoundError` |
| 建立 | `create(sandbox: str, container_port: int) -> ForwardRecord` | **幂等**：同一沙箱同一端口已有转发则复用既有记录与容器；沙箱不存在抛 `NotFoundError`，端口非法抛 `ValidationError`，沙箱已停止抛 `ForwardError`，**容器名与非平台容器重名抛 `ForwardError`**。**并发保护**：进程内串行化（单进程假设，见 `ForwardStore`） |
| 字节泵 | `open_byte_pump(record: ForwardRecord) -> BytePump` | 转发容器缺失则**幂等重建**（沙箱停止后不自动重建，隧道建立时才补上），随后在沙箱守护进程下起 exec 字节泵进程 |
| 停止转发 | `stop(forward_id: str) -> ForwardOpResult` | 删转发容器（`docker rm -f`）+ 删记录；**容器未确认删掉就不删记录**（记录是唯一收口凭据，先删记录会留下孤儿容器） |
| 沙箱停止联动 | `stop_for_sandbox(sandbox: str) -> ForwardOpResult` | 该沙箱的转发容器一并**停止**（`docker kill`，**记录保留**，状态置 `stopped`） |
| 沙箱删除联动 | `reclaim_for_sandbox(sandbox: str) -> ForwardOpResult` | 转发容器与转发记录一并**回收**（平台自建资源）；容器删不掉时**保留记录**并报进 `failed` |
| 遗留清理 | `purge_leftover() -> ForwardOpResult` | 清理上次遗留的转发容器与记录（**由服务层在启动时调用**）：转发容器按平台标签枚举，转发记录整目录清空，写入残留的 `.forward-*.tmp` 一并清掉；**属于另一个仍活着的服务实例的转发记录与容器不动**（见下方「跨实例保护」） |

### 跨实例保护（同终端会话表语义）

清理遗留转发时，**别的服务实例正在用的转发不能动**：

- 转发记录里带 `host_pid`（建它的服务进程号）；
- `host_pid` 不是本进程、且那个进程号**还活着** → 这条记录属于另一个仍在运行的
  服务实例 → **记录与对应容器都跳过**（与 `sessions.py` 的 `purge_leftover_sessions`
  判据一致：`host_pid` 比对 + `pid_alive`）；
- 归属进程已经没了（服务重启过）→ 按「上次遗留」清掉。

### `ForwardStore`

**单进程口径**：记录目录由单个服务实例独占；同一进程内的并发访问由
`PortForwardManager` 的锁串行化，**跨进程并发不在本期的假设范围内**
（跨实例的遗留清理按 `host_pid` 判归属，见上方「跨实例保护」）。

| 方法 | 签名 | 说明 |
|---|---|---|
| 目录 | `root -> Path` | `<平台数据根>/forwards` |
| 路径 | `path_for(forward_id: str) -> Path` | 单条记录路径；转发标识非法直接抛 `ValidationError` |
| 写入 | `save(record: ForwardRecord) -> Path` | **原子替换**（临时文件 + `os.replace`），文件权限固定 `0600`，目录权限 `0700` |
| 读取 | `load(forward_id: str) -> ForwardRecord \| None` | 不存在返回 `None`；**文件损坏抛 `ValidationError`**（含标识/端口非法） |
| 枚举 | `list_all() -> list[ForwardRecord]` / `list_for_sandbox(sandbox: str) -> list[ForwardRecord]` / `find_by_sandbox_port(sandbox: str, container_port: int) -> ForwardRecord \| None` | 枚举时**跳过损坏文件**（一条坏记录不拖垮整批）：JSON 解析失败、**内容不是 JSON 对象**（合法 JSON 但结构不对）、**标识或端口非法**——三种都只记告警并跳过 |
| 删除 | `delete(forward_id: str) -> bool` | 返回是否确实删掉了东西 |
| 文件清单 | `record_files() -> list[Path]` / `temp_files() -> list[Path]` | 全部记录文件（含损坏的）/ 写入残留的 `.forward-*.tmp` |

### 容器命名与标签

| 项 | 取值 |
|---|---|
| 容器名 | `<沙箱名>-fwd-<容器端口>`（例：`demo-fwd-8080`） |
| 标签 | `sandbox-platform.role=forward`、`sandbox-platform.forward.id=<转发标识>`、`sandbox-platform.forward.sandbox=<沙箱名>` |
| 标签用途 | 枚举与回收（`docker ps -a --filter label=sandbox-platform.role=forward`）；容器标签与记录不一致时按遗留处理并重建（Docker 不允许改容器标签） |

> **标签命名空间（两套并存）**：转发容器用 `sandbox-platform.*`（连字符），
> 既有沙箱容器用 `sandbox.platform/*`（斜杠，如 `sandbox.platform/role=sandbox`）。
> 枚举平台自建资源时**两套都要看**，只按一套枚举会漏掉另一套的容器。

**同名容器的处置口径**（`_ensure_container`）：

| 现存容器 | 处置 |
|---|---|
| 标签里的转发标识与记录一致 | 就是本条转发的容器：不在跑就拉起来（幂等） |
| 标识对不上，但带 `sandbox-platform.role=forward`（**平台自建**） | 上次中断留下的遗留容器：删掉重建（标签必须与记录一致） |
| **不带平台标签**（用户自建） | **平台不删**：抛 `ForwardError`（文案写明「与现有非平台容器重名」），请换沙箱/端口或自行处理 |

### 容器规格（无端口发布）

启动参数（`run_args`）固定如下：

| 参数 | 取值 | 说明 |
|---|---|---|
| `--name` | `<沙箱名>-fwd-<容器端口>` | — |
| `--network` | 沙箱的网桥网络名 | 转发容器接入沙箱网络，才能按容器名解析沙箱容器 |
| `--restart` | `no` | 生命周期由平台显式管理 |
| `--label` | 三个平台标签 | 见上表 |
| `--entrypoint` | `/bin/sh` | **必须显式覆盖**：转发镜像的 ENTRYPOINT 是 `socat`，不覆盖就会把 socat 当监听命令跑起来 |
| 命令 | `-c "exec tail -f /dev/null"` | **常驻空转**：容器不监听任何端口，只提供 `socat` 二进制与沙箱网络内的一等公民身份（exec 字节泵的落点） |
| 端口发布 | **无** | 参数里没有 `-p` / `--publish`：宿主侧零端口 |

镜像：`config.forward_image`（默认 `alpine/socat:1.8.1.3@sha256:466c8a…`，**钉 digest**），
经统一镜像代理在**沙箱守护进程内**拉取（复用 `images.py` 的 `ensure_image` 通道）。

### 转发记录结构

落盘路径 `<平台数据根>/forwards/<id>.json`，权限 `0600`，写入走原子替换：

```json
{
  "container_port": 8080,
  "created_at": "2026-11-03T10:31:00+00:00",
  "host_pid": 4711,
  "id": "a1b2c3d4e5f6",
  "sandbox": "demo",
  "state": "running",
  "updated_at": "2026-11-03T10:31:00+00:00"
}
```

- **转发标识（`id`）的生成规则**：`uuid4().hex` 的**前 12 位十六进制**（小写）。
  标识只允许 `[0-9a-f]{8,32}`（记录文件名由它拼出，必须挡住路径分隔符），
  非法标识按 `ValidationError` 拒绝；**载入时也校验**：标识非法的记录当作损坏
  记录处理（整批枚举跳过并告警），不会流到删除路径上。
- **`host_pid`**：建这条记录的**服务进程号**。清理遗留转发时用它判归属：
  归属进程还活着就不是本实例的（见「跨实例保护」）。
- **没有 `host_port`**：链路两点化后后端宿主不持有任何转发端口；
  用户机本机端口由桌面端持有，不进平台记录。

### exec 命令构造口径

`exec_command(record)` 返回**完整命令行**（首元素是 `docker`）：

```
docker exec -i <转发容器> socat - TCP:<沙箱容器名>:<容器端口>
```

- 执行身份：**沙箱的免 root 守护进程**（`UserDaemon.spawn_stream`，与既有终端桥接同一条通道）。
- 管道**非 TTY**：调用方按字节泵语义搬运（写 stdin / 读 stdout），**不加分帧协议**。
- 目标端是**沙箱容器名**（不是宿主回环端口）：后端宿主上不产生任何转发端口。
- 进程回收：一条 TCP 连接对应一个 exec 进程；连接断开时调用方必须
  `BytePump.close()` ——**立即回收，不留僵尸 exec 进程**。
- 回收按**进程组**做：字节泵子进程自带新会话（`start_new_session=True`），
  `close()` 先给整组发 SIGTERM、超时再整组 SIGKILL——`sudo` 前缀下的 docker
  客户端与它拉起的孙进程一并收掉，不留孤儿。`BytePump` 也是上下文管理器
  （`with` 退出即回收）。
- **stderr 排空（字节泵自带）**：exec 的失败原因**只在 stderr 里**，而 stderr
  管道缓冲有限（通常 64KB）——**没人排空时写满就把子进程卡死**（隧道表现为
  「静默 hang」）。`BytePump` 起一个**后台守护线程**持续排空 stderr，只保留
  **尾部**（最后 8KB，属性 `stderr_tail`；线程是否还活着看 `stderr_drain_alive`）。
  尾部内容**只给排查用**（含容器客户端原文与宿主路径），调用方**只进日志**，
  不回显给客户端。`close()` 之后排空线程退出（不留常驻后台线程）。

### 生命周期语义

| 场景 | 口径 |
|---|---|
| 建立转发 | 记录 + 起转发容器（**幂等**：同一沙箱同一端口已有转发则复用既有记录与容器；记录在而容器缺失时按记录幂等重建）。**同名非平台容器不删**，报 `ForwardError` |
| 沙箱停止 | 该沙箱的转发容器一并**停止**（`docker kill`）；**记录保留**（状态置 `stopped`） |
| 沙箱启动 | **不自动重建**；隧道建立时（`open_byte_pump`）若容器缺失则幂等重建 |
| 停止转发 | 删转发容器（`docker rm -f`）+ 删记录；**容器未确认删掉就不删记录** |
| 沙箱删除 | 转发容器与转发记录**纳入回收清单并被回收**（平台自建资源）；删不掉的容器**保留记录**并报进回收清单的 `failed` |
| 后端服务重启 | **全部转发会话丢失**：服务层启动时调用 `purge_leftover()` 清理上次遗留的转发容器与记录（与终端会话「服务重启即丢」同款语义，但**带跨实例保护**：属于另一个仍活着的服务实例的转发记录与容器不动） |
| 隧道连接断开 | 对应的 `docker exec` 字节泵进程**立即回收**（`BytePump.close()`，按进程组回收），不留僵尸进程与孤儿孙进程 |

---

## 7. `lifecycle.py` —— 生命周期编排

### 数据类

| 名称 | 字段 | 说明 |
|---|---|---|
| `CreateRequest` | `name`、`image`（**必填**）、`mount_declarations=()`、`files=()`、`command=None`、`env={}`、`workdir=None`、`network_name=None`、`image_source="auto"` | 创建入参；**镜像必填**：默认镜像已退役，平台没有兜底镜像；`files` 是文件注入声明（`宿主路径:容器路径`） |
| `CreateResult` | `metadata`、`connection`、`steps` | 创建结果；`steps` 是固定 7 步名称 |
| `ConnectionInfo` | `socket_path`、`container_name`、`exec_command`、`docker_command`、`notes` | 连接方式与命令提示（身份切换前缀与实际执行同源：非 root 是 `sudo -u`，root 是 `setpriv`） |
| `ReclaimPlan` | `sandbox_name`、`items`、`untouched_note`、`user_mounts`、`incomplete` | 删除前的回收清单；`untouched_note` 固定为「用户挂载的宿主机目录不受影响」；依赖容器清单 = 元数据已知列表 ∪ 删除前实时扫描（**转发容器按标签剔除，不算依赖容器**），探测失败时保留旧列表并置 `incomplete=True` |
| `DeleteResult` | `name`、`existed`、`removed`、`failed`、`plan` | 删除结果；沙箱不存在时 `existed=False` 且不抛异常；`removed` 是确实回收掉的资源，`failed` 是尝试过但没成功的条目（带原因） |
| `ProxyRestartResult` | `success`、`ca_changed`、`message`、`reinstalled_users`、`failed_users`、`ca_reinstalled` | 重启结果；`ca_changed` 的口径见 11.5；`ca_reinstalled` 表示合并证书链**确实重装过**（CA 变了但新 CA 读不到时为 `False`，不把未修复报成已修复）；`failed_users` 是重装失败的用户（单个用户失败不阻断其余用户） |

### `SandboxService`

| 方法 | 签名 | 说明 |
|---|---|---|
| 构造 | `SandboxService(config: PlatformConfig \| None = None, privilege: Privilege \| None = None)` | 控制面服务入口 |
| 转发编排 | `forwards -> PortForwardManager` | 端口转发编排入口（能力本体在 `forwarding.py`，见 6ter 节）：删除沙箱时回收转发容器与转发记录，沙箱停止时联动停止转发容器 |
| 查询 | `find(name) -> SandboxMetadata \| None` | 不存在返回 `None`；先过沙箱名校验 |
| 查询 | `get(name) -> SandboxMetadata` | 不存在抛 `NotFoundError`；先过沙箱名校验 |
| 列表 | `list() -> list[SandboxMetadata]` | 尽力刷新运行状态（用户已删 → `deleted`） |
| 创建 | `create(request: CreateRequest) -> CreateResult` | 固定 7 步，任一步失败回滚已完成步骤；同名创建串行化并原子占用名字 |
| 启动 | `start(name: str, *, image_cache_url=None, image_cache_token=None) -> SandboxMetadata` | 复用同一用户、子 ID 段、守护进程单元与已有主容器。仅确认主容器缺失时创建。依赖容器由使用方自行拉起 |
| 关闭 | `stop(name: str, stop_dependencies: bool = True) -> SandboxMetadata` | 停止并保留主容器与可写层。默认尝试停止依赖容器，失败只记 ERROR。联动停止转发容器并保留转发记录 |
| 回收清单 | `reclaim_plan(name: str) -> ReclaimPlan` | 删除前展示用 |
| 删除 | `delete(name: str) -> DeleteResult` | 按固定回收清单回收，幂等 |
| 刷新 | `refresh_injection(name: str, entry_id: str) -> RefreshResult` | 刷新一条注入的托管副本（运行中沙箱，**不停机**）；**只认本实例元数据里已保存的条目标识**（源 / 副本 / 容器目标一律从元数据查得，不接受调用方给路径）；与该沙箱的 `start` / `stop` / `delete` **互斥**（冲突即拒，不排队）；失败抛 `RefreshError`（带 `reason` 分类码，见第 18 章） |
| 宿主镜像 | `list_host_images() -> list[HostImage]` | 实时枚举宿主本地镜像（创建页下拉用）；悬空镜像不进列表 |
| 代理状态 | `proxy_status() -> ProxyStatus` | 代理的容器状态、健康状态、缓存占用、证书就绪与访问地址 |
| 代理重启 | `restart_proxy(timeout: int = 120) -> ProxyRestartResult` | 重启代理并等健康；重启后比对代理 CA 指纹，变了就为已有沙箱用户重装合并 CA 束；`ca_changed` 的口径与 `ca_reinstalled` / `failed_users` 的含义见 11.5 |

### 同名沙箱的互斥与名字占用

同名沙箱的 `create` / `start` / `stop` / `delete` / `refresh_injection` 在进程内**按名串行化**：
并发创建同名沙箱会并行建同一套用户、子 ID 段与容器，后到者的回滚会删掉先到者
已跑起来的沙箱。串行化在核心包内完成（进程内互斥锁字典），命令行与服务端共用。

「占用沙箱名」是原子操作：占位文件 ``<平台数据根>/locks/<沙箱名>.lock`` 用
`O_EXCL` 落（并发时只有一个能占住，另一个直接拿到「沙箱已存在」）。
占位文件在创建失败时回收，创建成功后保留（名字随沙箱一起被占用），
删除沙箱时释放；创建中断留下的残留占位会被下一次创建接管。

### 创建的 7 步与回滚

| 步 | 动作 | 失败回滚 |
|---|---|---|
| ① | 创建专属系统用户 | 删除用户与家目录（**仅本次新建的用户**进回滚清单） |
| ② | 登记子 UID/GID 段 | 清除 `/etc/subuid`、`/etc/subgid` 条目 |
| ③ | 写 systemd 用户单元、开启 linger、启动守护进程 | 停用并删除单元、关闭 linger（回滚动作在写单元后立刻登记） |
| ④ | 解析用户声明挂载（校验宿主路径存在、容器路径绝对、套接字路径不被占用、宿主路径对沙箱用户可见） | 无宿主副作用，无需回滚 |
| ⑤ | 准备镜像与网络，启动沙箱容器（挂载套接字、用户声明挂载与注入文件副本） | 仅按本次 `docker run` 成功返回的完整 ID 回滚容器。无有效 ID 时跳过容器删除。已登记回滚的平台网络独立回收，用户指定网络保留 |
| ⑥ | 写入沙箱元数据 | 删除元数据 |
| ⑦ | 组装连接方式与命令提示 | 无 |

第 ⑤ 步在 `docker run` 前核验**同名容器归属**。已有同名容器时，只有 `sandbox.platform/name`
等于本沙箱名且 `sandbox.platform/managed` 为 `"true"`，才按核验过的完整 ID 删除该容器。
标签不符或无法确认归属时抛 `LifecycleError`「同名容器已被非本平台管理的容器占用」，不删容器，也不执行 `docker run`。

本次新建的平台网络在创建成功后立即登记回滚。已有的平台网络仅在确认无同名容器或已按完整 ID 删除旧容器后才登记回滚。
同名容器归属核验失败时保留已有网络。

创建失败时，平台在回滚第 ① 至 ③ 步前枚举该用户守护进程上的容器（**仅限本次新建的用户**）。
若仍有非本次创建的容器，或无法枚举，记 ERROR 并跳过这三步的回滚，保留用户、家目录、子 UID/GID 段和用户单元。

文件注入是 7 步之外的**旁路一步**（步骤名「注入文件副本」，不进上面的步骤清单）：
排在第 ④ 步之后、第 ⑤ 步之前，把声明的宿主文件复制成沙箱用户家目录里的副本并
只读挂载；它失败时回滚动作是删掉整个暂存目录（**只有真复制了副本才登记**这个
回滚动作：没有副本时删暂存目录会误伤同一账号上上一轮留下的东西）。

启动时先探测同名主容器。已运行则同步实际 ID 和运行状态，直接返回。
其余分支在准备共享代理之前逐条检查注入副本。缺失时抛出
`LifecycleError`，保留原容器，不补建空目录，也不重新复制宿主文件。

### 创建前置：统一镜像代理

创建流程在**任何宿主改动之前**先做代理预检（不计在 7 步里）：

1. `RegistryProxyManager.ensure_running()` —— 幂等拉起代理容器并等健康（首次会拉一次代理镜像）；
2. 健康检查不通过 → 直接抛 `LifecycleError`（步骤名「准备镜像代理」），**不降级直连**；
3. 用户创建之后、守护进程启动之前，把「系统 CA 束 + 代理 CA」合并文件装到沙箱用户家目录
   （`~/.config/sandbox-platform/registry-proxy-ca-bundle.crt`，属主沙箱用户、权限 0644）。

沙箱守护进程的 systemd 单元由此拿到三个代理环境变量与合并 CA 束路径，
沙箱内 `docker pull` 自动经代理并命中缓存。

删除的固定回收清单：**转发容器与转发记录**（平台自建资源，必须排在网络删除之前）→ 沙箱容器与依赖容器 → 网桥网络（仅平台自建）→ 停止并禁用 systemd 用户单元 → 删除用户与家目录 → 回收子 UID/GID 段 → 删除平台元数据。
**用户声明挂载的宿主机目录一律不触碰**（平台不创建、不删除、不修改）。

转发相关的两处兜底（转发侧出错**不中断**沙箱删除/停止）：

- 沙箱停止：转发联动失败只记日志，继续走完停止流程；
- 沙箱删除：转发回收失败进回收清单的 `failed` 列表，其余回收步骤照走。

### 镜像来源：`image_source`

`CreateRequest.image_source` 是**可选**字段，默认 `auto`，命令行不传该字段，**一期行为零变化**。

| 取值 | 语义 | 准备镜像的路径 |
|---|---|---|
| `auto`（默认） | 先走代理，失败再回退宿主 | 沙箱守护进程已有 → 交给沙箱守护进程经统一镜像代理拉取（缓存命中走本地）→ 代理拉取失败且宿主本地有该镜像则由宿主导出注入 → 两条途径都失败直接报错（**不降级直连**） |
| `host` | 强制从宿主导出注入 | 创建沙箱时要求宿主有镜像，否则报 `ImageNotFoundError`。通过 `docker save` → `docker load` 注入，已有时跳过重复注入，不经镜像代理拉取。启动时仅在确认主容器缺失后准备镜像，沙箱守护进程缺少该镜像时才需要宿主副本 |

> `auto` 分支的判定只看「宿主本地有没有这个镜像」，**不再按镜像命名前缀区分**
> 「平台自建镜像」——前缀机制已下线，`sandbox-platform/` 前缀不再有任何特殊含义。
>
> `auto` 的顺序是「先代理、后宿主回退」：一切外部镜像统一经统一镜像代理拉取，
> 宿主上恰好存在的公共镜像也走代理（不绕过代理缓存）；宿主导出注入实际只对
> 本地构建镜像（不在任何仓库）生效——这类镜像代理必然拉不到，只能回退注入。

`host` 模式与 `auto` 模式都在创建第 ⑤ 步准备镜像时执行；`host` 强制从宿主注入，
因此不经镜像代理。该来源随沙箱元数据一起落盘（`SandboxMetadata.image_source`），
`start` 仅在确认同名主容器不存在时按同一来源准备镜像，复用原容器时不更新镜像，
旧的元数据文件没有该字段时按 `auto` 处理。非法取值直接报错，不静默降级。

### 入参校验

| 函数 | 说明 |
|---|---|
| `validate_sandbox_name(name)` | 沙箱名整串匹配（`[a-z0-9][a-z0-9_-]{0,23}`），`find` / `get` / `reclaim_plan` / `create` / `start` / `stop` / `delete` 七个入口统一先校验 |
| `validate_image_name(image)` | 镜像名字符集限制（字母数字与 `. _ - / : @`） |
| `require_image_name(image)` | 镜像名必填校验：缺失或空串直接抛 `ValidationError`（「必须显式指定沙箱镜像（默认镜像已退役）」），再走字符集校验 |
| `validate_network_name(name)` | 网络名字符集限制（字母数字与 `. _ -`） |
| `validate_env_pairs(env)` | 环境变量键白名单 `^[A-Za-z_][A-Za-z0-9_]*$` |
| `validate_image_source(source)` | 镜像来源只允许 `auto` / `host`，创建前干跑校验（非法取值不留下宿主副作用） |
| `validate_system_user_name(name)` | 系统用户名白名单（会进 `sudo -u` 等特权命令） |

---

## 8. `command.py` —— 宿主命令封装

| 函数 | 签名 | 说明 |
|---|---|---|
| 执行 | `run(argv, *, env=None, check=False, timeout=300, cwd=None, stdin_text=None) -> CommandResult` | 超时或命令不存在抛 `CommandError`；日志与异常消息里的命令行用 `shlex.join` 的 shell 引号形式 |

`CommandResult` 字段：`argv`、`returncode`、`stdout`、`stderr`；属性 `ok`、`output`；方法 `raise_for_status()`。

---

## 9. `errors.py` —— 异常

| 异常 | 继承 | 触发场景 |
|---|---|---|
| `SandboxError` | `Exception` | 业务异常基类 |
| `ConfigError` | `SandboxError` | 配置或数据目录不可用 |
| `ValidationError` | `SandboxError` | 沙箱名、挂载声明等输入非法 |
| `NotFoundError` | `SandboxError` | 沙箱不存在 |
| `AlreadyExistsError` | `SandboxError` | 沙箱已存在 |
| `CommandError` | `SandboxError` | 宿主命令失败（带 `argv`、`returncode`、`stdout`、`stderr`） |
| `ImageError` | `SandboxError` | 镜像不可用（导出注入失败等） |
| `ImageNotFoundError` | `ImageError` | 宿主与沙箱守护进程都没有该镜像（用户侧错误：服务层映射成 400） |
| `ProxyError` | `SandboxError` | 统一镜像代理不可用（CA 不可读、合并 CA 束装不上等） |
| `LifecycleError` | `SandboxError` | 生命周期步骤失败（带 `step`、`cause`） |
| `ForwardError` | `SandboxError` | 端口转发链路跑不起来（见下） |

> **`ForwardError` 的语义**（与 `NotFoundError`「对象不存在」、`ValidationError`「入参非法」
> 分开）：转发链路本身不成立——**沙箱已停止**（先启动沙箱）、**沙箱网络不存在**、
> **镜像拉不到**、**转发容器起不来**、**容器名与现有非平台容器重名**（平台不删用户的
> 同名容器）、**沙箱守护进程不可达**（探测失败）。
>
> 服务端映射（三期任务 05 已落地，见第 15 章）：这几类基本都是**冲突类**（409）
> 或**依赖缺失**（502/503），而不是入参错误（400）——`沙箱已停止` / `容器名冲突` → 409；
> `网络不存在` → 502；`镜像拉不到` / `启动失败` / `守护进程不可达` → 503。
> 判定按核心包的**固定措辞**进行（服务端的 `classify_forward_error`）：措辞变更时
> 必须同步那张映射表。
>
> **响应只给固定文案**：转发链路的 `detail`（与隧道错误帧）是**固定串**
> （见 15.3 的表），核心异常原文（容器客户端输出、宿主绝对路径、多行文本）
> **只进日志**，不回显。服务端**不再按措辞截取原文**取主干——截取对没有括号的
> 原文（容器客户端的多行输出）完全失效，会把整段原文回显出去。

---

## 10. 与命令行的对应关系

| 命令 | 调用的核心接口 |
|---|---|
| `create` | `SandboxService.create` |
| `start` | `SandboxService.start` |
| `stop` | `SandboxService.stop`（`--keep-dependencies` 对应 `stop_dependencies=False`） |
| `delete` | `SandboxService.reclaim_plan` + `SandboxService.delete` |
| `list` | `SandboxService.list` |

二期把 `SandboxService` 的方法映射为 HTTP 路由时，请求体可直接用 `CreateRequest`，响应体可用 `CreateResult`、`SandboxMetadata`、`ReclaimPlan`、`DeleteResult`。

---

## 11. 二期 HTTP 接口

服务端包 `sandbox_console`（FastAPI，独立 Python 包，位于 `apps/web/backend/`）把上面的核心接口暴露为 HTTP 路由。
**命令行与服务端共用同一 `SandboxService`，行为等价**：服务层只做编排与转译，
不重复实现任何生命周期逻辑，宿主交互仍收敛在 `daemon.py` / `images.py` / `proxy.py` 内。

| 项 | 值 |
|---|---|
| 前缀 | `/api` |
| 启动入口 | `uv run --project apps/web/backend python -m sandbox_console` |
| 监听地址 | 默认 `127.0.0.1:8000`，用 `SANDBOX_CONSOLE_HOST` / `SANDBOX_CONSOLE_PORT` 覆盖；非回环地址启动时打醒目告警（口径：**已启用令牌认证**，但令牌是单一凭据） |
| 前端托管 | 开发默认未设置 `SANDBOX_CONSOLE_DIST`，纯 API（`/` 返回 404）；安装器启用网页时设置该变量，同一端口提供静态前端与 `/api`。v0.7.0 已于 2026-12-21 发布；Linux 安装默认 `--web-ui on`，支持 `--web-ui on|off`。前端产物在入口页注入自托管标记，不注入凭据 |

| 接口文档 | `/docs` 与 `/openapi.json` **默认关闭**；用 `SANDBOX_CONSOLE_DOCS=1` 显式开启（接口清单不外泄）。**开启后 `/docs` 与 `/openapi.json` 不受令牌保护**（中间件只拦 `/api` 前缀），仅限本机排查时临时开启，排查完关掉 |
| 错误响应体 | 统一 `{"detail": "中文消息"}`；400 / 404 / 409 保留平台异常原文，500 只给固定文案（原文只进日志） |
| 鉴权 | **全部 `/api`（含终端 WebSocket）受访问令牌保护**；`/api/health` **不豁免**；详见第 14 章 |
| 跨源 | **CORS 放行任意来源**（响应头 `Access-Control-Allow-Origin: *`）；WebSocket 握手**不再校验 `Origin`**——准入边界只有令牌与票据（2026-11-03 用户决策，详见 14.4） |

创建接口支持两类路径声明：**挂载**（`mounts`，平台不处置宿主目录）与
**文件注入**（`files`，平台把宿主文件复制一份再只读挂进容器）。注入副本落在
沙箱用户家目录内的暂存目录 `.sandbox-files`，**随沙箱删除时家目录回收一起消失**；
复制是**创建时快照**，宿主原件之后的变更不回灌到沙箱（原件本身零接触）。

**注入源的可见范围（信任边界）**：

- 注入源由平台**以特权身份读取**（复制动作走特权通道）：控制台 / 命令行的调用者
  被视为平台受信主体，**文件注入不提供跨账号隔离**；
- 源路径不得位于**任何沙箱用户家目录**内（含目标沙箱自己的家目录）：命中即 400，
  文案为「注入的宿主路径落在沙箱用户家目录内，不允许注入：{路径}（含本次沙箱自己的家目录）」；
- 源路径同样不得命中宿主敏感清单（`/etc` `/proc` `/root` 等、平台数据根、宿主
  Docker 套接字），且**词法归一化 + 解析后真实路径双重校验**
  （`/tmp/../etc/passwd`、`//etc/shadow`、以及中间路径段是符号链接的情形都绕不过去）。


### 11.1 路由表

| 方法 | 路径 | 请求体 | 响应体 | 对应的核心接口 |
|---|---|---|---|---|
| GET | `/api/health` | — | 服务自检（版本、数据根是否就绪） | — |
| POST | `/api/auth/ticket` | —（`Authorization: Bearer <令牌>`，**受令牌保护**） | `{"ticket": "...", "expires_in": 30}` | 一次性票据（见第 14 章；30 秒有效、用过即废） |
| POST | `/api/sandboxes` | `CreateSandboxRequest` | 201 + `CreateSandboxResponse` | `SandboxService.create` |
| GET | `/api/sandboxes` | — | `SandboxSummary[]` | `SandboxService.list` |
| GET | `/api/sandboxes/{name}` | — | `SandboxDetail` | `SandboxService.get` |
| POST | `/api/sandboxes/{name}/start` | — | `SandboxDetail` | `SandboxService.start` 幂等复用同名主容器，仅确认缺失时新建 |
| POST | `/api/sandboxes/{name}/stop` | `StopSandboxRequest`（可省略） | `SandboxDetail` | `SandboxService.stop` 保留主容器、ID 和可写层 |
| GET | `/api/sandboxes/{name}/reclaim` | — | `ReclaimPlanModel`（沙箱不存在 → 404） | `SandboxService.reclaim_plan` |
| DELETE | `/api/sandboxes/{name}` | — | `DeleteSandboxResponse` | `SandboxService.delete` |
| POST | `/api/sandboxes/{name}/injections/{entry_id}/refresh` | **只有条目标识**（路径参数）；**不接受查询参数、不接受请求体** | **204 无内容** | 注入副本刷新（见第 18 章） |
| GET | `/api/images` | — | `HostImageModel[]` | `SandboxService.list_host_images` |
| GET | `/api/proxy/status` | — | `ProxyStatusModel` | `SandboxService.proxy_status` |
| POST | `/api/proxy/restart` | — | `ProxyRestartModel` | `SandboxService.restart_proxy` |
| POST | `/api/terminal/sessions` | `TerminalSessionCreateRequest` | 201 + `TerminalSessionResponse` | 终端会话管理器（见第 12 节） |
| GET | `/api/terminal/sessions` | 查询参数 `sandbox`（可选） | `TerminalSessionModel[]` | 终端会话管理器（见第 12 节） |
| DELETE | `/api/terminal/sessions/{session_id}` | — | `TerminalSessionDeleteResponse` | 终端会话管理器（见第 12 节） |
| WS | `/api/terminal/sessions/{session_id}` | 帧协议见 12.3 | 二进制帧 + 文本帧 | 终端会话管理器（见第 12 节） |
| POST | `/api/voice/stt` | `accountId`、`token`、`audioBase64`、`language`（可选） | 200 成功文本或对应错误码 | 自托管 BYOK 语音转写；由本实例后端代发 Cloudflare 官方 API |
| POST | `/api/voice/verify` | `accountId`、`token` | 200 成功状态或对应错误码 | 自托管 BYOK 凭据校验；由本实例后端代发 Cloudflare 官方 API |
| GET / POST / DELETE | `/api/templates`、`/api/templates/{id}/rename` | `TemplateCreateRequest` / `TemplateRenameRequest` | `TemplateResponse[]` / `TemplateResponse` / `TemplateDeleteResponse` | 启动模板（见第 13 节） |
| POST | `/api/sandboxes/{name}/files/upload` | **raw body**（`application/octet-stream`，**流式读**，无 multipart） | `FileUploadResponse` | 运行期文件传输（见第 16 章） |
| GET | `/api/sandboxes/{name}/files/download` | 查询参数 `path` | `StreamingResponse`（字节流 + `Content-Disposition`） | 运行期文件传输（见第 16 章） |
| GET | `/api/sandboxes/{name}/files/read` | 查询参数 `path`、`max_bytes`（可选） | `StreamingResponse`（字节流 + `X-File-*` 元信息响应头） | 运行期文件传输（见第 16 章） |
| GET | `/api/sandboxes/{name}/files/list` | 查询参数 `path` | `FileListEntry[]`（裸数组） | 运行期文件传输（见第 16 章） |
| GET | `/api/proxy/cache/images` | 查询参数 `format`（`json` \| `text`，缺省 `json`）、`tags=only`（tag-only 过滤，选填） | `CacheScanResult` 载荷（json）/ 预渲染文本（text；tags=only 时为 docker images 风格表格） | 镜像缓存清单（见第 17 章） |

> 三期新增的**端口转发接口**（三条 REST + 隧道 WebSocket）见**第 15 章**；
> **注入副本刷新端点**（`POST …/injections/{entry_id}/refresh`）见**第 18 章**；
> 运行期文件传输的**四个端点**（上传 / 下载 / 只读读取 / 目录列表）见**第 16 章**；
> **镜像缓存清单端点**（json / text 两格式 + 双凭据鉴权矩阵）见**第 17 章**。

### 11.2 请求字段

`CreateSandboxRequest`：

| 字段 | 类型 | 默认值 | 说明 |
|---|---|---|---|
| `name` | `str` | 必填 | 沙箱名，走一期白名单校验 |
| `image` | `str` | 必填 | 沙箱镜像（**必须显式指定**：默认镜像已退役，平台无兜底镜像）；缺失回 422 |
| `image_source` | `"auto" \| "host"` | `auto` | `auto`（先经镜像代理拉取，失败再回退宿主副本注入）/ `host`（强制从宿主注入，不经镜像代理）；只允许这两个取值 |
| `mounts` | `list[str]` | `[]` | 用户声明挂载，格式 `宿主路径:容器路径[:ro]`；平台不创建也不删除宿主目录 |
| `files` | `list[str]` | `[]` | 注入文件声明，格式 `宿主路径:容器路径`（固定两段，无读写标记）；平台复制到沙箱用户家目录后以只读方式挂进容器，原件零接触 |
| `command` | `str \| list[str] \| null` | `null` | 容器启动命令；给字符串时按 shell 引号规则切分，与命令行一致（引号不配对 → 400） |
| `env` | `dict[str, str]` | `{}` | 容器环境变量，键名走白名单校验 |
| `workdir` | `str \| null` | `null` | 容器工作目录 |
| `network` | `str \| null` | `null` | 网桥网络名，缺省 `<沙箱名>-net`；用户指定的网络平台只接入不回收 |

两个请求模型都开了 `extra="forbid"`：拼错的字段名直接 400，不静默忽略。

`StopSandboxRequest`：

| 字段 | 类型 | 默认值 | 说明 |
|---|---|---|---|
| `stop_dependencies` | `bool` | `true` | 是否一并停止依赖容器（对应命令行 `--keep-dependencies` 的反面） |

**主容器启停**

沙箱不存在时返回 404。对于已有沙箱，`start` 先确保专属守护进程可用。若需启动守护进程，先安装本地合并 CA 束。随后按名称严格探测主容器的完整 ID 和运行状态，任何启动分支都不删除已有主容器。

| 实测主容器状态 | `start` 的处理 |
|---|---|
| 已运行 | 同步实际 ID 和 `running`，幂等返回。跳过注入副本检查、共享代理、镜像和网络准备 |
| 已停止 | 先检查注入副本，再确保共享代理就绪，执行 `docker start <完整 ID>`。沿用原镜像、挂载、环境变量和可写层 |
| 明确不存在 | 先检查注入副本，再确保共享代理就绪，准备镜像与网络，按已保存的声明执行 `docker run`。新容器无法恢复原可写层 |

平台仅在新建主容器时注入环境变量。复用时不会因配置变化重建，也不会补齐或刷新缓存凭据。删除沙箱或在平台之外删除容器会丢失容器内未挂载的文件，用户声明的宿主挂载源不受影响。

`stop` 只对运行中的主容器执行 `docker stop <完整 ID>`。已停止或确认缺失时跳过主容器停止命令。默认尝试一并停止依赖容器，探测或停止失败记 `ERROR` 并继续处理，不改变 REST 成功结果。`stop_dependencies=false` 跳过依赖停止。转发容器仍联动停止，记录保留。

- Docker 不可达、权限不足或输出无法解析均报错。平台检查建网和启停命令结果，操作后按名称复查。原地启停核对首次探测的 ID，新建核对 `docker run` 返回的完整 ID。同名容器被替换、启动后未运行或停止后仍运行均报错。`LifecycleError` 按 11.4 返回 500。
- 首次探测就纠正过期元数据。命令失败后尽量复查，复查失败时保留最后确认的状态。确认缺失记为 `stopped` 并保留最后已知 ID。

### 11.3 响应字段

| 模型 | 字段 | 说明 |
|---|---|---|
| `SandboxSummary` | `name`、`state`、`state_label`、`image`、`created_at` | 列表项：名字 / 状态 / 镜像 / 创建时间 |
| `SandboxDetail` | `name`、`state`、`state_label`、`image`、`image_source`、`created_at`、`updated_at`、`system_user`、`uid`、`gid`、`home`、`subid_start`、`subid_length`、`socket_path`、`socket_mount_path`、`container_name`、`container_id`、`network_name`、`network_owned`、`unit_path`、`mounts`、`files`、`injections`、`dependency_containers`、`command`、`env`、`workdir` | 单个沙箱的完整信息（取自 `SandboxMetadata`）；**`env` 只回键名，值固定 `***`**（环境变量里常有凭据）；**`files` 是注入文件的只读副本挂载**（结构同 `mounts`，单列不进 `mounts`），没有注入声明时返回空列表；**`injections` 是注入声明清单**（**additive**，见 18.3；旧实例为空列表） |
| `InjectionInfo` | `entry_id`、`source_path`、`container_path`、`kind`、`read_only`、`can_refresh` | 注入声明清单里的一条（**只暴露元数据**：无托管副本内部路径、无 inode、无正文）；`can_refresh` 表示当前沙箱状态下这条**能否刷新**（见 18.3） |
| `CreateSandboxResponse` | `metadata`、`connection`、`steps` | 创建结果：`steps` 是固定 7 步名称，`connection` 含套接字路径与进入沙箱的命令提示 |
| `ReclaimPlanModel` | `sandbox_name`、`items`、`untouched_note`、`user_mounts`、`incomplete` | 删除前的回收清单；`untouched_note` 固定为「用户挂载的宿主机目录不受影响」；`incomplete` 表示依赖容器清单可能不完整 |
| `DeleteSandboxResponse` | `name`、`existed`、`removed`、`failed`、`plan` | 删除结果；`removed` 是确实回收掉的资源，`failed` 是尝试过但没成功的条目 |
| `HealthResponse` | `status`、`version`、`data_root_configured` | 服务自检；**不回显宿主平台数据根的绝对路径**，只给「数据根是否就绪」 |
| `HostImageModel` | `reference`、`image_id`、`size_bytes`、`created_at` | 宿主本地镜像项：`reference` 是 `仓库:标签` 形式的镜像引用，`size_bytes` 是体积（字节），`created_at` 是创建时间；悬空镜像不进列表 |
| `ProxyContainerStatusModel` | `exists`、`running` | 代理容器是否存在 / 是否运行中 |
| `ProxyStatusModel` | `container`、`healthy`、`tcp_ok`、`ca_fetchable`、`detail`、`cache_size_bytes`、`certificate_ready`、`proxy_url` | 代理状态：容器运行状态、健康状态（端口可连 / 能取到证书 / 明细）、缓存目录占用字节数、代理 CA 证书就绪状态、代理访问地址；**代理没起来不是错误**：如实回报「不健康」与明细（明细区分「容器不存在」「容器未运行」「端口不通」），不报 4xx / 500 |
| `ProxyRestartModel` | `ProxyStatusModel` 的全部字段 + `restarted`、`ca_changed`、`ca_reinstalled`、`message`、`reinstalled_users`、`failed_users` | 重启代理的结果；`restarted` 表示重启后已通过健康检查，`ca_changed` 表示代理 CA 指纹与重启前不一致，`ca_reinstalled` 表示合并证书链确实重装过（未重装时为 `false`），`reinstalled_users` 是因此重装了合并 CA 束的沙箱用户，`failed_users` 是重装失败的用户 |

### 11.4 错误码映射

| 场景 | 状态码 | 响应体 |
|---|---|---|
| 缺必填的 `image` 字段（默认镜像已退役后的硬性要求） | 422 | `{"detail": "请求参数不合法：image（必填：默认镜像已退役，必须显式指定沙箱镜像）"}` |
| `image` 传空串、纯空白串或 null（与缺失同义） | 422 | 同上（都归入「必须显式指定沙箱镜像」语义） |
| `image` 与 `name` 同时缺失 | 422 | `{"detail": "请求参数不合法：name（必填）；image（必填：默认镜像已退役，必须显式指定沙箱镜像）"}` |
| 入参非法（沙箱名、镜像名、挂载声明、镜像来源等） | 400 | `{"detail": "平台异常原文"}` |
| `files` 声明非法（格式错、敏感路径、符号链接、宿主路径不存在、重复声明、撞挂载点、落在任何沙箱用户家目录内） | 400 | `{"detail": "平台异常原文"}` |
| 请求体不合法（缺字段、类型不对、多余字段） | 400 | `{"detail": "请求参数不合法：字段（原因）"}` |
| 宿主与沙箱守护进程都没有该镜像（`image_source=host`） | 400 | `{"detail": "平台异常原文"}` |
| 沙箱不存在 | 404 | `{"detail": "平台异常原文"}` |
| 接口不存在 | 404 | `{"detail": "接口不存在：METHOD /path"}` |
| 沙箱已存在 | 409 | `{"detail": "平台异常原文"}` |
| 其余平台异常（代理不可达、生命周期步骤失败、宿主命令失败、镜像注入失败等） | 500 | `{"detail": "平台内部错误，请查看服务日志"}` |

映射在服务层统一完成：平台异常不吞。
500 分支**不回显异常原文**（原文可能带宿主绝对路径与特权命令行），只进日志。

### 11.5 镜像代理接口的口径

| 项 | 口径 |
|---|---|
| 代理不可达不降级 | 创建沙箱、启动已停止的主容器或补建缺失的主容器都要求代理就绪，失败时不降级直连。已运行的主容器幂等返回，跳过代理检查。`POST /api/proxy/restart` 失败时报告 `restarted=false` |
| 代理没起来不是接口错误 | `GET /api/proxy/status` 如实回报「不健康」与明细（`healthy=false`、`detail` 给出原因），不报 4xx / 500；状态查询永不抛异常（宿主命令失败、超时、证书读不出来都降级成不健康 + 明细） |
| 重启失败的返回方式 | `POST /api/proxy/restart` 仍返回 200，用 `restarted=false` 与 `message` 说明结果；失败原因（宿主命令原文）只进服务日志，不回显到响应。失败分支的 `message` 会追加 CA 状态说明（CA 变了但证书链未重装） |
| CA 指纹变化 | 重启后比对代理 CA 指纹；指纹与重启前不一致时自动为已有沙箱用户重装合并 CA 束（复用 `install_ca_bundle`），并回传 `ca_changed=true` 与 `reinstalled_users` |
| CA 指纹的口径 | `ca_changed = bool(变更前) and bool(变更后) and 变更前 != 变更后`：**变更前后都读得到证书**才算「变了」。读不到（空串）不等于变了——CA 首次生成不会被误报成「CA 已变更」。指纹对内容做**空白归一化**后哈希，换行与缩进差异不算变更 |
| 不把未修复报成已修复 | 另有 `ca_reinstalled` 字段：CA 变了但新 CA 读不到（或合并证书链没装上）时为 `false`，`message` 如实说「CA 指纹已变更，但新 CA 读取失败，未能重装合并证书链」。重装失败的用户进 `failed_users`，单个用户失败不阻断其余用户 |
| 代理锁语义 | 创建流程与重启共用同一把文件锁（`<平台数据根>/locks/registry-proxy.lock`）：**创建流程会阻塞等待代理锁，重启结束后再判定可达性**（不是看到「代理不可达」就直接失败）。`docker restart` 的超时跟 `restart(timeout)` 参数挂钩（取 `min(timeout, 120)`），不写死 |
| 缓存只增不减 | **不提供任何清理代理缓存的接口**：缓存目录只增不减，`GET /api/proxy/status` 只展示占用字节数 |
| 不做远程拉取 | **不提供网页拉取镜像的接口**：`GET /api/images` 只实时枚举宿主本地镜像（含用户本地构建、任何仓库都没有的镜像），创建沙箱时只从这份列表里选 |

> **特权端点的风险说明（已收窄）**：`POST /api/proxy/restart` 能打断正在拉镜像的沙箱（代理不可达会影响创建和需要实际启动容器的请求）。三期起它不再是「未认证的特权端点」——**全部 `/api` 都受令牌保护**（见第 14 章）。但令牌是**单一凭据**：拿到它即拥有平台的全部能力。回环这一跳没有网络边界保护（本机任意进程都能连上端口），但接口仍要求令牌；令牌是唯一准入门槛。


---

## 12. 网页终端接口与 WebSocket 协议

网页终端 = 容器内一个带真实 TTY 的交互式进程 + 宿主侧一个伪终端 + 一条 WebSocket 桥接。
服务层只做编排：伪终端分配与特权命令构造在核心包 `daemon.py`，会话元数据落盘在
`sandbox_console/sessions.py`，会话承载与输出缓冲在
`sandbox_console/terminal.py`，路由在 `sandbox_console/routes/terminal.py`。

### 12.1 路由表

| 方法 | 路径 | 入参 | 出参 | 说明 |
|---|---|---|---|---|
| POST | `/api/terminal/sessions` | `TerminalSessionCreateRequest` | 201 + `TerminalSessionResponse` | 新建终端会话（沙箱内起一个交互式 shell） |
| GET | `/api/terminal/sessions` | 查询参数 `sandbox`（可选） | `TerminalSessionModel[]` | 列出会话；给了沙箱名则只列该沙箱的会话，缺省列全部 |
| DELETE | `/api/terminal/sessions/{session_id}` | — | `TerminalSessionDeleteResponse` | 删除会话（会话不存在或标识非法 → 404） |
| WS | `/api/terminal/sessions/{session_id}` | 见 12.3 帧协议（**握手需带 `?ticket=` 一次性票据**） | 二进制帧 + 文本帧 | 附着到已有会话（先回放缓冲再接实时流） |

### 12.2 请求与响应字段

`TerminalSessionCreateRequest`：

| 字段 | 类型 | 默认值 | 说明 |
|---|---|---|---|
| `sandbox` | `str` | 必填 | 沙箱名，走一期白名单校验 |
| `cols` | `int` | `80` | 初始窗口宽度（列），取值 1~1000 |
| `rows` | `int` | `24` | 初始窗口高度（行），取值 1~1000 |

`TerminalSessionResponse`（新建结果）：

| 字段 | 说明 |
|---|---|
| `session_id` | 会话标识（重连时带回这个标识） |
| `sandbox` / `container_name` | 所属沙箱名与容器名 |
| `cols` / `rows` | 初始窗口大小 |
| `state` | 会话状态（`running` / `exited`） |
| `created_at` | 创建时间 |

`TerminalSessionModel`（会话表一行，字段与落盘文件一致）：

| 字段 | 说明 |
|---|---|
| `session_id` | 会话标识 |
| `sandbox_name` / `container_name` / `system_user` | 所属沙箱、容器名、执行身份 |
| `created_at` | 创建时间 |
| `last_attached_at` | 最近一次**附着**的时间（断开不改它）。**仅供展示**：平台不再基于它做自动回收 |
| `state` | `running` / `exited` / `orphaned` |
| `exit_code` | 终端进程退出码（未退出为空） |
| `exit_reason` | 会话结束的原因（未结束为空）：`exited` = 容器内进程自己退出；`closed_by_user` = 用户主动关闭；`shutdown` = 服务退出兜底 |
| `pid` | 宿主侧 exec 进程号（服务重启后据此清理遗留进程） |
| `cols` / `rows` | 最近一次窗口大小 |
| `attached_count` | 当前附着的浏览器连接数 |
| `host_pid` | 建会话的服务进程号（启动清理时用来识别「这条记录是不是另一个实例的」） |

`TerminalSessionDeleteResponse`（删除会话的结果）：

| 字段 | 说明 |
|---|---|
| `session_id` | 被移除的会话标识 |
| `state` | 移除前的会话状态（`running` / `exited`） |
| `closed` | 关闭流程是否走完：运行中的会话走完整关闭（宿主伪终端已终止、容器内按会话标识清过进程树）、已退出的会话走完收尾（回收伪终端文件描述符、顺带清一次容器内残留进程树）时为 `true`；关闭流程中途出错时为 `false`（**记录已删，但关闭流程未走完**） |
| `removed` | 会话记录文件是否确实删掉了 |

### 12.2bis 删除会话的口径

| 场景 | 行为 |
|---|---|
| 运行中的会话 | 先走完整关闭流程（终止宿主伪终端、容器内按会话标识清进程树、状态落盘），再删会话记录；两件事都做完才回 200 |
| 已退出 / 孤儿的会话 | **不重复终止进程**（进程早没了），但仍走一次收尾：回收伪终端文件描述符，并顺带清一次容器内可能残留的进程树，再删会话记录 |
| 关闭流程中途出错 | 记录**照删**（留着会让用户以为没删掉），接口仍回 200；响应里 `closed` 为 `false`（记录已删，但关闭流程未走完），异常只进服务端日志 |
| 附着中的浏览器连接 | 走**既有的退出帧路径**：服务端发 `exit` 帧后断开连接，浏览器据此收尾。结束标记在关闭流程**一开始**就发（不等容器内清理跑完），浏览器的等待时间不被清理耗时绑住。退出帧带 `reason=closed_by_user`，客户端据此提示「成功关闭」而不是「异常结束」 |
| 会话不存在 / 标识非法 | 回 404，`detail` 固定为「终端会话不存在或已失效」（**不回显**用户输入的会话标识）；标识不是 16 位十六进制时直接按不存在处理 |
| 已退出的会话的自动清理 | **不做**：已退出的会话不做任何自动清理，保留在列表里等用户手动删 |
| 空闲回收 | **不做**：没有「空闲超时自动收走」这回事。无附着、长时间没人用的会话一直留着，直到用户删除、容器内进程自己退出，或沙箱被删 |

**会话只有三种用户可感知的结束方式**：用户主动删除（`DELETE`）、容器内进程自己
退出或崩溃、沙箱删除（容器销毁连带容器内的 exec 进程一起死，走 `exited` 路径）。
另有**服务退出兜底**（`shutdown`，见 12.4 的「服务退出」一行）：那是平台自己收尾时
写下的原因，不算用户可感知的结束方式。

**沙箱删除的退出表现属预期**：沙箱被删时容器内的 exec 进程一起死，走的是进程退出
路径（`exited`），退出码**通常非 0**。前端因此会提示「终端会话异常结束（退出码 N）」
——那是沙箱被删的正常表现，不是平台故障。

**已退出的会话也占名额**：它们不自动清理，要腾位置得手动删（见 12.4 的「会话数
超限」一行）；落盘的记录文件留到下一次服务启动时随遗留记录一起清掉。

**服务重启作废全部会话**：宿主侧伪终端与容器内进程都不再受管，启动清扫把遗留
记录标记为 `orphaned` 后按记录里的进程号与会话标识收尾（见 12.4）。

### 12.3 WebSocket 帧协议

| 方向 | 帧类型 | 载荷 | 说明 |
|---|---|---|---|
| 客户端 → 服务端 | 二进制 | 终端输入字节 | 原样写进容器内的 TTY |
| 客户端 → 服务端 | 文本 | `{"type":"attach","cols":..,"rows":..}` | **握手帧，必须是第一个控制帧**：报客户端自己的窗口大小。服务端据此把会话（伪终端 + 终端模拟器）对齐到该尺寸，再导出屏幕快照 |
| 客户端 → 服务端 | 文本 | `{"type":"resize","cols":..,"rows":..}` | 同步窗口大小（设置宿主伪终端窗口大小，容器内 TTY 随之更新）。**同尺寸直接忽略**（不发 SIGWINCH：同尺寸的 resize 不产生任何输出） |
| 服务端 → 客户端 | 二进制 | 终端输出字节 | 容器内进程的输出 |
| 服务端 → 客户端 | 文本 | `{"type":"hello","session_id":..,"sandbox":..,"cols":..,"rows":..}` | 附着成功，回当前窗口大小 |
| 服务端 → 客户端 | 文本 | `{"type":"snapshot","part":i,"parts":n,"data":"<base64>","cols":..,"rows":..,"pwd":..}` | **屏幕快照**：VT 恢复流（当前画面 + 光标 + 终端模式）分片下发，`data` 是 base64。分片按 **48 KiB 原文**切（base64 后约 64 KiB，不越中间代理的单帧上限），`part` 从 0 起、`parts` 是总片数，`cols`/`rows` 是这份快照的几何（重放端必须与它一致），`pwd` 是最近一条 OSC 1337 载荷（可空） |
| 服务端 → 客户端 | 文本 | `{"type":"exit","code":n,"reason":".."}` | 容器内进程已退出，`code` 是退出码；`reason` 是结束原因（`exited` 容器内进程自己退出 / `closed_by_user` 用户主动关闭 / `shutdown` 服务退出兜底，可能为空） |
| 服务端 → 客户端 | 文本 | `{"type":"error","message":".."}` | 指令非法、会话不存在，或输入被截断（待发输入超过 1 MiB 上限，丢的是最新的字节） |

握手与时序：

1. 浏览器先用 `POST /api/auth/ticket`（带 `Authorization: Bearer <令牌>`）换一张
   **一次性票据**（浏览器 `WebSocket` API 不能设自定义头，见第 14 章）；
2. 浏览器连上 `WS /api/terminal/sessions/{session_id}?ticket=<票据>`，同时带自身
   `Origin`（**服务端不再校验来源**，2026-11-03 用户决策）；
3. 服务端校验票据（**校验即作废**），过了才 `accept`；不过就
   **握手在 accept 前被拒**——生产环境（uvicorn）对客户端表现为 HTTP 403、
   关闭码不送达；TestClient 下表现为 `WebSocketDisconnect(1008)`，属测试语义；
4. 服务端先登记附着（连接数加一），再回 `hello`（带当前会话尺寸）；
5. 服务端**等客户端的 `attach` 帧**（最多 1 秒，见下面的兼容口径）：
   - 收到 ⇒ 客户端尺寸与会话尺寸不同时，服务端先把会话（伪终端 + 终端模拟器）
     改成客户端尺寸，再等输出静默一小会儿（0.12 秒静默窗口 / 0.8 秒上限，
     让容器内的程序把重绘做完），然后取**现场快照**；
   - 超时（客户端没发 attach）⇒ 判定为**旧客户端**，走环形缓冲回放路径
     （不发 `snapshot` 帧）；
6. 快照下发：模拟器可用时按 **48 KiB 原文**分片、base64 装在 `snapshot` 文本帧里
   （base64 后约 64 KiB）；模拟器不可用（降级）或旧客户端时，把环形缓冲里的
   历史输出作为二进制帧**回放**（单帧不超过 64 KiB 原文，超出就切多帧）；
7. **attach 迟到**（第 5 步超时之后才到的那一帧）：服务端**不丢弃**它——
   按该尺寸 resize → 等输出静默 → 从模拟器取一次快照 → 按同样的分片口径
   **补发** `snapshot` 帧。**不新开输出流**（沿用已开的那条：两条流会把同一块
   输出投递两遍）。丢弃的后果是新前端只拿到历史回放（探测被新实例再答一遍，
   乱码复发）且毫不知情；
8. 之后接实时流（二进制帧）；
9. 浏览器断开：容器内进程不退出，输出继续写进环形缓冲**并**继续喂给终端
   模拟器，重连同一 `session_id` 即可恢复现场；
10. 服务重启：全部会话失效（见 12.4），旧 `session_id` 不可再附着。

**兼容口径**：

| 组合 | 行为 |
|---|---|
| 新前端 ↔ 新后端 | 走 `attach` + `snapshot`：按快照恢复画面与终端模式（鼠标上报 / 焦点上报 / 括号粘贴 / 备用屏），不再回放历史字节 |
| 旧前端 ↔ 新后端 | 旧前端不发 `attach` ⇒ 服务端等满 1 秒后回退到环形缓冲回放（历史字节照旧，功能不崩，只是少了快照恢复） |
| 新前端 ↔ 旧后端 | 旧后端不认 `attach`，回一条「无法识别的终端指令：attach」错误帧；新前端**静默豁免**（不弹提示、不改状态），并补发一帧 `resize` 让旧后端正常同步尺寸。旧后端不发 `snapshot`，前端只是少了一份快照（历史照旧回放） |
| 旧前端 ↔ 旧后端 | 不受影响 |

### 12.3bis 终端模拟器（服务端常驻）

服务进程内为**每个终端会话常驻一份终端模拟器**（`sandbox_console/emulator.py`，
底座是 pyghostty 0.1.4 的进程内 VT 模拟器）：

- **并行喂**：容器内的输出边写环形缓冲边喂给模拟器；模拟器与伪终端的**几何必须
  一致**（恢复流按字面换行相对定位，两边尺寸不一致画面就错位），所以 resize 时
  两者一起改，模拟器改不动就两边都不改，伪终端改不动就**回滚模拟器**（模拟器 /
  伪终端 / 会话记录三者要么一起新、要么一起旧，不留半套几何）；
- **快照**：附着时把「当前画面 + 光标 + 终端模式」导成一份 VT 恢复流下发。
  快照**不是历史回放**——历史字节里有终端探测（kitty 键盘查询、DA1、主题色
  查询），回放历史时新建的 xterm 实例会把这些探测**再答一遍**，应答经 WS 写进
  PTY 输入（程序退出后 shell 把应答当键盘输入回显成乱码）；快照里只有画面与
  模式，没有探测 ⇒ 不会再有应答；
- **不外发应答**：模拟器自己产生的探测应答**静默丢弃**（不注册应答回调）——
  一旦转发出去，历史里的探测就会被再应答；
- **降级**：pyghostty 装不上（只有 wheel：glibc Linux x86_64/aarch64 + macOS、
  无 sdist）时整条能力缺失，服务端退回环形缓冲回放（功能不崩、少一点历史）。
  也可用环境变量 `SANDBOX_TERMINAL_EMULATOR=0`（或 `off` / `false`）显式关掉。

### 12.4 终端会话表

会话表落在 `<平台数据根>/terminal-sessions/<session_id>.json`，字段见 12.2 的
`TerminalSessionModel`。会话创建、退出、附着、断开、窗口大小变更五个时机落盘；
落盘走后台线程的合并写（窗口大小抖动这类高频变更在合并窗口内只写一次），
事件循环线程不做文件 I/O。

| 场景 | 行为 |
|---|---|
| 服务启动 | 全部遗留记录标记为 `orphaned`，按记录的 `pid` 终止遗留 exec 进程（**仅当该进程命令行含本次会话标识时才终止**，避免误杀被复用的进程号），再按同一个标识把容器内残留的 shell 收掉（杀宿主侧 exec 客户端收不掉容器内进程），随后删除记录文件。容器已被删除时静默跳过 |
| 服务启动（多实例） | 记录的 `host_pid` 不是本进程且那个进程号还活着时**跳过清理**：那是另一个实例正在用的会话 |
| 服务退出 | 关闭全部会话：容器内进程一并收掉（宿主侧 exec 进程终止 + 容器内按标识清理） |
| 会话数超限 | 全部会话达 20 个、或单沙箱达 5 个时，`POST /api/terminal/sessions` 回 400，不创建会话（上限可用环境变量 `SANDBOX_TERMINAL_MAX_SESSIONS` / `SANDBOX_TERMINAL_MAX_SESSIONS_PER_SANDBOX` 覆盖）。**已退出的会话也占名额**（它们不做自动清理），要腾位置就手动删掉。错误文案带上已退出的会话数与清理入口，例：「沙箱 demo 的终端会话数已达上限（5 个，其中 3 个已退出、需手动移除），请在终端标签条上手动关闭不需要的会话」 |
| 会话结束 | 会话只有三种**用户可感知的**结束方式：用户主动删除（`DELETE`）、容器内进程自己退出或崩溃、沙箱删除（容器销毁连带 exec 进程一起死，走 `exited` 路径）。另有**服务退出兜底**（`shutdown`，见上表「服务退出」一行）：平台自己收尾时写下的原因，不算用户可感知的结束方式。**不做空闲回收**：无附着、长时间没人用的会话不会被自动收走，落盘记录也照留 |
| 沙箱不存在 | `POST /api/terminal/sessions` 回 404，不创建会话 |
| 沙箱未运行 / 容器已被删除 | `POST /api/terminal/sessions` 回 400 并给出中文错误，不创建空会话 |
| 沙箱名 / 入参非法 | 回 400 |

### 12.5 伪终端与特权命令构造（核心包）

| 入口 | 签名 | 说明 |
|---|---|---|
| 起伪终端 | `spawn_pty(argv, *, cols=80, rows=24, env=None, marker=None) -> PtyProcess` | 分配伪终端并在独立会话里起进程，返回进程句柄与主端文件描述符；**主端是非阻塞的**（写不进去立即返回，调用方等「可写事件」重试）；`marker` 是会话标识，终止前拿它复核命令行 |
| 伪终端句柄 | `PtyProcess` | `read` / `write` / `resize` / `winsize` / `poll` / `is_alive` / `wait` / `terminate` / `close`；`terminate` 幂等，且终止前先确认这个进程号还指着「自己的子进程」 |
| 窗口大小 | `set_pty_winsize(fd, cols, rows)` / `get_pty_winsize(fd) -> (rows, cols)` | 伪终端窗口大小读写 |
| 以沙箱用户身份执行 | `UserDaemon.exec_pty(argv, *, cols=80, rows=24, marker=None) -> PtyProcess` | 执行身份、环境变量与权限前缀复用 `UserDaemon.user_argv` |
| 容器内交互式 shell | `UserDaemon.exec_pty_shell(container, *, session_id, cols=80, rows=24, shell="bash") -> PtyProcess` | 容器内进程拿到真实 TTY；会话标识注入容器内进程的环境变量，同时出现在宿主侧 exec 进程的命令行里 |
| 容器内 shell 探测 | `UserDaemon.container_shell(name) -> str` | 优先 `bash`，没有则退回 `sh`；结果按容器名在进程内缓存 |
| 容器内会话清理 | `UserDaemon.kill_container_session(container, session_id) -> bool` | 按会话标识在容器内终止本次会话的残留进程（容器已删时静默跳过） |
| 容器内清理脚本 | `container_session_kill_script(session_id) -> str` | 构造按环境变量匹配的容器内 shell 脚本；会话标识先过白名单校验再拼进命令 |
| 遗留进程清理 | `terminate_pty_process(pid, marker=None, *, grace=3.0) -> bool` | 按进程号终止遗留进程；给了 `marker` 时只在进程命令行含该标记时才终止；终止前拿进程身份（进程组号 + 启动时刻）复核，进程号被复用就放弃 |
| 进程命令行 | `process_cmdline(pid) -> str \| None` | 读 `/proc/<pid>/cmdline`；进程不存在返回 `None` |
| 进程状态与身份 | `process_state(pid) -> str \| None` / `process_identity(pid) -> tuple[int, int] \| None` / `pid_alive(pid) -> bool` | 进程状态字符（含 `Z` 僵尸）、身份指纹（进程组号 + 启动时刻）、存活判定 |

宿主侧伪终端设为 raw 模式：宿主只做字节搬运，行编辑、回显与 Ctrl-C 全部由容器内的
TTY 负责（容器内拿到的是真实 TTY，默认 termios 生效）。

**写侧不阻塞**：伪终端主端是非阻塞的。用户粘贴大文本、而容器内进程停止读 stdin 时，
写入侧不会卡死（内核缓冲满就留着字节等下一个「可写事件」），I/O 线程因此不会停止读
输出，容器内 shell 不会被输出写满卡住，Ctrl-C 始终送得进去。

### 12.6 服务层新增模块

| 模块 | 职责 |
|---|---|
| `sandbox_console/terminal.py` | 终端会话管理器与会话承载：起会话、伪终端 I/O 线程、输出环形缓冲、终端模拟器接入（并行喂 + 快照导出）、实时流投递、会话上限、落盘合并写、会话删除 |
| `sandbox_console/emulator.py` | 终端模拟器封装（pyghostty）：进程内 VT 模拟器、状态读取（逐字段显式 ctype）、VT 恢复流导出 |
| `sandbox_console/sessions.py` | 终端会话表：记录读写与原子落盘、遗留记录清理（含跨实例保护） |
| `sandbox_console/routes/terminal.py` | 四条终端路由与 WebSocket 帧协议（attach / snapshot 握手时序） |

---

## 13. 启动模板接口

启动模板是**控制台私有能力**：一套沙箱启动配置存起来，下次新建沙箱时一键回填。
模板只是一份配置文本，落在平台数据根的 `templates/` 目录——不进数据库、不做多用户
隔离、不做导入导出。核心包 `sandbox_platform` 与命令行 `apps/cli/` 零改动。

| 项 | 值 |
|---|---|
| 路由前缀 | `/api/templates` |
| 模板标识 | 服务端生成（`tpl_` + 12 位十六进制），与名称解耦：重命名不影响标识 |
| 名称口径 | 零限制：不 strip、不限长、不校验字符集与保留字（含空串） |
| 配置体口径 | 七项全选填；只落用户真正填过的字段，「字段缺失」与「字段填了空值」不混同 |
| 服务层模块 | `sandbox_console/templates.py`（模板库读写、内置种子与墓碑）、`sandbox_console/routes/templates.py`（四条路由） |

### 13.1 路由表

| 方法 | 路径 | 请求体 | 响应体 | 说明 |
|---|---|---|---|---|
| GET | `/api/templates` | — | `TemplateResponse[]`（**裸数组**，不包对象） | 列出全部模板，带完整配置体；读取时顺带补一次内置种子 |
| POST | `/api/templates` | `TemplateCreateRequest` | 201 + `TemplateResponse` | 创建模板，名称零限制；配置体多传字段 → 400 |
| POST | `/api/templates/{id}/rename` | `TemplateRenameRequest` | `TemplateResponse` | 只改名称，标识与其余字段不动；模板不存在 → 404 |
| DELETE | `/api/templates/{id}` | — | `TemplateDeleteResponse` | 删除模板；删的是内置模板时写墓碑；模板不存在 → 404 |

### 13.2 请求与响应字段

`TemplateConfig`（模板配置体，七项全选填，`extra="forbid"`）：

| 字段 | 类型 | 默认值 | 说明 |
|---|---|---|---|
| `image` | `str \| null` | `null` | 沙箱镜像（留空则创建时须另行指定） |
| `mounts` | `list[str]` | `[]` | 用户声明挂载，格式 `宿主路径:容器路径[:ro]`；平台不创建也不删除宿主目录 |
| `files` | `list[str]` | `[]` | 注入文件声明，格式 `宿主路径:容器路径`（固定两段，无读写标记）；平台复制到沙箱用户家目录后以只读方式挂进容器，原件零接触 |
| `command` | `str \| list[str] \| null` | `null` | 容器启动命令（覆盖镜像默认入口） |
| `workdir` | `str \| null` | `null` | 容器工作目录 |
| `env` | `dict[str, str]` | `{}` | 容器环境变量 |
| `network` | `str \| null` | `null` | 网桥网络名（缺省 `<沙箱名>-net`；用户指定的网络平台不回收） |

`TemplateCreateRequest`：

| 字段 | 类型 | 默认值 | 说明 |
|---|---|---|---|
| `name` | `str` | 必填 | 模板名称，零限制（不 strip、不限长、不校验字符集） |
| `config` | `TemplateConfig` | `{}` | 模板配置体；未出现的字段不落盘 |

`TemplateRenameRequest`：`name`（`str`，必填，零限制）。

`TemplateResponse`：

| 字段 | 说明 |
|---|---|
| `id` | 模板标识（服务端生成，与名称解耦） |
| `name` | 模板名称 |
| `config` | 模板配置体，**原样透传**：用户没填过的字段就是没有，不是空值 |
| `created_at` / `updated_at` | 创建与最近修改时间 |

`TemplateDeleteResponse`：`id`（被删的模板标识）、`deleted`（模板记录文件是否确实删掉了）。

### 13.3 存储布局、内置种子与墓碑

| 项 | 口径 |
|---|---|
| 目录 | `<平台数据根>/templates/`，一个模板一个 JSON 文件 `<模板标识>.json` |
| 写入 | 写临时文件 → 改权限 0600 → 原子替换：进程中断不留半截文件 |
| 权限 | 文件权限 0600，与平台其他元数据一致 |
| 枚举 | 只扫 `templates/` 顶层的 `*.json`，**不递归子目录**；按标识排序 |
| 字段 | 只落用户真正填过的字段（`exclude_unset`）：「字段缺失」与「字段填了空值」不混同——模板应用语义是「出现字段整体替换、缺失字段保持现状」 |
| 内置种子 | 常量 `BUILTIN_TEMPLATES`：**清单一条** `tpl_pi_dev`（pi agent）——配置体**只含 `files` 一个键**，五条文件注入声明逐字原样：`~/.ssh:/root/.ssh`（ssh 整目录）、`~/.pi/agent/auth.json:/root/.pi/agent/auth.json`、`~/.pi/agent/models-store.json:/root/.pi/agent/models-store.json`、`~/.pi/agent/models.json:/root/.pi/agent/models.json`、`~/.pi/agent/settings.json:/root/.pi/agent/settings.json`（四条 pi 文件的容器侧路径同为 `/root/.pi/agent/` 下同名文件）；**启动时**按标识注入，**每次列表读取都补注入**；同标识文件已存在不覆盖；删了写墓碑、不复活。将来加一条即自动生效 |
| 内置模板的前置条件 | `~` 展开以**绑定实例部署者**家目录为目标，与服务账号 HOME 无关；未绑定运行沿用当前账户家目录。五条宿主路径由核心包按部署者身份读取，部署者家目录须有 `~/.ssh` 与 `~/.pi/agent/` |
| 内置模板的信任边界 | 该模板会把宿主 ssh 私钥与 pi 凭证**复制成只读副本**注入沙箱（宿主原件零接触；副本是创建时的快照，原件之后的改动不回灌；副本以只读方式挂进容器）。控制台服务的接口受令牌保护（见第 14 章），但令牌是单一凭据，拿到它即拥有平台的全部能力——**仅适用于本机单人部署场景** |
| 墓碑 | `templates/.builtin/state.json`，内容 `{"deleted": [...]}`；内置模板被删后写墓碑，后续启动不再注入（**删了不复活**） |
| 墓碑目录 | 点开头的隐藏目录 `.builtin`，不参与用户模板枚举 |
| 坏数据 | 记录文件或墓碑文件损坏时按「不存在 / 空集」处理，不炸服务（非 UTF-8 文件同样按损坏处理：坏记录跳过、坏墓碑按空集） |

### 13.4 `~` 展开与模板声明原样透传口径

| 项 | 口径 |
|---|---|
| 展开范围 | 只展开**路径声明的宿主路径段**（挂载声明与文件注入声明）：绑定实例使用注册部署者家目录，未绑定配置使用当前运行账户家目录 |
| 文件注入声明的展开 | `~` 展开同样作用于文件注入声明的宿主路径段，口径与挂载一致（只展开宿主路径段，容器路径段不展开） |
| 空白处理 | 宿主路径段先去掉首尾空白再判断 `~` 前缀（与核心包解析挂载声明时先 strip 的口径一致）：`" ~/data "` 同样展开 |
| 不展开 | 容器路径段、环境变量值、命令、工作目录、`~other` 形式一律不展开，原样交给核心包 |
| 取不到家目录 | 保持原样（不展开） |
| root 运行的后果 | 绑定实例固定使用注册部署者家目录，与服务进程 UID / HOME 无关；未绑定配置才按当前运行账户家目录展开 |
| 适用范围 | `~` 展开是**网页创建专属口径**：命令行创建沙箱仍要求宿主路径写绝对路径（命令行零改动） |
| 模板声明的字面量 | **模板声明中的任何字面量原样提交**：前端不做任何占位符替换，模板配置里的字符串原样回填表单、原样进创建请求（`{name}` 这样的写法也照原样提交）；服务端只原样存取——模板里的 `~` 与其他字面量都不改写 |

---

## 14. 认证（访问令牌 / 一次性票据 / 跨源放行）

三期起，后端从「同源无认证」改成「独立 API + 令牌认证」：**全部 `/api`（含终端 WebSocket）受访问令牌保护**。
契约依据 [[architecture/decisions/0013-三期定位改定与认证重启.md|ADR 0013]] 第 3、4 节。

> **2026-11-03 用户决策（跨源口径放宽）**：CORS 改为**放行任意来源**；WebSocket 握手的
> `Origin` 校验**一并取消**。理由：`Origin` 不是安全边界（同源判定基于可伪造的 `Host` 头，
> 可被 DNS rebinding 绕过），**真正的准入边界是令牌与票据**——这两项口径不变。
> 本章中「CORS 白名单」「Origin 白名单/同源放行」等旧表述按新口径改写。

| 项 | 口径 |
|---|---|
| 令牌性质 | **单一访问凭据**：不做账号体系、不做多用户隔离、不做分级与吊销。拿到令牌即拿到平台的全部能力 |
| 令牌来源 | 环境变量 `SANDBOX_CONSOLE_TOKEN` 注入优先（**不落盘**）；未注入时服务启动自动生成，落 `<平台数据根>/console-token.json`（权限 `0600`，原子写入） |
| 令牌生成 | `sbx_` 前缀 + `secrets.token_urlsafe(32)` |
| 服务起不来的情形 | 令牌解析失败（数据根不可写等）→ 服务**启动失败**，不会在没有令牌的状态下对外提供接口 |
| 启动日志 | **只打令牌来源与文件路径，不打令牌本体** |
| 令牌比对 | 一律 `hmac.compare_digest`（常量时间）；源码里不出现对令牌的 `==` / `in` 比较 |
| 请求头 | `Authorization: Bearer <令牌>` |
| 认证失败 | `401` + `{"detail": "访问令牌无效或缺失"}`；**缺失与错误不区分**，不回显令牌，不把令牌写进日志 |
| 拦截范围 | 令牌中间件拦 `/api` 前缀；纯 API 形态下非 `/api` 路径无静态处理，根路径 404。启用静态托管时，入口页与静态资源不在 `/api` 下，不要求令牌 |

| 接口文档开关 | `/docs` 与 `/openapi.json` **默认关闭**，用 `SANDBOX_CONSOLE_DOCS=1` 显式开启。**开启时这两个路径不受令牌保护**（令牌闸只拦 `/api` 前缀），且 CORS 已放行任意来源 → **现已跨源可读**（任意网页都能拿到接口清单）。**仅限本机排查时临时开启，排查完关掉** |
| `/api/health` | **不豁免**：没令牌同样 401。401 也是健康口径的一部分——前端靠它区分「后端不可达」与「令牌无效」 |
| WebSocket 路由准入 | 中间件对 WS scope **默认拒绝**（fail-closed）：只有显式登记的 WS 路由才放行到路由层——终端 WS 登记在**豁免清单**（票据闸在路由侧），隧道 WS 登记在 **Bearer 清单**（中间件校验 `Authorization: Bearer`，桌面端 Rust 客户端能设请求头）。**两份清单都没登记的 WS 路由一律拒握手**：将来新增 WS 路由而忘了写鉴权时，默认被拒（不是裸奔） |
| 票据 | `POST /api/auth/ticket` → `{"ticket": "...", "expires_in": 30}`；一次性、30 秒过期、进程内存态 |
| 票据过期判定 | 单调时钟（`time.monotonic`），不受系统时间调整影响 |
| CORS 放行来源 | **任意来源**（`allow_origins=["*"]`）：响应头是 `Access-Control-Allow-Origin: *` |
| CORS 其余项 | `allow_credentials=False`（不用 Cookie 认证，凭据走显式的 `Authorization` 头）；方法 `GET` / `POST` / `DELETE` / `OPTIONS`；头 `Authorization` / `Content-Type`（**这两份白名单不变**）；**暴露响应头 `Content-Disposition`**（下载文件名，否则跨源时前端 JS 读不到） |
| WebSocket Origin | **已取消校验**（2026-11-03 用户决策）：握手不再看 `Origin`，只认票据。见 14.4 |

### 14.1 令牌来源与落盘

| 情形 | 行为 |
|---|---|
| 注入了 `SANDBOX_CONSOLE_TOKEN` | 用注入值；**不写令牌文件**（磁盘上不留痕迹）；启动日志写「环境变量注入」 |
| 未注入、令牌文件已存在 | 沿用文件里的令牌（重启不变）；启动日志打文件路径 |
| 未注入、令牌文件不存在 | 生成一个（`sbx_` + 32 字节随机），原子写入 `<平台数据根>/console-token.json`（`0600`）；启动日志打文件路径 |

令牌文件格式（JSON）：

```json
{
  "token": "sbx_xxxxxxxx",
  "created_at": "2026-11-03T09:00:00+00:00"
}
```

写入口径：写临时文件 → 改权限 `0600` → 原子替换（进程中断不留半截文件，权限位不受进程 umask 影响）。

**轮换令牌**（本期只支持这一种）：删掉令牌文件后重启服务，或改 `SANDBOX_CONSOLE_TOKEN` 后重启。

### 14.2 请求方式

```bash
# 健康自检（/api/health 同样要令牌）
curl -s -H 'Authorization: Bearer <令牌>' http://127.0.0.1:8000/api/health

# 换一张一次性票据
curl -s -X POST -H 'Authorization: Bearer <令牌>' \
    http://127.0.0.1:8000/api/auth/ticket
# → {"ticket": "sbxt_xxxxxxxx", "expires_in": 30}
```

`Authorization` 头缺失、不是 `Bearer`、或令牌为空，都按认证失败处理（401）。

### 14.3 票据流程（为什么浏览器 WebSocket 不能带自定义头）

浏览器的 `WebSocket` API **不支持设置自定义请求头**，所以终端 WebSocket 没法直接带
`Authorization: Bearer`。为此单开一条票据通道：

```
POST /api/auth/ticket        （带 Authorization: Bearer <令牌>）
        ↓ 换到
?ticket=<票据>                （WS 握手时带上，30 秒内有效）
        ↓ 校验即作废
WS 握手通过
```

| 口径 | 说明 |
|---|---|
| 一次性 | 校验通过即从存储里摘掉：同一张票据第二次握手必然失败 |
| 有效期 | 30 秒（`expires_in` 回 30）；过期判定走单调时钟 |
| 存放位置 | **进程内存态**：不落盘、不跨进程；服务重启后已签发的票据全部失效 |
| 不放长期令牌进 URL | URL 会进访问日志与中间代理日志：长期令牌只走 `Authorization` 头 |
| 票据也会进访问日志 | 票据走 `?ticket=` 查询参数，**同样会进 uvicorn 访问日志（query string 原样记录）**。靠「30 秒过期 + 用过即废」把暴露窗口压到最小：日志里那条记录很快就没用了 |
| 终端 WS 的唯一通道 | 终端 WebSocket **只接受一次性票据**（Bearer 头不进终端 WS 的握手） |
| 非浏览器客户端 | 桌面壳的 Rust 客户端能设请求头，走 `Authorization: Bearer` 直连——**端口转发隧道已用它落地**（三期任务 05，见第 15 章：隧道 WS 走 Bearer 通道，不绕票据） |

### 14.4 CORS 与 WebSocket Origin 口径

**2026-11-03 用户决策**：CORS 放宽到**任意来源**；WebSocket 握手的 `Origin` 校验**一并取消**。
两者是同一条决策的两面——**来源从来不是安全边界，准入边界只有令牌与票据**。

| 场景 | 来源 | 结果 |
|---|---|---|
| HTTP 请求，任意来源 | 任何 `Origin`（含 `http://evil.example`） | 放行：响应带 `Access-Control-Allow-Origin: *` |
| HTTP 预检（`OPTIONS`），任意来源 | 任何 `Origin` | 放行（`200`；预检本身不带 `Authorization` 头，令牌闸不拦预检） |
| WebSocket 握手，**任意来源**（或不带 `Origin`） | 任何 `Origin` | **放行**（只要票据有效）；握手不再看来源 |
| WebSocket 握手，**票据无效 / 缺失** | 任意 `Origin` | **握手在 accept 前被拒**：生产环境（uvicorn）对客户端表现为 HTTP 403、关闭码不送达；TestClient 下表现为 `WebSocketDisconnect(1008)`，属测试语义 |
| WebSocket 握手，**未登记的 WS 路由** | 任何不在豁免清单内的路径 | **握手在 accept 前被拒**（中间件 fail-closed，不进路由层） |

**CORS 其余项不变**：`allow_credentials=False`；方法 `GET` / `POST` / `DELETE` / `OPTIONS`；
头 `Authorization` / `Content-Type`。

**为什么取消 Origin 门禁**：

- 同源判定基于请求的 `Host` 头，**可被 DNS rebinding 绕过**（攻击者让域名解析到回环地址，
  `Host` 头就跟着变成回环地址）；白名单也只是「减少误伤、挡住顺手发起的跨源连接」的辅助闸。
- 真正决定「能不能拿到数据」的是**令牌与票据**（见 14.2、14.3）：没有令牌就换不到票据，
  没有票据就连不上终端 WS——这两道闸一个都没动。
- 代价是响应头里会出现 `Access-Control-Allow-Origin: *`（旧口径里「不出现通配符」一条已作废）。
  本服务不用 Cookie 认证（`allow_credentials=False`，凭据走显式的 `Authorization` 头），
  通配符与浏览器默认的 `credentials: 'same-origin'` 不冲突。

### 14.5 绑非回环地址时的告警口径

| 旧口径（二期） | 新口径（三期） |
|---|---|
| 「本服务不做认证也不做多用户隔离，只能在可信内网使用，严禁暴露到公网」 | 「本服务**已启用令牌认证**（全部 `/api` 受令牌保护），但令牌是**单一凭据**，拿到它即拥有平台的全部能力；仍不得暴露到公网，且务必把令牌文件（0600）交给可信的人」 |

网络边界从**第一层**降级为**第二层**：令牌是硬需求，但令牌不解决多用户问题。

### 14.6 服务端模块

| 模块 | 职责 |
|---|---|
| `sandbox_console/auth.py` | 令牌来源解析与落盘、常量时间比对、票据存储、Bearer 认证中间件（含 WS 的 fail-closed 准入：**豁免清单** = 路由自己鉴权，**Bearer 清单** = 中间件校验令牌）；**跨源只管 CORS 放行任意来源，不再有 Origin 判定** |
| `sandbox_console/routes/auth.py` | `POST /api/auth/ticket`（票据签发；**必须是 `async def`**——票据存储仅限事件循环单线程使用） |
| `sandbox_console/app.py` | 挂中间件（**外层跨源放行、内层令牌认证**）、启动时解析令牌并打日志、启动时清理遗留转发、退出时关掉活动隧道 |
| `sandbox_console/routes/terminal.py` | 终端 WS 握手校验（**只认票据**；2026-11-03 起不再校验 `Origin`） |
| `sandbox_console/routes/forwards.py` | 端口转发：三条管理 REST + 隧道 WS（握手校验 **Bearer**，见第 15 章） |

中间件顺序要紧：跨源放行在**外层**，预检请求由它直接应答，不会落到内层的令牌闸上
（预检本来就不带 `Authorization` 头）。

令牌闸对 WebSocket 是 **fail-closed**：两份清单里显式登记的 WS 路由才放行到路由层
——**豁免清单**（`auth.WEBSOCKET_EXEMPT_PATHS`，当前是终端 WS）放行后由路由自己校验
票据；**Bearer 清单**（`auth.WEBSOCKET_BEARER_PATHS`，当前是端口转发隧道）由**中间件**
校验 `Authorization: Bearer`，不通过就在 accept 前拒握手。两份清单都没登记的 WS 路由
一律拒握手。新增 WS 路由要同时改两处——**登记到对应清单**与**路由自身的鉴权**。

### 14.7 部署口径（本批改动的边界）

| 事项 | 口径 |
|---|---|
| 前端未跟上之前网页控制台不可用 | 本批改动（任务 02）落地后，**前端（任务 03 之前）不发 `Authorization` 头、也不换票据**：网页控制台在 03 合并前**不可用**（`/api` 全部 401，终端 WS 换不到票据）。这是令牌硬需求的必然结果，不是缺陷 |
| 不得单独部署 | **02 不得单独部署到在跑的网页控制台**，必须与 03 **同批发布**：否则已上线的网页控制台会当场失效（拿不到数据） |
| 直接调接口的脚本 | 后端契约已变（全部 `/api` 要令牌）：任何直调 `/api` 的脚本、监控与运维命令都要补上 `Authorization: Bearer <令牌>` |
| 回环这一跳 | 回环这一跳**没有网络边界保护**（本机任意进程都能连上端口），但接口仍要求令牌；**令牌是唯一准入门槛** |

---

## 15. 端口转发接口（转发管理 REST + 隧道 WebSocket）

端口转发把「沙箱里的某个容器端口」经一条隧道送到**用户机本机**。链路**只有两点**
——「沙箱 ⇄ 用户机」——后端宿主是**纯中继**：**既不发布转发端口，也不监听转发端口**
（用户机本机的监听端口由桌面端持有，**不进平台记录**）。

机制依据 [[architecture/decisions/0014-端口转发机制选型.md|ADR 0014]]（第二次修订，
决策 C）。能力本体在核心包 `sandbox_platform.forwarding`（见 6ter）：转发容器起停、
转发记录读写、字节泵进程的执行与回收全在核心包里，**服务端只做编排与转译**
（服务端源码不含任何宿主命令直调）。

### 15.1 路由表

| 方法 | 路径 | 入参 | 出参 | 说明 |
|---|---|---|---|---|
| GET | `/api/forwards` | 查询参数 `sandbox`（可选） | `ForwardModel[]`（**裸数组**，不包对象） | 列出转发记录；给了沙箱名则只列该沙箱的 |
| POST | `/api/forwards` | `ForwardCreateRequest` | 201 + `ForwardModel` | 建立转发（**幂等**：同一沙箱同一容器端口已有转发则复用既有转发，不重复起容器） |
| DELETE | `/api/forwards/{forward_id}` | — | `ForwardDeleteResponse` | 停止转发：删转发容器 + 删记录（**没有「释放端口」动作**——宿主侧无端口）。**幂等口径**：首次停止 → 200 + 处理清单；**重复停止同一转发 → 404**（已无可停的东西，按「不存在」报，不回显标识） |
| WS | `/api/forward/tunnel/{forward_id}` | 帧协议见 15.4（**握手带 `Authorization: Bearer`**） | 二进制帧 + 文本帧 | 隧道：把转发上的字节接到本连接（**一条 WS 对一条 TCP 连接**，本期不做多路复用） |

> 三条转发 REST 与其它 `/api` 接口**同受 Bearer 令牌保护**（见第 14 章）：
> 不带令牌 / 令牌不对 → **401**。

### 15.2 请求与响应字段

`ForwardCreateRequest`（`extra="forbid"`，多传字段直接 400）：

| 字段 | 类型 | 默认值 | 说明 |
|---|---|---|---|
| `sandbox` | `str` | 必填 | 沙箱名（转发挂在哪个沙箱上） |
| `port` | `int` | 必填 | **容器端口**（转发目标端口）；用户机本机端口由桌面端持有，不进平台记录 |

`ForwardModel`（一条转发记录）：

| 字段 | 说明 |
|---|---|
| `id` | 转发标识（12 位十六进制） |
| `sandbox` | 所属沙箱名 |
| `container_port` | 转发目标端口（容器端口） |
| `state` | 转发状态：`running`（可用）/ `stopped`（已随沙箱停止，**记录保留**） |
| `created_at` / `updated_at` | 建立与最近变更时间 |

> **没有宿主端口字段**：响应模型与本节接口**不出现 `host_port`**——链路两点化后
> 后端宿主不持有任何转发端口（决策 C）。

`ForwardDeleteResponse`（停止转发的结果）：

| 字段 | 说明 |
|---|---|
| `id` | 被停止的转发标识 |
| `removed` | 确实处理掉的条目（如「转发记录 xxx」「转发容器 xxx」） |
| `failed` | 尝试过但没成功的条目（带原因，如实上报，不吞掉） |

### 15.3 错误码映射

| 场景 | 状态码 | 响应体 |
|---|---|---|
| 沙箱不存在 | 404 | `{"detail": "平台异常原文"}` |
| 端口非法 | 400 | `{"detail": "容器端口非法：70000（应为 1~65535）"}` |
| 请求体不合法（缺字段 / 类型不对 / 多余字段） | 400 | `{"detail": "请求参数不合法：字段（原因）"}` |
| 沙箱已停止 | 409 | `{"detail": "沙箱已停止，无法建立端口转发（请先启动沙箱）"}` |
| 容器名与现有非平台容器重名 | 409 | `{"detail": "容器名已被占用：与现有非平台容器重名（请换一个沙箱或端口，或自行处理同名容器）"}` |
| 沙箱网络不存在 | 502 | `{"detail": "沙箱网络不存在，无法建立端口转发"}` |
| 镜像拉不到 | 503 | `{"detail": "转发镜像不可用（镜像拉不到）"}` |
| 转发容器起不来 | 503 | `{"detail": "启动转发容器失败"}` |
| 沙箱守护进程不可达（探测失败） | 503 | `{"detail": "转发链路探测失败（沙箱守护进程不可达）"}` |
| 转发不存在 / 标识非法（停止转发） | 404 | `{"detail": "端口转发不存在或已失效"}`（**不回显**用户输入的标识） |
| 转发记录损坏（停止转发） | 404 | `{"detail": "端口转发不存在或已失效"}`（**不回显**宿主绝对路径） |

映射口径：`ForwardError`（转发链路跑不起来，与「对象不存在」「入参非法」分开）按
核心包的**固定措辞**判定状态码——**沙箱已停止 / 容器名冲突 → 409**、
**网络不存在 → 502**、**镜像 / 启动失败 / 守护进程不可达 → 503**；
镜像拉不到按**异常类型**（`ImageNotFoundError`）判：**转发链路的镜像失败语义是
「转发服务暂不可用」（503）**，400 只留给真正的请求参数错误。
措辞变更时**必须同步**服务端的映射表（`sandbox_console/errors.py` 的
`classify_forward_error`）。其余平台异常仍按 11.4 的既有口径。

> **转发链路的响应只给固定文案**：上表里的 `detail` 全是**固定串**，核心异常
> 原文（容器客户端输出、宿主绝对路径、探测细节、多行文本）**只进日志**
> （日志键：`forward-error` / `forward-image`），**不回显**到响应里。
> 服务端**不再按措辞截取原文**取主干——截取对没有括号的原文（容器客户端的
> 多行输出）完全失效，会把整段原文回显出去。
> 隧道错误帧（15.4）**同一口径**：只给固定文案。

### 15.4 隧道 WebSocket（路径 / 鉴权 / 帧协议 / 关闭码）

| 项 | 口径 |
|---|---|
| 路径 | `WS /api/forward/tunnel/{forward_id}`（**REST 是 `/api/forwards`（复数），隧道是 `/api/forward/tunnel`（单数）**） |
| 鉴权 | **`Authorization: Bearer <令牌>`**：桌面端 Rust 客户端能设自定义头，**直接走 Bearer 通道，不需要票据**（票据只服务浏览器侧的终端 WS）。中间件校验一道，路由再核一道（纵深防御） |
| 准入 | 令牌缺失 / 错误 → **握手在 accept 之前被拒**（生产环境表现为 HTTP 403；TestClient 下是 `WebSocketDisconnect(1008)`） |
| 转发不存在 | 回一条错误帧（`{"type":"error","message":"端口转发不存在或已失效"}`）后按 **1008** 关闭 |
| 转发已停止 / 链路不成立 | 沙箱停过 → 字节泵起不来（核心包抛转发链路异常）→ 回一条错误帧后按 **1008** 关闭。**沙箱重启过的不算「已停止」**：核心包在隧道建立时幂等重建转发容器，隧道照常可用 |
| 记录在但沙箱已删 / 记录损坏 | 字节泵起不来（沙箱不存在 / 记录损坏）→ 回一条错误帧后按 **1008** 关闭（**不是** 1011 的无错误帧关断） |
| 字节泵异常结束（exec 失败） | 失败原因**只在 stderr 里** → 服务端把 stderr 尾部**只进日志**，并给客户端发一条**原因帧**（`{"type":"error","message":"字节泵异常结束（转发链路执行失败），详见服务日志"}`）后按 **1011** 关闭 |
| 正常关闭 | **1000**（任一侧 EOF / 断开后服务端把另一侧也收掉） |
| 服务退出兜底 | **1001**（服务端主动关掉活动隧道，客户端据此重连）。**服务退出后新来的连接**：登记表已置「正在关闭」标志 → 连接**立即按 1001 关掉**，字节泵照常回收 |

帧协议（与终端桥接同款心智：**二进制 = 字节，文本 = 控制**）：

| 方向 | 帧类型 | 载荷 | 说明 |
|---|---|---|---|
| 客户端 → 服务端 | 二进制 | 透传字节 | 原样写进字节泵的 stdin |
| 客户端 → 服务端 | 文本 | `{"type":"hello"}` | 客户端握手：服务端回一条 `hello` |
| 客户端 → 服务端 | 文本 | `{"type":"error","message":".."}` | 客户端自报的隧道错误：服务端记日志，不回帧 |
| 服务端 → 客户端 | 二进制 | 透传字节 | 字节泵的 stdout（原样透传，不加任何分帧协议） |
| 服务端 → 客户端 | 文本 | `{"type":"hello","forward_id":..,"sandbox":..,"container_port":..}` | 隧道建立成功（accept 后立即发一条） |
| 服务端 → 客户端 | 文本 | `{"type":"error","message":".."}` | 转发不存在 / 链路不成立 / 指令非法 / **字节泵异常结束（原因帧）** |

> **错误帧只给固定文案**：与 REST 的 `detail` **同一口径**（见 15.3）——
> 核心异常原文（容器客户端输出、宿主绝对路径、多行文本）**只进日志**，
> 不进错误帧。帧里的文案是**固定串**（如「启动转发容器失败」「沙箱不存在或已删除，
> 端口转发已失效」）。

时序：

1. 客户端带 `Authorization: Bearer <令牌>` 发起握手；
2. 服务端校验令牌（中间件 + 路由各一道），过了才 `accept`；
3. 服务端按 `forward_id` 取转发记录：不存在 → 错误帧 + 1008；
4. 服务端起字节泵（核心包 `open_byte_pump`：转发容器缺失则幂等重建），
   起不来 → 错误帧 + 1008（沙箱已删 / 记录损坏也走这条）；
5. 服务端发 `hello` 帧，随后两个方向各自搬运：客户端二进制帧 → 字节泵 stdin，
   字节泵 stdout → 客户端二进制帧；
6. 任一侧 EOF / 断开 → 服务端收泵（回收字节泵进程）+ 关掉另一侧（1000）；
   字节泵带 stderr 异常结束 → **原因帧** + 1011；
7. 服务重启 → 全部隧道失效（见 15.6）。

### 15.5 字节泵机制与 exec 进程回收

- **字节通道只有一条**：`docker exec -i <转发容器> socat - TCP:<沙箱容器>:<端口>`
  （在沙箱的免 root 守护进程下执行）。目标端是**沙箱容器名**，不是宿主回环端口：
  **后端宿主上不产生任何转发端口**。
- **一条 TCP 连接 = 一个 exec 进程**：隧道建立时起一条字节泵，连接断开即
  `BytePump.close()`——**按进程组回收**（先 SIGTERM、超时再 SIGKILL），
  **不留僵尸 exec 进程与孤儿孙进程**。
- **stderr 有人排空**（核心包字节泵自带）：exec 的失败原因**只在 stderr 里**，
  而 stderr 管道缓冲有限（通常 64KB）——**没人排空时写满就把子进程卡死**
  （隧道表现为「静默 hang」）。字节泵起一个**后台守护线程**持续排空 stderr，
  只保留**尾部**（最后 8KB）。服务端在字节泵异常结束时把尾部**只进日志**
  （日志键 `forward-pump-failed`），并给客户端发一条**固定文案**的原因帧。
- **服务端只搬字节**：写入是裸管道写（**可能部分写入**，服务端循环写完），
  读取是阻塞读（服务端放到线程里做，事件循环不参与阻塞 I/O）。
- **取舍（本期口径）**：按**简单串行泵**实现——一条隧道两个方向各一个搬运任务，
  任一侧结束就取消另一侧并收泵。
- **字节泵 I/O 走专用线程池**（容量 32，模块级单例）：字节泵的读写是**阻塞式**
  的，若与事件循环的默认执行器共用，并发隧道一多就互相等线程（**饿死**，默认池
  只有十几个），REST 接口也会被拖慢。独立池之后：字节泵最多占 32 个线程
  （一条隧道最多 2 个：读 + 写），**超过就排队**（不饿死其它接口），**REST 不受影响**。

### 15.6 生命周期语义

| 场景 | 口径 |
|---|---|
| 建立转发 | 转发记录 + 起转发容器（**幂等**：同一沙箱同一容器端口已有转发则复用既有记录与容器；记录在而容器缺失时按记录幂等重建）。**同名非平台容器不删**，报冲突（409） |
| 沙箱停止 | 该沙箱的转发容器一并**停止**；**记录保留**（状态置 `stopped`） |
| 沙箱启动 | **不自动重建**；隧道建立时（字节泵）若容器缺失则幂等重建 |
| 停止转发 | 删转发容器 + 删记录；**容器未确认删掉就不删记录**（记录是唯一收口凭据） |
| 沙箱删除 | 转发容器与转发记录**纳入回收清单并被回收**（核心包生命周期联动） |
| **后端服务重启** | **全部转发会话丢失**：服务层启动时调用核心包的 `purge_leftover()`，清理上次遗留的转发容器与记录（与终端会话「服务重启即丢」同款语义，但**带跨实例保护**：属于另一个**仍在运行**的服务实例的转发记录与容器不动） |
| 服务退出 | 活动隧道**全部关掉**（对应的字节泵进程一并回收，不留僵尸进程） |
| 桌面端断开 | 隧道 WS 断开即回收字节泵进程；界面显示「转发已断开」 |
| 隧道连接断开 | 对应的 exec 字节泵进程**立即回收**（按进程组回收），不留僵尸进程 |

### 15.7 服务层新增模块

| 模块 | 职责 |
|---|---|
| `sandbox_console/forwards.py` | 转发服务端的装配层：活动隧道登记表（服务退出统一关掉 + 「正在关闭」标志）、字节泵写入循环（部分写入要循环）、字节泵 I/O **专用线程池**（32 线程）、stderr 尾部取用（只进日志）、关闭码常量 |
| `sandbox_console/routes/forwards.py` | 三条转发管理 REST + 隧道 WebSocket（握手校验、字节泵桥接、控制帧处理） |
| `sandbox_console/deps.py` | 转发编排入口（**取生命周期服务持有的那一个，不另建实例**）与活动隧道登记表的依赖注入（只有 WS 版：REST 侧用不到登记表） |


---

## 16. 运行期文件传输接口（上传 / 下载 / 只读读取 / 目录列表）

把文件搬进**运行中**的沙箱、或从里面取出来。与「创建时文件注入」是**两条独立
通道**（时序、方向、生命周期都不同），与命令行也**互不影响**。

机制依据 ADR 0018（运行期文件传输机制选型）：主通道是沙箱免 root 守护进程下的
`docker exec -i` + 容器内 `sh` / `cat`，**复用端口转发轮已生产验证的字节泵资产**
（stderr 排空 / 短写循环 / 进程组回收三个坑照抄）。**能力本体在核心包**
`sandbox_platform.transfer`（路径校验 / 上传 / 分层探测 / 下载字节泵 / 目录列表），
**服务端只做编排与转译**。

**边界**：**单文件**粒度、双向；目录整体传输、多文件打包、文件管理操作
（重命名 / 删除 / 移动 / 复制）**不做**；**命令行零改动**、**创建时注入通道零改动**。

### 16.1 路由表

| 方法 | 路径 | 入参 | 出参 | 说明 |
|---|---|---|---|---|
| POST | `/api/sandboxes/{name}/files/upload?path=<容器内绝对路径>` | **raw body**（`application/octet-stream`，**无 multipart`，**流式读**；**带 `Content-Length` 时核对字节数**，见 16.2） | `FileUploadResponse`（`{path, bytes}`） | 覆盖语义：写同目录临时名 → `mv` **原子替换**；**目标是已存在目录 → 前置拒绝**；父目录不自动创建 |
| GET | `/api/sandboxes/{name}/files/download?path=<容器内绝对路径>` | 查询参数 `path` | `StreamingResponse`（`application/octet-stream` + `Content-Length` + `Content-Disposition`） | **前置分层探测**，只放行**普通文件**（目录 / FIFO·设备·套接字等特殊文件一律拒，防挂起）；**`Content-Length` = 探测值声明 + 服务端按声明长度裁剪**（实际流超出即截断，响应体**永不超过**声明长度，见 16.2） |
| GET | `/api/sandboxes/{name}/files/read?path=<容器内绝对路径>&max_bytes=<正整数>` | 查询参数 `path`、`max_bytes`（**可选**，缺省 = 不截断） | `StreamingResponse`（`application/octet-stream` + `X-File-Binary` / `X-File-Size` / `X-File-Truncated` + `Content-Length`） | **只读读取**（预览用）：正文流式字节、**元信息走响应头**；**前置分层探测**只放行普通文件；**首块 NUL 嗅探**给二进制标记；`max_bytes` 只是防护性上限（见 16.7） |
| GET | `/api/sandboxes/{name}/files/list?path=<容器内目录>` | 查询参数 `path` | `FileListEntry[]`（**裸数组**，不包对象） | 名称 / 类型 / 大小 / 修改时间；**隐藏文件（`.` 开头）包含在内** |

> 四条端点全挂在 `/api` 前缀下 ⇒ **被令牌中间件自动保护**（见 16.4）；
> 本轮**只用 GET / POST** ⇒ **CORS 白名单零改动**（只读读取的 `X-File-*` 三个响应头已登记进
> `expose_headers`，否则跨源时前端读不到它们）；**不新增 WebSocket**。

### 16.2 请求与响应字段

上传的入参**只有查询参数 `path`**（容器内**绝对路径**）+ **raw body**（外加**可选的
`Content-Length` 头**，语义见下）：

| 项 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `path` | `str`（查询参数） | 是 | 容器内的**绝对路径**（词法校验：不解析符号链接、不跟随、无黑名单）；**无黑名单、全部允许**（容器内的权限由容器自身的用户与文件系统决定） |

> **上传端点不用请求模型**：请求体是 raw 字节流，**不接 JSON 模型 / pydantic**
> ——JSON body 会被整体缓冲进内存（见 16.5）。

**上传的 `Content-Length` 语义（字节数核对）**：

| 情形 | 服务端行为 |
|---|---|
| **有 `Content-Length` 头**（值合法） | 把它当**期望字节数**传给核心包（`expected_bytes`）⇒ **两道保险**核字节数（见下方说明）：**不符 ⇒ 400**（分类码 `size_mismatch`，固定文案「上传中断，目标文件未完整写入」），**目标文件保持原样**（旧内容**不被半截内容覆盖**），容器内临时名被清 |
| **无 `Content-Length` 头**（chunked 传输） | **不核对**字节数（`expected_bytes` 传 `None`）⇒ 客户端中断时**目标路径可能留下半截文件**（**残余风险**：宿主侧关掉 exec 的 stdin 后容器内 `cat` 收到**干净 EOF**、rc=0 ⇒ 无条件 `mv`）——**调用方拿得到总长度时应当带上 `Content-Length`** |
| **`Content-Length` 头非法**（不是数字 / 负数 / 小数 / 空串） | **直接 400**（`{"detail": "Content-Length 头非法：期望字节数必须是非负整数"}`），**不静默按「没有期望值」处理**——静默降级会把调用方声明的长度悄悄丢掉、字节数核对静默失效（用户以为有核对、实际没有）；此时**上传压根没发生**（body 未被读取） |
| **`Content-Length` 头超长**（十进制超过 **20 位**） | **直接 400**（`{"detail": "Content-Length 头非法：期望字节数超出支持范围（最多 20 位十进制）"}`）——超长数字串会让 `int()` 抛 `ValueError`（CPython 3.12 的 4300 位上限），不拦住就是 **500**；此时**上传压根没发生** |

> **字节数核对是两道保险**（任一命中 ⇒ 400 `size_mismatch`，**目标文件保持原样**）：
>
> 1. **容器内校验**（核心包）：`cat` 写完后量临时文件的实际字节数
>    （`wc -c`）与期望值对比，不符就删临时名、打标记、**不 `mv`**；
> 2. **服务端计数兜底**（服务端）：**核心包实际取走的字节数** ≠ 期望值 ⇒
>    **直接归 `size_mismatch`**（400，固定文案「上传中断，目标文件未完整写入」），
>    **不依赖容器内的 stderr 标记**——真机中断场景下那个标记会随 docker 客户端
>    被杀而丢失（失败路径先回收 exec 进程、再读 stderr 尾部），此时核心包只能归
>    `write_failed` / `exec_failed`（否则会误回 500，与本节的承诺不符）。
>
> **服务端兜底不改判的三种情形**：**没有期望值**（chunked 传输，无契约值可比）、
> **取走的字节数 == 期望值**（字节数对得上）、**一个字节都没取走**（失败发生在
> 写入之前：前置探测 / 路径校验 / 沙箱已停等）；核心包给出了**更精确的分类码**
> （如「目标目录不可写」）时也**维持原分类**。
>
> 分类码与状态码见 16.3。

`FileUploadResponse`（`extra="forbid"`）：

| 字段 | 类型 | 说明 |
|---|---|---|
| `path` | `str` | 容器内的目标路径（与请求一致） |
| `bytes` | `int` | **实际写入的字节数**（与写入容器的字节数一致） |

`FileListEntry`（`extra="forbid"`，列表项）：

| 字段 | 类型 | 说明 |
|---|---|---|
| `name` | `str` | 条目名称（**空格 / 中文 / 换行等保真**；隐藏文件包含在内） |
| `kind` | `str` | 条目类型：`file` / `dir` / `special`（FIFO·设备·套接字·其它）——列表**不做类型过滤** |
| `size` | `int` | 字节数（目录与特殊文件为 0） |
| `mtime` | `int` | 修改时间（**Unix epoch 秒**） |

下载的响应头：

| 响应头 | 值 | 说明 |
|---|---|---|
| `Content-Type` | `application/octet-stream` | 固定（原始字节流，不做内容嗅探） |
| `Content-Length` | 探测到的字节数（**声明值**） | **探测值声明 + 服务端裁剪保证不超出**：文件在探测与读取之间**变大**时，实际流会超出声明值——服务端**按声明长度裁剪**（超出部分丢弃并记告警）⇒ **响应体永不超过声明长度**（否则响应体长度与 `Content-Length` 冲突会触发 uvicorn / h11 的 `LocalProtocolError`，连接异常终止）。文件在传输中**变小**时按实际长度结束（body 短于声明值，由协议层按「短 body」处理，服务端记告警） |
| `Content-Disposition` | `attachment; filename="<ASCII 回退>"; filename*=UTF-8''<百分号编码>` | **ASCII 回退 + UTF-8 百分号编码**（RFC 6266）：**中文文件名必须正确**（浏览器优先读 `filename*`） |

### 16.3 错误码映射

失败按核心包的**失败分类码**（`TransferError.reason`）映射状态码——服务端**只按
分类码判**，不解析异常文案（措辞会变，分类码不会）。分类本身**只按容器内 stderr
的关键词子串**归类（**不按整句、不按退出码**：dash 与 busybox ash 的措辞与退出码
都不同）；**唯一例外**是上传的字节数核对——服务端用**自己的字节计数**兜底
（`size_mismatch`，见 16.2），**不依赖容器内的 stderr 标记**。**认不出来的分类码
⇒ 500 + 固定文案**（不猜）。

| 失败分类码（`reason`） | 状态码 | 响应 `detail` | 触发场景 |
|---|---|---|---|
| `invalid_path` | 400 | 容器内路径必须是绝对路径 / 容器内路径不能为空 / 容器内路径不能包含空字节 | 路径不是绝对路径、空串、含 NUL |
| `parent_missing` | 400 | 目标父目录不存在，请先创建 | 父目录缺失（**平台不主动创建**） |
| `parent_not_directory` | 400 | 目标父目录不是目录 | 父路径不是目录 |
| `parent_not_writable` | 400 | 目标目录不可写 | 父目录不可写（EACCES） |
| `readonly` | 400 | 路径所在挂载为只读 | 只读挂载（EROFS） |
| `target_is_dir` | 400 | 目标是一个目录，不能作为上传目标 / 目标是目录 | **上传**：目标是已存在目录（前置拒绝）；**下载**：目标是目录 |
| `not_regular` | 400 | 目标不是普通文件，不能下载 / 目标不是目录，不能列目录 | **下载**：FIFO·设备·套接字等特殊文件；**列表**：目标不是目录 |
| `size_mismatch` | 400 | 上传中断，目标文件未完整写入 | **上传**：实际字节数与 `Content-Length` 不符（客户端中断 / 请求体被截断）⇒ **目标文件保持原样**。**两道保险**：容器内校验（`wc -c` vs 期望值）+ **服务端字节计数兜底**（核心包取走的字节数 ≠ 期望值 ⇒ 直接归本码，**不依赖容器内 stderr 标记**，见 16.2） |
| `invalid_size` | 400 | 期望字节数非法 | 期望字节数本身非法（负数 / 非整数）——服务端已在**请求头处前置拦截**（400），这里是兜底 |
| `not_found` | 404 | 文件不存在 | 目标不存在 |
| `sandbox_stopped` | 409 | 沙箱已停止，无法传输文件 | 沙箱已停止 |
| `temp_name_exists` | 409 | 目标目录里的临时文件名已被占用，请重试 | 上传临时名撞名（`set -C` noclobber 撞名） |
| `daemon_unreachable` | 502 | 守护进程无法连接 Docker，容器内命令未执行 | **宿主侧**失败：docker 客户端连不上守护进程（命令压根没在容器内执行） |
| 其余（`exec_failed` / `write_failed` / `no_runtime`） | 500 | 平台内部错误，请查看服务日志 | 容器内命令失败 / 写入中断 / 编排未装配 |

| 场景 | 状态码 | 响应体 |
|---|---|---|
| 沙箱不存在 | 404 | `{"detail": "沙箱不存在：<名字>"}` |
| 缺 `path` 查询参数 | 400 | `{"detail": "请求参数不合法：path（必填）"}` |
| `Content-Length` 头非法 | 400 | `{"detail": "Content-Length 头非法：期望字节数必须是非负整数"}` |
| `Content-Length` 头超长（> 20 位） | 400 | `{"detail": "Content-Length 头非法：期望字节数超出支持范围（最多 20 位十进制）"}` |

**文案口径**：400 / 404 / 409 / 502 回**固定中文文案**（核心包的文案常量 + 用户
自己给的容器内路径，**不含任何宿主信息**）；**500 只给固定文案**
（「平台内部错误，请查看服务日志」），异常原文只进日志。

> **容器内的 stderr 原文只进日志，绝不进响应**：失败原因（容器客户端输出、
> 宿主绝对路径、探测细节）一律不显给调用方。分类码的取用路径见
> `sandbox_console/errors.py` 的 `TRANSFER_STATUS_BY_REASON` 与
> `classify_transfer_error`（核心包的四个新分类码
> `REASON_DAEMON_UNREACHABLE` / `REASON_TEMP_NAME_EXISTS` /
> `REASON_SIZE_MISMATCH` / `REASON_INVALID_SIZE` **已进包导出**，服务端统一从
> `sandbox_platform` 包根导入——不再从 `sandbox_platform.transfer` 模块内直取）。
>
> **入日志前单行化**：传输链路的异常原文带**用户给的容器内路径**（路径里可以
> 塞换行）⇒ 原样入日志就是**日志伪造**（调用方能往服务端日志里塞任意行）⇒
> 写入前把换行压成空格（**响应体不受影响**）。

### 16.4 认证与跨源口径

| 项 | 口径 |
|---|---|
| 鉴权 | 四条端点全挂在 `/api` 前缀下 ⇒ **被 Bearer 令牌中间件自动保护**（**不另写鉴权分支**）：无令牌 / 错令牌一律 **401**（缺失与错误不区分，同一句文案） |
| 跨源 | **CORS 白名单零改动**：本轮只用 GET / POST（既有白名单已含），**不新增 WebSocket** |
| 令牌 | 与其它 `/api` 接口同一套令牌（环境变量注入优先，否则平台数据根下的令牌文件），详见第 14 章 |

### 16.5 流式与大小上限口径

| 项 | 口径 |
|---|---|
| **大小不限** | 反代与后端**都没有 body 大小上限**（**不会 413**）；后端**全程流式、内存有界**：上传是 **raw 流式 body**（`request.stream()` 逐块消费，**不用** `request.body()`、不用 JSON 模型——实测 200 MiB 的 JSON body 让控制台进程 RSS 从 **44.5 MiB 涨到 433.9 MiB**），下载是 `StreamingResponse` 逐块吐。**但单次请求的总时长受部署链反代的读超时（`readTimeout`）约束**——见下一条 |
| **反代读超时（硬约束）** | 本机 Traefik v3.7.13 的 `websecure` 入口点原先走默认 `transport.respondingTimeouts.readTimeout = 1m0s` ⇒ 慢速大上传在 60 s 后被反代掐断（客户端看到 502 / `ECONNRESET`）。**Traefik v3 的读超时只存在于「入口点」的 transport 上**（`entryPoints.<name>.transport.respondingTimeouts.readTimeout`，**静态**配置项；service 级的 `serversTransport` **没有** `respondingTimeouts` 字段）——本轮已把 **`websecure` 入口点**的读超时覆盖为 **0（不限时）**，**其它入口点（`:80` / `:8080`）与其它 service 一概不动**；空闲连接仍受既有 `idleTimeout = 180s` 约束，`writeTimeout` 不动。**本机结论不外推：远程部署必须自查自己的反代读超时**，否则「大文件慢速上传」会被掐断 |
| 字节搬运线程 | 传输的字节搬运走**专用线程池** `TRANSFER_IO_EXECUTOR`（32 线程，模块级单例），**不进事件循环的默认执行器**（并发传输一多，默认池只有十几个，会互相等线程饿死、拖慢 REST 接口）。**下载收尾的关泵也在这个池里**（`stream.close()` 最坏可阻塞约 6 s：按进程组回收 SIGTERM→`wait(3)`→SIGKILL→`wait(3)`，再加 stderr 排空线程 `join(2)`）——同步关会把事件循环堵住 |
| 客户端断开 | **上传**：终止读 body ⇒ 核心包走失败路径（**清容器内临时文件**、回收 exec 进程）；**下载**：**关泵回收 exec**（不留挂死的容器内进程与残骸；关泵丢进传输专用线程池，**不阻塞事件循环**） |
| **字节数核对** | **有 `Content-Length`** ⇒ **两道保险**核字节数（容器内 `mv` **之前核对实际字节数** + **服务端字节计数兜底**，见 16.2）；不符 ⇒ 400、**目标保持原样**；**无 `Content-Length`（chunked）⇒ 不核对**，此时客户端中断**可能在目标路径留下半截文件**（残余风险，见 16.2） |
| **下载长度声明** | `Content-Length` = **探测值声明**，服务端**按声明长度裁剪**（实际流超出即截断并记告警）⇒ 响应体**永不超过**声明长度（避免响应体长度与 `Content-Length` 冲突触发协议层 `LocalProtocolError`）；文件变小则按实际长度结束（协议层按「短 body」处理） |
| 覆盖语义 | 目标已存在 = **覆盖**（写同目录临时名 → `mv` **原子替换**）；**目标文件自身只读（0444）不是错误**（父目录可写时被静默覆盖） |
| 父目录 | **平台不主动创建父目录**：缺失即报错并给可行动的引导文案 |
| 符号链接 | 探测**跟随**符号链接（按目标判类型与取大小）；上传的 `mv` **不跟随**末端符号链接（替换链接本身）——两处口径**刻意不同**，不「顺手统一」 |
| 单文件粒度 | 只搬**单个普通文件**；目录整体传输与多文件打包本期不做 |

### 16.6 服务层新增模块

| 模块 | 职责 |
|---|---|
| `sandbox_console/transfers.py` | 传输服务端的装配层：传输 I/O **专用线程池**（32 线程）、**只读读取的编排与 `max_bytes` 前置校验**（`parse_max_bytes` / `open_read` / `iter_read_chunks`，复用下载流的搬运与收尾口径）、**请求体桥接**（异步 body 流 ⇄ 同步字节块迭代器，**有界缓冲** ⇒ 端到端内存有界；**带字节计数**：投递侧 / 消费侧）、上传编排的并发装配、**期望字节数（`Content-Length`）的取用与非法头的前置 400**（含**超长数字串**）、**上传中断的服务端字节计数兜底**（改判 `size_mismatch`）、下载流的逐块读取（**按声明长度裁剪**）与收尾（**关泵走线程池**） |
| `sandbox_console/routes/files.py` | 四个端点（上传 / 下载 / 只读读取 / 目录列表）+ `Content-Disposition` 构造（ASCII 回退 + UTF-8 百分号编码）+ **下载的声明长度**（响应头与裁剪上限取同一个值）+ **只读读取的三个元信息响应头**（`X-File-Binary` / `X-File-Size` / `X-File-Truncated`） |
| `sandbox_console/errors.py` | 传输链路的**失败分类码 → 状态码**映射表（`TRANSFER_STATUS_BY_REASON`）与文案口径（`classify_transfer_error`）+ `TransferError` 的异常处理器（含**日志单行化**）+ **上传请求头非法时的固定提示**（`INVALID_CONTENT_LENGTH_MESSAGE` / `INVALID_CONTENT_LENGTH_TOO_LONG_MESSAGE`） |
| `sandbox_console/deps.py` | 传输编排入口的依赖注入（**取生命周期服务持有的那一个，不另建实例**） |

### 16.7 只读读取（预览）端点

给**文件窗格的纯文本预览**与 **Obsidian tab 的 markdown 预览**共用的一条**只读**
通道。语义与下载**刻意不同**：正文同样流式，但**元信息走响应头**——调用方拿到
响应头就能先判二进制（不必把二进制读进内存）、再按「已接收字节 / 总字节数」驱动
进度条。

#### 请求

`GET /api/sandboxes/{name}/files/read?path=<容器内绝对路径>&max_bytes=<正整数>`

| 参数 | 位置 | 必填 | 说明 |
|---|---|---|---|
| `path` | 查询参数 | 是 | 容器内**绝对路径**。校验口径与上传 / 下载**完全一致**：绝对路径 + 拒 NUL + 词法校验，**不拦 `..`**（容器内权限由容器自身决定，ADR 0018） |
| `max_bytes` | 查询参数 | 否 | **防护性上限**（**正整数**）。**缺省（不传）= 不截断**，按文件实际大小读到 EOF |

**`max_bytes` 的缺省行为（定稿口径）**：**不传 = 不截断**。理由：正文本来就是
流式的（内存有界），而本端点服务的「大文件预览」语义是**不截断**（二次确认 +
进度条 + 全文渲染，PRD PV-04 / OBS-11）——给一个默认上限会把「全量预览」变成
「悄悄只看一截」，且界面上**不允许**出现「文件过大，仅展示前 N KB」的提示条。
因此**上限只在调用方显式给出时生效**，`max_bytes` 只承担「调用方自己定的防护性
上限」这一件事。

**正常流程**：前端按**文件列表条目的 `size`** 请求（`max_bytes=size`），因此
**前端正常路径永远看不到截断声明**。`max_bytes` 比文件小时仍按上限截断并在响应头
**声明截断**（事实告知，不是错误）。

#### 响应头

| 响应头 | 取值 | 说明 |
|---|---|---|
| `Content-Type` | `application/octet-stream` | 固定：正文永远是**原始字节**（不做内容嗅探；UTF-8 解码由调用方做） |
| `X-File-Binary` | `true` / `false` | **二进制标记**：**首块**（默认读到 64 KiB，且不超过 `max_bytes`）里出现 NUL 字节（`0x00`）即为 `true`。调用方拿到 `true` 应**立即放弃正文**（取消读取 / 断开连接，服务端随之关泵回收 exec） |
| `X-File-Size` | 非负整数 | **总字节数**（容器内 `stat -L -c %s` 的探测值，跟随符号链接）。用于进度条「已接收 / 总大小」。探测不到时**该头不出现** |
| `X-File-Truncated` | `true` | **截断声明**：**只在真的截断时出现**（`max_bytes` 比文件小）。不出现 = 没有截断（**不是** `false`） |
| `Content-Length` | 非负整数 | 本次响应体的字节数 = `min(总字节数, max_bytes)`；声明值与服务端裁剪上限取**同一个值**（响应体**永不超过**声明长度，避免与 `Content-Length` 冲突触发协议层 `LocalProtocolError`） |

#### 示例

```
GET /api/sandboxes/demo/files/read?path=/workspace/notes/a.md&max_bytes=11
Authorization: Bearer <令牌>

HTTP/1.1 200 OK
Content-Type: application/octet-stream
Content-Length: 11
X-File-Binary: false
X-File-Size: 11

# 标题
正文
```

带截断的示例（`max_bytes` 比文件小）：

```
GET /api/sandboxes/demo/files/read?path=/workspace/a.txt&max_bytes=4

HTTP/1.1 200 OK
Content-Type: application/octet-stream
Content-Length: 4
X-File-Binary: false
X-File-Size: 10
X-File-Truncated: true

0123
```

二进制早退（前端只读响应头，随后取消正文）：

```
HTTP/1.1 200 OK
Content-Type: application/octet-stream
X-File-Binary: true
X-File-Size: 81920
```

#### 错误

错误形状与其它传输端点一致：`{"detail": "<中文>"}`，**容器内 stderr 原文只进
日志**。分类码映射沿用 16.3 的表，本端点特有两条：

| 场景 | 状态码 | 响应 `detail` |
|---|---|---|
| `max_bytes` 不是正整数（`0` / 负数；非数字由参数校验拦住） | 400 | `{"detail": "max_bytes 非法：必须是正整数"}` |
| 目标是**目录** | 400 | `{"detail": "目标是目录：<路径>"}` |
| 目标是**特殊文件**（FIFO / 设备 / 套接字 / 悬空符号链接） | 400 | `{"detail": "目标不是普通文件，无法预览：<路径>"}`（分类码 `not_regular`） |
| 目标不存在 | 404 | `{"detail": "文件不存在：<路径>"}` |
| 路径非绝对 / 含 NUL / 空串 | 400 | `{"detail": "容器内路径必须是绝对路径：<路径>"}` 等（分类码 `invalid_path`） |
| 沙箱已停止 | 409 | `{"detail": "沙箱已停止，无法传输文件"}` |
| 沙箱不存在 | 404 | `{"detail": "沙箱不存在：<名字>"}` |
| 无令牌 / 错令牌 | 401 | 与其它 `/api` 接口同一句文案（中间件层拦截） |

> **`max_bytes` 非法不静默降级**：静默当成「不传」会让调用方以为自己拿到了限量
> 结果（恰恰相反：拿到的是全量）。口径与上传的 `Content-Length` 非法一致——
> **直接 400**。
>
> **特殊文件一律拒**：FIFO 会把 `docker exec` **挂死**（GNU 与 busybox 都挂），
> 一条预览请求就能占住一条 exec 进程；`/dev/null` 会「成功地」返回一份空的
> 文本预览。**前置分层探测是必须项，不是优化。**

#### 与下载端点的差异（一句话对照）

| 项 | 下载（16.1） | 只读读取（本节） |
|---|---|---|
| 正文 | 流式字节 | 流式字节（同一条 `cat` 字节泵） |
| 文件名的表达 | `Content-Disposition: attachment` | **不给**（预览不落盘，文件名由调用方已有的列表条目提供） |
| 元信息 | `Content-Length` | `X-File-Binary` / `X-File-Size` / `X-File-Truncated` + `Content-Length` |
| 首块 | 不预处理 | **由服务端读掉做 NUL 嗅探**（必须在响应头发出前完成） |
| 上限 | 无（按探测值裁剪） | `max_bytes`（调用方可选；**缺省不截断**） |

---

## 17. 镜像缓存清单接口（`GET /api/proxy/cache/images`）

统一镜像代理「已缓存」镜像清单的**唯一对外出口**：console 设置抽屉的「缓存
镜像清单」视图用**完整令牌 + json**，沙箱内 `cached-images` 命令用**受限令牌 +
text**。分层归属：扫描能力本体在核心包 `sandbox_platform/cache_manifest.py`
（`RegistryCacheScanner`，特权通道读 `<数据根>/registry-proxy/cache`，解析与特权
IO 分离可单测）；服务端只做**端点 / 令牌 / TTL 缓存 / text 预渲染**四件事
（`sandbox_console/cache_images.py` + `routes/proxy.py`）。**无任何 GC 入口**：
缓存只增不减，本端点只读，清理代理缓存依旧没有接口（见 11.5「缓存只增不减」）。

### 17.1 请求与响应（两格式）

```
GET /api/proxy/cache/images?format=json|text     （缺省 json；Bearer 令牌见 17.3）
GET /api/proxy/cache/images?tags=only            （选填；tag-only 过滤视图，可与 format 组合）
```

| 格式 | 状态 | `Content-Type` | 正文 |
|---|---|---|---|
| `json`（缺省同） | 200 | `application/json` | `generated_at`（生成时间戳，ISO 8601 UTC）+ `images` 数组 + 三计数（`total_files` / `blob_files` / `skipped_files`） |
| `text` | 200 | `text/plain` | **预渲染文本**：表头（标题 + 生成时间 + 条目/文件计数）→ 逐行条目（仓库 / 标签 / 摘要 / 链大小 / 缓存时间，条目间横线分隔）→ 尾注两则 |
| `text` + `tags=only` | 200 | `text/plain` | **docker images 风格表格**（见下方「tag-only 视图」） |
| `json` + `tags=only` | 200 | `application/json` | 同 json 载荷，`images` 数组只含标签非空的条目（同参数同语义） |

`images` 数组的每条（与核心包清单口径同字段）：`repo`（仓库）、`tags`（标签列表，
digest 直拉为空数组）、`digest`（manifest 摘要，`sha256:…`）、`total_size_bytes`
（**声明链字节**，见下方「清单口径」）、`cached_at`（缓存时间）。

**`tags=only` 过滤视图（服务端装配层）**：只返回标签列表非空的条目——digest 直拉
条目与「index 条目 + 平台 manifest 条目」里的无标签行全部滤除；三计数与生成时间戳
**原样保留**（它们描述的是扫描本身，不是过滤后的视图）；json 与 text 同参数同语义；
**不带该参数行为完全不变**（json / text 默认渲染零改动）。`tags` 取值非法（非
`only`，含空串）→ **422** 固定文案（仿 format 的手动判定路径；与 format 同时非法时
先判 format）。text 在该视图渲染成 **docker images 风格表格**（服务端预渲染，bash
零解析）：

- 列：`IMAGE`（`{repo}:{tag}`，同一条目多标签展开为多行、ID/SIZE/TIME 重复）、
  `ID`（digest 去 `sha256:` 前缀后的前 12 位十六进制）、`SIZE`（total_size_bytes
  十进制人读，仿 docker：1000 进制 B/kB/MB/GB，1 位小数、整数不带小数点，如
  `63.9MB` / `5.8kB` / `933B`——与 console 视图的人读大小（二进制 KiB/MiB）刻意
  并存两套）、`CACHED TIME`（cached_at 渲染 `YYYY-MM-DD HH:mm:ss`，UTC 口径不落
  本地时区）；
- 列宽按批内最长值对齐（含列头；ljust + 两空格分隔，行尾不留空白），行按 repo、
  tag 排序保证稳定输出；
- **仅表体（0.4.2 输出清理，用户拍板）**：输出 = 列头行 + 数据行，前后都无
  说明行——0.4.1 的轻表头行（条目数/表格行数 + 「清单生成时间：…」）与表尾
  SIZE 防误读尾注行已去。生成时间戳的去向：json `generated_at`、缺省 text
  （仍含生成时间）与本节；SIZE 防误读口径的去向：本节「text 的防误读尾注」
  （缺省 text 仍逐次携带，tag-only 视图不重复）。缺省 text 两则尾注里的「两行
  现象」注在 tag-only 视图不适用（无标签行已被滤除），不渲染；**空清单 →
  仅列头行**（docker images 同款语义：空输出仍带列头，bash 侧不会拿到空串；
  「明确空态文案」由缺省 text 承载）。

**清单口径（方案 C：拉过即上榜）**：**条目 = 每个可解析的 manifest 文档**——
manifest 在缓存就算数（tag 键与 digest 键同权重），**不做 blob 完整性拦截**：
manifest 声明的 blob（config + layers）在不在缓存都不影响上榜。

- **SIZE = 声明链字节**（`total_size_bytes`）：manifest 文档**声明**的
  config + layers 字节总和（manifest JSON 自带各层 `size` 字段，**不依赖 blob
  在场**）；多架构 index 另加 index 声明的 amd64 子 manifest 文档字节，子
  文档在缓存时再合并它声明的 config + layers。完整条目的声明值与实际缓存
  字节天然一致（内容寻址：blob 的声明大小就是它的字节数）；
- **保留的跳过纪律**：不可解析的文档、digest 自洽性不通过的条目（digest 键
  条目的 JSON 体哈希与键不符）、超过有效期（180 天）的条目一律落榜；半截文件
  / `KEY:` 头不可解析的脏条目跳过（只影响条目数、不报错，`skipped_files`
  如实计数）；**内容寻址自洽性接受两种口径**——`sha256(纯 JSON)` 或
  `sha256(JSON + 仅空白尾随)`（真机 nginx 落盘会在 JSON 后补一个换行，
  上游摘要覆盖的是含换行的整段；尾随含**非空白**字节时一律拒）；
- **有效期统一 180 天**：代理侧的 manifest 三层有效期旋钮
  （`MANIFEST_CACHE_PRIMARY_TIME` / `MANIFEST_CACHE_SECONDARY_TIME` /
  `MANIFEST_CACHE_DEFAULT_TIME`）全部显式 180d，扫描器同值（不再分层）；
  nginx 回收侧旋钮 `CACHE_INACTIVE`（入口脚本默认 60d）平台**也显式传
  180d**——回收阈值与有效期同值，manifest 的 180 天有效期才真正成立。
  遗留：blob 的 `proxy_cache_valid 200 206 60d` 写死在代理镜像的 nginx.conf
  里（无 env 旋钮）——它不参与条目判定。

**text 的防误读尾注（服务端义务，两则固定在文末）**：基础镜像只有 curl 没有 jq，
沙箱内 bash 对这份文本**只输出不解析**，所以容易误读的两处由服务端在文末写明——

1. `total_size_bytes`（链大小）为**该镜像链的声明字节数**，条目间共享 blob，
   **不可求和当缓存占用**（缓存占用看 `GET /api/proxy/status` 的
   `cache_size_bytes`）；**SIZE 可能是部分值**——子 manifest 不在缓存或不可信时
   仅含已可计算部分（index 声明的子 manifest 文档字节），可能偏小；
2. 同一镜像可能出现「index 条目 + 平台 manifest 条目」两行，后者标签列表为空——
   二者摘要不同，属正常，不是重复错误。

**空清单不是错误**：缓存为空时 text 给明确的空态文案「（当前没有拉取过的镜像）」
（json 给空数组）——绝不留空白输出让 bash 把「没有输出」误读成「没有缓存」，也绝不
把失败伪装成空清单（见 17.2 的 503）。

**TTL 与生成时间戳**：扫描按需执行 + **60 秒 TTL 内存缓存**（避免每次请求扫盘；
`max_size=32g` 会涨，TTL 兜底）。TTL 内重复请求**生成时间戳不变**、过期后重扫时间
戳更新；**json 与 text 共享同一份扫描结果（同一生成时间戳）**。扫描超时纪律对齐
`cache_size_bytes`：30 秒封顶，由核心包保证。

### 17.2 错误

| 场景 | 状态码 | 响应 |
|---|---|---|
| `format` 非法值（非 `json` / `text`） | **422** | `{"detail": "format 取值非法（只支持 json 或 text）"}`（固定文案） |
| `tags` 非法值（非 `only`，含空串） | **422** | `{"detail": "tags 取值非法（只支持 only）"}`（固定文案，仿 format 路径） |
| 特权读失败或超时（扫描失败） | **503** | `{"detail": "镜像缓存清单不可用（缓存扫描失败或超时），请稍后重试"}`（固定中文文案） |
| 无令牌 / 错令牌 / 受限令牌越界 | 401 | 与其它 `/api` 接口同一句文案（中间件层拦截，见 17.3） |

**503 不静默回空清单**：特权读失败或超时时端点报 503 + 固定文案，**绝不降级成空
清单**——空清单会误导「没有缓存」，误导比失败更糟。异常原文（宿主路径、特权命令
输出）只进服务日志，不回显到响应。扫描失败**不入缓存**：下一次请求立即重试。

`format` / `tags` 非法值必须 **422**：路由内手动判定（不用框架的参数校验——请求体校验处理器
把缺字段以外的校验失败统一映射成 400，这里钉 422）。

### 17.3 鉴权矩阵（双凭据）

`BearerAuthMiddleware`（第 14 章）识别两种凭据，请求期都走常量时间比对：

| 凭据 | 对本端点 `GET` | 对其余路径与非 GET |
|---|---|---|
| **完整令牌**（`sbx_`） | 200（全 API 一切照旧，现状不变） | 一切照旧 |
| **受限令牌**（`sbxr_`） | **200（唯一放行的读径）** | **一律 401**——其余路径（如 `GET /api/proxy/status`、`GET /api/sandboxes`、`GET /api/health`）与任何非 GET 方法（含 `POST /api/auth/ticket` 换票据——票据是全权能力）都不放行 |
| 缺失 / 错误 | 401 | 401（同一句固定文案「访问令牌无效或缺失」，缺失与错误不区分，不泄露宿主路径与文件名，带 `WWW-Authenticate: Bearer`） |

受限令牌的限界按**路由 + 方法**双限界：路径全等比对（不走前缀，`/api/proxy/cache/
images/` 这类变体不匹配）、方法严格只认字面 `GET`（HEAD、小写 `get` 都不放行）。

**受限令牌凭据文件**：平台数据根下 `cache-images-token.json`（权限 `0600`，`sbxr_`
前缀随机值，仿 `console-token.json` 先例）——**不在** `registry-proxy/` 子树（那是
root 属主排除区，服务用户写不进）。启动幂等：已存在不覆盖；文件缺失 / 损坏时服务
**照常启动**（打 WARNING、受限读径一律 401），不阻断——与主令牌「缺了起不来」刻意
不同：主令牌是唯一准入边界，受限令牌只是增益能力。

**令牌轮换**：重写凭据文件即时生效（中间件每请求重读，服务零重启）——旧令牌立即
401。已注入沙箱内的旧 env 随之失效（`cached-images` 进入 401 降级态：一行中文提示、
退出码 3、不阻塞拉取）。停止再启动保留原容器的环境，旧令牌不会自动更新。

### 17.4 部署前提与已知边角

| 项 | 口径 |
|---|---|
| **部署前提（已接受）** | 当前部署绑 `0.0.0.0:28642` + LAN IP，端到端可用；仓库单元默认绑 `127.0.0.1:8000`——**部署绑回环时本功能沙箱侧失效**：`cached-images` 连不上端点走降级提示（一行中文、退出码 3、不阻塞后续 `docker pull`），**console 视图不受影响**（视图是服务端自己读自己，不走注入给沙箱的地址） |
| 注入时机 | 服务端在创建和启动请求中推导缓存地址与令牌。仅新建主容器时注入 `SANDBOX_IMAGE_CACHE_URL` 和 `SANDBOX_IMAGE_CACHE_TOKEN`。地址优先用 `SANDBOX_CONSOLE_SANDBOX_URL`，否则探测宿主非回环 IPv4 与实际监听端口。缺值跳过对应项并记日志，不阻断创建。平台注入值优先且不进元数据 |
| CLI | CLI 不传这两个参数。已有容器原地启动时保留原值，控制台启停也不会补齐缺失值。缺凭据时 `cached-images` 退出码为 2 |
| 存量沙箱 | `base:0.4.0` 之前创建的沙箱不带 `cached-images` 命令；**重建至 `base:0.4.2` 后在场**（0.4.1 起消费 tags=only 表格视图，0.4.2 起输出仅表体且命令正常态零追加；重建由用户执行，见 `base-image/README.md` 的存量沙箱口径） |

### 17.5 示例

```bash
# json（console 视图用完整令牌）
curl -s -H 'Authorization: Bearer <完整令牌>' \
    'http://127.0.0.1:8000/api/proxy/cache/images?format=json'
# → {"generated_at": "2026-11-15T06:35:24Z", "images": [{"repo": "library/nginx",
#    "tags": ["1.27"], "digest": "sha256:…", "total_size_bytes": 63943288,
#    "cached_at": "…"}, …], "total_files": 140, "blob_files": 91, "skipped_files": 1}

# text（沙箱内 cached-images 用受限令牌；bash 只输出不解析）
curl -s -H 'Authorization: Bearer <受限令牌>' \
    'http://127.0.0.1:8000/api/proxy/cache/images?format=text'
# → 镜像缓存清单（收录拉取过的镜像：manifest 在缓存即条目）
#   生成时间：2026-11-15T06:35:24Z
#   镜像条目：29 条（缓存文件 140 个：blob 91、跳过脏条目 1 个）
#   ----------------------------------------------------------------
#   仓库：library/nginx
#   标签：1.27
#   摘要：sha256:…
#   链大小：63943288 字节（total_size_bytes）
#   缓存时间：…
#   ----------------------------------------------------------------
#   说明：total_size_bytes（链大小）为该镜像链的声明字节数，条目间共享 blob，不可求和当缓存占用。SIZE 可能是部分值——子 manifest 不在缓存或不可信时仅含已可计算部分，可能偏小。
#   注记：同一镜像可能出现「index 条目 + 平台 manifest 条目」两行，后者标签列表为空。

# text + tags=only（0.4.1 起 cached-images 消费的表格视图；0.4.2 起仅表体：
# 列头 + 数据行，前后无说明行；docker images 风格）
curl -s -H 'Authorization: Bearer <受限令牌>' \
    'http://127.0.0.1:8000/api/proxy/cache/images?format=text&tags=only'
# → IMAGE                     ID            SIZE    CACHED TIME
#   astral-sh/uv:0.13.7       96f40d3904aa  19.3MB  2026-11-06 15:35:14
#   library/python:3.11-slim  65bd3d9f1d7f  45.6MB  2026-11-06 15:34:48
#   library/python:3.12-slim  5e2bdb1b0d54  43.3MB  2026-11-12 14:33:22
#   （缓存为空时仅列头行：IMAGE  ID  SIZE  CACHED TIME）

# json + tags=only：同参数同语义（只含标签非空的条目，计数原样保留）
curl -s -H 'Authorization: Bearer <令牌>' \
    'http://127.0.0.1:8000/api/proxy/cache/images?format=json&tags=only'
# → {"generated_at": "…", "images": [{"repo": "library/python",
#    "tags": ["3.11-slim", "3.12-slim"], …}, …], "total_files": 140, …}

# 非法 format / 非法 tags → 422（固定文案）
curl -s -H 'Authorization: Bearer <令牌>' \
    'http://127.0.0.1:8000/api/proxy/cache/images?format=xml'
# → {"detail": "format 取值非法（只支持 json 或 text）"}
curl -s -H 'Authorization: Bearer <令牌>' \
    'http://127.0.0.1:8000/api/proxy/cache/images?tags=all'
# → {"detail": "tags 取值非法（只支持 only）"}

# 无凭据 / 错误令牌 / 受限令牌越界 → 401（同一句固定文案）
curl -s 'http://127.0.0.1:8000/api/proxy/cache/images'
# → {"detail": "访问令牌无效或缺失"}
```


---

## 18. 注入副本刷新接口（`POST /api/sandboxes/{name}/injections/{entry_id}/refresh`）

在**创建时快照**之上加一条**显式刷新**通道：运行中的沙箱可以对**单文件**或
**整目录**已保存注入手动刷新托管副本，**不停机**（不中断容器 / 终端 / agent）。

**能力本体在核心包**（`sandbox_platform.refresh` 与
`SandboxService.refresh_injection(name, entry_id)`）：条目定位、源重校验、
helper 调用与失败分类都在核心包里；服务端只做**入参闸门 + 编排 + 转译**
（与其它轮同款）。

**入参只有条目标识**：宿主源路径 / 托管副本路径 / 容器目标路径**一律不接受**
——路径一律由服务端从该沙箱的**实例元数据**里查得（不查模板、不反查模板），
因此本接口**不构成越权写入**。

### 18.1 路由表

| 方法 | 路径 | 入参 | 出参 | 说明 |
|---|---|---|---|---|
| POST | `/api/sandboxes/{name}/injections/{entry_id}/refresh` | **只有条目标识**（路径参数）；**不接受查询参数、不接受请求体** | **204 无内容** | 刷新一条注入的托管副本（运行中沙箱，不停机） |

### 18.2 入参与闸门

| 项 | 位置 | 必填 | 说明 |
|---|---|---|---|
| `name` | 路径参数 | 是 | 沙箱名 |
| `entry_id` | 路径参数 | 是 | **已保存**的注入条目标识（`inj-<序号>-<摘要>`，稳定）；服务端据此从**实例元数据**查得源 / 副本 / 容器目标 / 种类 |

**一律不接受的入参**（杜绝「借 query / body 夹带路径」）：

| 情形 | 状态码 | 响应 `detail` |
|---|---|---|
| 带**任何**查询参数（如 `?source_path=…` / `?container_path=…`） | 400 | `{"detail": "刷新接口不接受查询参数：只按条目标识定位，路径一律由服务端查得"}` |
| 请求体**非空**（任意 JSON、任意路径字段、乃至只有空白字符） | 400 | `{"detail": "刷新接口不接受请求体：只按条目标识定位，路径一律由服务端查得"}` |

**请求体是流式读的**：**首个非空块即拒**——不把整个 body 缓冲进内存（上传通道
踩过「200 MiB body 让进程 RSS 涨十倍」的坑），也不无界读。**空请求体放行**
（只有**非空** body 才被拒）。

### 18.3 详情回显：`SandboxDetail.injections`（additive）

沙箱详情**新增** `injections` 字段（列表），**既有字段一字不改**：

| 字段 | 类型 | 说明 |
|---|---|---|
| `entry_id` | `str` | 条目标识（**刷新端点的唯一入参**） |
| `source_path` | `str` | 已校验的宿主源绝对路径 |
| `container_path` | `str` | 容器内目标路径（只读挂载点） |
| `kind` | `"file" \| "directory"` | 条目种类 |
| `read_only` | `bool` | 容器内是否只读（注入通道**恒为只读**） |
| `can_refresh` | `bool` | 当前沙箱状态下这条**能否刷新**（沙箱**运行中**才为 `true`；停机沙箱为 `false`） |

- **旧实例**：该字段为**空列表**（无刷新条目）——**不迁移、不补录、不反查模板**，
  旧沙箱仍可正常查看 / 管理 / 删除；
- **不暴露**：托管副本的宿主路径、副本的 `st_dev` / `st_ino`、源文件的正文；
- **既有 `files` 字段零回归**：那份副本挂载仍在 `files` 里（既有语义），
  `injections` **不重复暴露**它。

### 18.4 错误码映射与失败语义

服务端**只按核心包的失败分类码**（`RefreshError.reason`）判状态码，**不解析
异常文案**（措辞会变，分类码不会）：

| 分类码 | 状态码 | 响应 `detail` | 语义 |
|---|---|---|---|
| `not_found` | 404 | 注入条目不存在：该沙箱没有可刷新的注入记录 | 条目不存在 / 沙箱不存在 / 旧实例无条目 |
| `conflict` | 409 | 该沙箱正在执行其它操作，请稍后重试 | 同名沙箱的并发操作冲突（**被拒不排队**） |
| `precheck` | 400 | 刷新前置校验未通过，副本未改动 / 沙箱未运行，无法刷新副本 / 注入源的类型已改变，无法刷新副本 | 预校验类失败：**副本一个字节都没动** |
| `partial` | 500 | 刷新写入阶段失败，副本可能部分更新，请修正后重试 | 进入写入阶段后失败：**可能部分更新**（不回滚、不续跑） |
| `internal` | 500 | 刷新执行异常，副本可能部分更新，请稍后重试 | 平台内部异常：副本状态未知（保守按可能部分更新报） |

- **500 分支回固定文案而不是「平台内部错误」**：PRD 要求「**可能部分更新**」的
  语义必须让调用方看见（前端直出后端 `detail` 原文）——回的是核心包的**固定中文
  常量**，**不是**异常原文；
- **文案不泄正文**：响应只回核心包的中文文案常量（白名单外的异常原文一律换成
  该分类的兜底固定文案），**宿主绝对路径与文件正文一律不进响应**（只进日志）；
- **未知分类码** → 500 + 固定文案（**不猜**：认不出来就不是用户侧问题）；
- **失败不动副本**：预校验失败或目录枚举失败 ⇒ **副本零改动**（不写、不删）；
- **不回滚、不续跑**：进入写入阶段后失败即停止后续的副本更新与镜像删除，
  **不恢复到旧副本**；修正后**由用户手动重试**（平台不自动重试）。

### 18.5 状态、互斥与鉴权

| 项 | 口径 |
|---|---|
| 停机沙箱 | 返回 400「沙箱未运行，无法刷新副本」。刷新只适用于运行中的沙箱，不自动启动。启动也不会刷新副本 |
| 互斥 | 同一沙箱内**刷新之间**互斥，且刷新与该沙箱的**启动 / 停止 / 删除**互斥；冲突**立即被拒**（409，**不排队**）——生命周期操作撞上刷新时同样回 **409**（既有管理面口径） |
| 鉴权 | 端点挂在 `/api` 前缀下 ⇒ **被 Bearer 令牌中间件自动保护**（**不另写鉴权分支**）：无令牌 / 错令牌 / **只读缓存令牌（`sbxr_`）**一律 **401** |
| 跨源 | **CORS 白名单零改动**（本轮只用 POST，既有白名单已含） |
| 阻塞动作 | 刷新要跑特权 helper（可能分钟级）⇒ 走**既有线程池**，**不进事件循环**（async 路由里绝不直接调） |
| 原件 | 宿主原件全程**只读**（不 chmod / chown / 写 / 删），内容与 mtime 不变 |
| 正文 | 刷新读取源字节**只为复制**；详情、刷新响应与日志**都不含正文**（私钥、凭证一律不外泄） |

### 18.6 示例

```bash
# 刷新一条已保存的注入（成功：204 无内容）
curl -i -X POST -H 'Authorization: Bearer <令牌>' \
    'http://127.0.0.1:8000/api/sandboxes/demo/injections/inj-0-0123456789ab/refresh'
# → HTTP/1.1 204 No Content

# 带查询参数 → 400（夹带路径一律拒）
curl -i -X POST -H 'Authorization: Bearer <令牌>' \
    'http://127.0.0.1:8000/api/sandboxes/demo/injections/inj-0-0123456789ab/refresh?source_path=/etc/passwd'
# → {"detail": "刷新接口不接受查询参数：只按条目标识定位，路径一律由服务端查得"}

# 带请求体 → 400（同上）
curl -i -X POST -H 'Authorization: Bearer <令牌>' -H 'Content-Type: application/json' \
    -d '{"source_path":"/etc/passwd"}' \
    'http://127.0.0.1:8000/api/sandboxes/demo/injections/inj-0-0123456789ab/refresh'
# → {"detail": "刷新接口不接受请求体：只按条目标识定位，路径一律由服务端查得"}

# 条目不存在（旧实例无条目）→ 404
# → {"detail": "注入条目不存在：该沙箱没有可刷新的注入记录"}

# 互斥冲突 → 409
# → {"detail": "该沙箱正在执行其它操作，请稍后重试"}

# 无令牌 / 错令牌 / 只读缓存令牌 → 401
# → {"detail": "访问令牌无效或缺失"}
```

---

## 19. 安装实例的对外口径（Linux 安装器管理的实例）

面向外部使用者的完整口径见 [[conventions/linux-install-guide.md|Linux 安装与运维指南]]；本章只记**接口层事实**。

### 19.1 实例内的文件位置

| 路径 | 内容 |
|---|---|
| `/opt/sandbox-platform/<部署者 UID>/etc/config.json` | 实例配置：监听地址、端口、数据根、当前版本 |
| `/opt/sandbox-platform/<部署者 UID>/etc/state.json` | 当前版本、已安装版本列表 |
| `/opt/sandbox-platform/<部署者 UID>/versions/<版本>/` | 各版本的程序与虚拟环境 |
| `/var/lib/sandbox-platform/<部署者 UID>/console/console-token.json` | 访问令牌（`0600`，属主是本实例服务账号） |
| `/etc/systemd/system/sandbox-console@<部署者 UID>.service` | 本实例的服务单元 |

令牌路径与 14.1 的口径一致：`<平台数据根>/console-token.json`——安装实例的平台数据根就是 `service_home`（`<数据根>/console`），**令牌文件只有这一个**，没有第二份。

### 19.2 令牌的安全查看方式

安装器**只落盘、不打印明文**，启动日志也只打路径。查看命令（由安装完成摘要给出）：

```bash
sudo cat /var/lib/sandbox-platform/$(id -u)/console/console-token.json
```

JSON 的 `token` 字段就是 `Authorization: Bearer <令牌>` 的取值。安装器只交付**初始令牌**，轮换不在安装器职责内（安装实例默认不注入 `SANDBOX_CONSOLE_TOKEN`；要用环境变量注入得自行改服务单元）。

### 19.3 版本核对

`GET /api/health`（**要令牌**，不豁免）返回 `version` / `api_version` / `build`：

```bash
TOKEN=$(sudo cat /var/lib/sandbox-platform/$(id -u)/console/console-token.json \
        | python3 -c 'import json,sys;print(json.load(sys.stdin)["token"])')
curl -s -H "Authorization: Bearer $TOKEN" http://127.0.0.1:28642/api/health
```

`version` 是软件版本（与发布 tag 同版本），`api_version` 是**兼容判定的唯一口径**（只增不改，破坏性改动才加），`build` 是构建短哈希。端口按实例配置（默认 `28642`，被占用时安装器会改用可用端口）。

### 19.4 浏览器混合内容与 CORS 的分工

服务端 CORS 放行任意来源（14.4），**这只解决「跨源能不能读」**。线上 `https://dev.sankabox.com/` GET 实测 200。Chromium 156 从线上页面 fetch 本机私网 IP 字面量 `172.17.0.1` 的临时模拟健康应答器；未连生产后端、未用真实令牌、未做网络拦截。未授权本地网络访问时失败；授予 `local-network-access` 后 CORS 预检与模拟端 401 / 200 响应可读，模拟 WebSocket 握手 101 且收到消息。普通公网 HTTP 被混合内容规则阻止。浏览器策略有差异，不能据此概括所有非回环 HTTP 都会拦，也不能视为真实后端验收；私网服务仍建议 HTTPS 或 SSH。

因此安装实例的对外连接口径是：① 自备 HTTPS 反向代理后用 `https://` 地址；② 在使用者自己的电脑上做 SSH 端口转发（`ssh -N -L 28642:127.0.0.1:28642 deployer@192.0.2.10`），控制台里填回环地址 `http://127.0.0.1:28642`；③ 控制台主机本机回环访问 `http://127.0.0.1:28642`。**平台没有内置隧道**，SSH 转发是使用者本机的一条命令。Windows 桌面客户端的 `http://` 直连路径**尚未在 WebView2 环境下实测**，不保证连通。

安装器**不自动配置 HTTPS**。

### 19.5 权限边界

服务以独立的低权限账号运行，**不进宿主 Docker 组、不访问宿主 Docker 套接字**；宿主 Docker 访问只经固定路径、不接受参数的受限 helper（helper 本身是 root），因此 `GET /api/images` 的镜像枚举与宿主导出注入**不需要服务账号有 Docker 组权限**。宿主操作由 helper 的操作白名单把关。
