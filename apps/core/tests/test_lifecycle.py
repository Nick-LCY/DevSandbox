"""生命周期编排的单元测试（不依赖宿主特权资源）。"""

from __future__ import annotations

import hashlib
import threading
import time
from pathlib import Path
from unittest.mock import Mock

import pytest

from sandbox_platform import (
    RECLAIM_UNTOUCHED_NOTE,
    ConnectionInfo,
    CreateRequest,
    CreateResult,
    ForwardRecord,
    MetadataStore,
    MountSpec,
    NotFoundError,
    SandboxMetadata,
    SandboxService,
    UserDaemon,
    ValidationError,
)
from sandbox_platform.command import CommandResult
from sandbox_platform.daemon import LABEL_MANAGED, LABEL_NAME, UserContext
from sandbox_platform.errors import CommandError, LifecycleError
from sandbox_platform.lifecycle import CREATE_STEP_NAMES
from sandbox_platform.userspace import SubIdRange, SystemUser


def _install_fake_passwd(
    monkeypatch: pytest.MonkeyPatch,
    entries: dict[str, str],
) -> None:
    """把系统用户表换成假数据（``用户名 -> 家目录``）。

    只接管 ``getent passwd`` 与 ``test -d`` 两条命令，其余命令照常执行。
    """
    from sandbox_platform import files as files_module

    real_run = files_module.run

    def fake_run(argv, **kwargs):
        args = [str(item) for item in argv]
        if args[:1] == ["sudo"]:
            args = args[2:]
        if args[:1] == ["getent"]:
            stdout = "".join(
                f"{name}:x:1001:1001:x:{home}:/bin/bash\n"
                for name, home in entries.items()
            )
            return CommandResult(tuple(argv), 0, stdout, "")
        if args[:2] == ["test", "-d"]:
            ok = Path(args[2]).is_dir()
            return CommandResult(tuple(argv), 0 if ok else 1, "", "")
        return real_run(argv, **kwargs)

    monkeypatch.setattr(files_module, "run", fake_run)


def _metadata(name: str = "demo") -> SandboxMetadata:
    return SandboxMetadata(
        name=name,
        system_user=f"sandbox-{name}",
        uid=1001,
        gid=1001,
        home=f"/home/sandbox-{name}",
        subid_start=165536,
        subid_length=65536,
        image="busybox",
        socket_path="/run/user/1001/docker.sock",
        socket_mount_path="/var/run/docker.sock",
        container_name=f"sandbox-{name}",
        container_id="abc123def456",
        network_name=f"{name}-net",
        unit_path=f"/home/sandbox-{name}/.config/systemd/user/docker.service",
        mounts=[MountSpec("/tmp/external", "/data", True)],
    )


def test_bound_instance_system_user_name_fits_linux_limit_and_is_instance_scoped(tmp_path: Path) -> None:
    from sandbox_platform.config import PlatformConfig

    first = PlatformConfig(
        home=tmp_path / "first", instance_id="1" * 30, deployer_uid=1001
    )
    second = PlatformConfig(
        home=tmp_path / "second", instance_id="2" * 30, deployer_uid=1002
    )

    first_name = first.system_user_name("shared")
    second_name = second.system_user_name("shared")

    assert len(first_name) <= 31
    assert len(second_name) <= 31
    assert first_name != second_name
    assert first_name.startswith(f"i{first.instance_id[:20]}-")
    assert second_name.startswith(f"i{second.instance_id[:20]}-")
    assert first_name.endswith(hashlib.sha256(b"shared").hexdigest()[:9])


def test_create_flow_has_seven_fixed_steps() -> None:
    """创建流程固定 7 步。"""
    assert len(CREATE_STEP_NAMES) == 7
    assert CREATE_STEP_NAMES[0] == "创建专属用户"
    assert CREATE_STEP_NAMES[-1] == "输出连接方式与命令提示"


def test_reclaim_note_literal() -> None:
    """回收提示含字面量「用户挂载的宿主机目录不受影响」。"""
    assert RECLAIM_UNTOUCHED_NOTE == "用户挂载的宿主机目录不受影响"


def test_reclaim_plan_lists_platform_resources(service: SandboxService) -> None:
    """回收清单覆盖平台创建的资源。"""
    service.store.save(_metadata())
    plan = service.reclaim_plan("demo")
    joined = " ".join(plan.items)
    assert "沙箱容器 sandbox-demo" in joined
    assert "systemd 用户单元" in joined
    assert "系统用户 sandbox-demo" in joined
    assert "子 UID/GID 段 165536:65536" in joined
    assert "平台元数据" in joined
    assert plan.untouched_note == RECLAIM_UNTOUCHED_NOTE


def test_reclaim_plan_lists_forward_resources(service: SandboxService) -> None:
    """回收清单列出转发容器与转发记录（平台自建资源，随沙箱回收）。"""
    service.store.save(_metadata())
    service.forwards.store.save(
        ForwardRecord(id="abc123def456", sandbox="demo", container_port=8080)
    )
    plan = service.reclaim_plan("demo")
    joined = " ".join(plan.items)
    assert "转发容器 demo-fwd-8080" in joined
    assert "转发记录 abc123def456" in joined


def test_reclaim_plan_of_missing_sandbox_is_empty(service: SandboxService) -> None:
    """不存在的沙箱回收清单为空但仍带提示。"""
    plan = service.reclaim_plan("ghost")
    assert plan.items == ()
    assert plan.untouched_note == RECLAIM_UNTOUCHED_NOTE


def test_delete_of_missing_sandbox_is_not_an_error(service: SandboxService) -> None:
    """重复删除返回明确的「不存在」结果且不报错。"""
    result = service.delete("ghost")
    assert result.existed is False
    assert result.removed == ()
    assert result.name == "ghost"


def test_get_missing_sandbox_raises(service: SandboxService) -> None:
    """取不存在的沙箱抛 NotFoundError。"""
    with pytest.raises(NotFoundError):
        service.get("ghost")


