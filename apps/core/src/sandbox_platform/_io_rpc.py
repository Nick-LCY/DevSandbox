"""受限 root-helper 的终端、文件传输与端口转发远程适配。"""

from __future__ import annotations

import json
import os
import select
import signal
import socket
import struct
import subprocess
import sys
import threading
from dataclasses import asdict, is_dataclass
from typing import Any

from .command import CommandResult
from .daemon import UserDaemon
from .errors import ValidationError
from .forwarding import BytePump, ForwardOpResult, ForwardRecord
from .metadata import SandboxMetadata


class _RemoteProcess:
    """本地 helper 子进程，暴露 UserDaemon.spawn_stream 使用的流接口。

    **接口必须与 ``subprocess.Popen`` 的字节泵子集完全一致**（见
    :data:`sandbox_platform.forwarding.STREAM_PROCESS_MEMBERS`）：
    ``pid`` / ``stdin`` / ``stdout`` / ``stderr`` / ``poll()`` /
    ``wait(timeout)`` / ``terminate()`` / ``kill()``。

    **为什么强调 ``pid``**：字节泵构造时就要取进程组号（按组回收子进程），
    少一个 ``pid`` 就会在**构造时**抛 ``AttributeError``——文件传输四个端点全
    500、转发隧道直接断（真实双实例验收复现过，见 P2-DEF-01）。
    """

    def __init__(self, process: subprocess.Popen[bytes]) -> None:
        self.process = process
        self.stdin, self.stdout, self.stderr = (
            process.stdin,
            process.stdout,
            process.stderr,
        )
        #: 写入侧是否已**半关闭**（见 :meth:`close_stdin`）
        self.stdin_closed = False

    @property
    def pid(self) -> int:
        """helper 子进程的进程号（字节泵据此取进程组、按组回收）。"""
        return self.process.pid

    @property
    def returncode(self) -> int | None:
        """退出码（还没退出就是 ``None``；与 ``Popen.returncode`` 同语义）。"""
        return self.process.returncode

    def poll(self) -> int | None:
        return self.process.poll()

    def wait(self, timeout: float | None = None) -> int:
        return self.process.wait(timeout=timeout)

    def close_stdin(self) -> None:
        """**半关闭**：只关写入侧（stdin）；读取侧（stdout）继续可读。

        只读类流（``cat`` / 探测 / 列目录）用得上：客户端不会再往这条通道写
        字节，**写侧先关**能让 helper 侧立即看到 EOF（helper 不用再等 stdin
        超时，字节流能马上收尾）。
        """
        if self.stdin_closed:
            return
        self.stdin_closed = True
        stream = self.process.stdin
        if stream is None:
            return
        try:
            stream.close()
        except OSError:
            # 管道已断：半关闭的**意图**已经达成
            pass

    def terminate(self) -> None:
        if self.process.poll() is not None:
            return
        try:
            os.killpg(self.process.pid, signal.SIGTERM)
        except OSError:
            self.process.terminate()
        try:
            self.process.wait(timeout=3)
        except subprocess.TimeoutExpired:
            try:
                os.killpg(self.process.pid, signal.SIGKILL)
            except OSError:
                self.process.kill()
            self.process.wait()

    def kill(self) -> None:
        try:
            os.killpg(self.process.pid, signal.SIGKILL)
        except OSError:
            self.process.kill()
        self.process.wait()


