"""Root-owned entry point for the fixed sandbox helper launcher."""
from __future__ import annotations

import json
import os
import stat
import sys
from typing import Any

from ._root_rpc import MAX_RPC_LINE, _json_value, dispatch
from .lifecycle import SandboxService
from .instance import load_instance


def _read_request_line(limit: int) -> bytes:
    """Read exactly through LF without filling Python's stdin buffer past it."""
    data = bytearray()
    while len(data) < limit:
        chunk = os.read(0, 1)
        if not chunk:
            break
        data += chunk
        if chunk == b"\n":
            return bytes(data)
    raise ValueError("RPC request must be one bounded JSON line")


def _duplicate_rejecting_object(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f"duplicate JSON field {key!r}")
        result[key] = value
    return result


def _verify_launcher(deployer_uid: int) -> None:
    expected = f"/opt/sandbox-platform/{deployer_uid}/bin/sandbox-helper"
    actual = os.path.abspath(sys.argv[0])
    if actual != expected or len(sys.argv) != 1:
        raise PermissionError("helper must be invoked from its fixed instance launcher with no arguments")
    cursor = expected
    while True:
        info = os.lstat(cursor)
        if stat.S_ISLNK(info.st_mode) or (cursor == expected and not stat.S_ISREG(info.st_mode)):
            raise PermissionError("helper launcher path is not a trusted regular file")
        if info.st_uid != 0 or info.st_mode & 0o022:
            raise PermissionError("helper launcher path must be root-owned and not group/world writable")
        if cursor == "/":
            break
        cursor = os.path.dirname(cursor)


def _reset_working_directory() -> None:
    """把进程工作目录固定为 ``/``（不继承调用方的私有目录）。

    root helper 由 ``sudo`` 拉起，**继承调用方的工作目录**：控制台服务账号的
    工作目录是它自己的私有目录（0700），部署者进不去。helper 里所有
    「以部署者身份执行」的探测命令（``find`` / ``readlink``）因此也带着这个
    工作目录；``find`` 收尾时要回到初始工作目录，部署者对该目录没有进入
    权限 ⇒ 退出码非 0 ⇒ 注入源探测被误判成「路径不存在」（P4-DEF-01）。

    ``/`` 对所有身份都可进入，且不泄露任何路径信息。helper 内的操作一律用
    绝对路径，切目录不影响任何行为。
    """
    os.chdir("/")


def _error_payload(exc: BaseException) -> dict[str, object]:
    result: dict[str, object] = {"type": type(exc).__name__, "message": str(exc)}
    for attr in ("step", "reason", "hold_lock", "writer_token", "spool_root", "returncode", "stdout", "stderr"):
        value = getattr(exc, attr, None)
        if isinstance(value, (str, int, bool)):
            result[attr] = value
    argv = getattr(exc, "argv", None)
    if isinstance(argv, (tuple, list)) and all(isinstance(item, str) for item in argv):
        result["argv"] = list(argv)
    return result


def _write_response(value: dict[str, object]) -> None:
    encoded = json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    sys.stdout.write(encoded + "\n")
    sys.stdout.flush()


def main() -> int:
    stream_mode = False
    op = ""
    try:
        if os.geteuid() != 0:
            raise PermissionError("helper must run as root")
        # 工作目录不继承调用方的私有目录（见 _reset_working_directory）
        _reset_working_directory()
        raw_uid = os.environ.get("SUDO_UID", "")
        if not raw_uid.isascii() or not raw_uid.isdecimal() or len(raw_uid) > 10:
            raise PermissionError("missing or invalid SUDO_UID")
        caller_uid = int(raw_uid)
        if caller_uid <= 0:
            raise PermissionError("root callers are not allowed")
        os.environ.clear()
        os.environ.update({
            "PATH": "/usr/sbin:/usr/bin:/sbin:/bin",
            "LANG": "C.UTF-8",
            "LC_ALL": "C.UTF-8",
            "SUDO_UID": str(caller_uid),
        })
        config = load_instance(caller_uid)
        if config.service_uid != caller_uid:
            raise PermissionError("SUDO_UID is not the bound service account")
        if config.deployer_uid is None:
            raise PermissionError("instance registration has no deployer UID")
        _verify_launcher(config.deployer_uid)
        request_line = _read_request_line(MAX_RPC_LINE)
        request = json.loads(request_line.decode("utf-8"), object_pairs_hook=_duplicate_rejecting_object)
        if not isinstance(request, dict) or set(request) != {"op", "payload"}:
            raise ValueError("RPC envelope must contain exactly op and payload")
        op, payload = request["op"], request["payload"]
        if not isinstance(op, str) or not isinstance(payload, dict):
            raise ValueError("RPC op must be a string and payload an object")
        stream_mode = op.startswith("io.stream.")
        service = SandboxService(config)
        data = dispatch(service, op, payload)
        if op.startswith("io.stream."):
            return data if isinstance(data, int) and 0 <= data <= 255 else 0
        _write_response({"ok": True, "data": _json_value(data)})
        return 0
    except BaseException as exc:
        try:
            error = _error_payload(exc)
            if op == "cache.list_images" and error.get("type") == "CacheScanError":
                error["message"] = "镜像缓存扫描失败"
            response = {"ok": False, "error": error}
            if stream_mode:
                sys.stderr.write(json.dumps(response, ensure_ascii=False, separators=(",", ":")) + "\n")
                sys.stderr.flush()
                return 1
            _write_response(response)
        except BaseException:
            return 1
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
