from __future__ import annotations

import io
import socket
import subprocess
import sys
import threading
import time

import pytest

from sandbox_platform._io_rpc import (
    RemoteDaemon,
    RemoteForwards,
    _RemoteProcess,
    _RemotePty,
    _bridge_process,
    _bridge_pty,
    _pty_frame,
    _spawn,
    _validate_stream_argv, dispatch,
)
from sandbox_platform.errors import ValidationError
from sandbox_platform.forwarding import (
    BytePump,
    ForwardOpResult,
    ForwardRecord,
    ensure_stream_process,
)


class Client:
    argv = ["/fixed/sandbox-helper"]

    def __init__(self):
        self.calls = []

    def call(self, op, payload):
        self.calls.append((op, payload))
        if op == "io.forwards.create":
            return {"id": "0123456789ab", "sandbox": "demo", "container_port": 8080}
        if op == "io.forwards.stop":
            return {"removed": ["forward"], "failed": []}
        return True


def test_remote_forwards_serializes_records_and_results():
    client = Client()
    forwards = RemoteForwards(client)

    record = forwards.create("demo", 8080)
    result = forwards.stop(record.id)

    assert isinstance(record, ForwardRecord)
    assert record.container_port == 8080
    assert result == ForwardOpResult(removed=("forward",))
    assert client.calls == [
        ("io.forwards.create", {"sandbox": "demo", "container_port": 8080}),
        ("io.forwards.stop", {"forward_id": "0123456789ab"}),
    ]


def test_remote_daemon_allows_only_fixed_container_exec_shapes():
    details = _validate_stream_argv(
        ["docker", "exec", "-i", "demo", "cat", "--", "/workspace/a"]
    )
    assert details == {"kind": "cat", "container": "demo", "path": "/workspace/a"}

    from sandbox_platform.transfer import PROBE_SCRIPT

    capture = _validate_stream_argv(
        ["docker", "exec", "demo", "sh", "-c", PROBE_SCRIPT, "sh", "/workspace"]
    )
    assert capture == {"kind": "probe", "container": "demo", "path": "/workspace"}

    with pytest.raises(ValidationError):
        _validate_stream_argv(["docker", "exec", "demo", "sh", "-c", "touch /tmp/x"])
    with pytest.raises(ValidationError):
        _validate_stream_argv(["docker", "exec", "-i", "demo", "cat", "--", "/x", 5])


def test_dispatch_rejects_unknown_or_extra_privileged_operations():
    class Service:
        @property
        def forwards(self):
            raise AssertionError(
                "unauthorized call must be rejected before reaching service"
            )

    with pytest.raises(ValidationError):
        dispatch(Service(), "io.forwards.run", {})
    with pytest.raises(ValidationError):
        dispatch(
            Service(),
            "io.forwards.stop",
            {"forward_id": "0123456789ab", "command": ["id"]},
        )


def test_non_tty_bridge_copies_full_payload_through_real_pipes():
    payload = bytes(range(256)) * 1024
    script = (
        "import sys; data=sys.stdin.buffer.read(); "
        "sys.stdout.buffer.write(data); sys.stdout.buffer.flush(); "
        "sys.stderr.buffer.write(b'finished\\n')"
    )
    process = subprocess.Popen(
        [sys.executable, "-c", script], stdin=subprocess.PIPE,
        stdout=subprocess.PIPE, stderr=subprocess.PIPE, bufsize=0,
    )

    class ShortWriter:
        def __init__(self):
            self.data = bytearray()

        def write(self, value):
            piece = bytes(value[:7])
            self.data.extend(piece)
            return len(piece)

        def flush(self):
            pass

    stdout, stderr = ShortWriter(), ShortWriter()
    code = _bridge_process(process, io.BytesIO(payload), stdout, stderr)
    assert code == 0
    assert bytes(stdout.data) == payload
    assert bytes(stderr.data) == b"finished\n"
    assert process.poll() == 0