class _RemotePty:
    """把 helper 字节流映射为 TerminalSession 需要的本地非阻塞 fd。"""

    def __init__(self, process: _RemoteProcess, cols: int = 80, rows: int = 24) -> None:
        self._process = process
        self._local, self._peer = socket.socketpair()
        self._local.setblocking(False)
        self.master_fd = self._local.fileno()
        self.pid = process.process.pid
        self._closed = False
        self._stdin_lock = threading.Lock()
        self._winsize = (cols, rows)
        self._reader = threading.Thread(target=self._read_remote, daemon=True)
        self._writer = threading.Thread(target=self._write_remote, daemon=True)
        self._reader.start()
        self._writer.start()
        self._stderr_reader = threading.Thread(target=self._drain_stderr, daemon=True)
        self._stderr_reader.start()

    def _read_remote(self) -> None:
        stream = self._process.stdout
        try:
            if stream is None:
                return
            fd = stream.fileno()
            os.set_blocking(fd, False)
            while True:
                readable, _, _ = select.select([fd], [], [], 0.2)
                if not readable:
                    if self._process.poll() is not None:
                        break
                    continue
                try:
                    data = os.read(fd, 65536)
                except BlockingIOError:
                    continue
                if not data:
                    break
                self._peer.sendall(data)
        except (OSError, ValueError):
            pass
        finally:
            try:
                self._peer.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
            self._peer.close()

    def _drain_stderr(self) -> None:
        """Drain helper diagnostics so a full stderr pipe cannot stall PTY RPC."""
        stream = self._process.stderr
        if stream is None:
            return
        try:
            fd = stream.fileno()
            os.set_blocking(fd, False)
            while True:
                readable, _, _ = select.select([fd], [], [], 0.2)
                if not readable:
                    if self._process.poll() is not None:
                        break
                    continue
                try:
                    if not os.read(fd, 65536):
                        break
                except BlockingIOError:
                    continue
        except (OSError, ValueError):
            pass

    def _write_remote(self) -> None:
        try:
            while self._process.stdin is not None:
                data = self._peer.recv(65536)
                if not data:
                    break
                with self._stdin_lock:
                    _write_stream_all(self._process.stdin, _pty_frame(b"D", data))
                    self._process.stdin.flush()
        except (BrokenPipeError, OSError, ValueError):
            pass
        finally:
            if self._process.stdin is not None:
                try:
                    self._process.stdin.close()
                except OSError:
                    pass

    def read(self, size: int = 65536) -> bytes:
        try:
            return self._local.recv(size)
        except BlockingIOError:
            raise
        except OSError:
            return b""

    def write(self, data: bytes) -> int:
        try:
            return self._local.send(data)
        except BlockingIOError:
            return 0
        except OSError:
            return 0

    def resize(self, cols: int, rows: int) -> None:
        if any(
            isinstance(v, bool) or not isinstance(v, int) or not 1 <= v <= 1000
            for v in (cols, rows)
        ):
            raise ValueError("PTY 尺寸非法")
        if self._process.stdin is None:
            return
        with self._stdin_lock:
            try:
                _write_stream_all(self._process.stdin, _pty_frame(b"R", struct.pack("!HH", cols, rows)))
                self._process.stdin.flush()
            except (BrokenPipeError, OSError, ValueError):
                self.close()
                raise
        self._winsize = (cols, rows)

    def winsize(self) -> tuple[int, int]:
        return self._winsize

    def poll(self) -> int | None:
        return self._process.poll()

    def wait(self, timeout: float | None = None) -> int | None:
        try:
            return self._process.wait(timeout)
        except subprocess.TimeoutExpired:
            return None

    def is_alive(self) -> bool:
        return self.poll() is None

    def terminate(self) -> bool:
        if self.is_alive():
            self._process.terminate()
        return True

    def close(self) -> None:
        if self._closed:
            return
        self._closed = True
        try:
            self._local.close()
        except OSError:
            pass
        try:
            self._peer.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass
        self._peer.close()
        try:
            self._process.wait(timeout=3)
        except subprocess.TimeoutExpired:
            self._process.terminate()
        self._reader.join(timeout=1)
        self._writer.join(timeout=1)
        self._stderr_reader.join(timeout=1)
        if self._process.poll() is None:
            self._process.kill()
            try:
                self._process.wait(timeout=3)
            except subprocess.TimeoutExpired:
                pass
        for stream in (self._process.stdin, self._process.stdout, self._process.stderr):
            if stream is not None:
                try:
                    stream.close()
                except OSError:
                    pass


