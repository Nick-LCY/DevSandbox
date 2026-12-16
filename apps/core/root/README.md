# Restricted root helper installation

The launcher requires a separate, root-controlled core for each deployer UID. It
never imports `sandbox_platform` from the service virtual environment, the current
working directory, `PYTHONPATH`, or system site packages. The `-I -S` interpreter
flags disable environment-based imports and `site` initialization. The launcher
loads only `/opt/sandbox-platform/<deployer-uid>/core/sandbox_platform` after
checking the launcher, its parent chain, and every core file for root ownership,
non-writable permissions, and symlinks.

## Installation layout

For deployer UID `1001`, install:

- `apps/core/root/sandbox-helper` as
  `/opt/sandbox-platform/1001/bin/sandbox-helper`, owned by root, mode `0755`.
- The version of `apps/core/src/sandbox_platform/` shipped with that deployment
  as `/opt/sandbox-platform/1001/core/sandbox_platform/`, owned by root, with no
  group or other write permission. Install a new version by replacing this tree
  as root; the helper and core must be upgraded together.

The `/opt/sandbox-platform/1001` parent chain must be root-owned and not writable
by group or other users. The helper is invoked with no arguments. Its RPC accepts
one bounded JSON request and dispatches only fixed platform methods. The core uses
Python's standard library only.

## Sudoers example

Edit `sudoers-sandbox-helper.example` for the dedicated service account and UID,
install it as a root-owned file under `/etc/sudoers.d/`, then run `visudo -cf` on
that file. The command entry pins both the executable path and the empty argument
list. Do not grant the service account general `sudo` access, Docker-group access,
or host Docker socket access.

## systemd service

`systemd-sandbox-console@.service.example` is a matching per-deployer unit example.
It runs the console as its instance service account and keeps the versioned
application environment separate from the root-owned helper core. The deployed
unit must retain the registered instance's `WorkingDirectory`, restricted
`ReadWritePaths`, and UID binding. The sudoers rule is what allows the one helper
path; systemd does not grant additional commands.
