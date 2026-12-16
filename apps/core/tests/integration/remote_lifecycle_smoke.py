#!/usr/bin/env python3
"""Disposable cross-process acceptance run for the fixed sudo helper and
``RemoteSandboxService``.

Run from any directory with::

    uv run --project apps/core --python 3.12 --no-sync \
      python apps/core/tests/integration/remote_lifecycle_smoke.py

The host only streams the platform source through stdin to one ordinary
``docker run --rm -i`` container. No host path, Docker socket, host account,
namespace or privilege is handed to that container, and every root action
happens inside it.

Inside the container this exercises the production code paths end to end:

* real Linux deployer/service accounts and the real instance registration
  (``instance.register_instance``);
* the real fixed root launcher installed at
  ``/opt/sandbox-platform/<deployer_uid>/bin/sandbox-helper`` plus its trusted
  core tree, and a strict ``sudoers`` rule that allows exactly that command;
* the real JSON IPC helper (``sandbox_platform._root_helper``) and the real
  ``RemoteSandboxService`` client, running in two different processes;
* the real lifecycle code (``SandboxService.create/stop/start/delete``) with
  the real metadata store, host ownership registry, sub-UID mapping, account
  handling and systemd unit files;
* the real terminal-adjacent transfer RPC paths (``io.daemon`` and
  ``io.stream.exec``), including a byte-for-byte file read through the helper.

Only the *external* tools the platform drives are replaced by trusted local
stand-ins inside this disposable container (``docker``, ``systemctl``,
``loginctl``): they model the tool contract, not the platform logic. No
platform module is monkeypatched.
"""
from __future__ import annotations

import argparse
import io
import os
import shlex
import subprocess
import sys
import tarfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[4]
CORE = ROOT / "apps" / "core"
IMAGE = "ubuntu:24.04"

