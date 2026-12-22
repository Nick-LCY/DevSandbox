"""宿主副作用抽象：真实实现与单测替身。

安装器的所有副作用（文件、账号、systemd、sudoers、helper RPC、容器）都经过
``Host`` 接口。真实实现 ``SystemHost`` 只依赖标准库；单测用 ``FakeHost`` 在
临时目录里模拟整条生命周期，既不需要 root，也不触碰宿主的进程与资源。

分工原则：**安装器自己只做「本实例资源」的管理**，宿主级的特权动作（systemd、
账号、sudoers、受限 helper）一律通过这里显式列出的窄接口完成，不做宽泛的
命令拼接。
"""

from __future__ import annotations

import json
import os
import secrets
import shutil
import stat
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable, Mapping, Sequence

#: 安装器执行宿主命令时使用的固定可信 PATH（覆盖 uv 常见安装位置）。
TRUSTED_PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"


def _validate_write_target(path: Path) -> None:
    """Reject symlink ancestors and non-regular existing destinations."""
    absolute = path.absolute()
    cursor = absolute.parent
    while True:
        try:
            info = cursor.lstat()
        except FileNotFoundError:
            cursor = cursor.parent
            continue
        if not stat.S_ISDIR(info.st_mode):
            raise HostError(f"写入路径父级不是实际目录：{cursor}")
        if cursor == cursor.parent:
            break
        cursor = cursor.parent
    try:
        info = path.lstat()
    except FileNotFoundError:
        return
    if not stat.S_ISREG(info.st_mode):
        raise HostError(f"拒绝覆盖链接或特殊文件：{path}")


@dataclass(frozen=True)
class CommandResult:
    """一条宿主命令的执行结果。"""

    returncode: int = 0
    stdout: str = ""
    stderr: str = ""

    @property
    def ok(self) -> bool:
        return self.returncode == 0

    def describe(self) -> str:
        detail = (self.stderr or self.stdout).strip()
        return f"退出码 {self.returncode}" + (f"：{detail}" if detail else "")


class Host:
    """宿主副作用接口。

    真实实现见 :class:`SystemHost`；单测用 :class:`FakeHost` 替换。
    """

    # ------------------------------------------------------------ 身份与命令
    def euid(self) -> int:
        raise NotImplementedError

    def run(
        self,
        argv: Sequence[str],
        *,
        env: Mapping[str, str] | None = None,
        cwd: Path | None = None,
        stdin: str | None = None,
        check: bool = False,
    ) -> CommandResult:
        raise NotImplementedError

    # ------------------------------------------------------------------ 文件
    def exists(self, path: Path) -> bool:
        raise NotImplementedError

    def is_dir(self, path: Path) -> bool:
        raise NotImplementedError

    def is_file(self, path: Path) -> bool:
        raise NotImplementedError

    def mkdir(self, path: Path, mode: int = 0o755) -> None:
        raise NotImplementedError

    def read_text(self, path: Path) -> str:
        raise NotImplementedError

    def write_text(self, path: Path, text: str, mode: int = 0o644) -> None:
        raise NotImplementedError

    def read_json(self, path: Path) -> dict:
        raise NotImplementedError

    def write_json(self, path: Path, value: Mapping[str, object], mode: int = 0o644) -> None:
        raise NotImplementedError

    def remove(self, path: Path) -> None:
        """删除文件或目录树（不存在时静默跳过）。"""
        raise NotImplementedError

    def copy_file(self, source: Path, target: Path, mode: int = 0o644) -> None:
        raise NotImplementedError

    def copy_tree(self, source: Path, target: Path, *, ignore: Iterable[str] = ()) -> None:
        raise NotImplementedError

    def copy_readonly_tree(self, source: Path, target: Path) -> None:
        """复制静态资源树：只接受普通文件与目录，落盘即只读。"""
        raise NotImplementedError

    def chmod(self, path: Path, mode: int) -> None:
        raise NotImplementedError

    def make_world_readable(self, path: Path, *, executable: bool = False) -> None:
        """保证目录与文件对服务账号可读。

        ``executable=True`` 用于**受信实例运行时与虚拟环境**：本来就能执行
        （属主带执行位）的普通文件也放开给服务账号执行——安装脚本以
        ``umask 077`` 运行，uv 托管的解释器与虚拟环境里的入口脚本落地就是
        0700，只放开读权限的话服务账号拿到 0744，读得到、跑不起来。

        失败一律上抛（遍历出错、受信目标校验不过）：不允许静默跳过一部分
        树——那等于修复看起来成功、服务照样起不来。
        """
        raise NotImplementedError

    def chown(self, path: Path, uid: int, gid: int) -> None:
        raise NotImplementedError

    # -------------------------------------------------------------- 系统资源
    def systemctl(self, *args: str) -> CommandResult:
        raise NotImplementedError

    def account(self, name: str) -> dict[str, object] | None:
        """按用户名取账号信息；不存在返回 ``None``。"""
        raise NotImplementedError

    def create_service_account(self, name: str, home: Path) -> int:
        """创建低权限服务账号（无家目录内容、无登录 shell），返回 UID。"""
        raise NotImplementedError

    def delete_service_account(self, name: str) -> None:
        raise NotImplementedError

    def validate_sudoers(self, path: Path) -> CommandResult:
        """用 ``visudo -cf`` 校验 sudoers 片段。"""
        raise NotImplementedError

    def helper_call(self, helper: Path, service_uid: int, op: str, payload: Mapping[str, object]) -> dict:
        """调用受限 root helper 的单次 JSON RPC。"""
        raise NotImplementedError

    def stop_container(self, name: str) -> CommandResult:
        """停止宿主上的容器（镜像代理等），失败只作告警。"""
        raise NotImplementedError


