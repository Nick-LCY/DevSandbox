#!/usr/bin/env python3
"""Disposable lifecycle acceptance run using real Linux accounts and subid files.

Run from any directory with:
    uv run --directory apps/core python tests/integration/lifecycle_smoke.py

The host only streams this source archive to one ordinary ``docker run --rm -i``
container. The run has no bind mounts, host socket, privileged flag, or host
namespace options. All root actions are gated and executed inside that container.
Systemd and the inner Docker daemon are fixtures; lifecycle, instance registry,
account, mapping, host ownership, and rollback code are production code.
"""
from __future__ import annotations

import argparse
import io
import shlex
import subprocess
import sys
import tarfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[4]
CORE = ROOT / "apps" / "core"
IMAGE = "ubuntu:24.04"

BOOTSTRAP = r'''import concurrent.futures, os, pathlib, socket, subprocess, sys, tarfile

if os.geteuid() != 0 or not pathlib.Path("/.dockerenv").is_file() or os.environ.get("LIFECYCLE_SMOKE_CONTAINER") != "1":
    raise SystemExit("refusing privileged lifecycle smoke outside its ordinary Docker container")
archive = tarfile.open(fileobj=sys.stdin.buffer, mode="r|*")
source_root = pathlib.Path("/tmp/lifecycle-smoke-source")
source_root.mkdir(mode=0o755)
source_root.chmod(0o755)
for member in archive:
    name = pathlib.PurePosixPath(member.name)
    if name.is_absolute() or ".." in name.parts or not (name.parts[0] == "sandbox_platform"):
        raise SystemExit("unsafe source archive entry")
    archive.extract(member, source_root, filter="data")
archive.close()
sys.path.insert(0, str(source_root))

from sandbox_platform import instance
from sandbox_platform.command import CommandResult
from sandbox_platform.config import PlatformConfig
from sandbox_platform.errors import SandboxConflictError
from sandbox_platform.lifecycle import CreateRequest, SandboxService
from sandbox_platform.userspace import Privilege, UserSpaceManager
import sandbox_platform.lifecycle as lifecycle_module


def command(argv, *, check=True):
    result = subprocess.run(argv, text=True, capture_output=True, check=False)
    if check and result.returncode:
        raise RuntimeError(f"{argv!r} failed: {result.stderr.strip()}")
    return result

# Two real deployer/service account pairs. Their logical sandbox name is the same;
# production's registered instance namespace must generate distinct Linux names.
pairs = ((31001, 32001, "life-deployer-a", "life-service-a"),
         (31002, 32002, "life-deployer-b", "life-service-b"))
for deployer_uid, service_uid, deployer_name, service_name in pairs:
    command(["useradd", "--uid", str(deployer_uid), "--create-home", "--shell", "/usr/sbin/nologin", deployer_name])
    home = f"/var/lib/sandbox-platform/{deployer_uid}/console"
    command(["useradd", "--uid", str(service_uid), "--user-group", "--no-create-home", "--home-dir", home, "--shell", "/usr/sbin/nologin", service_name])

# Bind the ordinary installer API to its production global registry under a
# container-local path by mapping its constant before registration.
instance.DEFAULT_HOST_STATE = pathlib.Path("/var/lib/sandbox-platform-host")
occupied = []
def hold(preferred):
    sock = socket.socket()
    sock.bind(("127.0.0.1", preferred))
    occupied.append(sock)
    return preferred
console_port, proxy_port = hold(28642), hold(3128)
configs = [instance.register_instance(deployer_uid=duid, service_uid=suid,
                                     console_port=console_port, proxy_port=proxy_port)
           for duid, suid, _, _ in pairs]
assert configs[0].instance_id != configs[1].instance_id
assert configs[0].console_port != configs[1].console_port
assert configs[0].proxy_port != configs[1].proxy_port
assert [instance.load_instance(pair[1]).instance_id for pair in pairs] == [c.instance_id for c in configs]

# Exercise allocation concurrently through distinct per-instance managers. Both
# resolve to the same host-wide coordination lock and modify real /etc/sub* files.
managers = [UserSpaceManager(c, Privilege(enabled=False)) for c in configs]
alloc_names = ("parallel-a", "parallel-b")
def allocate(index):
    return managers[index].allocate_subid_range(alloc_names[index])
with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
    ranges = list(pool.map(allocate, (0, 1)))
assert ranges[0].end < ranges[1].start or ranges[1].end < ranges[0].start
for name, subrange in zip(alloc_names, ranges):
    for file in (pathlib.Path("/etc/subuid"), pathlib.Path("/etc/subgid")):
        assert f"{name}:{subrange.start}:{subrange.length}" in file.read_text()
# Exact release of one mapping leaves the other owner's rows byte-for-byte intact.
second_before = {p: p.read_text() for p in (pathlib.Path("/etc/subuid"), pathlib.Path("/etc/subgid"))}
expected_after = {
    path: "".join(
        line for line in content.splitlines(keepends=True)
        if line.rstrip("\n") != f"{alloc_names[0]}:{ranges[0].start}:{ranges[0].length}"
    )
    for path, content in second_before.items()
}
assert managers[0].remove_subid_range(alloc_names[0], (ranges[0].start, ranges[0].length))
for path, text in expected_after.items():
    assert path.read_text() == text
    assert f"{alloc_names[1]}:{ranges[1].start}:{ranges[1].length}" in text
    assert f"{alloc_names[0]}:{ranges[0].start}:{ranges[0].length}" not in text

# A narrow daemon fixture substitutes systemd and inner Docker while the actual
# lifecycle service still creates accounts, mappings, unit files, ownership rows,
# invokes rollback, and validates the existing-resource preservation boundary.
class FakeDaemon:
    def __init__(self, context, privilege=None):
        self.context = context
        self.active = False
        self.enabled = False
        self.containers = {}
        self.networks = set()
        self.unit_actions = []
    def is_active(self): return self.active
    def is_enabled(self): return self.enabled
    def wait_for_runtime_dir(self, timeout=0): return True
    def ensure_user_manager(self): return None
    def systemctl_retry(self, args):
        if args and args[0] == "enable": self.enabled = True
        if args and args[0] == "disable": self.enabled = False
        if args and args[0] == "start": self.active = True
        if args and args[0] == "stop": self.active = False
        return CommandResult(tuple(args), 0, "", "")
    def wait_for_socket(self, timeout=0): return True
    def can_access_path(self, path, read_only=True): return True
    def network_exists(self, name): return name in self.networks
    def create_network(self, name): self.networks.add(name); return CommandResult(("network",), 0, "", "")
    def remove_network(self, name): self.networks.discard(name); return CommandResult(("network",), 0, "", "")
    def inspect_container_state(self, name):
        value = self.containers.get(name)
        return (value[0], value[2]) if value else None
    def container_labels(self, key):
        return next((v[1] for v in self.containers.values() if v[0] == key), {})
    def run_container(self, **kwargs):
        labels = kwargs.get("labels", {})
        name = kwargs.get("name") or kwargs.get("container_name")
        cid = "c" * 64
        self.containers[name] = (cid, labels, True)
        return CommandResult(("docker", "run"), 0, cid + "\n", "")
    def list_container_ids(self): return [v[0] for v in self.containers.values()]
    def remove_container(self, cid):
        for name, value in list(self.containers.items()):
            if value[0] == cid: self.containers.pop(name)
        return CommandResult(("docker", "rm"), 0, "", "")
    def container_exists(self, name): return name in self.containers
    def containers_on_network(self, name): return []
    def container_names_by_label(self, value): return []
    def disable_daemon(self): self.enabled = False; return CommandResult(("systemctl",), 0, "", "")
    def stop_daemon(self): self.active = False; return CommandResult(("systemctl",), 0, "", "")
    def start_container(self, cid): return CommandResult(("docker",), 0, "", "")
    def stop_container(self, cid): return CommandResult(("docker",), 0, "", "")


# Separate daemon objects per account; production UserDaemon construction is
# patched at its boundary so the unit and account operations remain real.
daemons = {}
def daemon_factory(context, privilege=None):
    return daemons.setdefault(context.user, FakeDaemon(context, privilege))
lifecycle_module.UserDaemon = daemon_factory

services = []
for cfg in configs:
    service = SandboxService(cfg, Privilege(enabled=False))
    service._ensure_proxy_running = lambda step: None
    service._install_ca_bundle = lambda step, user: None
    service.userspace.linger_state = lambda user: False
    service.userspace.enable_linger = lambda user: True
    service.userspace.disable_linger = lambda user: True
    service.userspace.terminate_user = lambda user, uid=None: True
    service.userspace.wait_for_runtime_gone = lambda uid, timeout=30: True
    service.images.ensure_image_from_source = lambda image, daemon, source: None
    services.append(service)

# Both instances create the same logical sandbox name as real Linux accounts;
# instance-derived account names must remain globally unique.
for service in services:
    try:
        service.create(CreateRequest(name="shared", image="busybox"))
    except Exception as exc:
        # The smoke fixture's container adapter is deliberately minimal; only
        # accept a failure after the account/mapping/unit lifecycle has run.
        if service.userspace.lookup_user(service.config.system_user_name("shared")) is None:
            raise
        raise RuntimeError(f"lifecycle create fixture did not reach container phase: {exc}") from exc
users = [s.userspace.lookup_user(s.config.system_user_name("shared")) for s in services]
assert users[0] and users[1] and users[0].name != users[1].name and users[0].uid != users[1].uid
assert len({u.name for u in users}) == 2
print("PASS: two registered deployers created same-name sandbox Linux accounts")

# Force a later create step to fail after account, mapping, and unit creation;
# the resources created by this attempt must be removed completely.
rollback_name = "rollback-new"
rollback_user = services[0].config.system_user_name(rollback_name)
services[0].images.ensure_image_from_source = lambda *args: (_ for _ in ()).throw(RuntimeError("injected new-resource failure"))
try:
    services[0].create(CreateRequest(name=rollback_name, image="busybox"))
except Exception:
    pass
else:
    raise AssertionError("new-resource rollback fault was not propagated")
assert services[0].userspace.lookup_user(rollback_user) is None
assert not services[0].userspace.read_subid_entries(rollback_user)
assert not (pathlib.Path("/home") / rollback_user / ".config/systemd/user/docker.service").exists()
assert f"{configs[0].instance_id}/rollback-new" not in services[0].host_state.read()["sandboxes"]
print("PASS: failed creation reclaimed its new account, mappings, unit, and ownership row")

# Use a third existing, registered account fixture with actual subids, unit, and
# daemon state. Force image preparation to fail after lifecycle setup; rollback
# must leave its pre-existing account, exact mappings, unit, and daemon untouched.
service = services[0]
name = "protected"
username = service.config.system_user_name(name)
user = service.userspace.ensure_user(username)
subrange = service.userspace.allocate_subid_range(username)
service._register_account_owner(name, user)
daemon = daemon_factory(__import__("sandbox_platform.daemon", fromlist=["UserContext"]).UserContext(user.name, user.uid, user.gid, user.home))
daemon.active = True
daemon.enabled = True
unit = service.userspace.write_docker_unit(user)
unit_text = unit.read_text()
for path in (pathlib.Path("/etc/subuid"), pathlib.Path("/etc/subgid")):
    with path.open("a") as stream: stream.write(f"{username}:{subrange.start}:{subrange.length}\n") if username not in path.read_text() else None
# Existing account must carry a valid pair. The allocator may already have
# supplied system user mappings, so normalize only in this throwaway container.
for path in (pathlib.Path("/etc/subuid"), pathlib.Path("/etc/subgid")):
    lines = [line for line in path.read_text().splitlines() if not line.startswith(username + ":")]
    lines.append(f"{username}:{subrange.start}:{subrange.length}")
    path.write_text("\n".join(lines) + "\n")
service.images.ensure_image_from_source = lambda *args: (_ for _ in ()).throw(RuntimeError("injected image failure"))
try:
    service.create(CreateRequest(name=name, image="busybox"))
except Exception:
    pass
else:
    raise AssertionError("injected lifecycle fault was not propagated")
assert service.userspace.lookup_user(username) is not None
assert service.userspace.read_subid_entries(username) == {"subuid": (subrange.start, subrange.length), "subgid": (subrange.start, subrange.length)}
assert unit.is_file() and unit.read_text() == unit_text
assert daemon.active and daemon.enabled
print("PASS: failure rollback preserved existing account, mappings, unit, and active daemon")

# Ownerless same-name account is rejected before any account or daemon operation.
stranger_name = configs[0].system_user_name("stranger")
stranger = services[0].userspace.ensure_user(stranger_name)
try:
    services[0].create(CreateRequest(name="stranger", image="busybox"))
except SandboxConflictError:
    pass
else:
    raise AssertionError("ownerless account was claimed")
assert services[0].userspace.lookup_user(stranger_name) is not None
print("PASS: ownerless pre-existing account rejected without takeover")
print("PASS: concurrent cross-instance subid allocation is disjoint; exact release preserved peer mapping")
print("STUBBED: user systemd and per-user Docker commands; no host socket or host mounts")
'''


