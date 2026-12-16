# 隔离双实例烟测

该脚本独立于常规 pytest，使用本地 `ubuntu:24.04` 镜像启动一个临时容器。容器内安装 Python、sudo 和账户工具，随后在容器中执行所有 root 操作；实例注册使用真实的 `register_instance`。脚本还尝试真实 root helper launcher、sudoers 固定命令和 IPC，但当前 launcher 有两项身份/启动问题，helper 在读取 RPC 前拒绝请求，详见下文。

运行：

```sh
uv run --project apps/core --python 3.12 --no-sync \
  python apps/core/tests/integration/two_instance_smoke.py
```

脚本只调用普通 `docker run --rm -i`，将当前 `sandbox_platform` 源码与 launcher 通过 stdin 传入容器。没有宿主目录挂载、Docker socket、特权模式或宿主 namespace。临时容器退出后自动删除。首次运行需要容器内 apt 仓库可访问。

覆盖两组不同部署者 UID 和服务 UID、root 显式注册、低权服务账号、高权限组和通用 sudo 拒绝、控制台与代理端口冲突及注册重载、固定命令 sudoers 的额外参数拒绝、部署者权限下的注入副本读写、只读副本属主及原件保护，以及内核实际执行的跨实例文件权限检查。

实例身份锚点、公有配置和私有注册均由真实实现写入临时容器的 `/var/lib`。注入通过真实文件复制流程执行。直接挂载测试使用真实 `MountSpec` 序列化及 Linux UID 文件访问检查。

**实测问题：**helper 文件的 `#!/usr/bin/python3 -I -S` shebang 在 Ubuntu 24.04 上报 `Unknown option: -`。显式通过 `/usr/bin/python3 -I -S` 启动后，launcher 又按 `SUDO_UID` 选择 `/opt/sandbox-platform/<uid>`，此时该 UID 是服务账号；注册配置和安装路径则按部署者 UID 绑定。由于两者不同，launcher 在读取 RPC 前拒绝执行。因此脚本验证了精确 sudoers 命令及额外参数拒绝，但不能验收 helper IPC 成功。

**明确边界：**脚本不启动宿主或容器内 systemd，不接入 Rootless Docker，也不执行沙箱创建/删除、代理或子 UID/GID 生命周期操作；对应内层 Docker/systemd 生命周期由文件权限检查替代。该 core 级烟测不接入控制台 API 认证路径，因此不覆盖跨令牌拒绝。镜像拉取和服务部署行为也不在本次验收范围内。
