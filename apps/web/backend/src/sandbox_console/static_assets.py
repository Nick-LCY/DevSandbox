"""同端口静态前端托管（自托管 Linux 包形态）。

**口径**（与 [[prds/self-hosted-console.md|自托管控制台形态 PRD]] 一致）：

- **开关靠环境变量**：``SANDBOX_CONSOLE_DIST`` 指向**可信 root 版本目录**下的
  ``frontend/dist``（安装器注入绝对路径）。**未设置或为空 ⇒ 纯 API 形态**：
  不挂任何静态路由，根路径 404，行为与 ADR 0019 完全一致。
- **显式给了值就必须能用**：目录不存在 / 不是目录 / 缺 ``index.html`` /
  目录对**同组或其他用户可写** ⇒ **启动失败**（``ConfigError``），报错说清
  缺什么。不静默降级成纯 API 形态——「装了却打开是空白」比「起不来」更难查。
- **只服务该目录里的真实文件**：路径穿越（``..``）、隐藏文件（``.`` 开头）、
  符号链接、特殊文件一律 404。静态资源与 ``/api`` **同源** served，因此
  产物目录的可改写性直接等价于「任意脚本进控制台源」——目录可写即拒绝。
- **入口页由后端注入自托管标记**：``<meta name="sandbox-hosting" content="self">``。
  官方产物里没有这一项（同一份产物在 Worker / 桌面壳下都不带），由后端在
  返回入口页时插入一次；**不注入任何凭据**。
- **缓存分档**：入口页 ``no-cache``（每次回源校验，版本切换立刻生效），
  带内容哈希的产物 ``immutable`` 长缓存（文件名即内容哈希），其余产物
  ``no-cache``（文件名不带哈希，内容可能随版本变）。

**同源风险**（前端与 API 同源 ⇒ 一份可执行的同源内容就能偷走 localStorage 里的
平台令牌）：静态响应一律 ``X-Content-Type-Options: nosniff``（不许浏览器猜类型），
入口页另加 ``X-Frame-Options: DENY`` 与 ``frame-ancestors 'none'``（不许被嵌进
别的站点点击劫持）。
"""

from __future__ import annotations

import hashlib
import logging
import os
import re
import stat
from dataclasses import dataclass, field
from pathlib import Path

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse, Response
from sandbox_platform import ConfigError

logger = logging.getLogger(__name__)

#: 前端产物目录的环境变量名（安装器注入；未设置 = 纯 API 形态）。
ENV_DIST = "SANDBOX_CONSOLE_DIST"

#: 入口页里的自托管标记名与值（前端按属性判定，属性顺序/引号形式不敏感）。
HOSTING_META_NAME = "sandbox-hosting"
HOSTING_META_CONTENT = "self"

#: 注入到入口页里的标记（**不含任何凭据**）。
HOSTING_META_TAG = f'<meta name="{HOSTING_META_NAME}" content="{HOSTING_META_CONTENT}">'

#: 入口页文件名。
INDEX_NAME = "index.html"

#: 带内容哈希的产物文件名（Vite 口径：``name-<hash>.ext``）⇒ 可长期缓存。
_HASHED_NAME = re.compile(r"-[A-Za-z0-9_-]{8,}\.[A-Za-z0-9]+$")

#: 显式 MIME 表（不依赖宿主 mime.types 的历史差异；缺项再回落 mimetypes）。
_MEDIA_TYPES = {
    ".avif": "image/avif",
    ".bcmap": "application/octet-stream",
    ".css": "text/css; charset=utf-8",
    ".gif": "image/gif",
    ".html": "text/html; charset=utf-8",
    ".ico": "image/x-icon",
    ".jpeg": "image/jpeg",
    ".jpg": "image/jpeg",
    ".js": "text/javascript; charset=utf-8",
    ".json": "application/json",
    ".map": "application/json",
    ".mjs": "text/javascript; charset=utf-8",
    ".png": "image/png",
    ".pfb": "application/octet-stream",
    ".properties": "text/plain; charset=utf-8",
    ".svg": "image/svg+xml",
    ".ttf": "font/ttf",
    ".txt": "text/plain; charset=utf-8",
    ".wasm": "application/wasm",
    ".webp": "image/webp",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
}

#: 入口页缓存：每次回源校验（版本切换立刻生效；配合 ETag 走 304）。
INDEX_CACHE_CONTROL = "no-cache"

