"""镜像可用性保障：先经镜像代理拉取，失败再回退宿主副本注入。

统一镜像代理（ADR 0008）落地后，平台不再维护任何离线镜像包：

1. 沙箱守护进程里已有该镜像 → 直接用；
2. 其余镜像 → 交由沙箱守护进程自己拉，拉取自动经统一镜像代理，
   命中代理缓存走本地；平台不预置离线包；
3. 代理拉取失败且**宿主本地已有该镜像** → 回退宿主导出后注入沙箱守护进程
   （本地构建镜像不在任何仓库，代理必然拉不到，只有这条路径能拿到）。

两条途径都拿不到时直接报错，报错文案说明两种途径均失败。
代理不可达时拉取直接失败，**不降级直连**。

镜像前缀机制已下线：平台不再按命名前缀区分「平台自建镜像」，
任何镜像都按「宿主本地有没有」这一条事实判定。
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import pwd
import tempfile
from dataclasses import dataclass
from pathlib import Path

from .command import CommandResult, run
from .config import PlatformConfig
from .daemon import UserDaemon
from .errors import CommandError, ImageError, ImageNotFoundError, ValidationError
from .userspace import Privilege

logger = logging.getLogger(__name__)

SOURCE_PRESENT = "present"
SOURCE_INJECTED = "injected"
SOURCE_REMOTE = "remote"

# 批量 inspect 镜像详情时的分片大小：镜像多了会撞上命令行的长度上限（ARG_MAX）
INSPECT_BATCH_SIZE = 50

# 镜像来源（创建入参 ``CreateRequest.image_source`` 的取值）：
# auto —— 先经镜像代理拉取（缓存命中走本地）；代理拉取失败且宿主本地有该镜像
#         则回退宿主导出注入；两者皆败直接报错
# host —— 强制从宿主导出注入：宿主没有该镜像直接报错，**不经镜像代理拉取**
IMAGE_SOURCE_AUTO = "auto"
IMAGE_SOURCE_HOST = "host"
IMAGE_SOURCE_CHOICES = (IMAGE_SOURCE_AUTO, IMAGE_SOURCE_HOST)


def image_digest(image: str) -> str:
    """镜像引用的摘要（sha256 前 16 位）。

    注入中转归档的文件名用它：按字符替换分隔符会让 ``a/b:1`` 与 ``a_b:1``
    落到同一个文件名上，互相覆盖。
    """
    return hashlib.sha256(image.encode("utf-8")).hexdigest()[:16]


def _chunked(items: list[str], size: int) -> list[list[str]]:
    """把列表切成固定大小的分片（顺序不变）。"""
    if size <= 0:
        raise ValueError("分片大小必须大于 0")
    return [items[index : index + size] for index in range(0, len(items), size)]


@dataclass(frozen=True)
class HostImage:
    """宿主本地镜像的一项（供创建页下拉选择）。

    ``reference`` 是 ``仓库:标签`` 形式的镜像引用；``size_bytes`` 是镜像体积
    （字节）；``created_at`` 是镜像创建时间（RFC 3339 文本，取不到时为空串）。
    """

    reference: str
    image_id: str
    size_bytes: int = 0
    created_at: str = ""


class ImageManager:
    """镜像查找与宿主镜像注入。"""

    def __init__(
        self,
        config: PlatformConfig | None = None,
        privilege: Privilege | None = None,
    ) -> None:
        self.config = config or PlatformConfig.from_env()
        self.privilege = privilege or Privilege()

    def _host_docker(
        self, args: list[str], *, timeout: int | None = None
    ) -> CommandResult:
        """访问宿主 Docker。

        **生产实例的宿主 Docker 访问只经受限 root helper**（操作白名单把关）。
        helper 进程本身已经是 root：此时**不再降权到部署者**——部署者按设计
        不在 docker 组（加入 docker 组等于交出 root），降权后必然连不上
        ``/var/run/docker.sock``，镜像枚举与宿主导出注入会直接失败。

        非 root 上下文（本地开发、命令行走部署者身份）保持原口径：按部署者
        UID 执行，不借服务身份枚举宿主 root Docker 中的其他私有镜像。
        """
        uid = self.config.deployer_uid
        if uid is None:
            return run(
                self.privilege.wrap(["docker", *args]), check=False, timeout=timeout
            )
        if os.geteuid() == 0:
            # 已在受限 root helper 内：宿主 Docker 由 helper 的操作白名单把关。
            return run(["docker", *args], check=False, timeout=timeout)
        try:
            account = pwd.getpwuid(uid)
        except KeyError as exc:
            raise ImageError(f"部署者 UID {uid} 不存在，拒绝访问宿主镜像") from exc
        env = os.environ.copy()
        env.pop("DOCKER_HOST", None)
        env.pop("DOCKER_CONTEXT", None)
        env["HOME"] = account.pw_dir
        env["USER"] = account.pw_name
        env["LOGNAME"] = account.pw_name
        env["DOCKER_CONFIG"] = str(Path(account.pw_dir) / ".docker")
        if os.geteuid() == uid:
            argv = ["docker", *args]
        else:
            argv = self.privilege.wrap(
                [
                    "setpriv", "--reuid", str(uid), "--regid", str(account.pw_gid),
                    "--init-groups", "--", "docker", *args,
                ]
            )
        return run(argv, env=env, check=False, timeout=timeout)

    # ---------------------------------------------------------------- 宿主镜像枚举
    def list_host_images(self) -> list[HostImage]:
        """枚举部署者权限下可见的宿主本地镜像。

        含部署者自己可访问的本地构建镜像。绑定实例时通过部署者 UID 查询，
        不借服务身份枚举宿主 root Docker 中的其他私有镜像。
        """
        rows = self._list_host_image_rows()
        details = self._inspect_host_images(rows)
        images: list[HostImage] = []
        for reference, image_id in rows:
            size_bytes, created_at = details.get(image_id, (0, ""))
            images.append(
                HostImage(
                    reference=reference,
                    image_id=image_id,
                    size_bytes=size_bytes,
                    created_at=created_at,
                )
            )
        images.sort(key=lambda item: item.reference)
        return images

    def _list_host_image_rows(self) -> list[tuple[str, str]]:
        """列出宿主镜像的 ``(镜像引用, 镜像 ID)``，悬空镜像已剔除。"""
        result = self._host_docker(
            ["image", "ls", "--no-trunc", "--format", "{{json .}}"]
        )
        if not result.ok:
            raise ImageError(f"枚举宿主镜像失败：{result.output.strip()}")
        rows: list[tuple[str, str]] = []
        for line in result.stdout.splitlines():
            line = line.strip()
            if not line:
                continue
            try:
                data = json.loads(line)
            except json.JSONDecodeError:
                logger.warning("跳过无法解析的镜像行：%s", line)
                continue
            if not isinstance(data, dict):
                continue
            repository = str(data.get("Repository") or "").strip()
            tag = str(data.get("Tag") or "").strip()
            if not repository or not tag or repository == "<none>" or tag == "<none>":
                # 悬空镜像（中间层、被删标签的残留）不可选
                continue
            image_id = str(data.get("ID") or "").strip()
            if not image_id:
                # 没有 ID 拿不到体积与创建时间，不可选
                logger.warning("跳过没有镜像 ID 的行：%s:%s", repository, tag)
                continue
            rows.append((f"{repository}:{tag}", image_id))
        return rows

    def _inspect_host_images(self, rows: list[tuple[str, str]]) -> dict[str, tuple[int, str]]:
        """取镜像的体积（字节）与创建时间，按镜像 ID 索引。

        ``image ls`` 的体积是人读文本（如 ``1.2GB``），字节数只能从
        ``image inspect`` 的 ``Size`` 字段拿。镜像按 50 个一批分片查询：
        一次性把全部镜像 ID 拼进命令行会撞上长度上限（ARG_MAX）。
        """
        image_ids = list(dict.fromkeys(image_id for _, image_id in rows if image_id))
        if not image_ids:
            return {}
        template = "{{.Id}}\t{{.Size}}\t{{.Created}}"
        details: dict[str, tuple[int, str]] = {}
        for batch in _chunked(image_ids, INSPECT_BATCH_SIZE):
            result = self._host_docker(
                ["image", "inspect", "--format", template, *batch]
            )
            if result.ok:
                details.update(self._parse_inspect_lines(result.stdout))
                continue
            # 批量失败（可能有镜像刚被删）：逐个重试，拿到多少算多少
            logger.warning("批量读取镜像详情失败，改为逐个读取：%s", result.output.strip())
            for image_id in batch:
                one = self._host_docker(
                    ["image", "inspect", "--format", template, image_id]
                )
                if one.ok:
                    details.update(self._parse_inspect_lines(one.stdout))
        return details

    @staticmethod
    def _parse_inspect_lines(text: str) -> dict[str, tuple[int, str]]:
        """解析 ``image inspect`` 的行：``镜像 ID\\t体积\\t创建时间``。"""
        details: dict[str, tuple[int, str]] = {}
        for line in text.splitlines():
            parts = line.split("\t")
            if len(parts) < 3:
                continue
            try:
                size_bytes = int(parts[1].strip())
            except ValueError:
                size_bytes = 0
            details[parts[0].strip()] = (size_bytes, parts[2].strip())
        return details

    # ---------------------------------------------------------------- 保证可用
    def ensure_image(self, image: str, daemon: UserDaemon) -> str:
        """确保目标守护进程里可用该镜像，返回来源标记。

        链条（``auto`` 来源的唯一实现）：

        1. 沙箱守护进程里已有该镜像 → 直接用；
        2. 否则交由沙箱守护进程经统一镜像代理拉取（缓存命中走本地），
           平台不代拉、不预置离线包；
        3. 代理拉取失败且宿主本地有该镜像 → 回退宿主导出注入
           （本地构建镜像不在任何仓库，代理必然拉不到，只有这条路径能拿到）；
        4. 两条途径都失败 → 抛 :class:`ImageNotFoundError`，
           报错文案说明两种途径均失败。

        **不降级直连外网**：代理不可达即拉取失败。

        判定只看「宿主本地有没有这个镜像」这一条事实，不再按命名前缀区分
        「平台自建镜像」——前缀机制已下线。
        """
        if daemon.image_exists(image):
            return SOURCE_PRESENT

        logger.info("镜像 %s 交由沙箱守护进程经统一镜像代理拉取", image)
        pull_detail = self._pull_through_proxy(image, daemon)
        if pull_detail is None:
            return SOURCE_REMOTE

        if not self.host_image_exists(image):
            raise ImageNotFoundError(
                f"镜像 {image} 不可用：经统一镜像代理拉取失败（{pull_detail}），"
                "宿主也没有该镜像的本地副本可注入；平台不做降级直连"
            )

        logger.info("镜像 %s 经代理拉取失败，回退宿主本地副本注入", image)
        try:
            return self.inject_from_host(image, daemon)
        except ImageError as exc:
            raise ImageNotFoundError(
                f"镜像 {image} 不可用：经统一镜像代理拉取失败（{pull_detail}），"
                f"宿主本地副本注入也失败（{exc}）"
            ) from exc

    def _pull_through_proxy(self, image: str, daemon: UserDaemon) -> str | None:
        """让沙箱守护进程经统一镜像代理拉取镜像。

        返回 ``None`` 表示拉取成功（镜像已在守护进程里）；返回字符串表示拉取失败，
        字符串是该次失败的简短原因（进报错文案）。
        """
        try:
            pull = daemon.pull_image(image)
        except CommandError as exc:
            # 超时、命令不存在等也算拉取失败：交给调用方决定回退还是报错
            logger.warning("镜像 %s 经代理拉取失败：%s", image, exc)
            return str(exc)
        if pull.ok:
            if daemon.image_exists(image):
                return None
            return "拉取命令返回成功，但沙箱守护进程里仍没有该镜像"
        return pull.output.strip() or f"退出码 {pull.returncode}"

    def ensure_image_from_source(
        self,
        image: str,
        daemon: UserDaemon,
        source: str = IMAGE_SOURCE_AUTO,
        *,
        require_host_image: bool = True,
    ) -> str:
        """按镜像来源准备镜像，返回来源标记。

        ``auto``（默认）：链条同 :meth:`ensure_image`——先经统一镜像代理拉取
        （缓存命中走本地）；代理拉取失败且宿主本地有该镜像则回退宿主导出注入；
        两条途径都失败直接报错。

        ``host``（强制从宿主注入），判定分两种路径：

        - ``require_host_image=True``（创建路径）：宿主必须有该镜像，否则直接报错，
          **不经镜像代理拉取**；
        - ``require_host_image=False``（启动路径）：沙箱守护进程里已有该镜像就直接用
          （宿主镜像已删、守护进程还在时仍能启动），宿主镜像只在守护进程缺失时
          作为注入源。

        非法来源直接抛 :class:`ValidationError`，不静默降级成 ``auto``。
        """
        if source == IMAGE_SOURCE_AUTO:
            return self.ensure_image(image, daemon)
        if source != IMAGE_SOURCE_HOST:
            raise ValidationError(
                f"镜像来源非法：{source!r}，只允许 {' / '.join(IMAGE_SOURCE_CHOICES)}"
            )

        if not require_host_image and daemon.image_exists(image):
            logger.info("沙箱守护进程已有镜像 %s，直接使用", image)
            return SOURCE_PRESENT
        if not self.host_image_exists(image):
            raise ImageNotFoundError(
                f"宿主上没有镜像 {image}：强制从宿主注入模式要求该镜像存在于宿主，"
                "平台不经镜像代理拉取（改用 auto 模式可让沙箱守护进程经代理拉取）"
            )
        if daemon.image_exists(image):
            logger.info("沙箱守护进程已有镜像 %s，跳过重复注入", image)
            return SOURCE_PRESENT
        logger.info("按强制从宿主注入模式准备镜像 %s", image)
        return self.inject_from_host(image, daemon)

    def host_image_exists(self, image: str) -> bool:
        """宿主 Docker 中当前身份可见时是否已有该镜像。

        绑定实例的查询以部署者 UID 执行，避免服务身份借 root 权限探测私有镜像。
        """
        return self._host_docker(["image", "inspect", image]).ok

    def inject_from_host(self, image: str, daemon: UserDaemon) -> str:
        """以部署者身份导出镜像，再由沙箱用户导入其 Rootless Docker。"""
        if self.config.deployer_uid is None:
            self.config.temp_root.mkdir(parents=True, exist_ok=True)
            tar_path = self.config.temp_root / f"inject-{image_digest(image)}.tar"
        else:
            try:
                deployer = pwd.getpwuid(self.config.deployer_uid)
            except KeyError as exc:
                raise ImageError(f"部署者 UID {self.config.deployer_uid} 不存在") from exc
            fd, raw_path = tempfile.mkstemp(
                prefix=f"inject-{image_digest(image)}-", suffix=".tar"
            )
            os.close(fd)
            tar_path = Path(raw_path)
            run(
                self.privilege.wrap(
                    ["chown", f"{deployer.pw_uid}:{deployer.pw_gid}", str(tar_path)]
                ),
                check=True,
            )
            run(self.privilege.wrap(["chmod", "0600", str(tar_path)]), check=True)
        try:
            save = self._host_docker(
                ["save", "-o", str(tar_path), image], timeout=1800
            )
            if not save.ok:
                raise ImageError(f"导出镜像 {image} 失败：{save.output.strip()}")
            # 归档由宿主 root 导出，需要放开读权限，沙箱用户才能导入
            run(self.privilege.wrap(["chmod", "0644", str(tar_path)]), check=False)
            loaded = daemon.load_image(tar_path)
            if not loaded.ok or not daemon.image_exists(image):
                raise ImageError(f"镜像 {image} 注入守护进程失败：{loaded.output.strip()}")
            return SOURCE_INJECTED
        finally:
            run(self.privilege.wrap(["rm", "-f", "--", str(tar_path)]), check=False)