def test_pty_framing_transmits_data_and_resize_through_real_helper_pipes():
    helper = r'''import struct, sys
sys.stdin.buffer.readline()
def exact(n):
    data = bytearray()
    while len(data) < n:
        part = sys.stdin.buffer.read(n - len(data))
        if not part: return b""
        data.extend(part)
    return bytes(data)
while True:
    magic = exact(4)
    if not magic: break
    kind = exact(1); size = struct.unpack("!I", exact(4))[0]; body = exact(size)
    if kind == b"D": sys.stdout.buffer.write(b"data:" + body)
    elif kind == b"R": sys.stdout.buffer.write(b"resize:" + body)
    sys.stdout.buffer.flush()
'''
    class Client:
        argv = [sys.executable, "-c", helper]

    process = _spawn(Client(), "io.stream.pty", {"name": "demo"})
    pty = _RemotePty(_RemoteProcess(process))
    assert pty.write(b"hello") == 5
    pty.resize(132, 43)
    data = b"data:hello"
    resize = b"resize:\x00\x84\x00+"
    expected_size = len(data) + len(resize)
    received = bytearray()
    deadline = time.monotonic() + 3
    while len(received) < expected_size and time.monotonic() < deadline:
        try:
            received.extend(pty.read(65536))
        except BlockingIOError:
            time.sleep(0.01)
    assert bytes(received) in {data + resize, resize + data}
    pty.close()
    assert process.poll() == 0


def test_remote_pty_drains_helper_stderr_without_blocking_stdout():
    helper = r'''import sys
sys.stdin.buffer.readline()
sys.stderr.buffer.write(b"x" * (1024 * 1024))
sys.stderr.buffer.flush()
sys.stdout.buffer.write(b"PTY_READY")
sys.stdout.buffer.flush()
sys.stdin.buffer.read()
'''

    class Client:
        argv = [sys.executable, "-c", helper]

    process = _spawn(Client(), "io.stream.pty", {"name": "demo"})
    pty = _RemotePty(_RemoteProcess(process))
    try:
        received = bytearray()
        deadline = time.monotonic() + 5
        while b"PTY_READY" not in received and time.monotonic() < deadline:
            try:
                received.extend(pty.read(65536))
            except BlockingIOError:
                time.sleep(0.01)
        assert b"PTY_READY" in received
    finally:
        pty.close()
    assert process.wait(timeout=5) == 0


def test_helper_pty_bridge_parses_data_resize_and_eof_frames():
    class Pty:
        def __init__(self):
            self.local, self.peer = socket.socketpair()
            self.master_fd = self.local.fileno()
            self.code = None

        def write(self, data):
            self.peer.sendall(bytes(data))
            return len(data)

        def resize(self, cols, rows):
            self.peer.sendall(f"size:{cols}x{rows}".encode())

        def read(self, size):
            return self.local.recv(size)

        def poll(self):
            return self.code

        def wait(self, timeout=None):
            return self.code

        def terminate(self):
            self.code = 0
            try:
                self.peer.shutdown(socket.SHUT_WR)
            except OSError:
                pass

        def kill(self):
            self.terminate()

        def close(self):
            self.local.close()
            self.peer.close()

    pty = Pty()
    output = io.BytesIO()
    frames = _pty_frame(b"D", b"hello") + _pty_frame(b"R", b"\x00\x84\x00+")
    assert _bridge_pty(pty, io.BytesIO(frames), output) == 0
    assert output.getvalue() == b"hellosize:132x43"


def test_forwards_list_accepts_unfiltered_none_sandbox():
    class Forwards:
        def list(self, sandbox=None):
            assert sandbox is None
            return []

    class Service:
        forwards = Forwards()

    assert dispatch(Service(), "io.forwards.list", {"sandbox": None}) == []


def test_forwards_schema_requires_complete_fields_and_valid_port():
    class Service:
        @property
        def forwards(self):
            raise AssertionError("invalid schema must be rejected before service access")

    with pytest.raises(ValidationError):
        dispatch(Service(), "io.forwards.get", {})
    with pytest.raises(ValidationError):
        dispatch(Service(), "io.forwards.create", {"sandbox": "demo", "container_port": True})


def test_daemon_dispatch_checks_instance_bound_container_before_action():
    class Service:
        def get(self, name):
            return type("Metadata", (), {"container_name": "demo-container"})()

        def daemon_for(self, name):
            raise AssertionError("container binding must be checked first")

    with pytest.raises(ValidationError, match="不属于目标沙箱"):
        dispatch(
            Service(),
            "io.daemon",
            {
                "name": "demo",
                "action": "container_running",
                "container": "other-container",
            },
        )