#: 带内容哈希的产物缓存：文件名即内容哈希 ⇒ 一年不变。
IMMUTABLE_CACHE_CONTROL = "public, max-age=31536000, immutable"

#: 其余产物缓存：文件名不带哈希 ⇒ 内容可能随版本变，回源校验。
ASSET_CACHE_CONTROL = "no-cache"

#: 入口页的防点击劫持响应头（前端与 API 同源，被嵌进别的站点就能骗用户点击）。
_FRAME_HEADERS = {
    "X-Frame-Options": "DENY",
    "Content-Security-Policy": "frame-ancestors 'none'",
}


def _hidden(segment: str) -> bool:
    """路径片段是否是隐藏项（``.`` 开头，含 ``.`` / ``..`` 本身）。"""
    return segment.startswith(".")


def _etag_from_stat(mtime_ns: int, size: int) -> str:
    """由 mtime + size 派生 ETag（改内容即改标签）。"""
    digest = hashlib.md5(f"{mtime_ns}:{size}".encode(), usedforsecurity=False).hexdigest()
    return f'"{digest}"'


def _etag_from_bytes(payload: bytes) -> str:
    """由内容派生 ETag（入口页注入标记后算）。"""
    digest = hashlib.sha256(payload).hexdigest()[:32]
    return f'"{digest}"'


