from __future__ import annotations

import json
from pathlib import Path

import pytest

from sandbox_platform._io_rpc import RemoteDaemon, RemoteForwards
from sandbox_platform._root_rpc import (
    RootClient,
    RemoteSandboxService,
    _create_request,
    _from_json,
    _json_value,
    dispatch,
)
from sandbox_platform.config import PlatformConfig
from sandbox_platform.errors import ValidationError
from sandbox_platform.lifecycle import CreateRequest, CreateResult, ConnectionInfo
from sandbox_platform.metadata import SandboxMetadata


def test_fixed_sudo_command_and_json_native_call(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    config = PlatformConfig(home=tmp_path, deployer_uid=4201, service_uid=4202)
    client = RootClient(config)
    assert client.argv == ["/usr/bin/sudo", "-n", "/opt/sandbox-platform/4201/bin/sandbox-helper"]

    captured: dict[str, object] = {}

    class Completed:
        stdout = '{"ok":true,"data":{"images":[]}}\n'
        returncode = 0

    def run(argv: list[str], **kwargs: object) -> Completed:
        captured["argv"] = argv
        captured["input"] = kwargs["input"]
        captured["env"] = kwargs["env"]
        return Completed()

    monkeypatch.setattr("sandbox_platform._root_rpc.subprocess.run", run)
    data = client.call("cache.list_images", {})
    assert data == {"images": []}
    assert captured["argv"] == client.argv
    assert json.loads(str(captured["input"])) == {"op": "cache.list_images", "payload": {}}
    assert "HOME" not in captured["env"]
    with pytest.raises(ValidationError):
        client.call("io.host_command", {})


def test_launcher_uses_isolated_stdlib_bootstrap_and_trusted_core() -> None:
    launcher = Path(__file__).parents[1] / "root" / "sandbox-helper"
    source = launcher.read_text(encoding="utf-8")
    assert source.startswith("#!/usr/bin/python3 -I\n")
    assert "registered_deployer(service_uid)" in source
    assert "trusted_tree(core)" in source
    assert source.index("trusted_tree(core)") < source.index("from sandbox_platform._root_helper import main")


def test_create_payload_codec_round_trip() -> None:
    request = CreateRequest(
        name="demo", image="busybox:latest", mount_declarations=("/data:/data",),
        files=("/tmp/a:/a",), command=("sh", "-lc", "echo ok"), env={"A": "b"},
        workdir="/work", image_source="host", image_cache_url="http://127.0.0.1", image_cache_token="secret",
    )
    payload = {
        "name": request.name, "image": request.image,
        "mount_declarations": list(request.mount_declarations), "files": list(request.files),
        "command": list(request.command or ()), "env": request.env, "workdir": request.workdir,
        "image_source": request.image_source, "image_cache_url": request.image_cache_url,
        "image_cache_token": request.image_cache_token,
    }
    decoded = _create_request(payload)
    assert decoded == request
    with pytest.raises(ValidationError):
        _create_request({**payload, "arbitrary_argv": ["sh", "-c", "id"]})


def test_known_rpc_ops_validate_exact_payload_and_names() -> None:
    with pytest.raises(ValidationError, match="bad input"):
        RootClient._raise_remote({"type": "ValidationError", "message": "bad input"})

    class Stub:
        config = PlatformConfig()
        privilege = object()

        def get(self, name: str) -> str:
            return name

    assert dispatch(Stub(), "get", {"name": "demo"}) == "demo"
    with pytest.raises(ValidationError):
        dispatch(Stub(), "get", {"name": "demo", "path": "/etc/passwd"})
    with pytest.raises(ValidationError):
        dispatch(Stub(), "arbitrary", {})


def test_dataclass_wire_codec_restores_public_result_types() -> None:
    metadata = SandboxMetadata(
        name="demo", system_user="i" + "a" * 30, uid=1001, gid=1001, home="/home/demo",
        subid_start=100000, subid_length=65536, image="busybox", socket_path="/run/docker.sock",
        socket_mount_path="/var/run/docker.sock", container_name="sandbox-demo", container_id="",
        network_name="demo-net", unit_path="/home/demo/.config/systemd/user/docker.service",
    )
    result = CreateResult(
        metadata=metadata,
        connection=ConnectionInfo("/run/docker.sock", "sandbox-demo", "docker exec", "docker ps"),
        steps=("step",),
    )
    restored = _from_json(_json_value(result))
    assert isinstance(restored, CreateResult)
    assert isinstance(restored.metadata, SandboxMetadata)
    assert restored.metadata.name == "demo"
    assert restored.connection.socket_path == "/run/docker.sock"


def test_remote_facade_exposes_io_adapters(tmp_path: Path) -> None:
    service = RemoteSandboxService(
        PlatformConfig(home=tmp_path, deployer_uid=4201, service_uid=4202)
    )
    assert isinstance(service.forwards, RemoteForwards)
    assert service.forwards.client is service.client
    daemon = service.daemon_for("demo")
    assert isinstance(daemon, RemoteDaemon)
    assert daemon.client is service.client
    assert daemon.name == "demo"
