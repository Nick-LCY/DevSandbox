# Python 测试运行边界

两个 pytest 包都默认排除 `root` 标记用例。普通回归可以从仓库根目录显式运行：

```sh
uv run --project apps/core pytest apps/core/tests -m 'not root'
uv run --project apps/web/backend pytest apps/web/backend/tests -m 'not root'
```

要明确执行核心包的宿主级用例，需在准备好的隔离 Linux 测试宿主上显式选择标记：

```sh
uv run --project apps/core pytest apps/core/tests -m root
```

CLI 上的 `-m` 会覆盖配置里的默认标记筛选。root 套件会创建和删除系统用户、操作子 UID/GID 分配、systemd 用户服务及 Docker 容器；执行它需要真实宿主资源，不应作为日常回归命令。

默认筛选依赖 pytest 找到 `apps/core/pyproject.toml` 这份 ini；rootdir 落空时（例如在 `apps/` 目录下不带测试路径直接跑 pytest）它会整条失效。为此核心包夹具在收集阶段另有一道兜底：只有命令行上的 `-m` 表达式在肯定语境里显式点名 `root`（如 `-m root`）才放行 root 用例，其余一律跳过，与 rootdir 落在哪里无关。显式执行方式不变，仍是 `-m root`。

当前 root 套件仍有两类边界，运行前需按隔离 VM 的真实用户与镜像准备：

- **旧文件注入 / 刷新套件**（`test_root_file_injection.py`、`test_root_refresh_injection.py`）以当前 pytest 账号作为部署者，夹具明确把 `deployer_uid` 绑定到 `os.getuid()`。应以有免密 sudo 的非 root 部署者账号运行；不要以 UID 0 运行，也不要用 `None` 代表部署者。写入源文件的账号与被授权读取源文件的账号因此相同，root 权限仍经既有 `Privilege` sudo 通道用于沙箱用户、Docker 与系统资源操作。若以 UID 0 直接运行，夹具会明确失败，不会把 root 当成部署者。
- 两个注入模块需要 `nicklin9907/sandbox-platform-base:0.3.0`。Ubuntu 24.04 VM 可从官方 BusyBox 1.37 构建本地测试标签，不依赖历史宿主镜像：

  ```sh
  docker pull busybox:1.37
  tmpdir=$(mktemp -d)
  printf '%s\n' 'FROM busybox:1.37' \
    'LABEL org.devsandbox.test-fixture="legacy-root-injection"' > "$tmpdir/Dockerfile"
  docker build -t nicklin9907/sandbox-platform-base:0.3.0 "$tmpdir"
  rm -rf "$tmpdir"
  ```

  BusyBox 提供这些注入断言使用的 `sh`、`cat`、`stat`、`sleep` 与 `pgrep`；标签只供测试，不是平台发布镜像。镜像缺失会让用例失败，不会跳过。

这两份文件仍是旧的 `SandboxService` 宿主操作套件：注入源探测与复制按已绑定的部署者身份执行，但它**不通过部署者实例注册、固定 root helper 或 `RootClient`**。它能验证旧宿主操作路径在真实部署者 UID 下的注入行为，不能作为受限 helper 路径验收证据。需要 helper 验收时应另跑实例绑定集成路径（如 `integration/remote_lifecycle_smoke.py`），按其隔离宿主与实际账号准备要求执行。

VM 交接运行方式：以测试部署者登录（该账号需 `sudo -n true` 成功，并可访问 VM 的 Docker daemon），在仓库根目录运行：

```sh
uv run --project apps/core pytest -m root \
  apps/core/tests/test_root_file_injection.py \
  apps/core/tests/test_root_refresh_injection.py
```

这是显式运行 root 标记测试的命令，**只在隔离 VM 使用**。另有 `test_root_lifecycle.py` 等历史 root 用例使用旧标签或 Docker CLI 镜像；这些不由上述 BusyBox 标签覆盖，应按各自测试依赖单独准备，且同样不得用跳过来记通过。

core 的临时平台目录清理只会在当前测试带有 `root` 标记时调用 Docker 删除测试代理容器。backend 夹具只清理自己的临时目录，不调用 Docker。非 root 用例不得依赖真实 Docker、sudo 或其他宿主特权资源。