# The container-side fixtures travel as archive members, so the bootstrap
# below never has to embed them as nested string literals.
DOCKER_STUB = r'''#!/usr/bin/python3
# Trusted stand-in for the Docker CLI inside this disposable container.
import fcntl
import hashlib
import json
import os
import pathlib
import subprocess
import sys

STATE_DIR = pathlib.Path("/tmp/rl-docker")
STATE_FILE = STATE_DIR / "state.json"
LOCK_FILE = STATE_DIR / "lock"
FS_ROOT = pathlib.Path("/tmp/rl-docker-fs")

VALUE_OPTIONS = {
    "--name", "--network", "--label", "-e", "--env", "-v", "--volume", "--mount",
    "-p", "--publish", "--restart", "--entrypoint", "--workdir", "--user",
    "--format", "--filter", "--type",
}


def load_state():
    try:
        return json.loads(STATE_FILE.read_text())
    except Exception:
        return {"containers": {}, "networks": {}}


def save_state(state):
    STATE_DIR.mkdir(parents=True, exist_ok=True)
    _relax(STATE_DIR, 0o777)
    tmp = STATE_DIR / f"state.{os.getpid()}.tmp"
    tmp.write_text(json.dumps(state))
    _relax(tmp, 0o666)
    os.replace(tmp, STATE_FILE)
    _relax(STATE_FILE, 0o666)


def _relax(path, mode):
    try:
        os.chmod(path, mode)
    except OSError:
        pass


def with_state(mutate):
    STATE_DIR.mkdir(parents=True, exist_ok=True)
    _relax(STATE_DIR, 0o777)
    handle = open(LOCK_FILE, "a+")
    _relax(LOCK_FILE, 0o666)
    fcntl.flock(handle.fileno(), fcntl.LOCK_EX)
    try:
        state = load_state()
        result = mutate(state)
        save_state(state)
        return result
    finally:
        fcntl.flock(handle.fileno(), fcntl.LOCK_UN)
        handle.close()


def find_container(state, key):
    for name, container in state["containers"].items():
        if name == key or container["id"] == key:
            return name, container
    return None, None


def digest(seed):
    return hashlib.sha256(seed.encode("utf-8")).hexdigest()


def no_such_container(name):
    sys.stderr.write(f"Error response from daemon: No such container: {name}\n")
    raise SystemExit(1)


def split_args(args):
    options = []
    positionals = []
    index = 0
    while index < len(args):
        item = args[index]
        if item.startswith("--") and "=" in item:
            options.append(item)
            index += 1
            continue
        if item == "--":
            positionals.append(item)
            index += 1
            continue
        if item.startswith("-"):
            options.append(item)
            if item in VALUE_OPTIONS and index + 1 < len(args):
                options.append(args[index + 1])
                index += 2
                continue
            index += 1
            continue
        positionals.append(item)
        index += 1
    return options, positionals


def option_values(options, names):
    values = []
    index = 0
    while index < len(options):
        item = options[index]
        if item in names and index + 1 < len(options):
            values.append(options[index + 1])
            index += 2
            continue
        for name in names:
            if item.startswith(name + "="):
                values.append(item.split("=", 1)[1])
                break
        index += 1
    return values


def parse_run(options):
    labels = {}
    for value in option_values(options, {"--label"}):
        key, _, item = value.partition("=")
        labels[key] = item
    env = option_values(options, {"-e", "--env"})
    mounts = option_values(options, {"-v", "--volume", "--mount"})
    names = option_values(options, {"--name"})
    name = names[0] if names else None
    networks = option_values(options, {"--network"})
    network = networks[0] if networks else None
    ports = option_values(options, {"-p", "--publish"})
    return name, labels, env, mounts, network, ports


def mount_entries(mounts):
    entries = []
    for raw in mounts:
        if raw.startswith("type=bind"):
            parts = dict(piece.split("=", 1) for piece in raw.split(",") if "=" in piece)
            entries.append({
                "Source": parts.get("src", ""),
                "Destination": parts.get("dst", ""),
                "Mode": "ro" if "readonly" in raw else "rw",
            })
        else:
            source, _, destination = raw.partition(":")
            entries.append({"Source": source, "Destination": destination, "Mode": "rw"})
    return entries


def do_run(args):
    options, positionals = split_args(args)
    name, labels, env, mounts, network, ports = parse_run(options)
    image = positionals[0] if positionals else ""

    def mutate(state):
        container_id = digest(f"{name}:{image}:{len(state['containers'])}")
        state["containers"][name] = {
            "id": container_id,
            "running": True,
            "labels": labels,
            "env": env,
            "mounts": mount_entries(mounts),
            "network": network,
            "image": image,
        }
        if ports:
            mapping = ports[0].split(":")
            host_port = mapping[1] if len(mapping) >= 2 else mapping[0]
            for raw in mounts:
                source, _, destination = raw.partition(":")
                if destination == "/ca":
                    target = pathlib.Path(source)
                    target.mkdir(parents=True, exist_ok=True)
                    (target / "ca.crt").write_text(
                        "-----BEGIN CERTIFICATE-----\n"
                        "stub-certificate-for-this-disposable-container-only\n"
                        "-----END CERTIFICATE-----\n"
                    )
                    _relax(target / "ca.crt", 0o644)
                    (target / "ca.key").write_text("stub-private-key\n")
                    _relax(target / "ca.key", 0o600)
                    subprocess.Popen(
                        [sys.executable, "/usr/sbin/rl-proxy-http.py", str(target), host_port],
                        stdout=subprocess.DEVNULL,
                        stderr=subprocess.DEVNULL,
                        start_new_session=True,
                    )
        return container_id

    print(with_state(mutate))
    return 0


def do_inspect(args):
    options, positionals = split_args(args)
    formats = option_values(options, {"--format"})
    fmt = formats[0] if formats else None
    if not positionals:
        return 0
    name = positionals[0]

    def mutate(state):
        return find_container(state, name)

    found_name, container = with_state(mutate)
    if container is None:
        no_such_container(name)
    if fmt is None:
        print(json.dumps(container))
        return 0
    if fmt == "{{.Id}} {{.State.Running}}":
        print(f"{container['id']} {'true' if container['running'] else 'false'}")
    elif fmt == "{{.Id}}":
        print(container["id"])
    elif fmt == "{{.State.Running}}":
        print("true" if container["running"] else "false")
    elif fmt == "{{json .Config.Labels}}":
        print(json.dumps(container["labels"]))
    elif fmt == "{{json .Config.Env}}":
        print(json.dumps(container["env"]))
    elif fmt == "{{json .Mounts}}":
        print(json.dumps(container["mounts"]))
    else:
        print(container["id"])
    return 0


def do_ps(args):
    options, _ = split_args(args)
    formats = option_values(options, {"--format"})
    fmt = formats[0] if formats else None
    filters = option_values(options, {"--filter"})
    quiet = any(item in {"-q", "--quiet"} for item in options)

    def mutate(state):
        return list(state["containers"].items())

    selected = []
    for name, container in with_state(mutate):
        keep = True
        for expression in filters:
            if expression.startswith("name="):
                if expression.split("=", 1)[1] != name:
                    keep = False
            elif expression.startswith("label="):
                key, _, value = expression.split("=", 1)[1].partition("=")
                if container["labels"].get(key) != value:
                    keep = False
        if keep:
            selected.append((name, container))
    if quiet:
        for name, container in selected:
            print(container["id"])
    elif fmt == "{{.Names}}":
        for name, container in selected:
            print(name)
    elif fmt == "{{json .}}":
        for name, container in selected:
            print(json.dumps({"Names": name, "ID": container["id"], "Image": container["image"]}))
    return 0


def do_exec(args):
    options, positionals = split_args(args)
    short = [item for item in options if item.startswith("-") and not item.startswith("--")]
    tty = any("t" in item[1:] for item in short)
    if not positionals:
        return 1
    container_name = positionals[0]
    argv = positionals[1:]

    def mutate(state):
        return find_container(state, container_name)

    found_name, container = with_state(mutate)
    if container is None:
        no_such_container(container_name)
    if tty and argv and argv[0] in {"bash", "sh"}:
        shell = "/bin/bash"
        if not pathlib.Path(shell).exists():
            shell = "/bin/sh"
        os.execv(shell, [shell, "-i"])
    if len(argv) >= 3 and argv[0] == "cat" and argv[1] == "--":
        target = FS_ROOT / container_name / argv[2].lstrip("/")
        if not target.is_file():
            sys.stderr.write(f"cat: {argv[2]}: No such file or directory\n")
            return 1
        sys.stdout.buffer.write(target.read_bytes())
        sys.stdout.buffer.flush()
        return 0
    return 0


def main():
    args = sys.argv[1:]
    if not args:
        return 0
    command = args[0]
    rest = args[1:]
    if command == "run":
        return do_run(rest)
    if command == "inspect":
        return do_inspect(rest)
    if command == "container" and rest[:1] == ["inspect"]:
        return do_inspect(rest[1:])
    if command == "ps":
        return do_ps(rest)
    if command == "exec":
        return do_exec(rest)
    if command == "network":
        action = rest[0] if rest else ""
        name = rest[-1] if rest else ""
        options, _ = split_args(rest[1:])
        formats = option_values(options, {"--format"})
        fmt = formats[0] if formats else None

        def mutate(state):
            if action == "create":
                state["networks"][name] = {"name": name}
                return digest(f"network:{name}")
            if action == "rm":
                state["networks"].pop(name, None)
                return None
            if action == "inspect":
                if name not in state["networks"]:
                    return None
                attached = [
                    item for item, container in state["containers"].items()
                    if container.get("network") == name
                ]
                return {"Name": name, "Containers": attached}
            return None

        result = with_state(mutate)
        if action == "inspect":
            if result is None:
                sys.stderr.write(f"Error response from daemon: network {name} not found\n")
                return 1
            if fmt and "range .Containers" in fmt:
                for item in result["Containers"]:
                    print(item)
                return 0
            print(json.dumps(result))
            return 0
        if result:
            print(result)
        return 0
    if command == "image":
        action = rest[0] if rest else ""
        if action == "inspect":
            print("sha256:" + digest("image:" + (rest[-1] if rest else "")))
            return 0
        if action == "ls":
            print(json.dumps({
                "Repository": "busybox",
                "Tag": "latest",
                "ID": "sha256:" + digest("busybox"),
            }))
            return 0
        return 0
    if command in {"stop", "kill"}:
        name = rest[-1] if rest else ""

        def mutate(state):
            found, container = find_container(state, name)
            if container is not None:
                container["running"] = False
            return container is not None

        if not with_state(mutate):
            no_such_container(name)
        return 0
    if command == "start":
        name = rest[-1] if rest else ""

        def mutate(state):
            found, container = find_container(state, name)
            if container is not None:
                container["running"] = True
            return container is not None

        if not with_state(mutate):
            no_such_container(name)
        return 0
    if command == "rm":
        name = rest[-1] if rest else ""

        def mutate(state):
            found, container = find_container(state, name)
            if container is None:
                return False
            del state["containers"][found]
            return True

        if not with_state(mutate):
            no_such_container(name)
        return 0
    if command in {"pull", "load", "save"}:
        return 0
    if command == "version":
        print("Docker version 0.0.0-stub")
        return 0
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
'''