def source_archive() -> bytes:
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w:gz") as archive:
        for path in sorted((CORE / "src" / "sandbox_platform").rglob("*")):
            if path.is_file() and "__pycache__" not in path.parts:
                archive.add(path, arcname=path.relative_to(CORE / "src"))
    return buffer.getvalue()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--prepared-image", help="use a local dependency image and skip apt")
    args = parser.parse_args()
    if not (CORE / "src" / "sandbox_platform" / "lifecycle.py").is_file():
        print("cannot locate apps/core source tree", file=sys.stderr)
        return 2
    if args.prepared_image:
        image = args.prepared_image
        setup = f"LIFECYCLE_SMOKE_CONTAINER=1 python3 -c {shlex.quote(BOOTSTRAP)}"
    else:
        image = IMAGE
        setup = (
            "export DEBIAN_FRONTEND=noninteractive; "
            "apt-get update -qq >/dev/null </dev/null; "
            "apt-get install -y -qq --no-install-recommends python3 passwd util-linux >/dev/null </dev/null; "
            f"LIFECYCLE_SMOKE_CONTAINER=1 python3 -c {shlex.quote(BOOTSTRAP)}"
        )
    command = "set -eu; " + setup
    pull_policy = ["--pull=never"] if args.prepared_image else []
    result = subprocess.run(
        ["docker", "run", *pull_policy, "--rm", "-i", "--entrypoint", "/bin/sh", image, "-c", command],
        input=source_archive(),
        check=False,
    )
    return result.returncode


if __name__ == "__main__":
    raise SystemExit(main())