# ---------------------------------------------------------------- 字节泵 × 远程进程
# 真实双实例验收（P2-DEF-01）：实例部署下控制台拿到的是受限 root helper 的
# 远程进程适配器（``_RemoteProcess``），它原先**没有 ``pid``**：字节泵构造时
# 取进程组号就炸 ``AttributeError``——文件传输四个端点全 500、转发隧道直接断。
# 下面几条用例走**真进程 + 真管道**（不是假对象），把整条链路钉住。

#: 读字节的等待上限（秒）：超时即判定链路卡死
READ_DEADLINE = 15.0


def _read_until(pump: BytePump, expected: int, timeout: float = READ_DEADLINE) -> bytes:
    """在超时内从字节泵读满 ``expected`` 字节；读不满就返回已读到的部分。

    **读不到就是失败**：调用方断言字节内容，不靠超时蒙混过关。
    """
    buffer = bytearray()

    def reader() -> None:
        while len(buffer) < expected:
            chunk = pump.read(65536)
            if not chunk:
                break
            buffer.extend(chunk)

    worker = threading.Thread(target=reader, daemon=True)
    worker.start()
    worker.join(timeout)
    if worker.is_alive():
        raise AssertionError(
            f"字节泵在 {timeout}s 内没有读满 {expected} 字节（已读 {len(buffer)} 字节）"
        )
    return bytes(buffer)


def test_remote_process_exposes_the_whole_byte_pump_interface():
    """远程进程适配器必须**完整**暴露字节泵要的 Popen 子集（含 ``pid``）。"""
    process = subprocess.Popen(
        [sys.executable, "-c", "import sys; sys.stdin.read()"],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        bufsize=0,
        start_new_session=True,
    )
    try:
        remote = _RemoteProcess(process)
        assert remote.pid == process.pid
        assert remote.returncode is None
        assert remote.poll() is None
        assert remote.stdin is process.stdin
        assert remote.stdout is process.stdout
        assert remote.stderr is process.stderr
        # 字节泵的接口契约校验通过（缺成员会当场报清楚）
        assert ensure_stream_process(remote) == process.pid
    finally:
        process.kill()
        process.wait()


def test_byte_pump_rejects_a_process_without_the_required_interface():
    """接口不全**当场报清楚**：不吞异常、不延后成看不懂的 AttributeError。"""

    class Incomplete:
        stdin = None
        stdout = None
        stderr = None

        def poll(self):
            return None

        def wait(self, timeout=None):
            return None

        def terminate(self):
            return None

        def kill(self):
            return None

    with pytest.raises(TypeError, match="pid"):
        BytePump(Incomplete(), forward_id="incomplete")


def test_byte_pump_round_trips_bytes_through_a_real_remote_process():
    """``BytePump(_RemoteProcess(...))`` 能真的收发字节（真实子进程 + 真实管道）。"""
    process = subprocess.Popen(
        ["cat"],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        bufsize=0,
        start_new_session=True,
    )
    remote = _RemoteProcess(process)
    pump = BytePump(remote, forward_id="roundtrip")
    try:
        assert pump.write(b"hello-remote") == len(b"hello-remote")
        assert _read_until(pump, len(b"hello-remote")) == b"hello-remote"
    finally:
        pump.close()
    assert process.poll() is not None


def test_remote_process_half_close_keeps_the_read_side_usable():
    """**半关闭**：关掉写入侧（对方读到 EOF），读取侧照常能读。"""
    code = (
        "import sys\n"
        "sys.stdout.write('ready\\n')\n"
        "sys.stdout.flush()\n"
        "sys.stdin.read()\n"
    )
    process = subprocess.Popen(
        [sys.executable, "-c", code],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        bufsize=0,
        start_new_session=True,
    )
    remote = _RemoteProcess(process)
    try:
        remote.close_stdin()
        assert remote.stdin_closed is True
        # 读取侧仍然可用
        assert process.stdout.readline() == b"ready\n"
        # 对方确实收到了 EOF 并正常退出
        assert process.wait(timeout=READ_DEADLINE) == 0
    finally:
        if process.poll() is None:
            process.kill()
            process.wait()


