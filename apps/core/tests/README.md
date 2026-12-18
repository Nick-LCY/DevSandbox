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

当前 root 套件仍以普通 `SandboxService` 和未绑定实例配置直接执行生命周期。它会走 `Privilege` 的 root 直执行路径，未通过部署者绑定的 `RootClient` / 固定 root helper 执行。因此该套件验证的是旧的非绑定宿主路径，不能作为受限 helper 路径的验收证据。后续验证绑定边界时，应在隔离宿主使用绑定实例配置，通过固定 helper 入口运行，并核对 helper 拒绝错误实例、任意命令及额外参数；此处不执行 root 套件。

core 的临时平台目录清理只会在当前测试带有 `root` 标记时调用 Docker 删除测试代理容器。backend 夹具只清理自己的临时目录，不调用 Docker。非 root 用例不得依赖真实 Docker、sudo 或其他宿主特权资源。