SYSTEMCTL_STUB = r'''#!/usr/bin/python3
# Trusted stand-in for systemd's systemctl inside this disposable container.
import os
import pathlib
import socket
import sys

args = sys.argv[1:]
user_scope = "--user" in args
verb = ""
for item in args:
    if item.startswith("-"):
        continue
    verb = item
    break

if user_scope:
    uid = os.getuid()
    if verb == "start":
        runtime = pathlib.Path("/run/user") / str(uid)
        runtime.mkdir(parents=True, exist_ok=True)
        try:
            os.chown(runtime, uid, uid)
        except OSError:
            pass
        os.chmod(runtime, 0o700)
        socket_path = runtime / "docker.sock"
        try:
            socket_path.unlink()
        except FileNotFoundError:
            pass
        server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        server.bind(str(socket_path))
        os.chmod(socket_path, 0o660)
        server.listen(8)
elif verb == "start":
    for item in args:
        if item.startswith("user@") and item.endswith(".service"):
            uid = int(item[len("user@"):-len(".service")])
            runtime = pathlib.Path("/run/user") / str(uid)
            runtime.mkdir(parents=True, exist_ok=True)
            try:
                os.chown(runtime, uid, uid)
            except OSError:
                pass
            os.chmod(runtime, 0o700)
raise SystemExit(0)
'''