def test_create_rejects_duplicate(service: SandboxService) -> None:
    """同名沙箱不能重复创建。"""
    from sandbox_platform import AlreadyExistsError

    service.store.save(_metadata())
    with pytest.raises(AlreadyExistsError):
        service.create(CreateRequest(name="demo", image="busybox"))


def test_create_rejects_socket_path_conflict(service: SandboxService, tmp_path: Path) -> None:
    """用户不能重复声明平台固定挂载的套接字路径。"""
    host = tmp_path / "data"
    host.mkdir()
    with pytest.raises(ValidationError):
        service.create(
            CreateRequest(
                name="demo",
                image="busybox",
                mount_declarations=(f"{host}:/var/run/docker.sock",),
            )
        )


def test_list_returns_metadata_objects(service: SandboxService) -> None:
    """列表返回元数据对象而非字典。"""
    service.store.save(_metadata())
    result = service.list()
    assert all(isinstance(item, SandboxMetadata) for item in result)


def test_metadata_store_is_reachable_from_service(service: SandboxService) -> None:
    """服务内部使用同一套元数据仓库。"""
    assert isinstance(service.store, MetadataStore)


def test_create_request_image_source_defaults_to_auto() -> None:
    """创建入参的镜像来源默认 auto。"""
    assert CreateRequest(name="demo", image="busybox").image_source == "auto"


def test_create_request_requires_image() -> None:
    """镜像必填：默认镜像已退役，创建入参不再有镜像兜底。"""
    with pytest.raises(TypeError):
        CreateRequest(name="demo")  # type: ignore[call-arg]


def test_create_rejects_missing_image(service: SandboxService) -> None:
    """缺镜像直接报错（默认镜像已退役），且不落任何宿主副作用。"""
    with pytest.raises(ValidationError) as excinfo:
        service.create(CreateRequest(name="demo", image=""))
    assert "必须显式指定沙箱镜像" in str(excinfo.value)
    assert not service.store.exists("demo")


def test_invalid_image_source_is_rejected() -> None:
    """镜像来源只允许 auto / host。"""
    from sandbox_platform import validate_image_source

    assert validate_image_source("auto") == "auto"
    assert validate_image_source("host") == "host"
    with pytest.raises(ValidationError):
        validate_image_source("proxy")


def test_create_rejects_invalid_image_source(service: SandboxService) -> None:
    """非法镜像来源在动宿主之前就被拒绝。"""
    with pytest.raises(ValidationError):
        service.create(CreateRequest(name="demo", image="busybox", image_source="proxy"))


def test_service_constructible_without_cli(config) -> None:
    """核心模块可在无命令行环境下直接构造与调用。"""
    service = SandboxService(config)
    assert service.list() == []
    assert service.find("nothing") is None


# ---------------------------------------------------------------- 同名并发
def test_name_claim_is_atomic(service: SandboxService) -> None:
    """占位文件是原子的：并发占用同一个沙箱名只有一个能占住。"""
    from sandbox_platform import AlreadyExistsError

    claimed = threading.Event()
    release = threading.Event()
    outcomes: list[str] = []

    def worker() -> None:
        try:
            with service._name_claim("demo"):
                outcomes.append("claimed")
                claimed.set()
                release.wait(timeout=10)
        except AlreadyExistsError:
            outcomes.append("busy")

    first = threading.Thread(target=worker)
    first.start()
    assert claimed.wait(timeout=10)
    second = threading.Thread(target=worker)
    second.start()
    second.join(timeout=10)
    release.set()
    first.join(timeout=10)

    assert sorted(outcomes) == ["busy", "claimed"]


def test_concurrent_create_of_same_name_is_serialized(
    service: SandboxService, monkeypatch: pytest.MonkeyPatch
) -> None:
    """同名并发创建串行化：第二个请求不并行进入创建流程，只拿到「已存在」。"""
    from sandbox_platform import AlreadyExistsError

    entered: list[str] = []
    inside = threading.Event()
    release = threading.Event()
    guard = threading.Lock()
    outcomes: list[str] = []

    def fake_create(request: CreateRequest, name: str, system_user_name: str) -> CreateResult:
        with guard:
            entered.append(name)
        inside.set()
        release.wait(timeout=10)
        service.store.save(_metadata(name))
        return CreateResult(
            metadata=_metadata(name),
            connection=ConnectionInfo(
                socket_path="/run/user/1001/docker.sock",
                container_name=f"sandbox-{name}",
                exec_command="docker exec -it sandbox-demo bash",
                docker_command="docker ps",
            ),
            steps=CREATE_STEP_NAMES,
        )

    monkeypatch.setattr(service, "_create_locked", fake_create)

    def worker() -> None:
        try:
            service.create(CreateRequest(name="demo", image="busybox"))
            outcomes.append("created")
        except AlreadyExistsError:
            outcomes.append("exists")

    first = threading.Thread(target=worker)
    first.start()
    assert inside.wait(timeout=10)
    second = threading.Thread(target=worker)
    second.start()
    time.sleep(0.3)
    release.set()
    first.join(timeout=10)
    second.join(timeout=10)

    assert entered == ["demo"]
    assert sorted(outcomes) == ["created", "exists"]


def test_failed_create_releases_the_name_claim(
    service: SandboxService, monkeypatch: pytest.MonkeyPatch
) -> None:
    """创建失败时占位文件被回收：名字重新可用，不留残留。"""

    def boom(request: CreateRequest, name: str, system_user_name: str) -> CreateResult:
        raise LifecycleError("创建专属用户", "故意失败")

    monkeypatch.setattr(service, "_create_locked", boom)
    with pytest.raises(LifecycleError):
        service.create(CreateRequest(name="demo", image="busybox"))
    assert not service._name_claim_path("demo").exists()


