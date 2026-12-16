"""受限高层 root RPC 客户端与显式 JSON codec。"""
from __future__ import annotations

import json
import re
import subprocess
from dataclasses import fields, is_dataclass
from pathlib import Path
from typing import Any

from .config import PlatformConfig
from .errors import (
    AlreadyExistsError, CacheScanError, CommandError, ConfigError, ForwardError,
    ImageError, ImageNotFoundError, LifecycleError, NotFoundError, ProxyError,
    RefreshError, SandboxConflictError, SandboxError, TransferError, ValidationError,
)
from .images import HostImage
from .lifecycle import (
    ConnectionInfo, CreateRequest, CreateResult, DeleteResult, ProxyRestartResult,
    ReclaimPlan, SandboxService,
)
from .metadata import InjectionRecord, SandboxMetadata
from .mounts import MountSpec
from .proxy import ProxyContainerStatus, ProxyStatus
from .refresh import RefreshResult

_ALLOWED_IO_METHODS = frozenset(
    f"io.forwards.{name}"
    for name in (
        "find", "get", "list", "create", "stop", "stop_for_sandbox",
        "reclaim_for_sandbox", "purge_leftover",
    )
) | frozenset({"io.daemon", "io.stream.forward", "io.stream.exec", "io.stream.pty"})
MAX_RPC_LINE = 4 * 1024 * 1024
_ERROR_TYPES: dict[str, type[SandboxError]] = {
    cls.__name__: cls for cls in (
        AlreadyExistsError, CacheScanError, CommandError, ConfigError, ForwardError,
        ImageError, ImageNotFoundError, LifecycleError, NotFoundError, ProxyError,
        RefreshError, SandboxConflictError, SandboxError, TransferError, ValidationError,
    )
}


def _json_value(value: Any) -> Any:
    """Encode only known platform values and JSON primitives; reject arbitrary objects."""
    if value is None or isinstance(value, (str, int, float, bool)):
        return value
    if isinstance(value, Path):
        return {"$type": "Path", "value": str(value)}
    if isinstance(value, tuple):
        return [_json_value(item) for item in value]
    if isinstance(value, list):
        return [_json_value(item) for item in value]
    if isinstance(value, dict) and all(isinstance(k, str) for k in value):
        return {k: _json_value(v) for k, v in value.items()}
    if is_dataclass(value) and not isinstance(value, type):
        allowed = {
            SandboxMetadata, InjectionRecord, MountSpec, ConnectionInfo, CreateResult,
            ReclaimPlan, DeleteResult, ProxyRestartResult, HostImage, ProxyStatus,
            ProxyContainerStatus, RefreshResult,
        }
        if type(value) not in allowed:
            raise TypeError(f"unsupported RPC result type: {type(value).__name__}")
        return {"$type": type(value).__name__, **{f.name: _json_value(getattr(value, f.name)) for f in fields(value)}}
    raise TypeError(f"unsupported RPC JSON value: {type(value).__name__}")


_RESULT_TYPES = {
    cls.__name__: cls for cls in (
        SandboxMetadata, InjectionRecord, MountSpec, ConnectionInfo, CreateResult,
        ReclaimPlan, DeleteResult, ProxyRestartResult, HostImage, ProxyStatus,
        ProxyContainerStatus, RefreshResult,
    )
}


def _from_json(value: Any) -> Any:
    if isinstance(value, list):
        return [_from_json(item) for item in value]
    if not isinstance(value, dict):
        return value
    tag = value.get("$type")
    if tag == "Path":
        if set(value) != {"$type", "value"} or not isinstance(value["value"], str):
            raise ValueError("malformed Path RPC value")
        return Path(value["value"])
    decoded = {key: _from_json(item) for key, item in value.items() if key != "$type"}
    if tag is None:
        return decoded
    cls = _RESULT_TYPES.get(tag)
    if cls is None:
        raise ValueError(f"unknown RPC result type {tag!r}")
    if cls is SandboxMetadata:
        return SandboxMetadata(**decoded)
    if cls is CreateResult:
        return CreateResult(**decoded)
    if cls is DeleteResult:
        return DeleteResult(**decoded)
    if cls is ProxyStatus:
        return ProxyStatus(**decoded)
    if cls is ProxyContainerStatus:
        return ProxyContainerStatus(**decoded)
    if cls in (MountSpec, InjectionRecord, ConnectionInfo, ReclaimPlan,
               ProxyRestartResult, HostImage, RefreshResult):
        return cls(**decoded)
    raise ValueError(f"unsupported RPC result type {tag!r}")