LOGINCTL_STUB = r'''#!/usr/bin/python3
# Trusted stand-in for systemd's loginctl inside this disposable container.
import os
import pathlib
import pwd
import shutil
import sys

args = sys.argv[1:]
action = args[0] if args else ""
user = args[1] if len(args) > 1 else ""

if action == "enable-linger" and user:
    try:
        account = pwd.getpwnam(user)
    except KeyError:
        raise SystemExit(1)
    runtime = pathlib.Path("/run/user") / str(account.pw_uid)
    runtime.mkdir(parents=True, exist_ok=True)
    try:
        os.chown(runtime, account.pw_uid, account.pw_gid)
    except OSError:
        pass
    os.chmod(runtime, 0o700)
elif action == "terminate-user" and user:
    try:
        account = pwd.getpwnam(user)
    except KeyError:
        raise SystemExit(0)
    runtime = pathlib.Path("/run/user") / str(account.pw_uid)
    if runtime.exists():
        shutil.rmtree(runtime, ignore_errors=True)
elif action == "show-user":
    print("Linger=no")
raise SystemExit(0)
'''

PROXY_HTTP_STUB = r'''#!/usr/bin/python3
# Minimal HTTP server that serves the stand-in proxy CA directory.
import http.server
import sys

root = sys.argv[1]
port = int(sys.argv[2])


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=root, **kwargs)

    def log_message(self, *args):
        pass


http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()
'''