def test_byte_pump_half_close_stops_writes_but_keeps_reading():
    """字节泵的半关闭：写入侧关掉后写入返回 0，读取侧继续可用。"""
    code = (
        "import sys\n"
        "sys.stdout.write('ready\\n')\n"
        "sys.stdout.flush()\n"
        "sys.stdin.read()\n"
    )
    process = subprocess.Popen(
        [sys.executable, "-c", code],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        bufsize=0,
        start_new_session=True,
    )
    pump = BytePump(_RemoteProcess(process), forward_id="halfclose")
    try:
        assert _read_until(pump, len(b"ready\n")) == b"ready\n"
        pump.close_stdin()
        assert pump.write(b"more") == 0
        assert process.wait(timeout=READ_DEADLINE) == 0
    finally:
        pump.close()


def test_remote_daemon_half_closes_stdin_only_for_read_only_streams():
    """只读类流（``cat`` / 探测 / 列目录）**写侧先关**；上传流保持开着。"""
    from sandbox_platform.transfer import LIST_SCRIPT, UPLOAD_SCRIPT

    class Client:
        argv = [sys.executable, "-c", "import sys; sys.stdin.read()"]

        def call(self, op, payload):
            raise AssertionError("流式 RPC 不走请求/应答通道")

    daemon = RemoteDaemon(Client(), "demo")
    read_only = daemon.spawn_stream(
        ["docker", "exec", "-i", "demo", "cat", "--", "/workspace/a"]
    )
    assert read_only.stdin_closed is True
    read_only.wait(timeout=READ_DEADLINE)

    upload = daemon.spawn_stream(
        [
            "docker",
            "exec",
            "-i",
            "demo",
            "sh",
            "-c",
            UPLOAD_SCRIPT,
            "sh",
            "/workspace/.rtf-tmp-x",
            "/workspace/a",
        ]
    )
    assert upload.stdin_closed is False
    upload.close_stdin()
    upload.wait(timeout=READ_DEADLINE)

    listing = daemon.spawn_stream(
        ["docker", "exec", "demo", "sh", "-c", LIST_SCRIPT, "sh", "/workspace"]
    )
    assert listing.stdin_closed is True
    listing.wait(timeout=READ_DEADLINE)


#: 子进程里跑的**真实 helper 桥接**：读掉请求行后用产品代码 ``_bridge_process``
#: 把 stdin 搬到 ``cat`` 的 stdout（与真实 helper 的 ``cat`` 路径同形）。
_HELPER_DRIVER = r'''
import os, subprocess, sys
from sandbox_platform._io_rpc import _bridge_process

while True:
    chunk = os.read(0, 1)
    if not chunk or chunk == b"\n":
        break
child = subprocess.Popen(
    ["cat"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
    stderr=subprocess.PIPE, bufsize=0, start_new_session=True,
)
raise SystemExit(
    _bridge_process(child, sys.stdin.buffer, sys.stdout.buffer, sys.stderr.buffer)
)
'''


def test_helper_bridge_forwards_small_chunks_without_waiting_for_a_full_buffer():
    """转发隧道：小块字节必须**立即**过桥（不等满 64KB 缓冲）。

    ``BufferedReader.read(n)`` 会等到 n 字节或 EOF 才返回：隧道里一次只有
    几十字节（HTTP 头之类），等满就把整条链路卡死（表现：隧道连上了却永远
    没有数据）。这条用例用**产品代码的桥接实现**（子进程里跑真的
    ``_bridge_process``）把该行为钉住。
    """
    import os
    import tempfile

    with tempfile.TemporaryDirectory() as tmp:
        script = os.path.join(tmp, "helper_driver.py")
        with open(script, "w", encoding="utf-8") as handle:
            handle.write(_HELPER_DRIVER)

        class Client:
            argv = [sys.executable, script]

        process = _spawn(Client(), "io.stream.exec", {"name": "demo"})
        pump = BytePump(_RemoteProcess(process), forward_id="tunnel")
        try:
            assert pump.write(b"ping") == 4
            assert _read_until(pump, 4) == b"ping"
        finally:
            pump.close()