class SystemHost:
    """真实宿主实现：全部走标准库与固定可信 PATH。"""

    def __init__(self, *, path: str = TRUSTED_PATH) -> None:
        self._path = path

    # ------------------------------------------------------------ 身份与命令
    def euid(self) -> int:
        return os.geteuid()

    def run(
        self,
        argv: Sequence[str],
        *,
        env: Mapping[str, str] | None = None,
        cwd: Path | None = None,
        stdin: str | None = None,
        check: bool = False,
    ) -> CommandResult:
        environment = {
            "PATH": self._path,
            "LANG": "C.UTF-8",
            "LC_ALL": "C.UTF-8",
        }
        environment.update(
            {
                key: value
                for key, value in (env or {}).items()
                if key in {"SUDO_UID", "UV_CACHE_DIR", "UV_NO_PROGRESS", "UV_PYTHON_INSTALL_DIR"}
            }
        )
        try:
            completed = subprocess.run(  # noqa: S603 - argv 由调用方固定构造
                list(argv),
                env=environment,
                cwd=str(cwd) if cwd is not None else None,
                input=stdin,
                text=True,
                capture_output=True,
                check=False,
            )
        except OSError as exc:
            result = CommandResult(returncode=127, stdout="", stderr=str(exc))
            if check:
                raise HostError(f"命令无法执行：{' '.join(argv)}：{exc}") from exc
            return result
        result = CommandResult(completed.returncode, completed.stdout, completed.stderr)
        if check and not result.ok:
            raise HostError(f"命令失败：{' '.join(argv)}：{result.describe()}")
        return result

    # ------------------------------------------------------------------ 文件
    def exists(self, path: Path) -> bool:
        return path.exists() or path.is_symlink()

    def is_dir(self, path: Path) -> bool:
        return path.is_dir() and not path.is_symlink()

    def is_file(self, path: Path) -> bool:
        return path.is_file() and not path.is_symlink()

    def mkdir(self, path: Path, mode: int = 0o755) -> None:
        """创建目录；缺失的父级一律按 0755 创建。

        安装脚本以 ``umask 077`` 运行：父级目录若按 umask 创建会是 0700，
        服务账号就穿不过实例目录链（systemd 启动单元报 203/EXEC）。
        这里显式给新建的父级补上可穿越权限，不依赖进程 umask。
        """
        _validate_write_target(path / ".directory-check")
        missing: list[Path] = []
        cursor = path
        while not cursor.exists():
            missing.append(cursor)
            if cursor.parent == cursor:
                break
            cursor = cursor.parent
        for item in reversed(missing):
            item.mkdir(mode=mode if item == path else 0o755)
            os.chmod(item, mode if item == path else 0o755, follow_symlinks=False)
        if path.is_symlink() or not path.is_dir():
            raise HostError(f"拒绝使用链接或非目录路径：{path}")

    def read_text(self, path: Path) -> str:
        return path.read_text(encoding="utf-8")

    def write_text(self, path: Path, text: str, mode: int = 0o644) -> None:
        _validate_write_target(path)
        path.parent.mkdir(parents=True, exist_ok=True, mode=0o755)
        _validate_write_target(path)
        temporary = path.with_name(f".{path.name}.{secrets.token_hex(16)}.tmp")
        fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as stream:
                stream.write(text)
                stream.flush()
                os.fsync(stream.fileno())
                os.fchmod(stream.fileno(), mode)
            _validate_write_target(path)
            os.replace(temporary, path)
            directory_fd = os.open(path.parent, os.O_RDONLY | getattr(os, "O_DIRECTORY", 0))
            try:
                os.fsync(directory_fd)
            finally:
                os.close(directory_fd)
        finally:
            try:
                temporary.unlink()
            except FileNotFoundError:
                pass

    def read_json(self, path: Path) -> dict:
        value = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(value, dict):
            raise HostError(f"JSON 文件内容不是对象：{path}")
        return value

    def write_json(self, path: Path, value: Mapping[str, object], mode: int = 0o644) -> None:
        payload = json.dumps(value, ensure_ascii=False, sort_keys=True, indent=2) + "\n"
        self.write_text(path, payload, mode=mode)

    def remove(self, path: Path) -> None:
        if path.is_symlink() or path.is_file():
            path.unlink(missing_ok=True)
            return
        if path.is_dir():
            # 只读目录（0555）里的文件删不掉：不先补写权限，回滚会把半成品
            # （比如网页控制台产物）留在原地。
            self._make_removable(path)
            shutil.rmtree(path, ignore_errors=True)
            return
        path.unlink(missing_ok=True)

    def _make_removable(self, path: Path) -> None:
        """给目录树补上写权限（尽力而为）：只读树删不干净。"""
        for current, dirnames, _filenames in os.walk(path, topdown=True, followlinks=False):
            current_path = Path(current)
            try:
                mode = stat.S_IMODE(current_path.lstat().st_mode)
                os.chmod(current_path, mode | 0o700, follow_symlinks=False)
            except OSError:
                continue
            for name in dirnames:
                item = current_path / name
                if item.is_symlink():
                    continue
                try:
                    mode = stat.S_IMODE(item.lstat().st_mode)
                    os.chmod(item, mode | 0o700, follow_symlinks=False)
                except OSError:
                    continue

    def copy_file(self, source: Path, target: Path, mode: int = 0o644) -> None:
        _validate_write_target(target)
        target.parent.mkdir(parents=True, exist_ok=True, mode=0o755)
        _validate_write_target(target)
        temporary = target.with_name(f".{target.name}.{secrets.token_hex(16)}.tmp")
        fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        try:
            with os.fdopen(fd, "wb") as stream, open(source, "rb") as input_stream:
                shutil.copyfileobj(input_stream, stream)
                stream.flush()
                os.fsync(stream.fileno())
                os.fchmod(stream.fileno(), mode)
            _validate_write_target(target)
            os.replace(temporary, target)
        finally:
            try:
                temporary.unlink()
            except FileNotFoundError:
                pass

    def copy_tree(self, source: Path, target: Path, *, ignore: Iterable[str] = ()) -> None:
        shutil.copytree(
            source,
            target,
            ignore=shutil.ignore_patterns(*ignore) if ignore else None,
            symlinks=False,
        )

    def copy_readonly_tree(self, source: Path, target: Path) -> None:
        """复制静态资源树（网页控制台产物）：只读落地，拒绝穿透。

        - **不认符号链接**：静态产物会被服务端直接回给浏览器，任何指向树外
          的链接都等于把宿主文件内容开放出去；
        - **不认特殊文件**：设备、FIFO、套接字一律拒绝；
        - **落盘即只读**：目录 0555、文件 0444，服务账号只能读与穿越，
          改不动内容；属主沿用创建者（root）。
        """
        source = Path(source)
        target = Path(target)
        if source.is_symlink() or not source.is_dir():
            raise HostError(f"静态资源源目录不可信：{source}")
        if target.exists() or target.is_symlink():
            self.remove(target)
        target.mkdir(parents=True, mode=0o755)
        self._copy_readonly_tree(source, target)
        os.chmod(target, 0o555, follow_symlinks=False)

    def _copy_readonly_tree(self, source: Path, target: Path) -> None:
        with os.scandir(source) as entries:
            for entry in sorted(entries, key=lambda item: item.name):
                item = Path(entry.path)
                if entry.is_symlink():
                    raise HostError(f"静态资源里不接受符号链接：{item}")
                if entry.is_dir(follow_symlinks=False):
                    child = target / entry.name
                    child.mkdir(mode=0o755)
                    self._copy_readonly_tree(item, child)
                    os.chmod(child, 0o555, follow_symlinks=False)
                    continue
                if not entry.is_file(follow_symlinks=False):
                    raise HostError(f"静态资源里不接受特殊文件：{item}")
                data = item.read_bytes()
                child_path = target / entry.name
                descriptor = os.open(
                    child_path,
                    os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
                    0o444,
                )
                try:
                    stream = os.fdopen(descriptor, "wb")
                except BaseException:
                    os.close(descriptor)
                    raise
                with stream:
                    stream.write(data)
                    stream.flush()
                    os.fsync(stream.fileno())
                os.chmod(child_path, 0o444, follow_symlinks=False)

    def chmod(self, path: Path, mode: int) -> None:
        info = path.lstat()
        if not stat.S_ISREG(info.st_mode) and not stat.S_ISDIR(info.st_mode):
            raise HostError(f"拒绝修改链接或特殊文件权限：{path}")
        os.chmod(path, mode, follow_symlinks=False)

    def make_world_readable(self, path: Path, *, executable: bool = False) -> None:
        """开放服务读取权限，并清除组/其他写位。

        ``executable=True`` 用于**受信实例运行时与虚拟环境**：本来就能执行
        （属主带执行位）的普通文件也放开给服务账号执行。安装脚本以
        ``umask 077`` 运行，uv 托管的解释器与虚拟环境里的入口脚本落地就是
        0700，只放开读权限的话服务账号拿到 0744 —— 读得到、跑不起来。

        口径不变的部分：

        - 组/其他用户的**写位一律不给**；
        - **不放开 setuid/setgid**：给服务账号执行位时连同特权位一起去掉，
          免得世界可执行的 setuid 文件变成提权路径；
        - **数据与凭据不会被设成可执行**：只有属主本来带执行位的普通文件
          才补执行位（``chmod a+X`` 的大写 X 语义）。

        载荷里的符号链接按可信度分类处理：

        - **树内链接**（虚拟环境的 ``lib64 -> lib``）：直接放行。真实目标就在
          本目录树里，会被单独遍历并放开读权限，链接本身不改权限。
        - **树外链接**（虚拟环境的 ``bin/python -> 解释器``）：只允许指向
          **属主 root、且整条路径链上没有组/其他用户可写**的可信位置
          （系统解释器，或本实例托管的工具链目录）。这类链接的目标不在本
          目录树里，**不修改**它的权限。

        其余情况（目标缺失、目标属主不是 root、目标链上有可写目录）一律
        拒绝：服务账号能读到什么，决定了它能加载什么代码，而服务账号有权
        调用受限 root helper，载荷里出现指向用户可写位置的链接等于把提权
        路径交给部署者。

        **失败一律上抛，不静默跳过**：目录遍历出错（权限不足、IO 错误）
        时直接报错——漏掉一部分树意味着那部分文件仍停在 0700/0744，
        修复看起来成功、服务照样起不来。
        """
        if path.is_symlink():
            raise HostError(f"受信目录不能包含符号链接根：{path}")
        if path.is_file():
            mode = stat.S_IMODE(path.lstat().st_mode)
            os.chmod(path, self._service_mode(mode, executable=executable), follow_symlinks=False)
            return

        def _walk_error(exc: OSError) -> None:
            raise HostError(f"受信目录遍历失败：{exc}") from exc

        root = Path(os.path.realpath(path))
        for current, dirnames, filenames in os.walk(path, followlinks=False, onerror=_walk_error):
            current_path = Path(current)
            info = current_path.lstat()
            if not stat.S_ISDIR(info.st_mode):
                raise HostError(f"受信目录包含非目录路径：{current_path}")
            os.chmod(current_path, self._service_dir_mode(stat.S_IMODE(info.st_mode)), follow_symlinks=False)
            for name in list(dirnames):
                target = current_path / name
                if target.is_symlink():
                    self._check_trusted_link(target, root)
            for name in filenames:
                target = current_path / name
                info = target.lstat()
                if stat.S_ISLNK(info.st_mode):
                    self._check_trusted_link(target, root)
                    continue
                if not stat.S_ISREG(info.st_mode):
                    raise HostError(f"受信目录包含特殊文件：{target}")
                mode = stat.S_IMODE(info.st_mode)
                os.chmod(target, self._service_mode(mode, executable=executable), follow_symlinks=False)

    @staticmethod
    def _service_mode(mode: int, *, executable: bool) -> int:
        """计算服务账号可见的权限位（普通文件口径）。

        - 组/其他用户的写位一律去掉；
        - **setuid/setgid/sticky 一律收敛掉**：特权位留在服务账号能碰到的
          文件上就是提权路径，粘滞位对普通文件也没有意义；
        - ``executable=True`` 时，属主本来带执行位的普通文件才补执行位
          （``chmod a+X`` 的大写 X 语义）：数据与凭据文件没有执行位，保持
          不可执行。
        """
        relaxed = (mode | 0o044) & ~0o022 & ~0o7000
        if executable and mode & 0o100:
            relaxed |= 0o011
        return relaxed

    @staticmethod
    def _service_dir_mode(mode: int) -> int:
        """计算服务账号可见的权限位（目录口径）。

        - 补上穿越权限（读 + 执行），去掉组/其他用户的写位；
        - **setuid/setgid 收敛掉**：目录上的特权位同样不该留给服务账号；
        - sticky 位保留：它只收紧删除权限，是加固而不是提权路径。
        """
        return (mode | 0o055) & ~0o022 & ~0o6000

    def _check_trusted_link(self, link: Path, root: Path) -> None:
        """校验目录树里的符号链接；树外目标必须落在 root 拥有的可信路径上。"""
        resolved = Path(os.path.realpath(link))
        if resolved == root or root in resolved.parents:
            return
        cursor = resolved
        while True:
            try:
                info = cursor.lstat()
            except FileNotFoundError:
                raise HostError(f"符号链接目标不存在：{link}") from None
            if stat.S_ISLNK(info.st_mode):
                raise HostError(f"符号链接目标链上仍有链接：{link}")
            if info.st_uid != 0:
                raise HostError(f"符号链接目标不可信（属主不是 root）：{link}")
            if info.st_mode & 0o022:
                raise HostError(f"符号链接目标不可信（组/其他用户可写）：{link}")
            if cursor == cursor.parent:
                break
            cursor = cursor.parent

    def chown(self, path: Path, uid: int, gid: int) -> None:
        info = path.lstat()
        if not stat.S_ISREG(info.st_mode):
            raise HostError(f"拒绝修改链接或非普通文件属主：{path}")
        os.chown(path, uid, gid, follow_symlinks=False)

    # -------------------------------------------------------------- 系统资源
    def systemctl(self, *args: str) -> CommandResult:
        return self.run(["systemctl", *args])

    def account(self, name: str) -> dict[str, object] | None:
        import pwd

        try:
            entry = pwd.getpwnam(name)
        except KeyError:
            return None
        return {"uid": entry.pw_uid, "gid": entry.pw_gid, "home": entry.pw_dir, "shell": entry.pw_shell}

    def create_service_account(self, name: str, home: Path) -> int:
        self.run(
            [
                "useradd",
                "--system",
                "--user-group",
                "--no-create-home",
                "--home-dir",
                str(home),
                "--shell",
                "/usr/sbin/nologin",
                name,
            ],
            check=True,
        )
        account = self.account(name)
        if account is None:  # pragma: no cover - useradd 成功却查不到属于异常宿主状态
            raise HostError(f"服务账号创建后查不到：{name}")
        return int(account["uid"])

    def delete_service_account(self, name: str) -> None:
        self.run(["userdel", name], check=False)

    def validate_sudoers(self, path: Path) -> CommandResult:
        return self.run(["visudo", "-cf", str(path)])

    def helper_call(self, helper: Path, service_uid: int, op: str, payload: Mapping[str, object]) -> dict:
        request = json.dumps({"op": op, "payload": dict(payload)}, ensure_ascii=False, separators=(",", ":"))
        result = self.run(
            [str(helper)],
            env={"SUDO_UID": str(service_uid)},
            stdin=request + "\n",
        )
        if not result.ok:
            raise HostError(f"受限 helper 调用失败（{op}）：{result.describe()}")
        line = result.stdout.strip().splitlines()
        if not line:
            raise HostError(f"受限 helper 无响应（{op}）")
        try:
            value = json.loads(line[0])
        except json.JSONDecodeError as exc:
            raise HostError(f"受限 helper 响应不是 JSON（{op}）：{exc}") from exc
        if not isinstance(value, dict):
            raise HostError(f"受限 helper 响应格式无效（{op}）")
        if not value.get("ok"):
            error = value.get("error")
            raise HostError(f"受限 helper 返回错误（{op}）：{error}")
        return value

    def stop_container(self, name: str) -> CommandResult:
        return self.run(["docker", "stop", name], check=False)


class HostError(RuntimeError):
    """宿主操作失败。"""