def test_delete_releases_the_name_claim(service: SandboxService) -> None:
    """删除沙箱后名字重新可用：占位文件被回收。"""
    service.store.save(_metadata("demo"))
    claim = service._name_claim_path("demo")
    claim.parent.mkdir(parents=True, exist_ok=True)
    claim.write_text("12345\n", encoding="utf-8")

    service.delete("demo")

    assert not claim.exists()


# ---------------------------------------------------------------- 文件注入声明的容器内路径
def test_create_rejects_file_container_path_conflicting_with_socket(
    service: SandboxService, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """注入的容器内路径撞平台固定挂载的套接字路径：拒绝，不落任何宿主副作用。"""
    _install_fake_passwd(monkeypatch, {})
    host = tmp_path / "data"
    host.mkdir()
    with pytest.raises(ValidationError) as excinfo:
        service.create(
            CreateRequest(
                name="demo",
                image="busybox",
                files=(f"{host}:/var/run/docker.sock",),
            )
        )
    assert "套接字" in str(excinfo.value)


def test_create_rejects_file_container_path_conflicting_with_user_mount(
    service: SandboxService, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """注入的容器内路径撞用户声明挂载的容器内路径：拒绝。"""
    _install_fake_passwd(monkeypatch, {})
    host = tmp_path / "data"
    host.mkdir()
    with pytest.raises(ValidationError) as excinfo:
        service.create(
            CreateRequest(
                name="demo",
                image="busybox",
                mount_declarations=(f"{host}:/data",),
                files=(f"{host}:/data",),
            )
        )
    assert "重复" in str(excinfo.value)


def test_create_rejects_file_source_inside_other_sandbox_home(
    service: SandboxService, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """注入源落在其他沙箱用户家目录内：创建直接拒绝。

    注入源由平台以特权身份读取：家目录里是别的沙箱账号的家，
    平台不能替别人把文件复制进来。
    """
    fake_home = tmp_path / "home"
    victim = fake_home / "sandbox-victim"
    victim.mkdir(parents=True)
    _install_fake_passwd(monkeypatch, {"sandbox-victim": str(victim)})

    with pytest.raises(ValidationError) as excinfo:
        service.create(
            CreateRequest(
                name="demo",
                image="busybox",
                files=(f"{victim}/key:/run/key",),
            )
        )
    assert "沙箱用户家目录" in str(excinfo.value)


def test_create_rejects_file_source_inside_own_sandbox_home(
    service: SandboxService, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """注入源落在本次目标沙箱自己的家目录内：创建直接拒绝，容器不创建。

    口径统一：**没有**「本次新建家目录放行」这条例外。干跑与实跑走同一套
    判定，所以拒绝发生在建用户、起容器之前。
    """
    home = tmp_path / "home" / "sandbox-demo"
    home.mkdir(parents=True)
    (home / "key").write_text("k", encoding="utf-8")
    _install_fake_passwd(monkeypatch, {"sandbox-demo": str(home)})

    def refuse(*args, **kwargs):
        raise AssertionError("容器不该被创建")

    monkeypatch.setattr(UserDaemon, "run_container", refuse)

    with pytest.raises(ValidationError) as excinfo:
        service.create(
            CreateRequest(
                name="demo",
                image="busybox",
                files=(f"{home}/key:/run/key",),
            )
        )
    assert "沙箱用户家目录" in str(excinfo.value)
    assert service.find("demo") is None
    assert not service._name_claim_path("demo").exists()


class StatefulDaemon:
    """用容器 ID 隔离可写层，删除容器时一并丢弃文件。"""

    def __init__(self, home: Path):
        self.context = UserContext("sandbox-demo", 1001, 1001, home)
        self.current_id: str | None = "a" * 64
        self.running = True
        self.layers: dict[str, dict[str, str]] = {self.current_id: {}}
        self.environments: dict[str, dict[str, str]] = {self.current_id: {}}
        self.calls: list[str] = []
        self.targets: list[tuple[str, str]] = []
        self.failures: dict[str, str | CommandError | OSError] = {}
        self.probe_errors: dict[int, CommandError] = {}
        self.labels: dict[str, str] = {}
        self.dependencies: list[str] = []
        self.exit_immediately = False
        self.next_id = 1

    def can_access_path(self, path: str | Path, read_only: bool = False) -> bool:
        return True

    def inspect_container_state(self, name: str) -> tuple[str, bool] | None:
        assert name == "sandbox-demo"
        self.calls.append("inspect")
        error = self.probe_errors.get(self.calls.count("inspect"))
        if error:
            raise error
        return (self.current_id, self.running) if self.current_id else None

    def container_exists(self, name: str) -> bool:
        return self.current_id is not None and name in ("sandbox-demo", self.current_id)

    def container_labels(self, name: str) -> dict[str, str]:
        self._command("labels")
        if name == self.current_id:
            return self.labels
        if name in self.dependencies:
            return {}
        return {}

    def list_container_ids(self) -> set[str]:
        self._command("ps").raise_for_status()
        return set(self.layers)

    def container_id(self, name: str) -> str | None:
        return self.current_id

    def _command(self, action: str) -> CommandResult:
        self.calls.append(action)
        error = self.failures.get(action)
        if isinstance(error, (CommandError, OSError)):
            raise error
        return CommandResult(("docker", action), 1 if error else 0, "", error or "")

    def _target(self, action: str, target: str) -> CommandResult:
        self.targets.append((action, target))
        result = self._command(action)
        if not self.container_exists(target):
            return CommandResult(result.argv, 1, "", f"No such container: {target}")
        return result

    def stop_container(self, name: str) -> CommandResult:
        if name in self.dependencies:
            return self._command(f"stop {name}")
        result = self._target("stop", name)
        if result.ok:
            self.running = False
        return result

    def start_container(self, name: str) -> CommandResult:
        result = self._target("start", name)
        if result.ok:
            self.running = not self.exit_immediately
        return result

    def remove_container(self, name: str) -> CommandResult:
        result = self._target("remove", name)
        if result.ok:
            self.discard()
        return result

    def discard(self) -> None:
        if self.current_id:
            del self.layers[self.current_id]
            del self.environments[self.current_id]
        self.current_id = None
        self.running = False

    def replace(self, running: bool, env: dict[str, str] | None = None) -> str:
        self.discard()
        self.current_id = f"{self.next_id:064x}"
        self.next_id += 1
        self.layers[self.current_id] = {}
        self.environments[self.current_id] = dict(env or {})
        self.running = running
        return self.current_id

    def run_container(self, **kwargs) -> CommandResult:
        assert kwargs["name"] == "sandbox-demo"
        result = self._command("run")
        if not result.ok:
            return result
        if self.current_id:
            return CommandResult(result.argv, 125, "", "Conflict: name already in use")
        created = self.replace(not self.exit_immediately, kwargs["env"])
        return CommandResult(result.argv, 0, created + "\n", "")

    def network_exists(self, name: str) -> bool:
        self.calls.append("network")
        return False

    def create_network(self, name: str) -> CommandResult:
        return self._command("create_network")

    def containers_on_network(self, network: str) -> list[str]:
        return ["sandbox-demo", *self.dependencies]

    def is_active(self) -> bool:
        return True

    def wait_for_socket(self, timeout: int) -> bool:
        self.calls.append("socket")
        return True


@pytest.fixture
def lifecycle_daemon(service, monkeypatch, tmp_path) -> StatefulDaemon:
    daemon = StatefulDaemon(tmp_path)
    user = SystemUser("sandbox-demo", 1001, 1001, tmp_path)
    userspace = Mock()
    userspace.lookup_user.return_value = userspace.ensure_user.return_value = user
    userspace.allocate_subid_range.return_value = SubIdRange(165536, 65536)
    userspace.write_docker_unit.return_value = tmp_path / "docker.service"
    monkeypatch.setattr(service, "userspace", userspace)
    monkeypatch.setattr("sandbox_platform.lifecycle.UserDaemon", lambda *args: daemon)
    monkeypatch.setattr(service, "_ensure_proxy_running", lambda step: daemon.calls.append("proxy"))
    monkeypatch.setattr(service.proxy, "install_ca_bundle", lambda user: daemon.calls.append("ca"))
    monkeypatch.setattr(service, "_ensure_data_directories", lambda: None)
    monkeypatch.setattr(service.privilege, "enabled", False)
    monkeypatch.setattr(
        service.images, "ensure_image_from_source", lambda *a, **kw: daemon.calls.append("image")
    )
    monkeypatch.setattr(service.forwards, "stop_for_sandbox", Mock(return_value=Mock(failed=[])))
    check = service._ensure_staged_files_exist

    def check_staged(files):
        daemon.calls.append("staged")
        check(files)

    monkeypatch.setattr(service, "_ensure_staged_files_exist", check_staged)
    return daemon


def _seed(service, daemon, *, running=True, missing=False, missing_file=False):
    metadata = _metadata()
    metadata.state = "running" if running else "stopped"
    metadata.container_id = daemon.current_id
    if missing_file:
        metadata.files = [MountSpec(str(daemon.context.home / "missing"), "/run/key", True)]
    service.store.save(metadata)
    daemon.running = running
    if missing:
        daemon.discard()
    return metadata.container_id


def test_stop_start_reuses_existing_container(service, lifecycle_daemon):
    daemon = lifecycle_daemon
    original = _seed(service, daemon)
    service.stop("demo")
    stopped = service.get("demo")
    assert stopped.state == "stopped" and not daemon.running
    assert stopped.container_id == daemon.current_id == original
    service.start("demo")
    persisted = service.get("demo")
    assert persisted.state == "running" and daemon.running
    assert persisted.container_id == daemon.current_id == original
    assert daemon.targets == [("stop", original), ("start", original)]
    assert "run" not in daemon.calls and "remove" not in daemon.calls
    assert daemon.calls == [
        "inspect", "stop", "inspect",
        "socket", "inspect", "staged", "proxy", "ca", "start", "inspect",
    ]


def test_stop_start_preserves_workspace_file(service, lifecycle_daemon):
    daemon = lifecycle_daemon
    original = _seed(service, daemon)
    path = "/workspace/restart-check.txt"
    daemon.layers[original][path] = "keep-me"
    service.stop("demo")
    assert daemon.layers[original][path] == "keep-me"
    service.start("demo")
    assert daemon.layers[service.get("demo").container_id][path] == "keep-me"
    assert daemon.current_id == original


def test_stop_start_does_not_add_missing_credentials(service, lifecycle_daemon):
    daemon = lifecycle_daemon
    original = _seed(service, daemon)
    service.stop("demo")
    service.start("demo", image_cache_url="http://new:123", image_cache_token="new-token")
    assert daemon.current_id == original
    assert daemon.environments[original] == {}
    assert "run" not in daemon.calls


def test_start_running_container_is_idempotent(service, lifecycle_daemon):
    daemon = lifecycle_daemon
    original = _seed(service, daemon, missing_file=True)
    stale = service.get("demo")
    stale.state, stale.container_id = "stopped", "stale"
    service.store.save(stale)
    service.start("demo")
    persisted = service.get("demo")
    assert persisted.state == "running" and persisted.container_id == original
    assert daemon.calls == ["socket", "inspect"]


def test_start_creates_container_only_when_missing(service, lifecycle_daemon):
    daemon = lifecycle_daemon
    original = _seed(service, daemon, missing=True)
    service.start("demo")
    persisted = service.get("demo")
    assert persisted.state == "running" and persisted.container_id == daemon.current_id
    assert persisted.container_id and persisted.container_id != original
    assert daemon.layers == {persisted.container_id: {}}
    assert daemon.calls == [
        "socket", "inspect", "staged", "proxy", "ca", "image", "network", "create_network",
        "run", "inspect",
    ]


def test_start_missing_staged_files_preserves_existing_container(service, lifecycle_daemon):
    daemon = lifecycle_daemon
    original = _seed(service, daemon, running=False, missing_file=True)
    with pytest.raises(LifecycleError, match="注入文件副本已不存在"):
        service.start("demo")
    persisted = service.get("demo")
    assert persisted.state == "stopped" and not daemon.running
    assert persisted.container_id == daemon.current_id == original
    assert daemon.calls.count("proxy") == 0
    assert not {"image", "network", "remove", "run", "start"}.intersection(daemon.calls)


def test_start_missing_staged_files_skips_creation(service, lifecycle_daemon):
    daemon = lifecycle_daemon
    _seed(service, daemon, running=False, missing=True, missing_file=True)
    with pytest.raises(LifecycleError, match="注入文件副本已不存在"):
        service.start("demo")
    assert service.get("demo").state == "stopped"
    assert daemon.calls.count("proxy") == 0
    assert not {"image", "network", "remove", "run", "start"}.intersection(daemon.calls)


def test_start_failure_preserves_stopped_state(service, lifecycle_daemon):
    daemon = lifecycle_daemon
    original = _seed(service, daemon, running=False)
    daemon.failures["start"] = "start failed"
    with pytest.raises(LifecycleError, match="start failed"):
        service.start("demo")
    persisted = service.get("demo")
    assert persisted.state == "stopped" and persisted.container_id == original
    assert daemon.calls.count("start") == 1
    assert "run" not in daemon.calls and "remove" not in daemon.calls


def _race_run(daemon, monkeypatch, *, before, running):
    run = daemon.run_container

    def race(**kwargs):
        if before:
            daemon.replace(running)
        result = run(**kwargs)
        if not before:
            daemon.replace(running)
        return result

    monkeypatch.setattr(daemon, "run_container", race)


@pytest.mark.parametrize("running", [True, False])
def test_run_conflict_preserves_competitor(service, lifecycle_daemon, monkeypatch, running):
    daemon = lifecycle_daemon
    original = _seed(service, daemon, running=False, missing=True)
    _race_run(daemon, monkeypatch, before=True, running=running)
    with pytest.raises(LifecycleError, match="启动沙箱容器失败.*Conflict"):
        service.start("demo")
    persisted = service.get("demo")
    assert persisted.container_id == daemon.current_id != original
    assert persisted.state == ("running" if running else "stopped")
    assert daemon.running is running
    assert daemon.calls.count("run") == 1 and daemon.targets == []


def test_start_rejects_replacement_after_run(service, lifecycle_daemon, monkeypatch):
    daemon = lifecycle_daemon
    _seed(service, daemon, missing=True)
    _race_run(daemon, monkeypatch, before=False, running=True)
    with pytest.raises(LifecycleError, match="ID 已变化"):
        service.start("demo")
    persisted = service.get("demo")
    assert persisted.container_id == daemon.current_id and persisted.state == "running"
    assert daemon.calls.count("run") == 1 and daemon.targets == []


@pytest.mark.parametrize("action", ["start", "stop"])
@pytest.mark.parametrize("before", [True, False], ids=["before-command", "after-command"])
def test_replacement_during_main_command(service, lifecycle_daemon, monkeypatch, action, before):
    daemon = lifecycle_daemon
    original = _seed(service, daemon, running=action == "stop")
    method = f"{action}_container"
    command = getattr(daemon, method)
    # 命令前替换时，按名操作会误改新容器。命令后替换时，新容器状态恰好符合预期。
    running = (action == "stop") if before else (action == "start")

    def race(target):
        if before:
            daemon.replace(running)
        result = command(target)
        if not before:
            daemon.replace(running)
        return result

    monkeypatch.setattr(daemon, method, race)
    with pytest.raises(LifecycleError, match="ID 已变化"):
        getattr(service, action)("demo")
    assert daemon.targets == [(action, original)]
    assert daemon.running is running
    persisted = service.get("demo")
    assert persisted.container_id == daemon.current_id != original
    assert persisted.state == ("running" if running else "stopped")
    service.forwards.stop_for_sandbox.assert_not_called()


def test_start_reports_replacement_during_failed_proxy_setup(service, lifecycle_daemon, monkeypatch):
    daemon = lifecycle_daemon
    original = _seed(service, daemon, running=False)

    def fail_proxy(step, user):
        daemon.replace(True)
        raise LifecycleError(step, "代理准备失败")

    monkeypatch.setattr(service, "_ensure_proxy_ready", fail_proxy)
    with pytest.raises(LifecycleError, match="同名容器冲突.*ID 已变化"):
        service.start("demo")
    persisted = service.get("demo")
    assert persisted.container_id == daemon.current_id != original
    assert persisted.state == "running" and daemon.targets == []


def test_stale_state_corrected_before_failed_precheck(service, lifecycle_daemon):
    daemon = lifecycle_daemon
    _seed(service, daemon, missing_file=True)
    actual = daemon.replace(False)
    daemon.probe_errors[2] = CommandError(["docker"], 124)
    with pytest.raises(LifecycleError, match="注入文件副本已不存在"):
        service.start("demo")
    assert daemon.calls.count("inspect") == 2
    persisted = service.get("demo")
    assert persisted.state == "stopped" and persisted.container_id == actual


def test_stop_failure_preserves_running_state(service, lifecycle_daemon):
    daemon = lifecycle_daemon
    original = _seed(service, daemon)
    daemon.failures["stop"] = "stop failed"
    with pytest.raises(LifecycleError, match="stop failed"):
        service.stop("demo")
    persisted = service.get("demo")
    assert persisted.state == "running" and persisted.container_id == original
    assert daemon.calls.count("stop") == 1
    service.forwards.stop_for_sandbox.assert_not_called()


@pytest.mark.parametrize("action", ["start", "stop"])
def test_container_probe_failure_never_creates_or_removes(service, lifecycle_daemon, action):
    daemon = lifecycle_daemon
    original = _seed(service, daemon)
    error = CommandError(["docker", "container", "inspect"], 1, stderr="unreachable")
    daemon.probe_errors[1] = error
    with pytest.raises(LifecycleError) as exc:
        getattr(service, action)("demo")
    assert exc.value.cause is error
    assert not {"proxy", "image", "network", "start", "stop", "run", "remove"}.intersection(daemon.calls)
    persisted = service.get("demo")
    assert persisted.state == "running" and persisted.container_id == original


@pytest.mark.parametrize("action", ["start", "stop", "run"])
def test_command_timeout_preserves_cause_and_last_state(service, lifecycle_daemon, action):
    daemon = lifecycle_daemon
    original = _seed(service, daemon, running=action == "stop", missing=action == "run")
    stale = service.get("demo")
    stale.state = "stopped" if action == "stop" else "running"
    service.store.save(stale)
    timeout = CommandError(["docker", action], 124, stderr="timeout")
    daemon.failures[action] = timeout
    daemon.probe_errors[2] = CommandError(["docker"], 1, stderr="unreachable")
    with pytest.raises(LifecycleError) as exc:
        (service.stop if action == "stop" else service.start)("demo")
    assert exc.value.cause is timeout
    assert daemon.calls.count("inspect") == 2
    persisted = service.get("demo")
    assert persisted.state == ("running" if action == "stop" else "stopped")
    assert persisted.container_id == original


@pytest.mark.parametrize("missing", [True, False])
def test_start_detects_immediate_exit(service, lifecycle_daemon, missing):
    daemon = lifecycle_daemon
    _seed(service, daemon, running=False, missing=missing)
    daemon.exit_immediately = True
    # 第二次探测已确认退出，不能用更多探测覆盖这个可靠结果。
    daemon.probe_errors[3] = CommandError(["docker"], 124)
    with pytest.raises(LifecycleError):
        service.start("demo")
    persisted = service.get("demo")
    assert persisted.state == "stopped" and persisted.container_id == daemon.current_id
    assert daemon.calls.count("inspect") == 2
    assert "remove" not in daemon.calls


def test_start_reconciles_after_failed_confirmation(service, lifecycle_daemon):
    daemon = lifecycle_daemon
    _seed(service, daemon, running=False, missing=True)
    error = CommandError(["docker", "inspect"], 124)
    daemon.probe_errors[2] = error
    with pytest.raises(LifecycleError) as exc:
        service.start("demo")
    assert exc.value.cause is error
    persisted = service.get("demo")
    assert persisted.state == "running" and persisted.container_id == daemon.current_id
    assert daemon.calls.count("run") == 1 and "remove" not in daemon.calls


@pytest.mark.parametrize("missing", [True, False])
def test_stop_is_idempotent(service, lifecycle_daemon, missing):
    daemon = lifecycle_daemon
    _seed(service, daemon, running=False, missing=missing)
    service.stop("demo")
    assert "stop" not in daemon.calls
    assert service.get("demo").state == "stopped"
    service.forwards.stop_for_sandbox.assert_called_once_with("demo")


def test_dependency_failures_are_logged_after_main_stop(service, lifecycle_daemon, caplog):
    daemon = lifecycle_daemon
    _seed(service, daemon)
    daemon.dependencies = ["db", "cache", "other"]
    daemon.failures["stop db"] = "permission denied"
    daemon.failures["stop cache"] = CommandError(["docker", "stop"], 124, stderr="timeout")
    with caplog.at_level("ERROR"):
        service.stop("demo")
    persisted = service.get("demo")
    assert persisted.state == "stopped" and persisted.dependency_containers == daemon.dependencies
    assert any("db" in msg and "permission denied" in msg for msg in caplog.messages)
    assert any("cache" in msg and "timeout" in msg for msg in caplog.messages)
    assert "stop other" in daemon.calls
    service.forwards.stop_for_sandbox.assert_called_once_with("demo")


@pytest.mark.parametrize("boundary", ["probe", "stop"])
def test_dependency_permission_error_is_nonfatal(
    service, lifecycle_daemon, monkeypatch, caplog, boundary
):
    daemon = lifecycle_daemon
    _seed(service, daemon)
    metadata = service.get("demo")
    daemon.dependencies = metadata.dependency_containers = ["db", "cache"]
    service.store.save(metadata)
    error = PermissionError("access denied")
    if boundary == "probe":
        monkeypatch.setattr(daemon, "containers_on_network", Mock(side_effect=error))
    else:
        daemon.failures["stop db"] = error
    with caplog.at_level("ERROR"):
        result = service.stop("demo")
    assert result.state == service.get("demo").state == "stopped"
    assert "access denied" in caplog.text
    assert "stop db" in daemon.calls and "stop cache" in daemon.calls
    service.forwards.stop_for_sandbox.assert_called_once_with("demo")


@pytest.fixture
def create_daemon(service, lifecycle_daemon, monkeypatch):
    daemon = lifecycle_daemon
    for method in ("wait_for_runtime_dir", "ensure_user_manager", "systemctl_retry"):
        monkeypatch.setattr(
            daemon, method, Mock(return_value=CommandResult((), 0, "", "")), raising=False
        )
    monkeypatch.setattr(service, "_rollback_unit", lambda *args: Mock())
    daemon.discard()
    return daemon


def test_ca_installed_before_daemon_start(service, create_daemon, monkeypatch):
    daemon = create_daemon
    daemon.replace(True)
    _seed(service, daemon)
    monkeypatch.setattr(daemon, "is_active", lambda: False)
    daemon.systemctl_retry.side_effect = lambda args: daemon._command(args[0])
    service.start("demo")
    assert daemon.calls == ["ca", "daemon-reload", "enable", "start", "socket", "inspect"]


def test_owner_registration_failure_rolls_back_only_new_user(
    service, new_user_daemon, monkeypatch
) -> None:
    """归属落盘失败时回收本次新建账号，保留既有账号。"""
    from contextlib import nullcontext

    class HostState:
        def locked(self):
            return nullcontext()

        def read(self):
            return {"sandboxes": {}, "networks": {}}

        def write(self, state):
            raise OSError("simulated ownership write failure")

    service.host_state = HostState()  # type: ignore[assignment]
    service.userspace.lookup_user.return_value = None
    service.userspace.user_exists.return_value = True

    with pytest.raises(LifecycleError, match="ownership write failure"):
        service.create(CreateRequest(name="demo", image="busybox"))

    service.userspace.remove_user.assert_called_once_with(
        service.userspace.ensure_user.return_value
    )


def test_create_conflict_never_removes_competitor(service, create_daemon, monkeypatch):
    daemon = create_daemon
    _race_run(daemon, monkeypatch, before=True, running=True)
    with pytest.raises(LifecycleError, match="Conflict"):
        service.create(CreateRequest(name="demo", image="busybox"))
    assert daemon.targets == [] and daemon.running
    assert service.find("demo") is None


@pytest.fixture
def new_user_daemon(service, create_daemon, monkeypatch):
    daemon = create_daemon
    service.userspace.ensure_user.return_value = SystemUser(
        "sandbox-demo", 1001, 1001, daemon.context.home, created=True
    )
    monkeypatch.setattr(service, "_remove_home", Mock())
    monkeypatch.setattr(service, "_rollback_unit", lambda *args: lambda: daemon._command("stop_unit"))
    monkeypatch.setattr(daemon, "network_exists", Mock(side_effect=[False, True]))
    monkeypatch.setattr(
        daemon, "remove_network", Mock(return_value=CommandResult((), 0, "", "")), raising=False
    )
    return daemon


@pytest.mark.parametrize("before_probe", [True, False])
@pytest.mark.parametrize("user_exists", [True, False])
def test_create_conflict_keeps_new_user_home(
    service, new_user_daemon, monkeypatch, caplog, before_probe, user_exists
):
    daemon = new_user_daemon
    service.userspace.user_exists.return_value = user_exists
    if before_probe:
        daemon.replace(False)
        error = "同名容器已被非本平台管理的容器占用"
    else:
        _race_run(daemon, monkeypatch, before=True, running=False)
        error = "启动沙箱容器失败.*Conflict"
    with caplog.at_level("ERROR"), pytest.raises(LifecycleError, match=error):
        service.create(CreateRequest(name="demo", image="busybox"))
    service.userspace.remove_user.assert_not_called()
    service._remove_home.assert_not_called()
    daemon.remove_network.assert_called_once_with("demo-net")
    assert daemon.targets == [] and daemon.current_id
    assert "家目录保留，仍有容器未回收" in caplog.text
    service.userspace.remove_subid_range.assert_not_called()
    assert "stop_unit" not in daemon.calls


@pytest.mark.parametrize("failure", ["daemon unavailable", PermissionError("access denied")])
def test_create_keeps_new_user_when_enumeration_fails(service, new_user_daemon, caplog, failure):
    daemon = new_user_daemon
    daemon.failures.update(run="original error", ps=failure)
    with caplog.at_level("ERROR"), pytest.raises(LifecycleError, match="original error"):
        service.create(CreateRequest(name="demo", image="busybox"))
    service.userspace.remove_user.assert_not_called()
    service._remove_home.assert_not_called()
    daemon.remove_network.assert_called_once_with("demo-net")
    assert "家目录保留" in caplog.text and str(failure) in caplog.text


@pytest.mark.parametrize("remove_failed", [False, True])
def test_create_checks_all_containers_before_stopping_daemon(service, new_user_daemon, remove_failed):
    daemon = new_user_daemon
    if remove_failed:
        daemon.failures["remove"] = "removal denied"
    daemon.exit_immediately = True
    with pytest.raises(LifecycleError, match="启动后沙箱容器未运行"):
        service.create(CreateRequest(name="demo", image="busybox"))
    assert daemon.calls.index("remove") < daemon.calls.index("ps")
    if remove_failed:
        assert "stop_unit" not in daemon.calls
        service.userspace.remove_user.assert_not_called()
        service.userspace.remove_subid_range.assert_not_called()
    else:
        assert daemon.calls.index("ps") < daemon.calls.index("stop_unit")
        service.userspace.remove_user.assert_called_once_with(service.userspace.ensure_user.return_value)


def test_create_rollback_keeps_home_for_unrelated_container(service, new_user_daemon, caplog):
    daemon = new_user_daemon
    daemon.layers["f" * 64] = {"/workspace/file": "keep"}
    daemon.failures["remove"] = "removal denied"
    daemon.exit_immediately = True
    with caplog.at_level("ERROR"), pytest.raises(LifecycleError, match="启动后沙箱容器未运行"):
        service.create(CreateRequest(name="demo", image="busybox"))
    service.userspace.remove_user.assert_not_called()
    assert "家目录保留，仍有容器未回收" in caplog.text


def test_create_rejects_replacement_and_rolls_back_by_id(service, create_daemon, monkeypatch):
    daemon = create_daemon
    created = f"{daemon.next_id:064x}"
    _race_run(daemon, monkeypatch, before=False, running=True)
    with pytest.raises(LifecycleError, match="ID 已变化"):
        service.create(CreateRequest(name="demo", image="busybox"))
    assert daemon.targets == [("remove", created)]
    assert daemon.current_id != created and daemon.running
    assert service.find("demo") is None


@pytest.mark.parametrize("stdout", ["", "sandbox-demo", "a" * 12, "a" * 64 + "\n" + "b" * 64])
def test_create_bad_run_id_never_removes_by_name(service, create_daemon, monkeypatch, stdout):
    daemon = create_daemon
    run = daemon.run_container

    def malformed(**kwargs):
        result = run(**kwargs)
        return CommandResult(result.argv, 0, stdout, "")

    monkeypatch.setattr(daemon, "run_container", malformed)
    with pytest.raises(LifecycleError, match="容器 ID"):
        service.create(CreateRequest(name="demo", image="busybox"))
    assert daemon.targets == [] and daemon.running
    assert service.find("demo") is None


@pytest.mark.parametrize("network", [None, "shared-net"])
@pytest.mark.parametrize("error", ["removal denied", PermissionError("removal denied")])
def test_create_rollback_logs_removal_failure_without_masking_error(
    service, create_daemon, caplog, monkeypatch, network, error
):
    daemon = create_daemon
    daemon.exit_immediately = True
    daemon.failures["remove"] = error
    monkeypatch.setattr(daemon, "network_exists", lambda name: True)
    remove_network = Mock(return_value=CommandResult((), 0, "", ""))
    monkeypatch.setattr(daemon, "remove_network", remove_network, raising=False)
    with caplog.at_level("ERROR"), pytest.raises(LifecycleError, match="启动后沙箱容器未运行"):
        service.create(CreateRequest(name="demo", image="busybox", network_name=network))
    assert "removal denied" in caplog.text
    assert daemon.targets == [("remove", daemon.current_id)]
    if network is None:
        remove_network.assert_called_once_with("demo-net")
    else:
        remove_network.assert_not_called()
    service.userspace.remove_subid_range.assert_not_called()


@pytest.mark.parametrize("labels", [
    {},
    {LABEL_NAME: "other", LABEL_MANAGED: "true"},
    {LABEL_NAME: "demo"},
    {LABEL_NAME: "demo", LABEL_MANAGED: "false"},
    {LABEL_MANAGED: "true"},
])
def test_create_rejects_unowned_container(service, create_daemon, labels):
    daemon = create_daemon
    original = daemon.replace(False)
    daemon.labels = labels
    with pytest.raises(LifecycleError, match="同名容器已被非本平台管理的容器占用"):
        service.create(CreateRequest(name="demo", image="busybox"))
    assert daemon.current_id == original and daemon.targets == []
    assert "labels" in daemon.calls and "run" not in daemon.calls


@pytest.mark.parametrize("probe", ["inspect", "labels"])
def test_create_rejects_failed_ownership_probe(service, create_daemon, probe):
    daemon = create_daemon
    original = daemon.replace(True)
    if probe == "inspect":
        daemon.probe_errors[1] = CommandError(["docker"], 124)
    else:
        daemon.failures[probe] = PermissionError("access denied")
    with pytest.raises(LifecycleError, match="同名容器已被非本平台管理的容器占用"):
        service.create(CreateRequest(name="demo", image="busybox"))
    assert daemon.current_id == original and daemon.targets == []
    assert "run" not in daemon.calls


def test_create_removes_owned_container_by_id(service, create_daemon):
    daemon = create_daemon
    original = daemon.replace(False)
    daemon.labels = {LABEL_NAME: "demo", LABEL_MANAGED: "true"}
    result = service.create(CreateRequest(name="demo", image="busybox"))
    assert daemon.targets == [("remove", original)]
    assert daemon.calls.index("labels") < daemon.calls.index("remove") < daemon.calls.index("run")
    assert result.metadata.container_id == daemon.current_id != original


def test_create_preserves_replacement_after_label_check(service, create_daemon, monkeypatch):
    daemon = create_daemon
    original = daemon.replace(True)

    def labels(target):
        assert target == original
        daemon.replace(False)
        return {LABEL_NAME: "demo", LABEL_MANAGED: "true"}

    monkeypatch.setattr(daemon, "container_labels", labels)
    with pytest.raises(LifecycleError, match="删除已有容器"):
        service.create(CreateRequest(name="demo", image="busybox"))
    assert daemon.targets == [("remove", original)]
    assert daemon.current_id and daemon.current_id != original and "run" not in daemon.calls


@pytest.mark.parametrize("error", ["removal failed", CommandError(["docker"], 124)])
def test_create_aborts_when_existing_container_removal_fails(service, create_daemon, error):
    daemon = create_daemon
    original = daemon.replace(True)
    daemon.labels = {LABEL_NAME: "demo", LABEL_MANAGED: "true"}
    daemon.failures["remove"] = error
    with pytest.raises(LifecycleError) as exc:
        service.create(CreateRequest(name="demo", image="busybox"))
    assert exc.value.step == CREATE_STEP_NAMES[4]
    if isinstance(error, CommandError):
        assert exc.value.cause is error
    else:
        assert error in str(exc.value)
    assert daemon.targets == [("remove", original)] and "run" not in daemon.calls
    assert daemon.calls.index("labels") < daemon.calls.index("remove")
    assert service.find("demo") is None
    service.userspace.remove_subid_range.assert_not_called()


@pytest.mark.parametrize("raises", [True, False])
def test_forward_failure_keeps_stopped_state_and_record(service, lifecycle_daemon, caplog, raises):
    daemon = lifecycle_daemon
    _seed(service, daemon)
    daemon.dependencies = ["db"]
    record = ForwardRecord(id="abc123def456", sandbox="demo", container_port=8080)
    service.forwards.store.save(record)
    stop = service.forwards.stop_for_sandbox
    if raises:
        stop.side_effect = CommandError(["docker"], 124, stderr="forward timeout")
    else:
        stop.return_value = Mock(failed=["forward timeout"])
    with caplog.at_level("ERROR"):
        service.stop("demo", stop_dependencies=False)
    assert service.get("demo").state == "stopped"
    assert "stop db" not in daemon.calls
    stop.assert_called_once_with("demo")
    assert "forward timeout" in caplog.text
    assert service.forwards.store.load(record.id) is not None