class RemoteDaemon:
    """UserDaemon 面向终端与文件传输的公开接口适配。"""

    def __init__(self, client: object, name: str) -> None:
        self.client, self.name = client, name

    def _call(self, action: str, **payload: Any) -> Any:
        return self.client.call(
            "io.daemon", {"name": self.name, "action": action, **payload}
        )

    def container_exists(self, name: str) -> bool:
        return bool(self._call("container_exists", container=name))

    def container_running(self, name: str) -> bool:
        return bool(self._call("container_running", container=name))

    def container_shell(self, name: str) -> str:
        return str(self._call("container_shell", container=name))

    def kill_container_session(self, container: str, session_id: str) -> bool:
        return bool(
            self._call(
                "kill_container_session", container=container, session_id=session_id
            )
        )

    def exec_in_container(
        self,
        name: str,
        argv: list[str] | tuple[str, ...],
        *,
        check: bool = False,
        timeout: int = 120,
    ) -> CommandResult:
        value = self._call(
            "exec_in_container",
            container=name,
            argv=list(argv),
            check=check,
            timeout=timeout,
        )
        return CommandResult(
            tuple(value["argv"]),
            int(value["returncode"]),
            value["stdout"],
            value["stderr"],
        )

    def spawn_stream(self, argv: list[str] | tuple[str, ...]) -> _RemoteProcess:
        details = _validate_stream_argv(list(argv))
        remote = _RemoteProcess(
            _spawn(self.client, "io.stream.exec", {"name": self.name, **details})
        )
        if details["kind"] != "upload":
            # **半关闭**：只读类流（``cat`` / 探测 / 列目录）客户端不会再往这条
            # 通道写字节，写侧先关 ⇒ helper 侧立即看到 EOF，字节流马上收尾
            # （否则 helper 那边会白等 stdin 超时）。
            remote.close_stdin()
        return remote

    def exec_pty_shell(
        self,
        container: str,
        *,
        session_id: str,
        cols: int = 80,
        rows: int = 24,
        shell: str = "bash",
    ) -> _RemotePty:
        if shell not in {"bash", "sh"}:
            raise ValidationError("远程终端 shell 非法")
        from .daemon import PTY_SESSION_ID_PATTERN

        if not isinstance(session_id, str) or not PTY_SESSION_ID_PATTERN.fullmatch(
            session_id
        ):
            raise ValidationError("PTY 会话标识非法")
        process = _spawn(
            self.client,
            "io.stream.pty",
            {
                "name": self.name,
                "container": container,
                "session_id": session_id,
                "cols": cols,
                "rows": rows,
                "shell": shell,
            },
        )
        return _RemotePty(_RemoteProcess(process), cols=cols, rows=rows)


def _validate_stream_argv(argv: list[str]) -> dict[str, Any]:
    """限制到固定文件读写与转发形状；helper 仍须重新校验所有字段。"""
    if not isinstance(argv, list) or any(
        not isinstance(item, str) or "\x00" in item or len(item) > 65_536
        for item in argv
    ):
        raise ValidationError("远程流命令参数非法")
    if len(argv) >= 6 and argv[:2] == ["docker", "exec"] and argv[2] != "-i":
        from .transfer import LIST_SCRIPT, PROBE_SCRIPT

        tail = argv[3:]
        if (
            len(tail) == 5
            and tail[:2] == ["sh", "-c"]
            and tail[2] in {LIST_SCRIPT, PROBE_SCRIPT}
            and tail[3] == "sh"
            and tail[4].startswith("/")
        ):
            return {
                "kind": "list" if tail[2] == LIST_SCRIPT else "probe",
                "container": argv[2],
                "path": tail[4],
            }
    if len(argv) < 6 or argv[:3] != ["docker", "exec", "-i"] or not argv[3]:
        raise ValidationError("远程流命令不在许可范围内")
    tail = argv[4:]
    if len(tail) == 3 and tail[:2] == ["cat", "--"]:
        return {"kind": "cat", "container": argv[3], "path": tail[2]}
    if len(tail) >= 5 and tail[:2] == ["sh", "-c"]:
        from .transfer import UPLOAD_SCRIPT

        if tail[2] != UPLOAD_SCRIPT or tail[3] != "sh" or len(tail) not in {6, 7}:
            raise ValidationError("远程上传命令不在许可范围内")
        return {
            "kind": "upload",
            "container": argv[3],
            "temp": tail[4],
            "target": tail[5],
            "expected_bytes": tail[6] if len(tail) == 7 else None,
        }
    if len(tail) == 3 and tail[0:2] == ["socat", "-"] and tail[2].startswith("TCP:"):
        raise ValidationError("转发字节泵必须通过 RemoteForwards.open_byte_pump")
    raise ValidationError("远程流命令不在许可范围内")