def _create_request(payload: dict[str, Any]) -> CreateRequest:
    allowed = {"name", "image", "mount_declarations", "files", "command", "env", "workdir",
               "network_name", "image_source", "image_cache_url", "image_cache_token"}
    _exact(payload, allowed)
    for key in ("name", "image"):
        _str(payload, key)
    for key in ("mount_declarations", "files"):
        if key in payload and not _str_list(payload[key]):
            raise ValidationError(f"{key} must be an array of strings")
    command = payload.get("command")
    if command is not None and not _str_list(command):
        raise ValidationError("command must be an array of strings or null")
    env = payload.get("env", {})
    if not isinstance(env, dict) or any(not isinstance(k, str) or not isinstance(v, str) for k, v in env.items()):
        raise ValidationError("env must be an object of strings")
    for key in ("workdir", "network_name", "image_source", "image_cache_url", "image_cache_token"):
        if payload.get(key) is not None and not isinstance(payload[key], str):
            raise ValidationError(f"{key} must be a string or null")
    return CreateRequest(
        name=payload["name"], image=payload["image"],
        mount_declarations=tuple(payload.get("mount_declarations", ())),
        files=tuple(payload.get("files", ())), command=None if command is None else tuple(command),
        env=dict(env), workdir=payload.get("workdir"), network_name=payload.get("network_name"),
        image_source=payload.get("image_source", "auto"), image_cache_url=payload.get("image_cache_url"),
        image_cache_token=payload.get("image_cache_token"),
    )


def _exact(payload: dict[str, Any], allowed: set[str], required: set[str] = frozenset()) -> None:
    if not isinstance(payload, dict):
        raise ValidationError("payload must be a JSON object")
    unknown = set(payload) - allowed
    missing = required - set(payload)
    if unknown or missing:
        raise ValidationError(f"invalid payload fields (unknown={sorted(unknown)}, missing={sorted(missing)})")


def _str(payload: dict[str, Any], key: str) -> str:
    value = payload.get(key)
    if not isinstance(value, str):
        raise ValidationError(f"{key} must be a string")
    return value


def _str_list(value: Any) -> bool:
    return isinstance(value, list) and all(isinstance(item, str) for item in value)


def dispatch(service: SandboxService, op: str, payload: dict[str, Any]) -> Any:
    """Execute the fixed high-level operation allowlist after exact schema checks."""
    if not isinstance(payload, dict):
        raise ValidationError("payload must be a JSON object")
    if op.startswith("io."):
        from . import _io_rpc
        return _io_rpc.dispatch(service, op, payload)
    if op == "find" or op == "get" or op == "reclaim_plan":
        _exact(payload, {"name"}, {"name"})
        name = _str(payload, "name")
        return getattr(service, op)(name)
    if op == "list":
        _exact(payload, set())
        return service.list()
    if op == "create":
        _exact(payload, {"request"}, {"request"})
        return service.create(_create_request(payload["request"]))
    if op == "start":
        _exact(payload, {"name", "image_cache_url", "image_cache_token"}, {"name"})
        for key in ("image_cache_url", "image_cache_token"):
            if payload.get(key) is not None and not isinstance(payload[key], str):
                raise ValidationError(f"{key} must be a string or null")
        return service.start(_str(payload, "name"), image_cache_url=payload.get("image_cache_url"),
                             image_cache_token=payload.get("image_cache_token"))
    if op == "stop":
        _exact(payload, {"name", "stop_dependencies"}, {"name"})
        stop_dependencies = payload.get("stop_dependencies", True)
        if not isinstance(stop_dependencies, bool):
            raise ValidationError("stop_dependencies must be boolean")
        return service.stop(_str(payload, "name"), stop_dependencies=stop_dependencies)
    if op == "delete":
        _exact(payload, {"name"}, {"name"})
        return service.delete(_str(payload, "name"))
    if op == "refresh_injection":
        _exact(payload, {"name", "entry_id"}, {"name", "entry_id"})
        return service.refresh_injection(_str(payload, "name"), _str(payload, "entry_id"))
    if op == "list_host_images":
        _exact(payload, set())
        return service.list_host_images()
    if op == "proxy_status":
        _exact(payload, set())
        return service.proxy_status()
    if op == "restart_proxy":
        _exact(payload, {"timeout"})
        timeout = payload.get("timeout", 120)
        if isinstance(timeout, bool) or not isinstance(timeout, int) or not 1 <= timeout <= 600:
            raise ValidationError("timeout must be an integer from 1 to 600")
        return service.restart_proxy(timeout)
    if op == "cache.list_images":
        _exact(payload, set())
        from .cache_manifest import RegistryCacheScanner
        return RegistryCacheScanner(service.config, service.privilege).scan().to_payload()
    raise ValidationError(f"unknown root RPC operation: {op!r}")


