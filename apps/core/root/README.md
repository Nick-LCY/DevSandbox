# Restricted root helper installation

The launcher requires a separate, root-controlled core for each deployer UID. It
never imports `sandbox_platform` from the service virtual environment, the current
working directory, `PYTHONPATH`, or system site packages. The kernel-compatible
`#!/usr/bin/python3 -I` shebang is followed by an immediate re-exec with `-I -S`
before the core is loaded.

## Installation layout

For deployer UID `1001`, install:

- `apps/core/root/sandbox-helper` as
  `/opt/sandbox-platform/1001/bin/sandbox-helper`, owned by root, mode `0755`.
- The version of `apps/core/src/sandbox_platform/` shipped with that deployment
  as `/opt/sandbox-platform/1001/core/sandbox_platform/`, owned by root, with no
  group or other write permission. Install a new version by replacing this tree
  as root; the helper and core must be upgraded together.

The `/opt/sandbox-platform/1001` parent chain must be root-owned and not writable
by group or other users. The helper is invoked with no arguments. It reads the
sudo caller's service UID from `SUDO_UID`, uses the root-owned public instance
descriptor for that UID to find the registered deployer UID, and verifies the
matching per-deployer launcher and core. The private root registry is then checked
by loading the instance through its service UID binding.

The service account UID may differ from the deployer UID. For example, service
account `sandbox-console-2201` may use the helper installed under deployer UID
`1001`; the root-owned instance registration binds those identities.

The helper resets its working directory to `/` before it dispatches any
operation. `sudo` hands over the caller's working directory, and the console
service account usually sits in its own private `0700` directory that the
deployer cannot enter; without the reset the deployer-side probes fail with a
non-zero exit code and the injection source is misreported as missing.

## Sudoers example

Edit `sudoers-sandbox-helper.example` for the dedicated service account and UID,
install it as a root-owned file under `/etc/sudoers.d/`, then run `visudo -cf` on
that file. The command entry pins the helper path and the empty argument list.
For example:

```sudoers
sandbox-console-2201 ALL=(root) NOPASSWD: /opt/sandbox-platform/1001/bin/sandbox-helper ""
```

Do not grant the service account general `sudo` access, Docker-group access, or
host Docker socket access. The RPC accepts one bounded JSON request and dispatches
only fixed platform methods. The helper core uses Python's standard library only.

## systemd service

`systemd-sandbox-console@.service.example` is a matching per-deployer unit example.
It runs the console as its instance service account and keeps the versioned
application environment separate from the root-owned helper core. The deployed
unit must retain the registered instance's `WorkingDirectory`, restricted
`ReadWritePaths`, and UID binding. The sudoers rule is what allows the one helper
path; systemd does not grant additional commands.
