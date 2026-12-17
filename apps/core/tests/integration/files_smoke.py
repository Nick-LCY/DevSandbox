#!/usr/bin/env python3
"""Disposable file permission acceptance run, isolated from host user operations.

Run from any directory with:
    uv run --directory apps/core python tests/integration/files_smoke.py

The only container command issued is ``docker run --rm -i``. Production Python
sources are sent through stdin; no host paths, namespaces, Docker socket, or
privileged mode are exposed to the disposable Ubuntu container. Account and
permission setup happens only inside that container. No host users or files are
changed, and no host-root test suite is run.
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

BOOTSTRAP = r'''import json, os, pathlib, pwd, shlex, shutil, stat, subprocess, sys, tarfile, tempfile

archive = tarfile.open(fileobj=sys.stdin.buffer, mode="r|*")
source_root = pathlib.Path("/tmp/files-smoke-source")
source_root.mkdir(mode=0o755)
source_root.chmod(0o755)
for member in archive:
    name = pathlib.PurePosixPath(member.name)
    if name.is_absolute() or ".." in name.parts or name.parts[0] != "sandbox_platform":
        raise SystemExit("unsafe source archive entry")
    archive.extract(member, source_root, filter="data")
archive.close()
sys.path.insert(0, str(source_root))

from sandbox_platform.errors import ValidationError
from sandbox_platform.files import FileSpec, SandboxHomeScope, probe_host_path, probe_refresh_source, stage_file_copies_detailed
from sandbox_platform.mounts import MountSpec, mounts_to_docker_args, parse_mount_declaration
from sandbox_platform.userspace import Privilege, SystemUser
'''

BOOTSTRAP = BOOTSTRAP + r'''

def command(argv, *, check=True, input=None):
    result = subprocess.run(argv, check=False, text=True, capture_output=True, input=input)
    if check and result.returncode:
        raise RuntimeError(f"command failed ({argv[0]}): {result.stderr.strip()}")
    return result

# Every account and permission change is confined to this temporary container.
deployer_uid, sandbox_uid = 21001, 23001
command(["useradd", "--uid", str(deployer_uid), "--create-home", "--shell", "/usr/sbin/nologin", "files-deployer"])
command(["useradd", "--uid", str(sandbox_uid), "--create-home", "--shell", "/usr/sbin/nologin", "files-sandbox"])
deployer = pwd.getpwuid(deployer_uid)
sandbox = pwd.getpwuid(sandbox_uid)
privilege = Privilege(enabled=False)
scope = SandboxHomeScope(user_prefix="files-sandbox", privilege=privilege, strict=True, deployer_uid=deployer_uid)
sandbox_user = SystemUser("files-sandbox", sandbox_uid, sandbox.pw_gid, pathlib.Path(sandbox.pw_dir))

root = pathlib.Path("/tmp/files-smoke-data")
root.mkdir(mode=0o755)
source_file = root / "source.txt"
source_file.write_text("original deployment content\n", encoding="utf-8")
os.chown(source_file, deployer_uid, deployer.pw_gid)
source_file.chmod(0o600)
source_before = source_file.stat()

# Creation injection: copied by production code, deployer can read source, the
# sandbox account owns a private copy, and the source metadata/content are intact.
staged_file = stage_file_copies_detailed(
    [FileSpec(str(source_file), "/run/source.txt")], user=sandbox_user,
    privilege=privilege, home_scope=scope, deployer_uid=deployer_uid,
)[0]
copy_path = pathlib.Path(staged_file.mount.host_path)
copy_stat = copy_path.stat()
assert copy_path.read_text(encoding="utf-8") == "original deployment content\n"
assert (copy_stat.st_uid, copy_stat.st_gid, stat.S_IMODE(copy_stat.st_mode)) == (sandbox_uid, sandbox.pw_gid, 0o600)
assert staged_file.mount.read_only is True
# The staged copy is writable by its actual sandbox owner on the host, which is
# the identity used by the sandbox's rootless daemon to realize this bind mount.
command(["setpriv", "--reuid", str(sandbox_uid), "--regid", str(sandbox.pw_gid), "--clear-groups", "--", "sh", "-c", f"printf 'sandbox write\\n' >> {shlex.quote(str(copy_path))}"])
assert copy_path.read_text(encoding="utf-8").endswith("sandbox write\n")
source_after = source_file.stat()
assert source_file.read_text(encoding="utf-8") == "original deployment content\n"
assert (source_after.st_uid, source_after.st_gid, source_after.st_mode, source_after.st_mtime_ns) == (source_before.st_uid, source_before.st_gid, source_before.st_mode, source_before.st_mtime_ns)
print("PASS: production injection copies deployer-readable source into sandbox-owned 0600 read-only staged file; source unchanged")

# The same deployed identity cannot read mode-000 source. Production staging
# rejects it and leaves every original property untouched.
unreadable = root / "unreadable.txt"
unreadable.write_text("secret\n", encoding="utf-8")
os.chown(unreadable, deployer_uid, deployer.pw_gid)
unreadable.chmod(0)
unreadable_before = unreadable.stat()
try:
    stage_file_copies_detailed(
        [FileSpec(str(unreadable), "/run/unreadable.txt")], user=sandbox_user,
        privilege=privilege, home_scope=scope, deployer_uid=deployer_uid,
    )
except ValidationError:
    pass
else:
    raise AssertionError("injection accepted a source unreadable by deployer")
unreadable_after = unreadable.stat()
assert (unreadable_after.st_uid, unreadable_after.st_gid, unreadable_after.st_mode, unreadable_after.st_mtime_ns) == (unreadable_before.st_uid, unreadable_before.st_gid, unreadable_before.st_mode, unreadable_before.st_mtime_ns)
print("PASS: production injection rejects source unreadable by deployer and preserves source metadata")
# The production failure path deliberately removes the whole staging directory;
# recreate the successful fixture before exercising the independent refresh path.
staged_file = stage_file_copies_detailed(
    [FileSpec(str(source_file), "/run/source.txt")], user=sandbox_user,
    privilege=privilege, home_scope=scope, deployer_uid=deployer_uid,
)[0]
copy_path = pathlib.Path(staged_file.mount.host_path)

# Creation rejects a symlink root and a symlink nested in a source directory.
root_link = root / "source-link"
root_link.symlink_to(source_file)
try:
    probe_host_path(privilege, str(root_link), home_scope=scope, deployer_uid=deployer_uid)
except ValidationError:
    pass
else:
    raise AssertionError("injection accepted a symlink source")
source_dir = root / "tree"
source_dir.mkdir()
(source_dir / "keep.txt").write_text("keep\n", encoding="utf-8")
(source_dir / "nested-link").symlink_to(source_file)
os.chown(source_dir, deployer_uid, deployer.pw_gid)
os.chown(source_dir / "keep.txt", deployer_uid, deployer.pw_gid)
try:
    probe_host_path(privilege, str(source_dir), home_scope=scope, deployer_uid=deployer_uid)
except ValidationError:
    pass
else:
    raise AssertionError("injection accepted a directory containing a symlink")
print("PASS: production injection rejects symlink source and symlink inside source directory")

# Invoke the real refresh helper using the production stdin JSON contract. The
# staged path remains the same inode, with the sandbox UID as the writer.
def refresh(source, target, kind, dev, ino):
    spool = pathlib.Path(tempfile.mkdtemp(prefix="files-smoke-spool-"))
    spool.chmod(0o700)
    payload = {
        "source_path": str(source), "staged_path": str(target), "kind": kind,
        "staged_dev": dev, "staged_ino": ino,
        "uid": sandbox_uid, "gid": sandbox.pw_gid,
        "deployer_uid": deployer_uid,
        "forbidden_roots": ["/etc", "/proc", "/sys", "/dev", "/boot", "/root", "/var/run/docker.sock", "/run/docker.sock", str(root / "forbidden")],
        "spool_root": str(spool),
    }
    try:
        result = command([sys.executable, "-I", str(source_root / "sandbox_platform" / "_refresh_helper.py")], check=False, input=json.dumps(payload))
    finally:
        shutil.rmtree(spool, ignore_errors=True)
    try:
        body = json.loads(result.stdout.strip())
    except ValueError:
        body = {}
    return result.returncode, body

# Single-file refresh: actual helper reads as deployer, writes as sandbox user,
# updates the existing mounted file in place, and leaves source unchanged.
new_source = root / "source-new.txt"
new_source.write_text("refreshed content\n", encoding="utf-8")
os.chown(new_source, deployer_uid, deployer.pw_gid)
new_source.chmod(0o600)
new_before = new_source.stat()
copy_before = copy_path.stat()
code, body = refresh(new_source, copy_path, "file", staged_file.dev, staged_file.ino)
assert (code, body) == (0, {"code": "OK"}), (code, body)
copy_after = copy_path.stat()
assert (copy_after.st_dev, copy_after.st_ino) == (copy_before.st_dev, copy_before.st_ino)
assert copy_path.read_text(encoding="utf-8") == "refreshed content\n"
assert (copy_after.st_uid, copy_after.st_gid, stat.S_IMODE(copy_after.st_mode)) == (sandbox_uid, sandbox.pw_gid, 0o600)
new_after = new_source.stat()
assert new_source.read_text(encoding="utf-8") == "refreshed content\n"
assert (new_after.st_uid, new_after.st_gid, new_after.st_mode, new_after.st_mtime_ns) == (new_before.st_uid, new_before.st_gid, new_before.st_mode, new_before.st_mtime_ns)
print("PASS: production single-file refresh updates staged copy in place as sandbox UID; source unchanged")

# Refresh denies unreadable source before target mutation.
copy_snapshot = (copy_path.read_bytes(), copy_path.stat().st_ino, copy_path.stat().st_mtime_ns)
assert probe_refresh_source(privilege, str(unreadable), home_scope=scope) == "f"
code, body = refresh(unreadable, copy_path, "file", staged_file.dev, staged_file.ino)
assert code == 10 and body.get("code") == "SOURCE_UNSAFE", (code, body)
assert (copy_path.read_bytes(), copy_path.stat().st_ino, copy_path.stat().st_mtime_ns) == copy_snapshot
assert (unreadable.stat().st_uid, unreadable.stat().st_gid, unreadable.stat().st_mode, unreadable.stat().st_mtime_ns) == (unreadable_before.st_uid, unreadable_before.st_gid, unreadable_before.st_mode, unreadable_before.st_mtime_ns)
print("PASS: production refresh rejects deployer-unreadable source before changing staged copy")

copy_snapshot = (copy_path.read_bytes(), copy_path.stat().st_ino, copy_path.stat().st_mtime_ns)
try:
    probe_refresh_source(privilege, str(root_link), home_scope=scope)
except ValidationError:
    pass
else:
    raise AssertionError("refresh source probe accepted a symlink")
code, body = refresh(root_link, copy_path, "file", staged_file.dev, staged_file.ino)
assert code == 10 and body.get("code") == "SOURCE_UNSAFE", (code, body)
assert (copy_path.read_bytes(), copy_path.stat().st_ino, copy_path.stat().st_mtime_ns) == copy_snapshot
print("PASS: production refresh rejects symlink source before changing staged copy")

# Directory refresh mirrors additions/updates and removes stale files/dirs while
# preserving the mounted root identity and genuine empty directories.
dir_source = root / "directory-source"
dir_source.mkdir()
(dir_source / "keep.txt").write_text("new keep\n", encoding="utf-8")
(dir_source / "new.txt").write_text("new\n", encoding="utf-8")
(dir_source / "empty").mkdir()
for path in (dir_source, dir_source / "keep.txt", dir_source / "new.txt", dir_source / "empty"):
    os.chown(path, deployer_uid, deployer.pw_gid)
    if path.is_dir(): path.chmod(0o700)
    else: path.chmod(0o600)
initial_dir = root / "directory-initial"
initial_dir.mkdir()
(initial_dir / "keep.txt").write_text("old\n", encoding="utf-8")
(initial_dir / "stale.txt").write_text("stale\n", encoding="utf-8")
(initial_dir / "old-dir").mkdir()
(initial_dir / "old-dir" / "child.txt").write_text("stale\n", encoding="utf-8")
os.chown(initial_dir, sandbox_uid, sandbox.pw_gid)
os.chown(initial_dir / "keep.txt", sandbox_uid, sandbox.pw_gid)
os.chown(initial_dir / "stale.txt", sandbox_uid, sandbox.pw_gid)
os.chown(initial_dir / "old-dir", sandbox_uid, sandbox.pw_gid)
os.chown(initial_dir / "old-dir" / "child.txt", sandbox_uid, sandbox.pw_gid)
initial_dir.chmod(0o700)
info = initial_dir.stat()
code, body = refresh(dir_source, initial_dir, "directory", info.st_dev, info.st_ino)
assert (code, body) == (0, {"code": "OK"}), (code, body)
assert (initial_dir.stat().st_dev, initial_dir.stat().st_ino) == (info.st_dev, info.st_ino)
assert sorted(p.name for p in initial_dir.iterdir()) == ["empty", "keep.txt", "new.txt"]
assert (initial_dir / "keep.txt").read_text(encoding="utf-8") == "new keep\n"
assert (initial_dir / "new.txt").read_text(encoding="utf-8") == "new\n"
assert (initial_dir / "empty").is_dir()
print("PASS: production directory refresh updates/adds, recursively deletes stale members, keeps empty dir and mount-root inode")

# Actual kernel permission checks through UserDaemon's production identity
# switching and can_access_path callback, then through mounts' access callback.
from sandbox_platform.daemon import UserContext, UserDaemon
mount_file = root / "direct-mount.txt"
mount_file.write_text("mount data\n", encoding="utf-8")
os.chown(mount_file, sandbox_uid, sandbox.pw_gid)
mount_file.chmod(0o600)
daemon = UserDaemon(UserContext("files-sandbox", sandbox_uid, sandbox.pw_gid, pathlib.Path(sandbox.pw_dir)), privilege)
assert daemon.can_access_path(mount_file, read_only=True) is True
assert daemon.can_access_path(mount_file, read_only=False) is True
mount_spec = parse_mount_declaration(
    f"{mount_file}:/mnt/direct:rw", access_check=daemon.can_access_path
)
assert mount_spec.read_only is False
args = mounts_to_docker_args([MountSpec(str(mount_file), "/mnt/direct", read_only=False)])
assert args == ["--mount", f"type=bind,src={mount_file},dst=/mnt/direct"]
mount_file.chmod(0o400)
assert daemon.can_access_path(mount_file, read_only=True) is True
assert daemon.can_access_path(mount_file, read_only=False) is False
try:
    parse_mount_declaration(f"{mount_file}:/mnt/direct:rw", access_check=daemon.can_access_path)
except ValidationError:
    pass
else:
    raise AssertionError("read-only sandbox account accepted a writable direct mount")
assert mount_file.stat().st_uid == sandbox_uid and stat.S_IMODE(mount_file.stat().st_mode) == 0o400
print("PASS: direct mount read/write allowance and write denial follow actual sandbox UID; host owner/mode unchanged")

# P4-DEF-01 regression: the console service account works in its own private
# directory (0700). The deployer cannot traverse into it, so a find running as
# the deployer cannot restore the initial working directory when it exits =>
# non-zero exit code => the injection source probe was misreported as "the host
# path does not exist". The helper entry resets the working directory to /, and
# the probe failure classification keeps "the command failed" apart from "the
# path does not exist".
service_uid = 21002
command(["useradd", "--uid", str(service_uid), "--create-home", "--shell", "/usr/sbin/nologin", "files-service"])
service = pwd.getpwuid(service_uid)
service_cwd = pathlib.Path("/tmp/files-smoke-service-cwd")
service_cwd.mkdir(mode=0o700)
os.chown(service_cwd, service_uid, service.pw_gid)
service_cwd.chmod(0o700)
cwd_source = root / "private-cwd-source.txt"
cwd_source.write_text("private cwd content\n", encoding="utf-8")
os.chown(cwd_source, deployer_uid, deployer.pw_gid)
cwd_source.chmod(0o600)

from sandbox_platform._root_helper import _reset_working_directory

os.chdir(service_cwd)
try:
    # Without the working directory reset: the deployer-identity probe fails,
    # and the failure must not be reported as "the path does not exist".
    try:
        probe_host_path(privilege, str(cwd_source), home_scope=scope, deployer_uid=deployer_uid)
    except ValidationError as exc:
        cwd_message = str(exc)
        assert "不存在" not in cwd_message, cwd_message
        assert "无法探测注入的宿主路径" in cwd_message, cwd_message
        print("PASS: a failing injection source probe in a private working directory is not misreported as 'path does not exist'")
    else:
        raise AssertionError("the deployer-identity probe unexpectedly succeeded inside a working directory it cannot traverse")
    # With the production helper entry behaviour: the working directory is /,
    # and the very same probe succeeds.
    _reset_working_directory()
    assert os.getcwd() == "/", os.getcwd()
    assert probe_host_path(privilege, str(cwd_source), home_scope=scope, deployer_uid=deployer_uid) == "f"
    staged_cwd = stage_file_copies_detailed(
        [FileSpec(str(cwd_source), "/run/private-cwd.txt")], user=sandbox_user,
        privilege=privilege, home_scope=scope, deployer_uid=deployer_uid,
    )[0]
    assert pathlib.Path(staged_cwd.mount.host_path).read_text(encoding="utf-8") == "private cwd content\n"
    print("PASS: the helper entry resets the working directory to /, and the deployer-identity injection source probe and copy then succeed")
finally:
    os.chdir("/")

# A source the deployer cannot reach at all (its parent directory is private
# to another account) is rejected as unreachable, not as "does not exist".
locked_dir = root / "locked"
locked_dir.mkdir(mode=0o700)
os.chown(locked_dir, service_uid, service.pw_gid)
locked_source = locked_dir / "locked.txt"
locked_source.write_text("locked content\n", encoding="utf-8")
os.chown(locked_source, service_uid, service.pw_gid)
locked_source.chmod(0o600)
try:
    probe_host_path(privilege, str(locked_source), home_scope=scope, deployer_uid=deployer_uid)
except ValidationError as exc:
    locked_message = str(exc)
    assert "不存在" not in locked_message, locked_message
    assert "不可访问" in locked_message, locked_message
    print("PASS: an injection source the deployer cannot traverse is reported as unreachable, not as 'does not exist'")
else:
    raise AssertionError("injection accepted a source the deployer cannot traverse")
print("ISOLATION: ordinary ubuntu:24.04 container; no host mounts, privileged flag, Docker socket, namespace sharing, or host account/file operations")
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
    if not (CORE / "src" / "sandbox_platform" / "_refresh_helper.py").is_file():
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
            "apt-get install -y -qq --no-install-recommends python3 passwd util-linux findutils >/dev/null </dev/null; "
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