def _spawn(client: object, op: str, payload: dict[str, Any]) -> subprocess.Popen[bytes]:
    argv = getattr(client, "argv", None)
    if (
        not isinstance(argv, (list, tuple))
        or not argv
        or any(not isinstance(item, str) for item in argv)
    ):
        raise TypeError("RootClient.argv 必须是固定 helper argv")
    process = subprocess.Popen(
        list(argv),
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        bufsize=0,
        start_new_session=True,
    )
    try:
        assert process.stdin is not None
        _write_stream_all(
            process.stdin,
            json.dumps({"op": op, "payload": payload}, separators=(",", ":")).encode()
            + b"\n",
        )
        process.stdin.flush()
    except BaseException:
        process.kill()
        process.wait()
        for stream in (process.stdin, process.stdout, process.stderr):
            if stream is not None:
                stream.close()
        raise
    return process


class RemoteForwards:
    """封装现有 service.forwards 的公开 JSON 调用及字节泵。"""

    _METHODS = {
        "find",
        "get",
        "list",
        "create",
        "stop",
        "stop_for_sandbox",
        "reclaim_for_sandbox",
        "purge_leftover",
    }

    def __init__(self, client: object) -> None:
        self.client = client

    def _invoke(self, method: str, **payload: Any) -> Any:
        if method not in self._METHODS:
            raise AttributeError(method)
        result = self.client.call(f"io.forwards.{method}", payload)
        if method == "list":
            return [_record(item) for item in result]
        if method in {"find", "get", "create"}:
            return None if result is None else _record(result)
        return _op_result(result)

    def find(self, forward_id: str) -> ForwardRecord | None:
        return self._invoke("find", forward_id=forward_id)

    def get(self, forward_id: str) -> ForwardRecord:
        return self._invoke("get", forward_id=forward_id)

    def list(self, sandbox: str | None = None) -> list[ForwardRecord]:
        return self._invoke("list", sandbox=sandbox)

    def create(self, sandbox: str, container_port: int) -> ForwardRecord:
        return self._invoke("create", sandbox=sandbox, container_port=container_port)

    def stop(self, forward_id: str) -> ForwardOpResult:
        return self._invoke("stop", forward_id=forward_id)

    def stop_for_sandbox(self, sandbox: str) -> ForwardOpResult:
        return self._invoke("stop_for_sandbox", sandbox=sandbox)

    def reclaim_for_sandbox(self, sandbox: str) -> ForwardOpResult:
        return self._invoke("reclaim_for_sandbox", sandbox=sandbox)

    def purge_leftover(self) -> ForwardOpResult:
        return self._invoke("purge_leftover")

    def open_byte_pump(self, record: ForwardRecord) -> BytePump:
        process = _spawn(self.client, "io.stream.forward", {"forward_id": record.id})
        return BytePump(_RemoteProcess(process), forward_id=record.id)


def _record(value: Any) -> ForwardRecord:
    return value if isinstance(value, ForwardRecord) else ForwardRecord.from_dict(value)


def _op_result(value: Any) -> ForwardOpResult:
    return (
        value
        if isinstance(value, ForwardOpResult)
        else ForwardOpResult(
            tuple(value.get("removed", ())), tuple(value.get("failed", ()))
        )
    )


def _json_value(value: Any) -> Any:
    if is_dataclass(value):
        return asdict(value)
    if isinstance(value, (list, tuple)):
        return [_json_value(item) for item in value]
    if isinstance(value, dict):
        return {str(k): _json_value(v) for k, v in value.items()}
    if value is None or isinstance(value, (str, int, float, bool)):
        return value
    raise TypeError(f"返回值不是 JSON 原生类型：{type(value).__name__}")


def _exact(payload: dict[str, Any], allowed: set[str], required: set[str]) -> None:
    if set(payload) - allowed or required - set(payload):
        raise ValidationError("RPC 参数缺失或包含未授权字段")