CLIENT = r'''import json
import os
import pathlib
import subprocess
import sys
import time

CORE = "/opt/sandbox-platform/41001/core"
HELPER = "/opt/sandbox-platform/41001/bin/sandbox-helper"
sys.path.insert(0, CORE)

from sandbox_platform import instance
from sandbox_platform._root_rpc import RemoteSandboxService
from sandbox_platform.errors import NotFoundError, ValidationError
from sandbox_platform.lifecycle import CreateRequest


def check(condition, message):
    if not condition:
        raise AssertionError(message)
    print(f"PASS: {message}")


config = instance.service_config()
check(config.service_uid == os.geteuid(), "服务账号按自身 UID 读到绑定实例的公开配置")
check(config.deployer_uid == 41001, "公开配置携带部署者 UID（据此定位固定 helper）")

service = RemoteSandboxService(config)

result = service.create(CreateRequest(name="rpc-smoke", image="busybox:latest"))
metadata = result.metadata
check(metadata.name == "rpc-smoke", "create 经 sudo helper 返回沙箱元数据")
check(metadata.instance_id == config.instance_id, "返回元数据归属当前实例")
check(len(metadata.container_id) == 64 and all(c in "0123456789abcdef" for c in metadata.container_id),
      "create 返回完整容器 ID（归属核验凭据）")
check(metadata.state == "running", "create 后沙箱状态为运行中")
check(metadata.system_user.startswith("i"), "沙箱系统账号按实例命名空间派生")
check(result.connection.socket_path.startswith("/run/user/"), "连接信息指向沙箱用户运行时套接字")
print(f"INFO: sandbox system user={metadata.system_user} container={metadata.container_name}")

fetched = service.get("rpc-smoke")
check(fetched.container_id == metadata.container_id, "get 返回与 create 一致的容器 ID")
check(fetched.state == "running", "get 反映运行中状态")

listing = service.list()
check([item.name for item in listing] == ["rpc-smoke"], "list 枚举到该实例的沙箱")
check(listing[0].instance_id == config.instance_id, "list 结果归属当前实例")

stopped = service.stop("rpc-smoke")
check(stopped.state == "stopped", "stop 经跨进程 RPC 把沙箱置为已停止")
check(service.get("rpc-smoke").state == "stopped", "stop 后 get 读到已停止状态")

started = service.start("rpc-smoke")
check(started.state == "running", "start 经跨进程 RPC 重新启动沙箱")
check(started.container_id == metadata.container_id, "start 复用同一个容器 ID")
check(service.get("rpc-smoke").state == "running", "start 后 get 读到运行中状态")


def raw(payload):
    completed = subprocess.run(
        ["/usr/bin/sudo", "-n", HELPER],
        input=json.dumps(payload) + "\n",
        text=True,
        capture_output=True,
    )
    lines = completed.stdout.splitlines()
    return completed, (json.loads(lines[0]) if lines else None)


completed, response = raw({"op": "list", "payload": {}})
check(completed.returncode == 0 and response.get("ok") is True, "helper 返回 ok 封装")
check(isinstance(response.get("data"), list), "helper 返回 JSON 可解码数据")

completed, response = raw({"op": "no-such-op", "payload": {}})
check(completed.returncode != 0 and response.get("ok") is False, "helper 拒绝未知操作")
check(response.get("error", {}).get("type") == "ValidationError", "未知操作返回结构化 ValidationError")

completed, response = raw({"op": "get", "payload": {"name": "rpc-smoke", "extra": 1}})
check(completed.returncode != 0 and response.get("ok") is False, "helper 拒绝越权 payload 字段")
check(response.get("error", {}).get("type") == "ValidationError", "越权字段返回结构化 ValidationError")

completed, response = raw({"op": "get", "payload": {"name": "missing-sandbox"}})
check(completed.returncode != 0 and response.get("error", {}).get("type") == "NotFoundError",
      "helper 对不存在的沙箱返回 NotFoundError")

try:
    service.get("missing-sandbox")
except NotFoundError:
    print("PASS: 客户端把 helper 的 NotFoundError 还原成同类型异常")
else:
    raise AssertionError("client did not raise NotFoundError")

try:
    service.client.call("no-such-op", {})
except ValidationError:
    print("PASS: 客户端在发出请求前就拒绝未知操作")
else:
    raise AssertionError("client accepted unknown op")

try:
    list(pathlib.Path("/var/lib/sandbox-platform-host/registry").iterdir())
except PermissionError:
    print("PASS: 服务账号读不到实例私有注册表")
except FileNotFoundError:
    raise AssertionError("registry missing in fixture")
else:
    raise AssertionError("service account could read the private registry")

daemon = service.daemon_for("rpc-smoke")
check(daemon.container_exists(metadata.container_name), "io.daemon 经跨进程 RPC 读到容器存在")
check(daemon.container_running(metadata.container_name), "io.daemon 经跨进程 RPC 读到容器在跑")

fs = pathlib.Path("/tmp/rl-docker-fs") / metadata.container_name
(fs / "hello.txt").parent.mkdir(parents=True, exist_ok=True)
(fs / "hello.txt").write_bytes(b"remote-transfer-payload\n")
os.chmod(fs / "hello.txt", 0o644)

read = daemon.exec_in_container(metadata.container_name, ["cat", "--", "/hello.txt"], check=False)
check(read.returncode == 0 and read.stdout == "remote-transfer-payload\n",
      "io.daemon exec 经跨进程 RPC 取回容器内文件内容")

stream = daemon.spawn_stream(["docker", "exec", "-i", metadata.container_name, "cat", "--", "/hello.txt"])
payload = stream.process.stdout.read()
stream.process.wait(timeout=30)
check(payload == b"remote-transfer-payload\n", "io.stream.exec 字节流经跨进程 RPC 完整取回")

pty = daemon.exec_pty_shell(
    metadata.container_name,
    session_id="remote-pty-smoke",
    cols=80,
    rows=24,
    shell="bash",
)
try:
    pty.resize(132, 43)
    command = b"stty size; echo PTY_DONE\n"
    view = memoryview(command)
    deadline = time.monotonic() + 5
    while view and time.monotonic() < deadline:
        count = pty.write(view)
        if count:
            view = view[count:]
        else:
            time.sleep(0.01)
    if view:
        raise AssertionError("PTY input timed out")
    received = bytearray()
    marker = b"PTY_DONE"
    deadline = time.monotonic() + 10
    while marker not in received and time.monotonic() < deadline:
        try:
            block = pty.read(65536)
        except BlockingIOError:
            block = b""
        if block:
            received.extend(block)
        elif pty.poll() is not None:
            break
        else:
            time.sleep(0.01)
    output = bytes(received)
    if b"43 132" not in output or marker not in output:
        raise AssertionError(f"PTY resize/data mismatch: {output[-512:]!r}")
    check(True, "真实 sudo root helper PTY shell 收发并读取 resize 后的终端尺寸")
finally:
    pty.close()
    if pty.wait(timeout=5) is None:
        pty.terminate()
        pty.wait(timeout=5)
check(pty.poll() is not None, "远程 PTY shell 关闭后 helper 与宿主 exec 进程均已回收")

deleted = service.delete("rpc-smoke")
check(deleted.existed is True, "delete 经跨进程 RPC 报告沙箱存在并被回收")
check(bool(deleted.removed), "delete 回执列出回收项")
check(not deleted.failed, "delete 回执没有回收失败项")
check(service.find("rpc-smoke") is None, "delete 后沙箱不可再见")
check(service.list() == [], "delete 后 list 为空")

denied = subprocess.run(["/usr/bin/sudo", "-n", "/usr/bin/id"], text=True, capture_output=True)
check(denied.returncode != 0, "服务账号除固定 helper 外没有通用 sudo 权限")

with_args = subprocess.run(["/usr/bin/sudo", "-n", HELPER, "extra"], text=True, capture_output=True)
check(with_args.returncode != 0, "sudo 规则拒绝带参数的 helper 调用")

print("PASS: 跨进程 helper/RemoteSandboxService 全生命周期与协议边界验收完成")
'''

