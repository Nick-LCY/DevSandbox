"""Root controlled host ownership registry for bound instances.

The registry is deliberately separate from sandbox metadata: metadata is useful
for product state, while this file is the authority used before host resources
are changed.
"""
from __future__ import annotations

import fcntl
import json
import os
import stat
import tempfile
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator

from .errors import ConfigError


class HostState:
    def __init__(self, path: Path, lock_path: Path) -> None:
        self.path = Path(path)
        self.lock_path = Path(lock_path)

    @contextmanager
    def locked(self) -> Iterator[None]:
        try:
            fd = os.open(
                self.lock_path,
                os.O_RDONLY | os.O_CLOEXEC | getattr(os, "O_NOFOLLOW", 0),
            )
        except OSError as exc:
            raise ConfigError(f"无法打开宿主全局协调锁：{self.lock_path}: {exc}") from exc
        try:
            info = os.fstat(fd)
            if not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o022:
                raise ConfigError(f"宿主协调锁必须是 root 管理且不可被修改的普通文件：{self.lock_path}")
            fcntl.flock(fd, fcntl.LOCK_EX)
            yield
        finally:
            fcntl.flock(fd, fcntl.LOCK_UN)
            os.close(fd)

    def read(self) -> dict:
        try:
            fd = os.open(self.path, os.O_RDONLY | os.O_CLOEXEC | getattr(os, "O_NOFOLLOW", 0))
        except FileNotFoundError:
            return {"version": 1, "sandboxes": {}, "subids": {}}
        except OSError as exc:
            raise ConfigError(f"无法安全读取宿主归属记录：{self.path}: {exc}") from exc
        try:
            info = os.fstat(fd)
            if not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o077:
                raise ConfigError(f"宿主归属记录必须是 root 私有普通文件：{self.path}")
            with os.fdopen(fd, "r", encoding="utf-8", closefd=False) as stream:
                value = json.load(stream)
        except (ValueError, OSError) as exc:
            raise ConfigError(f"宿主归属记录损坏：{self.path}") from exc
        finally:
            os.close(fd)
        if not isinstance(value, dict) or value.get("version") != 1:
            raise ConfigError(f"宿主归属记录版本无效：{self.path}")
        value.setdefault("sandboxes", {})
        value.setdefault("subids", {})
        return value

    def write(self, value: dict) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        fd, temp_name = tempfile.mkstemp(prefix=".host-state-", dir=self.path.parent)
        try:
            os.fchmod(fd, 0o600)
            with os.fdopen(fd, "w", encoding="utf-8") as stream:
                json.dump(value, stream, ensure_ascii=False, sort_keys=True)
                stream.write("\n")
                stream.flush()
                os.fsync(stream.fileno())
            os.replace(temp_name, self.path)
            os.chmod(self.path, 0o600)
        except BaseException:
            try:
                os.unlink(temp_name)
            except FileNotFoundError:
                pass
            raise