def dispatch(service: Any, op: str, payload: dict[str, Any]) -> Any:
    """root helper 的 JSON 操作路由；沙箱操作重新经过 get/daemon_for 绑定校验。"""
    if not isinstance(op, str):
        raise ValidationError("RPC op 必须是字符串")
    if not isinstance(payload, dict):
        raise ValidationError("RPC payload 必须是 JSON 对象")
    if op.startswith("io.stream."):
        required = {
            "io.stream.forward": {"forward_id"},
            "io.stream.exec": {"name", "kind", "container"},
            "io.stream.pty": {
                "name",
                "container",
                "session_id",
                "cols",
                "rows",
                "shell",
            },
        }
        if op not in required or set(payload) != required[op] | (
            {"path"} if payload.get("kind") in {"cat", "probe", "list"} else set()
        ) | (
            {"temp", "target", "expected_bytes"}
            if payload.get("kind") == "upload"
            else set()
        ) | ({"target"} if payload.get("kind") == "forward" else set()):
            raise ValidationError("流式 RPC 参数未授权")
        return dispatch_stream(service, op, payload)
    if op.startswith("io.forwards."):
        method = op.removeprefix("io.forwards.")
        if method not in RemoteForwards._METHODS:
            raise ValidationError("转发 RPC 操作未授权")
        allowed = {
            "find": {"forward_id"},
            "get": {"forward_id"},
            "list": {"sandbox"},
            "create": {"sandbox", "container_port"},
            "stop": {"forward_id"},
            "stop_for_sandbox": {"sandbox"},
            "reclaim_for_sandbox": {"sandbox"},
            "purge_leftover": set(),
        }[method]
        required = {
            "find": {"forward_id"},
            "get": {"forward_id"},
            "list": set(),
            "create": {"sandbox", "container_port"},
            "stop": {"forward_id"},
            "stop_for_sandbox": {"sandbox"},
            "reclaim_for_sandbox": {"sandbox"},
            "purge_leftover": set(),
        }[method]
        _exact(payload, allowed, required)
        for key in ("forward_id", "sandbox"):
            value = payload.get(key)
            if key in payload and not isinstance(value, str) and not (
                method == "list" and key == "sandbox" and value is None
            ):
                raise ValidationError(f"{key} 必须是字符串")
        if method == "create":
            port = payload["container_port"]
            if isinstance(port, bool) or not isinstance(port, int) or not 1 <= port <= 65535:
                raise ValidationError("container_port 必须是 1 到 65535 的整数")
        return _json_value(getattr(service.forwards, method)(**payload))
    if op == "io.daemon":
        name, action = payload.get("name"), payload.get("action")
        if not isinstance(name, str) or not isinstance(action, str):
            raise ValidationError("沙箱 RPC 参数非法")
        expected_fields = {
            "container_exists": {"name", "action", "container"},
            "container_running": {"name", "action", "container"},
            "container_shell": {"name", "action", "container"},
            "kill_container_session": {"name", "action", "container", "session_id"},
            "exec_in_container": {
                "name",
                "action",
                "container",
                "argv",
                "check",
                "timeout",
            },
        }
        if action not in expected_fields:
            raise ValidationError("daemon RPC 参数未授权")
        _exact(payload, expected_fields[action], expected_fields[action])
        name = payload["name"]
        if not name or "\x00" in name:
            raise ValidationError("沙箱 RPC 名称非法")
        metadata: SandboxMetadata = service.get(name)
        container = payload.get("container")
        if not isinstance(container, str) or container != metadata.container_name:
            raise ValidationError("RPC 容器不属于目标沙箱")
        daemon: UserDaemon = service.daemon_for(name)
        if action in {"container_exists", "container_running", "container_shell"}:
            return _json_value(getattr(daemon, action)(container))
        if action == "kill_container_session":
            session_id = payload["session_id"]
            from .daemon import PTY_SESSION_ID_PATTERN

            if not isinstance(session_id, str) or not PTY_SESSION_ID_PATTERN.fullmatch(session_id):
                raise ValidationError("PTY 会话标识非法")
            return daemon.kill_container_session(container, session_id)
        if action == "exec_in_container":
            argv = payload.get("argv")
            if (
                not isinstance(argv, list)
                or not argv
                or not _container_exec_allowed(argv)
            ):
                raise ValidationError("容器内命令不在许可范围内")
            check = payload["check"]
            if not isinstance(check, bool):
                raise ValidationError("RPC check 必须是布尔值")
            timeout = payload["timeout"]
            if (
                isinstance(timeout, bool)
                or not isinstance(timeout, int)
                or not 1 <= timeout <= 600
            ):
                raise ValidationError("RPC 超时非法")
            result = daemon.exec_in_container(
                container, argv, check=check, timeout=timeout
            )
            return {
                "argv": list(result.argv),
                "returncode": result.returncode,
                "stdout": result.stdout,
                "stderr": result.stderr,
            }
        raise ValidationError("daemon RPC 操作未授权")
    raise ValidationError(f"未知 IO RPC 操作：{op}")