@dataclass
class StaticSite:
    """一份可信的前端产物目录（``SANDBOX_CONSOLE_DIST`` 指向的位置）。

    **两段式**：``from_env`` 只记住「开不开」与「在哪」（装配期不能做 IO 判断，
    否则测试与官方形态都被迫碰文件系统）；``validate`` 做真正的信任判定
    （启动期执行，失败即启动失败）；请求期只走 ``resolve_asset`` 这条
    「不许越界」的窄门。
    """

    #: 环境变量里的原始值（绝对路径）。
    raw: str
    #: 产物根目录。
    root: Path
    #: 已校验（启动期只校验一次）。
    _validated: bool = field(default=False, init=False, repr=False)
    #: 入口页缓存（``(mtime_ns, size) -> 注入标记后的字节``）。
    _index_cache: tuple[tuple[int, int], bytes] | None = field(default=None, init=False, repr=False)

    # ---------------------------------------------------------------- 构造
    @classmethod
    def from_env(cls, env: dict[str, str] | None = None) -> StaticSite | None:
        """按环境变量装配；**未设置或为空 ⇒ None（纯 API 形态）**。"""
        source = os.environ if env is None else env
        raw = (source.get(ENV_DIST) or "").strip()
        if not raw:
            return None
        return cls(raw=raw, root=Path(raw))

    # ---------------------------------------------------------------- 信任判定
    def validate(self) -> None:
        """校验产物目录可信；不可信即 ``ConfigError``（⇒ 启动失败）。

        四道闸：

        1. **绝对路径**：相对路径随工作目录漂移，不是可信位置；
        2. **目录存在且是目录**（不是文件、不是链接）；
        3. **目录对同组 / 其他用户不可写**：可写目录 ⇒ 同机别的用户能换掉
           入口页与脚本 ⇒ 等价于把任意脚本塞进控制台源（令牌可偷）；
        4. **入口页是真实普通文件**（不是符号链接、不是特殊文件）。
        """
        if not self.root.is_absolute():
            raise ConfigError(f"{ENV_DIST} 必须是绝对路径：{self.raw}")
        try:
            info = os.lstat(self.root)
        except OSError as exc:
            raise ConfigError(f"{ENV_DIST} 指向的目录不可访问：{self.raw}（{exc}）") from exc
        if stat.S_ISLNK(info.st_mode):
            raise ConfigError(f"{ENV_DIST} 指向的是符号链接，不受信：{self.raw}")
        if not stat.S_ISDIR(info.st_mode):
            raise ConfigError(f"{ENV_DIST} 指向的不是目录：{self.raw}")
        if info.st_mode & (stat.S_IWGRP | stat.S_IWOTH):
            raise ConfigError(
                f"{ENV_DIST} 指向的目录对同组或其他用户可写，不可信：{self.raw}"
                "（静态资源与 /api 同源，可写目录等于允许注入脚本）"
            )
        self._validate_tree()
        index = self.root / INDEX_NAME
        try:
            index_info = os.lstat(index)
        except OSError as exc:
            raise ConfigError(
                f"{ENV_DIST} 指向的目录缺少入口页 {INDEX_NAME}：{self.raw}（{exc}）"
            ) from exc
        if not stat.S_ISREG(index_info.st_mode):
            raise ConfigError(f"{ENV_DIST} 指向的 {INDEX_NAME} 不是普通文件：{self.raw}")
        try:
            html = index.read_bytes().decode("utf-8")
        except (OSError, UnicodeDecodeError) as exc:
            raise ConfigError(
                f"{ENV_DIST} 指向的 {INDEX_NAME} 不是可读的 UTF-8 文本：{self.raw}（{exc}）"
            ) from exc
        if not re.search(r"<head\b[^>]*>", html, re.IGNORECASE):
            raise ConfigError(f"{ENV_DIST} 指向的 {INDEX_NAME} 缺少 <head>，无法注入托管标记：{self.raw}")
        self._validated = True

    def _validate_tree(self) -> None:
        """整个 dist 只接受只读目录与普通文件，拒绝链接 / 特殊文件。

        检查所有后代而不只看 root：可写的嵌套目录可以替换 JS；可写文件可以
        直接改 JS。安装器会将整个树落为 root 所有的 0555 / 0444。
        """
        for current, dirnames, filenames in os.walk(self.root, followlinks=False):
            parent = Path(current)
            for name in dirnames:
                path = parent / name
                info = os.lstat(path)
                if not stat.S_ISDIR(info.st_mode):
                    raise ConfigError(f"{ENV_DIST} 包含符号链接或非目录项：{path}")
                if info.st_mode & (stat.S_IWGRP | stat.S_IWOTH):
                    raise ConfigError(f"{ENV_DIST} 包含对同组或其他用户可写的目录：{path}")
            for name in filenames:
                path = parent / name
                info = os.lstat(path)
                if not stat.S_ISREG(info.st_mode):
                    raise ConfigError(f"{ENV_DIST} 包含符号链接或特殊文件：{path}")
                if info.st_mode & (stat.S_IWGRP | stat.S_IWOTH):
                    raise ConfigError(f"{ENV_DIST} 包含对同组或其他用户可写的文件：{path}")

    # ---------------------------------------------------------------- 入口页
    def index_bytes(self) -> bytes:
        """入口页字节（插入自托管标记后的结果；按 mtime + size 缓存）。"""
        index = self.root / INDEX_NAME
        info = os.lstat(index)
        if not stat.S_ISREG(info.st_mode):
            raise OSError("index.html is no longer a regular file")
        stamp = (info.st_mtime_ns, info.st_size)
        cached = self._index_cache
        if cached is not None and cached[0] == stamp:
            return cached[1]
        raw = index.read_bytes()
        payload = _inject_hosting_meta(raw.decode("utf-8")).encode("utf-8")
        self._index_cache = (stamp, payload)
        return payload

    # ---------------------------------------------------------------- 静态资源
    def resolve_asset(self, relative: str) -> Path | None:
        """把请求路径映射到产物目录内的**真实文件**；不合格一律 None（404）。

        拒绝：空片段、隐藏片段（``.`` 开头，含 ``..``）、反斜杠、NUL、
        **任何一层是符号链接**、目标不是普通文件、真实路径越出产物根。
        """
        parts = [segment for segment in relative.split("/") if segment]
        if not parts:
            return None
        for segment in parts:
            if _hidden(segment) or "\\" in segment or "\x00" in segment:
                return None
        current = self.root
        for segment in parts:
            current = current / segment
            try:
                info = os.lstat(current)
            except OSError:
                return None
            if stat.S_ISLNK(info.st_mode):
                return None
        try:
            info = os.lstat(current)
        except OSError:
            return None
        if not stat.S_ISREG(info.st_mode):
            return None
        real_root = os.path.realpath(self.root)
        real = os.path.realpath(current)
        if real != real_root and not real.startswith(real_root + os.sep):
            return None
        return current

    # ---------------------------------------------------------------- 响应策略
    @staticmethod
    def media_type(path: Path) -> str:
        """产物的 MIME 类型（显式表优先，回落 ``mimetypes``）。"""
        suffix = path.suffix.lower()
        known = _MEDIA_TYPES.get(suffix)
        if known is not None:
            return known
        import mimetypes

        guessed, _ = mimetypes.guess_type(path.name)
        return guessed or "application/octet-stream"

    @staticmethod
    def cache_control(path: Path) -> str:
        """产物的缓存策略（入口页 / 带哈希的产物 / 其余）。"""
        if path.name == INDEX_NAME:
            return INDEX_CACHE_CONTROL
        if _HASHED_NAME.search(path.name):
            return IMMUTABLE_CACHE_CONTROL
        return ASSET_CACHE_CONTROL

    # ---------------------------------------------------------------- 路由
    def router(self) -> APIRouter:
        """本产物的静态路由（入口页 + 真实文件）。

        路由**不含在 OpenAPI 里**（静态资源不是接口）；入口页与资源都**不进
        令牌闸**——浏览器加载前端产物时还没有令牌（前端自己在 ``/api`` 上带令牌）。
        """
        router = APIRouter(include_in_schema=False)

        @router.get("/", include_in_schema=False)
        @router.get("/index.html", include_in_schema=False)
        def console_entry() -> Response:
            """入口页（注入自托管标记；``no-cache``）。"""
            try:
                payload = self.index_bytes()
            except OSError as exc:
                logger.error("网页控制台入口页不可读：%s（%s）", self.root / INDEX_NAME, exc)
                raise HTTPException(status_code=503, detail="网页控制台入口页不可用") from exc
            etag = _etag_from_bytes(payload)
            headers = {
                "Cache-Control": INDEX_CACHE_CONTROL,
                "ETag": etag,
                "X-Content-Type-Options": "nosniff",
                **_FRAME_HEADERS,
            }
            return Response(
                content=payload,
                media_type="text/html; charset=utf-8",
                headers=headers,
            )

        @router.get("/{asset_path:path}", include_in_schema=False)
        def console_asset(asset_path: str, request: Request) -> Response:
            """产物目录内的真实文件（其它一律 404）。"""
            if asset_path == "api" or asset_path.startswith("api/"):
                # ``/api`` 归接口：未知 API 也回接口语义的 404，不落回入口页。
                raise HTTPException(status_code=404, detail="Not Found")
            target = self.resolve_asset(asset_path)
            if target is None:
                raise HTTPException(status_code=404, detail="Not Found")
            try:
                info = os.lstat(target)
            except OSError:
                raise HTTPException(status_code=404, detail="Not Found") from None
            etag = _etag_from_stat(info.st_mtime_ns, info.st_size)
            headers = {
                "Cache-Control": self.cache_control(target),
                "ETag": etag,
                "X-Content-Type-Options": "nosniff",
            }
            if target.suffix.lower() in {".html", ".svg"}:
                # 产物目录受信，但 HTML/SVG 被直接访问时仍限制其执行能力；
                # SVG 作为 <img> 子资源不依赖脚本或外部源。
                headers["Content-Security-Policy"] = (
                    "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:"
                )
                headers["X-Frame-Options"] = "DENY"
            if request.headers.get("if-none-match") == etag:
                return Response(status_code=304, headers=headers)
            return FileResponse(
                target,
                media_type=self.media_type(target),
                headers=headers,
            )

        return router


def _inject_hosting_meta(html: str) -> str:
    """在入口页 ``<head>`` 里插入自托管标记（已有则不重复插）。

    只插**形态标记**（不插凭据、不插地址）：前端拿到标记即知「这是自托管
    形态」，其余运行期配置由前端按页面 origin 推导。
    """
    match = re.search(r"<head\b[^>]*>", html, re.IGNORECASE)
    if match is None:
        # 启动校验已保证有 head；若运行期被替换，拒绝返回伪入口页。
        raise OSError("index.html does not contain a head element")
    marker = re.compile(
        rf"<meta\b(?=[^>]*\bname=[\"']{re.escape(HOSTING_META_NAME)}[\"'])"
        rf"(?=[^>]*\bcontent=[\"']{re.escape(HOSTING_META_CONTENT)}[\"'])[^>]*>",
        re.IGNORECASE,
    )
    if marker.search(html):
        return html
    return html[: match.end()] + f"\n    {HOSTING_META_TAG}" + html[match.end() :]


def install_static_site(app, site: StaticSite) -> None:
    """把静态路由挂到应用上（入口页 + 产物文件）。"""
    app.include_router(site.router())
    logger.info("网页控制台静态托管已开启：%s", site.root)
