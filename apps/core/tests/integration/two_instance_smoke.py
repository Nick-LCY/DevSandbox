#!/usr/bin/env python3
"""Disposable two-instance acceptance run, isolated from host root tests.

Run from any directory with:
    uv run --project apps/core --python 3.12 --no-sync \
      python apps/core/tests/integration/two_instance_smoke.py

The only container command issued is ``docker run --rm``. Source files are sent
through stdin; the container receives no host mounts, Docker socket, or host
namespace. Root setup and all root operations happen inside that disposable
Ubuntu container. Docker/systemd lifecycle operations are not exercised.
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

BOOTSTRAP = r'''import os, pathlib, shutil, subprocess, sys, tarfile, json, socket, pwd, grp, stat

archive = tarfile.open(fileobj=sys.stdin.buffer, mode="r|*")
source_root = pathlib.Path("/tmp/two-instance-source")
source_root.mkdir(mode=0o755)
source_root.chmod(0o755)
for member in archive:
    name = pathlib.PurePosixPath(member.name)
    if name.is_absolute() or ".." in name.parts or not (name.parts[0] == "sandbox_platform" or name.parts == ("sandbox-helper",)):
        raise SystemExit("unsafe source archive entry")
    archive.extract(member, source_root, filter="data")
archive.close()
source = source_root / "sandbox_platform"

# Accounts, sudo, helper installation, and registration are all container-local.
def command(argv, *, check=True, **kwargs):
    result = subprocess.run(argv, check=False, text=True, capture_output=True, **kwargs)
    if check and result.returncode:
        raise RuntimeError(f"command failed ({argv[0]}): {result.stderr.strip()}")
    return result

pairs = ((21001, 22001, "accept-deploy-a", "accept-service-a"),
         (21002, 22002, "accept-deploy-b", "accept-service-b"))
for deployer_uid, service_uid, deployer_name, service_name in pairs:
    command(["useradd", "--uid", str(deployer_uid), "--create-home", "--shell", "/usr/sbin/nologin", deployer_name])
    service_home = f"/var/lib/sandbox-platform/{deployer_uid}/console"
    command(["useradd", "--uid", str(service_uid), "--user-group", "--no-create-home", "--home-dir", service_home, "--shell", "/usr/sbin/nologin", service_name])

# Capture conflicts in actual container-local sockets. Both instances are asked
# for these occupied ports while registration allocates and persists alternatives.
sockets = []
def occupy(preferred):
    for port in range(preferred, 65536):
        candidate = socket.socket()
        try:
            candidate.bind(("127.0.0.1", port))
            sockets.append(candidate)
            return port
        except OSError:
            candidate.close()
    raise RuntimeError("no port available for conflict fixture")
console_conflict, proxy_conflict = occupy(28642), occupy(3128)

sys.path.insert(0, str(source_root))
from sandbox_platform import instance
from sandbox_platform.errors import ConfigError, ValidationError
from sandbox_platform.files import FileSpec, stage_file_copies_detailed
from sandbox_platform.mounts import MountSpec, mounts_to_docker_args
from sandbox_platform.userspace import Privilege, SystemUser

registered = []
for deployer_uid, service_uid, deployer_name, service_name in pairs:
    cfg = instance.register_instance(deployer_uid=deployer_uid, service_uid=service_uid,
                                     console_port=console_conflict, proxy_port=proxy_conflict)
    registered.append(cfg)

assert registered[0].instance_id != registered[1].instance_id
assert registered[0].home != registered[1].home
assert registered[0].service_home != registered[1].service_home
assert registered[0].console_port != registered[1].console_port
assert registered[0].proxy_port != registered[1].proxy_port
assert all(cfg.console_port != console_conflict and cfg.proxy_port != proxy_conflict for cfg in registered)

# Restart-like reload proves both chosen ports survive in root registration.
for cfg in registered:
    loaded = instance.load_instance(cfg.service_uid)
    assert (loaded.instance_id, loaded.console_port, loaded.proxy_port) == (cfg.instance_id, cfg.console_port, cfg.proxy_port)

# Explicit registration is root-only and refuses duplicate UID ownership.
nonroot = command(["runuser", "-u", pairs[0][2], "--", sys.executable, "-c",
                   "import sys; sys.path.insert(0, sys.argv[1]); from sandbox_platform.instance import register_instance; register_instance(deployer_uid=21001, service_uid=22001)", str(source_root)], check=False)
assert nonroot.returncode != 0 and "root" in (nonroot.stdout + nonroot.stderr).lower(), nonroot.stderr
try:
    instance.register_instance(deployer_uid=pairs[0][0], service_uid=pairs[0][1])
except ConfigError as exc:
    assert "绑定" in str(exc) or "注册" in str(exc)
else:
    raise AssertionError("duplicate deployer UID was accepted")

# Service accounts have no privileged supplementary groups and cannot use
# general sudo or the Docker socket. There is deliberately no host socket mount.
for cfg, pair in zip(registered, pairs):
    service = pwd.getpwuid(cfg.service_uid)
    groups = {grp.getgrgid(gid).gr_name.lower() for gid in os.getgrouplist(service.pw_name, service.pw_gid)}
    assert not groups.intersection(instance.HIGH_PRIVILEGE_GROUPS), groups
    assert not any(path.exists() for path in instance.SYSTEM_SOCKET_PATHS)
    denied = command(["runuser", "-u", service.pw_name, "--", "sudo", "-n", "id"], check=False)
    assert denied.returncode != 0, "service account received general sudo"

# Publish only a strict helper rule, install the real root-owned launcher/core,
# and exercise helper identity checks and JSON IPC as each service account.
for cfg, pair in zip(registered, pairs):
    deployer_uid, service_uid, _, service_name = pair
    target = pathlib.Path("/opt/sandbox-platform") / str(deployer_uid)
    (target / "bin").mkdir(parents=True, mode=0o755)
    (target / "core").mkdir(mode=0o755)
    shutil.copytree(source, target / "core" / "sandbox_platform")
    launcher = target / "bin" / "sandbox-helper"
    shutil.copyfile(source_root / "sandbox-helper", launcher)
    launcher.chmod(0o755)
    for directory, subdirs, files in os.walk(target):
        pathlib.Path(directory).chmod(0o755)
        for filename in files:
            pathlib.Path(directory, filename).chmod(0o644)
    launcher.chmod(0o755)
    rule = pathlib.Path("/etc/sudoers.d") / f"sandbox-console-{deployer_uid}"
    rule.write_text(
        f'{service_name} ALL=(root) NOPASSWD: {launcher} ""\n',
        encoding="utf-8",
    )
    rule.chmod(0o440)
    command(["visudo", "-cf", str(rule)])

    # Direct execution validates Ubuntu's shebang. The RPC calls exercise the
    # exact sudo command with service and deployer UIDs intentionally distinct.
    request = b'{"op":"list","payload":{}}\n'
    direct = command([str(launcher)], check=False, input=request.decode("ascii"),
                     env={"SUDO_UID": str(service_uid)})
    assert direct.returncode == 0 and direct.stdout.strip(), (
        f"direct launcher did not reach RPC: rc={direct.returncode}; "
        f"stdout={direct.stdout!r}; stderr={direct.stderr!r}"
    )
    assert json.loads(direct.stdout.splitlines()[0]).get("ok") is True, direct.stdout

    def rpc(op):
        line = json.dumps({"op": op, "payload": {}}, separators=(",", ":")) + "\n"
        return command(["runuser", "-u", service_name, "--", "sudo", "-n", str(launcher)],
                       check=False, input=line)

    listing = rpc("list")
    assert listing.returncode == 0, f"list RPC failed: {listing.stdout!r} {listing.stderr!r}"
    list_response = json.loads(listing.stdout.splitlines()[0])
    assert list_response == {"ok": True, "data": []}, list_response
    cache = rpc("cache.list_images")
    assert cache.returncode == 0, f"cache RPC failed: {cache.stdout!r} {cache.stderr!r}"
    cache_response = json.loads(cache.stdout.splitlines()[0])
    assert cache_response.get("ok") is True and isinstance(cache_response.get("data"), dict), cache_response
    assert isinstance(cache_response["data"].get("images"), list), cache_response

    other_service = pairs[1 if service_uid == pairs[0][1] else 0][3]
    cross = command(["runuser", "-u", other_service, "--", "sudo", "-n", str(launcher)], check=False)
    assert cross.returncode != 0, "cross-instance helper invocation was accepted"
    with_args = command(["runuser", "-u", service_name, "--", "sudo", "-n",
                         str(launcher), "extra"], check=False)
    assert with_args.returncode != 0, "sudo rule accepted helper arguments"
    print(f"PASS: instance {deployer_uid} helper list/cache RPC with distinct service UID")
    print("PASS: cross-instance and argument-bearing helper invocations rejected")

# Exercise the real copy path as a distinct deployer and sandbox UID. The first
# source is readable and copied read-only with the sandbox user's ownership; the
# second source is mode 000 and must fail without changing the source.
sandbox_uid, sandbox_name = 23001, "accept-sandbox-a"
command(["useradd", "--uid", str(sandbox_uid), "--create-home", "--shell", "/usr/sbin/nologin", sandbox_name])
sandbox_account = pwd.getpwuid(sandbox_uid)
sandbox_home = pathlib.Path(sandbox_account.pw_dir)
for index, (_, _, deployer_name, _) in enumerate(pairs):
    deployer_uid = pairs[index][0]
    source_file = pathlib.Path(f"/home/{deployer_name}/readable.txt")
    source_file.write_text(f"private source {index}", encoding="utf-8")
    os.chown(source_file, deployer_uid, pwd.getpwuid(deployer_uid).pw_gid)
    source_file.chmod(0o600)
    staged = stage_file_copies_detailed(
        [FileSpec(str(source_file), f"/mnt/source-{index}.txt")],
        user=SystemUser(sandbox_name, sandbox_uid, sandbox_account.pw_gid, sandbox_home),
        privilege=Privilege(enabled=False),
        deployer_uid=deployer_uid,
    )[0]
    copy = pathlib.Path(staged.mount.host_path)
    assert copy.read_text(encoding="utf-8") == f"private source {index}"
    assert copy.stat().st_uid == sandbox_uid and stat.S_IMODE(copy.stat().st_mode) == 0o600
    assert source_file.read_text(encoding="utf-8") == f"private source {index}"
    assert stat.S_IMODE(source_file.stat().st_mode) == 0o600

unreadable = pathlib.Path(f"/home/{pairs[0][2]}/unreadable.txt")
unreadable.write_text("not readable", encoding="utf-8")
os.chown(unreadable, pairs[0][0], pwd.getpwuid(pairs[0][0]).pw_gid)
unreadable.chmod(0o000)
try:
    stage_file_copies_detailed(
        [FileSpec(str(unreadable), "/mnt/forbidden.txt")],
        user=SystemUser(sandbox_name, sandbox_uid, sandbox_account.pw_gid, sandbox_home),
        privilege=Privilege(enabled=False),
        deployer_uid=pairs[0][0],
    )
except ValidationError:
    pass
else:
    raise AssertionError("unreadable deployer injection source was accepted")
assert unreadable.stat().st_uid == pairs[0][0] and stat.S_IMODE(unreadable.stat().st_mode) == 0o000

# Real kernel permission checks for direct mounts: an owner-only fixture grants
# access to its owner and denies the other instance's service UID. Parser output
# is also checked; the inner sandbox/Docker daemon is intentionally stubbed.
mount_file = pathlib.Path("/tmp/instance-a-private-mount")
mount_file.write_text("mount fixture", encoding="utf-8")
os.chown(mount_file, pairs[0][1], pairs[0][1])
mount_file.chmod(0o600)
for service_uid, expected in ((pairs[0][1], True), (pairs[1][1], False)):
    child = "import os,sys; p=sys.argv[1]; os.setgid(int(sys.argv[2])); os.setuid(int(sys.argv[3])); print(int(os.access(p, os.R_OK)))"
    result = command([sys.executable, "-c", child, str(mount_file), str(service_uid), str(service_uid)])
    assert result.stdout.strip() == ("1" if expected else "0")
mount = MountSpec(host_path=str(mount_file), container_path="/mnt/private", read_only=True)
args = mounts_to_docker_args([mount])
assert args and "/mnt/private" in " ".join(args)

# Instance-specific service config is readable only through each service UID's
# public descriptor; cross-reading is rejected by the service UID binding.
for cfg, pair in zip(registered, pairs):
    _, service_uid, _, service_name = pair
    code = "import sys; sys.path.insert(0, sys.argv[1]); from sandbox_platform.instance import service_config; c=service_config(); print(c.instance_id)"
    result = command(["runuser", "-u", service_name, "--", sys.executable, "-c", code, str(source_root)])
    assert result.stdout.strip() == cfg.instance_id

# Deleting and recreating the service and deployer preserves their UIDs and
# homes but removes explicit marker-group membership. Root instance state stays.
_, service_uid, _, service_name = pairs[0]
service_home = str(registered[0].service_home)
command(["userdel", service_name])
command(["useradd", "--uid", str(service_uid), "--user-group", "--no-create-home", "--home-dir", service_home,
         "--shell", "/usr/sbin/nologin", service_name])
try:
    instance.load_instance(service_uid)
except ConfigError:
    pass
else:
    raise AssertionError("recreated service UID/name/home reclaimed its instance")
print("PASS: recreated service UID/name/home rejected by helper identity verification")

deployer_uid, _, deployer_name, _ = pairs[1]
command(["userdel", deployer_name])
command(["useradd", "--uid", str(deployer_uid), "--no-create-home", "--home-dir", f"/home/{deployer_name}",
         "--shell", "/usr/sbin/nologin", deployer_name])
try:
    instance.load_instance(registered[1].service_uid)
except ConfigError:
    pass
else:
    raise AssertionError("recreated deployer with retained UID and home reclaimed its instance")
print("PASS: recreated deployer UID/name/home rejected by helper identity verification")

print("PASS: two isolated instances registered for distinct UIDs")
print("PASS: console/proxy conflicts allocated distinct persisted ports")
print("PASS: low-privilege service accounts and explicit root-only registration")
print("PASS: deployer-scoped injection copies, rejected unreadable input, and kernel-enforced direct-mount permissions")
print("PASS: per-service public config identity")
print("STUBBED: inner Docker and systemd lifecycle; no host Docker socket or mounts")
'''


def source_archive() -> bytes:
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w:gz") as archive:
        for path in sorted((CORE / "src" / "sandbox_platform").rglob("*")):
            if path.is_file() and "__pycache__" not in path.parts:
                archive.add(path, arcname=path.relative_to(CORE / "src"))
        archive.add(CORE / "root" / "sandbox-helper", arcname="sandbox-helper")
    return buffer.getvalue()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--prepared-image", help="use a local dependency image and skip apt")
    args = parser.parse_args()
    if not (CORE / "src" / "sandbox_platform" / "instance.py").is_file():
        print("cannot locate apps/core source tree", file=sys.stderr)
        return 2
    if args.prepared_image:
        image = args.prepared_image
        setup = f"python3 -c {shlex.quote(BOOTSTRAP)}"
    else:
        image = IMAGE
        setup = (
            "export DEBIAN_FRONTEND=noninteractive; "
            "apt-get update -qq >/dev/null </dev/null; "
            "apt-get install -y -qq --no-install-recommends python3 sudo passwd util-linux >/dev/null </dev/null; "
            f"python3 -c {shlex.quote(BOOTSTRAP)}"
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
