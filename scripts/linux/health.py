"""控制台健康检查：带授权的 ``/api/health`` 探测。

健康检查同时覆盖两件事：

1. **授权**：``/api/health`` 不豁免令牌校验，未授权返回 401 就算不健康；
2. **版本**：响应里的 ``version`` 必须与安装版本一致，``build`` 在后端回报时
   也必须一致，避免「装的是新包、跑的是旧进程」这种静默错配。

另有一组**网页控制台入口**探测（``probe_index``）：静态资源不在令牌闸内，
安装器用它确认「开关打开时入口可访问且带后端插入的托管标记、开关关闭时
入口是 404」——入口不可用不能算安装成功。
"""

from __future__ import annotations

import ipaddress
import json
import re
import socket
import urllib.error
import urllib.request
from dataclasses import dataclass
from typing import Any, Callable

DEFAULT_TIMEOUT = 5.0

#: 入口响应体最多读取的字节数（静态首页很小；超长说明不是入口页）。
MAX_INDEX_BYTES = 1024 * 1024

#: 后端插入的托管标记：``<meta name="sandbox-hosting" content="self">``。
HOSTING_META_NAME = "sandbox-hosting"
HOSTING_META_CONTENT = "self"

#: HTML 里的 meta 标签（宽松匹配：属性顺序、引号形式都可能不同）。
META_TAG_PATTERN = re.compile(r"<meta\b[^>]*>", re.IGNORECASE)

#: HTML 属性（``name`` / ``content`` 等）。
HTML_ATTRIBUTE_PATTERN = re.compile(
    r"""([A-Za-z_:][-A-Za-z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))"""
)


@dataclass(frozen=True)
class IndexResult:
    """一次网页控制台入口探测的结果。"""

    ok: bool
    status: int = 0
    body: str = ""
    error: str | None = None


@dataclass(frozen=True)
class HealthResult:
    """一次健康探测的结果。"""

    ok: bool
    status: int = 0
    payload: dict[str, Any] | None = None
    error: str | None = None

    @property
    def version(self) -> str | None:
        if not self.payload:
            return None
        value = self.payload.get("version")
        return value if isinstance(value, str) else None

    @property
    def build(self) -> str | None:
        if not self.payload:
            return None
        value = self.payload.get("build")
        return value if isinstance(value, str) else None


def _connect_host(host: str) -> str:
    """只允许将凭据送往明确的本机 IP 地址。"""
    try:
        address = ipaddress.ip_address(host.strip("[]"))
    except ValueError as exc:
        raise ValueError("健康检查监听地址必须是本机 IP 地址") from exc
    if address.is_unspecified:
        return "::1" if address.version == 6 else "127.0.0.1"
    if address.is_loopback:
        return address.compressed
    family = socket.AF_INET6 if address.version == 6 else socket.AF_INET
    probe = socket.socket(family, socket.SOCK_DGRAM)
    try:
        probe.bind((address.compressed, 0))
    except OSError as exc:
        raise ValueError("健康检查拒绝向非本机地址发送令牌") from exc
    finally:
        probe.close()
    return address.compressed


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req: Any, fp: Any, code: int, msg: str, headers: Any, newurl: str):
        return None


def _html_attribute(tag: str, name: str) -> str:
    """取 HTML 标签上某个属性的值（找不到返回空串）。"""
    for match in HTML_ATTRIBUTE_PATTERN.finditer(tag):
        if match.group(1).lower() != name.lower():
            continue
        for group in (2, 3, 4):
            value = match.group(group)
            if value is not None:
                return value
    return ""


def has_sandbox_hosting_meta(html: str) -> bool:
    """判断 HTML 里有没有后端插入的托管标记。

    标记形态是 ``<meta name="sandbox-hosting" content="self">``；判定按
    **属性名与属性值**来做，不按整串字面量：属性顺序、单双引号、空格
    差异都不应该影响结论。
    """
    for tag in META_TAG_PATTERN.findall(html or ""):
        name = _html_attribute(tag, "name").strip().lower()
        content = _html_attribute(tag, "content").strip().lower()
        if name == HOSTING_META_NAME and content == HOSTING_META_CONTENT:
            return True
    return False


def probe_index(
    host: str,
    port: int,
    *,
    path: str = "/",
    timeout: float = DEFAULT_TIMEOUT,
    opener: Callable[..., Any] | None = None,
) -> IndexResult:
    """探测网页控制台入口（不带令牌：静态资源不在令牌闸内）。"""
    try:
        connect_host = _connect_host(host)
    except ValueError as exc:
        return IndexResult(ok=False, status=0, error=str(exc))
    url_host = f"[{connect_host}]" if ":" in connect_host else connect_host
    url = f"http://{url_host}:{port}{path}"
    request = urllib.request.Request(url, method="GET")
    request.add_header("Accept", "text/html")
    if opener is None:
        open_url = urllib.request.build_opener(
            urllib.request.ProxyHandler({}), _NoRedirect(), urllib.request.HTTPHandler()
        ).open
    else:
        open_url = opener
    try:
        with open_url(request, timeout=timeout) as response:  # noqa: S310 - 固定 http 回环/内网地址
            status = int(getattr(response, "status", 200) or 200)
            body = response.read(MAX_INDEX_BYTES)
    except urllib.error.HTTPError as exc:
        return IndexResult(ok=False, status=int(exc.code), error=f"入口返回 HTTP {exc.code}")
    except OSError as exc:
        return IndexResult(ok=False, status=0, error=f"入口无法连接 {url}：{exc}")
    return IndexResult(
        ok=status == 200,
        status=status,
        body=body.decode("utf-8", "replace"),
    )


def probe(
    host: str,
    port: int,
    token: str,
    *,
    timeout: float = DEFAULT_TIMEOUT,
    opener: Callable[..., Any] | None = None,
) -> HealthResult:
    """带令牌探测 ``/api/health``。"""
    try:
        connect_host = _connect_host(host)
    except ValueError as exc:
        return HealthResult(ok=False, status=0, error=str(exc))
    url_host = f"[{connect_host}]" if ":" in connect_host else connect_host
    url = f"http://{url_host}:{port}/api/health"
    request = urllib.request.Request(url, method="GET")
    request.add_header("Authorization", f"Bearer {token}")
    request.add_header("Accept", "application/json")
    if opener is None:
        open_url = urllib.request.build_opener(
            urllib.request.ProxyHandler({}), _NoRedirect(), urllib.request.HTTPHandler()
        ).open
    else:
        open_url = opener
    try:
        with open_url(request, timeout=timeout) as response:  # noqa: S310 - 固定 http 回环/内网地址
            status = int(getattr(response, "status", 200) or 200)
            body = response.read()
    except urllib.error.HTTPError as exc:
        return HealthResult(ok=False, status=int(exc.code), error=f"健康检查返回 HTTP {exc.code}")
    except OSError as exc:
        return HealthResult(ok=False, status=0, error=f"健康检查无法连接 {url}：{exc}")
    try:
        payload = json.loads(body.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        return HealthResult(ok=False, status=status, error=f"健康检查响应不是 JSON：{exc}")
    if not isinstance(payload, dict):
        return HealthResult(ok=False, status=status, error="健康检查响应格式无效")
    return HealthResult(ok=status == 200, status=status, payload=payload)