class RootClient:
    """调用固定 root launcher 的 RPC 客户端。"""

    def __init__(self, config: PlatformConfig, *, timeout: int = 1800) -> None:
        self.config = config
        self.timeout = timeout
        helper = config.host_helper_path
        if config.deployer_uid is None or not re.fullmatch(r"[1-9][0-9]*", str(config.deployer_uid)):
            raise ConfigError("root RPC requires a bound deployer UID")
        self.argv = ["/usr/bin/sudo", "-n", str(helper)]

    def call(self, op: str, payload: dict[str, Any]) -> Any:
        if not isinstance(op, str) or not (
            op in {
                "find", "get", "list", "create", "start", "stop", "delete", "reclaim_plan",
                "refresh_injection", "list_host_images", "proxy_status", "restart_proxy", "cache.list_images",
            }
            or op in _ALLOWED_IO_METHODS
        ):
            raise ValidationError(f"unknown root RPC operation: {op!r}")
        if not isinstance(payload, dict):
            raise ValidationError("payload must be a JSON object")
        line = json.dumps({"op": op, "payload": payload}, ensure_ascii=False, separators=(",", ":")) + "\n"
        try:
            completed = subprocess.run(self.argv, input=line, text=True, capture_output=True,
                                       timeout=self.timeout, check=False, env={"PATH": "/usr/bin:/bin", "LANG": "C.UTF-8"})
        except (OSError, subprocess.TimeoutExpired) as exc:
            raise SandboxError(f"root RPC helper unavailable: {type(exc).__name__}") from exc
        first = completed.stdout.splitlines()[0] if completed.stdout.splitlines() else ""
        try:
            response = json.loads(first)
        except json.JSONDecodeError as exc:
            raise SandboxError(f"invalid root RPC response (exit={completed.returncode})") from exc
        if not isinstance(response, dict) or not isinstance(response.get("ok"), bool):
            raise SandboxError("invalid root RPC response envelope")
        if not response["ok"]:
            self._raise_remote(response.get("error"))
        if completed.returncode != 0:
            raise SandboxError(f"root RPC exited with status {completed.returncode}")
        return response.get("data")

    @staticmethod
    def _raise_remote(error: Any) -> None:
        if not isinstance(error, dict) or set(error) - {"type", "message", "step", "reason", "hold_lock", "writer_token", "spool_root", "returncode", "stdout", "stderr", "argv"}:
            raise SandboxError("invalid structured root RPC error")
        kind = error.get("type")
        message = error.get("message")
        if not isinstance(kind, str) or not isinstance(message, str):
            raise SandboxError("invalid structured root RPC error")
        cls = _ERROR_TYPES.get(kind)
        if cls is None:
            raise SandboxError(f"root RPC failed ({kind}): {message}")
        if cls is CommandError:
            raise CommandError(error.get("argv", []), error.get("returncode", 1), error.get("stdout", ""), error.get("stderr", ""))
        if cls is LifecycleError:
            step = str(error.get("step", "RPC"))
            prefix = f"步骤「{step}」失败："
            detail = message[len(prefix):] if message.startswith(prefix) else message
            raise LifecycleError(step, detail)
        if cls is RefreshError:
            raise RefreshError(message, reason=str(error.get("reason", "")), hold_lock=bool(error.get("hold_lock", False)),
                               writer_token=str(error.get("writer_token", "")), spool_root=str(error.get("spool_root", "")))
        raise cls(message)


class RemoteSandboxService:
    """SandboxService 的受限 root-backed facade。"""

    def __init__(self, config: PlatformConfig) -> None:
        self.config = config
        self.client = RootClient(config)
        from . import _io_rpc
        self.forwards = _io_rpc.RemoteForwards(self.client)

    def _call(self, op: str, payload: dict[str, Any] | None = None) -> Any:
        return _from_json(self.client.call(op, payload or {}))

    def find(self, name: str) -> SandboxMetadata | None: return self._call("find", {"name": name})
    def get(self, name: str) -> SandboxMetadata: return self._call("get", {"name": name})
    def list(self) -> list[SandboxMetadata]: return self._call("list")
    def create(self, request: CreateRequest) -> CreateResult:
        payload = {
            "name": request.name, "image": request.image,
            "mount_declarations": list(request.mount_declarations), "files": list(request.files),
            "command": None if request.command is None else list(request.command), "env": dict(request.env),
            "workdir": request.workdir, "network_name": request.network_name,
            "image_source": request.image_source, "image_cache_url": request.image_cache_url,
            "image_cache_token": request.image_cache_token,
        }
        return self._call("create", {"request": payload})
    def start(self, name: str, *, image_cache_url: str | None = None, image_cache_token: str | None = None) -> SandboxMetadata:
        return self._call("start", {"name": name, "image_cache_url": image_cache_url, "image_cache_token": image_cache_token})
    def stop(self, name: str, stop_dependencies: bool = True) -> SandboxMetadata:
        return self._call("stop", {"name": name, "stop_dependencies": stop_dependencies})
    def delete(self, name: str) -> DeleteResult: return self._call("delete", {"name": name})
    def reclaim_plan(self, name: str) -> ReclaimPlan: return self._call("reclaim_plan", {"name": name})
    def refresh_injection(self, name: str, entry_id: str) -> RefreshResult:
        return self._call("refresh_injection", {"name": name, "entry_id": entry_id})
    def list_host_images(self) -> list[HostImage]: return self._call("list_host_images")
    def proxy_status(self) -> ProxyStatus: return self._call("proxy_status")
    def restart_proxy(self, timeout: int = 120) -> ProxyRestartResult:
        return self._call("restart_proxy", {"timeout": timeout})
    def daemon_for(self, name: str) -> Any:
        from . import _io_rpc
        return _io_rpc.RemoteDaemon(self.client, name)