def _container_exec_allowed(argv: list[Any]) -> bool:
    if any(not isinstance(item, str) or "\x00" in item for item in argv):
        return False
    if argv[0] == "cat":
        return len(argv) == 3 and argv[1] == "--" and argv[2].startswith("/")
    if argv[0] == "rm":
        import posixpath

        return (
            len(argv) == 4
            and argv[1:3] == ["-f", "--"]
            and posixpath.basename(argv[3]).startswith(".rtf-tmp-")
        )
    if len(argv) >= 3 and argv[:2] == ["sh", "-c"]:
        from .transfer import LIST_SCRIPT, PROBE_SCRIPT

        return argv[2] in {LIST_SCRIPT, PROBE_SCRIPT}
    return False


def dispatch_stream(
    service: Any,
    op: str,
    payload: dict[str, Any],
    *,
    stdin=None,
    stdout=None,
    stderr=None,
) -> int:
    """Helper 流式入口：首行已解析，剩余 stdin/stdout/stderr 原样作为字节流。"""
    source = stdin or sys.stdin.buffer
    sink = stdout or sys.stdout.buffer
    error_sink = stderr or sys.stderr.buffer
    if op == "io.stream.forward":
        record = service.forwards.get(payload.get("forward_id"))
        return _bridge_pump(service.forwards.open_byte_pump(record), source, sink)
    if op == "io.stream.pty":
        name = payload.get("name")
        metadata = service.get(name)
        daemon = service.daemon_for(name)
        if payload.get("container") != metadata.container_name:
            raise ValidationError("PTY 容器不属于目标沙箱")
        cols, rows, shell, session_id = (
            payload.get("cols", 80),
            payload.get("rows", 24),
            payload.get("shell"),
            payload.get("session_id"),
        )
        if any(
            isinstance(v, bool) or not isinstance(v, int) or not 1 <= v <= 1000
            for v in (cols, rows)
        ):
            raise ValidationError("PTY 尺寸非法")
        from .daemon import PTY_SESSION_ID_PATTERN

        if (
            shell not in {"bash", "sh"}
            or not isinstance(session_id, str)
            or not PTY_SESSION_ID_PATTERN.fullmatch(session_id)
        ):
            raise ValidationError("PTY 参数未授权")
        return _bridge_pty(
            daemon.exec_pty_shell(
                metadata.container_name,
                session_id=session_id,
                cols=cols,
                rows=rows,
                shell=shell,
            ),
            source,
            sink,
        )
    if op != "io.stream.exec":
        raise ValidationError("未知 IO 流操作")
    name, kind = payload.get("name"), payload.get("kind")
    metadata = service.get(name)
    daemon = service.daemon_for(name)
    if (
        kind in {"cat", "upload", "probe", "list"}
        and payload.get("container") != metadata.container_name
    ):
        raise ValidationError("RPC 容器不属于目标沙箱")
    if kind == "cat":
        path = payload.get("path")
        from .transfer import validate_container_path

        path = validate_container_path(path)
        argv = ["docker", "exec", "-i", metadata.container_name, "cat", "--", path]
    elif kind in {"probe", "list"}:
        from .transfer import LIST_SCRIPT, PROBE_SCRIPT, validate_container_path

        path = validate_container_path(payload.get("path"))
        script = LIST_SCRIPT if kind == "list" else PROBE_SCRIPT
        argv = [
            "docker",
            "exec",
            metadata.container_name,
            "sh",
            "-c",
            script,
            "sh",
            path,
        ]
    elif kind == "upload":
        from .transfer import UPLOAD_SCRIPT, validate_container_path

        temp, target, expected = (
            payload.get("temp"),
            payload.get("target"),
            payload.get("expected_bytes"),
        )
        validate_container_path(temp)
        validate_container_path(target)
        if expected is not None and (
            not isinstance(expected, str) or not expected.isdigit()
        ):
            raise ValidationError("上传长度非法")
        argv = [
            "docker",
            "exec",
            "-i",
            metadata.container_name,
            "sh",
            "-c",
            UPLOAD_SCRIPT,
            "sh",
            temp,
            target,
        ]
        if expected is not None:
            argv.append(expected)
    elif kind == "forward":
        raise ValidationError("转发字节泵必须使用转发记录 RPC")
    else:
        raise ValidationError("流操作 kind 未授权")
    return _bridge_process(daemon.spawn_stream(argv), source, sink, error_sink)