CROSS_CLIENT = r'''import json
import subprocess

HELPER_OWN = "/opt/sandbox-platform/41002/bin/sandbox-helper"
HELPER_OTHER = "/opt/sandbox-platform/41001/bin/sandbox-helper"


def check(condition, message):
    if not condition:
        raise AssertionError(message)
    print(f"PASS: {message}")


own = subprocess.run(
    ["/usr/bin/sudo", "-n", HELPER_OWN],
    input=json.dumps({"op": "list", "payload": {}}) + "\n",
    text=True,
    capture_output=True,
)
lines = own.stdout.splitlines()
response = json.loads(lines[0]) if lines else {}
check(own.returncode == 0 and response.get("ok") is True, "本实例服务账号调用本实例 helper 成功")
check(response.get("data") == [], "本实例 helper 只看到本实例的沙箱")

cross = subprocess.run(
    ["/usr/bin/sudo", "-n", HELPER_OTHER],
    input=json.dumps({"op": "list", "payload": {}}) + "\n",
    text=True,
    capture_output=True,
)
check(cross.returncode != 0, "跨实例服务账号调用他实例 helper 被拒（实例绑定生效）")
'''

BOOTSTRAP = r'''import json
import os
import pathlib
import shutil
import subprocess
import sys
import tarfile

if os.geteuid() != 0 or not pathlib.Path("/.dockerenv").is_file() or os.environ.get("REMOTE_LIFECYCLE_SMOKE") != "1":
    raise SystemExit("refusing to run outside the ordinary disposable container")

archive = tarfile.open(fileobj=sys.stdin.buffer, mode="r|*")
source_root = pathlib.Path("/tmp/remote-lifecycle-source")
source_root.mkdir(mode=0o755)
source_root.chmod(0o755)
allowed_roots = {"sandbox_platform", "sandbox-helper", "fixtures"}
for member in archive:
    name = pathlib.PurePosixPath(member.name)
    if name.is_absolute() or ".." in name.parts or not name.parts or name.parts[0] not in allowed_roots:
        raise SystemExit("unsafe source archive entry")
    archive.extract(member, source_root, filter="data")
archive.close()
source = source_root / "sandbox_platform"
fixtures = source_root / "fixtures"
sys.path.insert(0, str(source_root))

from sandbox_platform import instance


def command(argv, *, check=True, **kwargs):
    result = subprocess.run(argv, text=True, capture_output=True, check=False, timeout=75, **kwargs)
    if check and result.returncode:
        raise RuntimeError(f"{argv!r} failed ({result.returncode}): {result.stderr.strip()}")
    return result


for fixture, target in (
    ("docker_stub.py", "/usr/sbin/docker"),
    ("systemctl_stub.py", "/usr/sbin/systemctl"),
    ("loginctl_stub.py", "/usr/sbin/loginctl"),
    ("proxy_http_stub.py", "/usr/sbin/rl-proxy-http.py"),
):
    path = pathlib.Path(target)
    path.write_text((fixtures / fixture).read_text())
    path.chmod(0o755)

deployer_uid, service_uid = 41001, 42001
other_deployer_uid, other_service_uid = 41002, 42002
command(["useradd", "--uid", str(deployer_uid), "--create-home", "--shell", "/bin/bash", "rl-deployer"])
command(["useradd", "--uid", str(service_uid), "--user-group", "--no-create-home",
         "--home-dir", f"/var/lib/sandbox-platform/{deployer_uid}/console",
         "--shell", "/bin/bash", "rl-service"])
command(["useradd", "--uid", str(other_deployer_uid), "--create-home", "--shell", "/bin/bash", "rl-other-deployer"])
command(["useradd", "--uid", str(other_service_uid), "--user-group", "--no-create-home",
         "--home-dir", f"/var/lib/sandbox-platform/{other_deployer_uid}/console",
         "--shell", "/bin/bash", "rl-other-service"])

config = instance.register_instance(deployer_uid=deployer_uid, service_uid=service_uid)
other = instance.register_instance(deployer_uid=other_deployer_uid, service_uid=other_service_uid)
assert config.instance_id != other.instance_id
assert config.service_uid == service_uid and other.service_uid == other_service_uid


def install_launcher(deployer, source_dir):
    target = pathlib.Path("/opt/sandbox-platform") / str(deployer)
    (target / "bin").mkdir(parents=True, mode=0o755)
    core = target / "core"
    core.mkdir(mode=0o755)
    package = core / "sandbox_platform"
    if package.exists():
        shutil.rmtree(package)
    shutil.copytree(source, package, ignore=shutil.ignore_patterns("__pycache__"))
    launcher = target / "bin" / "sandbox-helper"
    shutil.copyfile(source_dir / "sandbox-helper", launcher)
    for directory, subdirs, files in os.walk(target):
        pathlib.Path(directory).chmod(0o755)
        for filename in files:
            pathlib.Path(directory, filename).chmod(0o644)
    launcher.chmod(0o755)
    return launcher


launcher = install_launcher(deployer_uid, source_root)
other_launcher = install_launcher(other_deployer_uid, source_root)

rule = pathlib.Path("/etc/sudoers.d/remote-lifecycle")
rule.write_text(
    f"rl-service ALL=(root) NOPASSWD: {launcher} \"\"\n"
    f"rl-other-service ALL=(root) NOPASSWD: {other_launcher} \"\"\n"
    f"rl-other-service ALL=(root) NOPASSWD: {launcher} \"\"\n"
)
rule.chmod(0o440)
command(["visudo", "-cf", str(rule)])

fs_root = pathlib.Path("/tmp/rl-docker-fs")
fs_root.mkdir(parents=True, exist_ok=True)
os.chmod(fs_root, 0o777)

client_path = pathlib.Path("/tmp/remote-lifecycle-client.py")
client_path.write_text((fixtures / "client.py").read_text())
client_path.chmod(0o755)
cross_path = pathlib.Path("/tmp/remote-lifecycle-cross-client.py")
cross_path.write_text((fixtures / "cross_client.py").read_text())
cross_path.chmod(0o755)

service_home = f"/var/lib/sandbox-platform/{deployer_uid}/console"
result = command(
    ["runuser", "-u", "rl-service", "--", "env",
     "HOME=" + service_home,
     "PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
     "PYTHONDONTWRITEBYTECODE=1",
     "/usr/bin/python3", str(client_path)],
    check=False,
)
if result.returncode:
    raise RuntimeError("remote lifecycle client failed:\n" + result.stdout + result.stderr)
print(result.stdout, end="")

other_home = f"/var/lib/sandbox-platform/{other_deployer_uid}/console"
result = command(
    ["runuser", "-u", "rl-other-service", "--", "env",
     "HOME=" + other_home,
     "PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
     "PYTHONDONTWRITEBYTECODE=1",
     "/usr/bin/python3", str(cross_path)],
    check=False,
)
if result.returncode:
    raise RuntimeError("cross-instance client failed:\n" + result.stdout + result.stderr)
print(result.stdout, end="")

print("STUBBED: docker/systemctl/loginctl only; no host socket, host mount or host account")
'''

