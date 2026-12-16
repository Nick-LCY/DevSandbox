from __future__ import annotations

import io
import socket
import subprocess
import sys
import time

import pytest

from sandbox_platform._io_rpc import (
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
from sandbox_platform.forwarding import ForwardOpResult, ForwardRecord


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