def _read_available(stream: Any, size: int) -> bytes:
    """读一段字节，**不等满缓冲**。

    ``BufferedReader.read(n)`` 会一直等到 n 字节或 EOF 才返回：流式协议里
    （转发隧道、PTY 帧、文件上传）一次读不到 n 字节是**常态**，等满就把整条
    链路卡死（隧道表现为「连上了但永远没数据」）。

    有 ``read1`` 就用它（**一次底层读**，有多少给多少）；没有就退回 ``read``。
    """
    read1 = getattr(stream, "read1", None)
    if read1 is not None:
        return read1(size)
    return stream.read(size)


def _bridge_process(process: Any, source: Any, sink: Any, error_sink: Any) -> int:
    """三路独立搬运完整处理短写，并在异常时停止、关闭和回收子进程。"""
    failures: list[BaseException] = []
    failure_lock = threading.Lock()

    def write_all(dst: Any, data: bytes) -> None:
        view = memoryview(data)
        while view:
            written = dst.write(view)
            if not isinstance(written, int) or written <= 0 or written > len(view):
                raise OSError("stream write made no progress")
            view = view[written:]

    def copy_input() -> None:
        try:
            while True:
                block = _read_available(source, 65536)
                if not block:
                    break
                write_all(process.stdin, block)
                process.stdin.flush()
        except BrokenPipeError:
            pass
        except BaseException as exc:
            with failure_lock:
                failures.append(exc)
        finally:
            try:
                process.stdin.close()
            except (OSError, ValueError):
                pass

    def copy_output(src: Any, dst: Any) -> None:
        if src is None:
            return
        try:
            while True:
                block = _read_available(src, 65536)
                if not block:
                    break
                write_all(dst, block)
                dst.flush()
        except BaseException as exc:
            with failure_lock:
                failures.append(exc)

    workers = [
        threading.Thread(target=copy_input, daemon=True),
        threading.Thread(target=copy_output, args=(process.stdout, sink), daemon=True),
        threading.Thread(target=copy_output, args=(process.stderr, error_sink), daemon=True),
    ]
    started: list[threading.Thread] = []
    try:
        for worker in workers:
            worker.start()
            started.append(worker)
        code = process.wait()
        for worker in started:
            worker.join(timeout=3)
        if any(worker.is_alive() for worker in started):
            process.terminate()
            try:
                process.wait(timeout=3)
            except (subprocess.TimeoutExpired, TypeError):
                process.kill()
                process.wait()
            for worker in started:
                worker.join(timeout=1)
        if failures:
            raise failures[0]
        return int(code or 0)
    except BaseException:
        if process.poll() is None:
            process.terminate()
        try:
            process.wait(timeout=3)
        except (subprocess.TimeoutExpired, TypeError):
            process.kill()
            process.wait()
        for worker in started:
            worker.join(timeout=1)
        raise


def _bridge_pump(pump: Any, source: Any, sink: Any) -> int:
    """转发泵只有 stdin/stdout，退出码来自其 exec 子进程。"""

    class PumpProcess:
        stdin = _PumpInput(pump)
        stdout = _PumpOutput(pump)
        stderr = None

        def poll(self):
            return pump.process.poll()

        def terminate(self):
            pump.close()

        def kill(self):
            pump.close()

        def wait(self, timeout=None):
            try:
                return pump.process.wait(timeout=timeout)
            except subprocess.TimeoutExpired:
                return None

    try:
        return _bridge_process(PumpProcess(), source, sink, _NullWriter())
    finally:
        pump.close()