FIXTURES = {
    "fixtures/docker_stub.py": DOCKER_STUB,
    "fixtures/systemctl_stub.py": SYSTEMCTL_STUB,
    "fixtures/loginctl_stub.py": LOGINCTL_STUB,
    "fixtures/proxy_http_stub.py": PROXY_HTTP_STUB,
    "fixtures/client.py": CLIENT,
    "fixtures/cross_client.py": CROSS_CLIENT,
}


def source_archive() -> bytes:
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w:gz") as archive:
        for path in sorted((CORE / "src" / "sandbox_platform").rglob("*")):
            if path.is_file() and "__pycache__" not in path.parts:
                archive.add(path, arcname=path.relative_to(CORE / "src"))
        archive.add(CORE / "root" / "sandbox-helper", arcname="sandbox-helper")
        for name, content in FIXTURES.items():
            info = tarfile.TarInfo(name)
            data = content.encode("utf-8")
            info.size = len(data)
            info.mode = 0o755
            archive.addfile(info, io.BytesIO(data))
    return buffer.getvalue()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--prepared-image",
        help="use a locally prepared dependency image and skip apt (for example: devsandbox-integration-deps:ubuntu-24.04)",
    )
    args = parser.parse_args()
    if not (CORE / "src" / "sandbox_platform" / "_root_helper.py").is_file():
        print("cannot locate apps/core source tree", file=sys.stderr)
        return 2

    if args.prepared_image:
        image = args.prepared_image
        setup = f"REMOTE_LIFECYCLE_SMOKE=1 python3 -c {shlex.quote(BOOTSTRAP)}"
    else:
        image = IMAGE
        setup = (
            "export DEBIAN_FRONTEND=noninteractive; "
            "apt-get update -qq >/dev/null </dev/null; "
            "apt-get install -y -qq --no-install-recommends python3 sudo passwd util-linux procps ca-certificates >/dev/null </dev/null; "
            f"REMOTE_LIFECYCLE_SMOKE=1 python3 -c {shlex.quote(BOOTSTRAP)}"
        )
    command = "timeout 80s sh -ec " + shlex.quote(setup)
    container_name = f"remote-lifecycle-smoke-{os.getpid()}"
    pull_policy = ["--pull=never"] if args.prepared_image else []
    try:
        result = subprocess.run(
            ["docker", "run", *pull_policy, "--name", container_name, "--rm", "-i", "--entrypoint", "/bin/sh", image, "-c", command],
            input=source_archive(), check=False, timeout=110,
        )
        return result.returncode
    except subprocess.TimeoutExpired:
        print("remote lifecycle smoke exceeded its 110 second host limit", file=sys.stderr)
        return 124
    finally:
        try:
            subprocess.run(
                ["docker", "rm", "--force", container_name],
                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                check=False, timeout=10,
            )
        except subprocess.TimeoutExpired:
            print(f"cleanup of {container_name} exceeded its 10 second limit", file=sys.stderr)


if __name__ == "__main__":
    raise SystemExit(main())
