# Core 隔离 smoke 验收

这些脚本独立于常规 pytest，在普通临时 Ubuntu 容器中验证 core 行为。容器不挂载宿主目录、不共享 Docker socket、namespace 或特权；需要 root 的操作只在容器内执行。适用的脚本通过 stdin 传入本轮源码归档。四个脚本的覆盖互补，执行入口如下。

## `files_smoke.py`：文件注入与挂载权限

```sh
uv run --project apps/core --python 3.12 --no-sync \
  python apps/core/tests/integration/files_smoke.py
```

覆盖生产文件注入副本的属主、权限及原件保护；不可读源文件与符号链接拒绝；刷新单文件和目录时的内容、inode、空目录及过期文件处理；直接挂载读写许可按实际沙箱 UID 检查。容器内使用真实 Linux 账号和文件权限检查，不修改宿主账号或文件。

## `lifecycle_smoke.py`：本地生命周期与回滚

```sh
uv run --project apps/core --python 3.12 --no-sync \
  python apps/core/tests/integration/lifecycle_smoke.py
```

覆盖真实实例注册、并发子 UID/GID 区间分配与精确释放、同名沙箱的实例隔离、创建失败回滚、已有账号及映射和运行中 daemon 的保留，以及 ownerless 同名账号冲突拒绝。systemd 和内层 Docker 由容器内窄范围 fixture 代替；不验收真实容器启动。

## `remote_lifecycle_smoke.py`：root helper RPC 与远程 PTY

默认模式保持原行为，容器内通过 apt 安装依赖：

```sh
uv run --project apps/core --python 3.12 --no-sync \
  python apps/core/tests/integration/remote_lifecycle_smoke.py
```

覆盖固定 sudo helper、真实 JSON IPC 与 `RemoteSandboxService` 跨进程 create/get/list/stop/start/delete，实例边界及非法请求拒绝；检查 daemon 文件读取和字节流；并通过真实 helper 启动 PTY shell，验证输入输出、resize 后的 `stty size` 以及关闭后的进程回收。Docker、systemctl、loginctl 在临时容器内由本 smoke 的可信本地 fixture 代替。

首次运行若容器内 apt 仓库访问慢或不稳定，可只准备一次本地依赖镜像：

```sh
uv run --project apps/core --python 3.12 --no-sync \
  python apps/core/tests/integration/prepare_smoke_image.py
```

构建上下文只有生成的 Dockerfile，镜像只含 Ubuntu 及 `python3`、`sudo`、`passwd`、`util-linux`、`procps`、`ca-certificates` 等验收依赖，不含源码、凭据或工作区文件。准备完成后可离线重复运行验收：

```sh
uv run --project apps/core --python 3.12 --no-sync \
  python apps/core/tests/integration/remote_lifecycle_smoke.py \
  --prepared-image devsandbox-integration-deps:ubuntu-24.04
```

不传 `--prepared-image` 时仍使用原有 `ubuntu:24.04` 容器内 apt 安装方式。依赖镜像构建中的 apt 操作限时 180 秒；smoke 容器内操作限时 80 秒，宿主侧整次执行限时 110 秒。按 PID 命名的 smoke 容器在退出路径通过 `finally` 强制清理。

## `two_instance_smoke.py`：实例身份与权限边界

```sh
uv run --project apps/core --python 3.12 --no-sync \
  python apps/core/tests/integration/two_instance_smoke.py
```

覆盖两个不同部署者 UID 和服务 UID、真实注册、低权服务账号、实例配置及注入副本权限、控制台与代理端口冲突，以及真实内核文件访问权限。另检查 sudoers 固定命令和额外参数拒绝。当前 helper launcher 的 shebang/身份绑定问题使 helper IPC 请求在读取前被拒绝，因此该脚本不覆盖 IPC 成功；具体现象见脚本内说明。

四个 smoke 均不启动宿主 systemd 或 Rootless Docker，不执行宿主 root 测试、不读取宿主凭据，也不验收沙箱镜像拉取和实际服务部署。远程生命周期 smoke 使用容器内 Docker/systemd 适配器；其他边界以各脚本列出的真实 core 路径及局部 fixture 验收。