class _PumpInput:
    def __init__(self, pump: Any) -> None:
        self.pump = pump

    def write(self, data: bytes) -> int:
        return self.pump.write(data)

    def flush(self) -> None:
        return None

    def close(self) -> None:
        return None


class _PumpOutput:
    def __init__(self, pump: Any) -> None:
        self.pump = pump

    def read(self, size: int) -> bytes:
        return self.pump.read(size)


class _NullWriter:
    def write(self, data: bytes) -> int:
        return len(data)

    def flush(self) -> None:
        return None


def _write_stream_all(stream: Any, data: bytes) -> None:
    view = memoryview(data)
    while view:
        written = stream.write(view)
        if not isinstance(written, int) or written <= 0 or written > len(view):
            raise OSError("stream write made no progress")
        view = view[written:]


def _pty_frame(kind: bytes, data: bytes) -> bytes:
    return b"DSIO" + kind + struct.pack("!I", len(data)) + data


def _read_exact(stream: Any, count: int) -> bytes:
    result = bytearray()
    while len(result) < count:
        chunk = stream.read(count - len(result))
        if not chunk:
            return bytes(result)
        result.extend(chunk)
    return bytes(result)


def _bridge_pty(pty: Any, source: Any, sink: Any) -> int:
    """Framed PTY bridge; EOF and protocol errors always stop and reap the PTY."""
    failures: list[BaseException] = []

    def send() -> None:
        try:
            while True:
                magic = _read_exact(source, 4)
                if not magic:
                    break
                if len(magic) != 4:
                    failures.append(ValueError("truncated PTY frame header"))
                    break
                kind = _read_exact(source, 1)
                raw_length = _read_exact(source, 4)
                if magic != b"DSIO" or not kind or len(raw_length) != 4:
                    failures.append(ValueError("malformed PTY frame"))
                    break
                length = struct.unpack("!I", raw_length)[0]
                if length > 1_048_576:
                    failures.append(ValueError("PTY frame exceeds limit"))
                    break
                body = _read_exact(source, length)
                if len(body) != length:
                    failures.append(ValueError("truncated PTY frame"))
                    break
                if kind == b"D":
                    view = memoryview(body)
                    while view:
                        count = pty.write(view)
                        if count:
                            view = view[count:]
                        elif pty.poll() is not None:
                            break
                        else:
                            select.select([], [pty.master_fd], [], 0.1)
                elif kind == b"R" and length == 4:
                    cols, rows = struct.unpack("!HH", body)
                    if not 1 <= cols <= 1000 or not 1 <= rows <= 1000:
                        failures.append(ValueError("invalid PTY resize"))
                        break
                    pty.resize(cols, rows)
                else:
                    failures.append(ValueError("unknown PTY frame"))
                    break
        except BaseException as exc:
            failures.append(exc)
        finally:
            if pty.poll() is None:
                pty.terminate()

    worker = threading.Thread(target=send, daemon=True)
    result = 0
    worker_started = False
    try:
        worker.start()
        worker_started = True
        while True:
            readable, _, _ = select.select([pty.master_fd], [], [], 0.2)
            if readable:
                try:
                    block = pty.read(65536)
                except BlockingIOError:
                    continue
                if not block:
                    break
                _write_stream_all(sink, block)
                sink.flush()
            code = pty.poll()
            if code is not None and not readable:
                break
        worker.join(timeout=1)
        if worker.is_alive():
            raise OSError("PTY input bridge did not stop")
        if failures:
            raise failures[0]
        code = pty.wait(timeout=3)
        if code is None:
            pty.terminate()
            code = pty.wait(timeout=3)
        if code is None:
            pty.kill()
            code = pty.wait()
        result = int(code or 0)
    except BaseException:
        if pty.poll() is None:
            pty.terminate()
        raise
    finally:
        pty.close()
        if pty.poll() is None:
            pty.terminate()
        code = pty.wait(timeout=3)
        if code is None:
            pty.terminate()
            code = pty.wait(timeout=3)
        if code is None:
            pty.kill()
            pty.wait()
        if worker_started:
            worker.join(timeout=1)
    return result
