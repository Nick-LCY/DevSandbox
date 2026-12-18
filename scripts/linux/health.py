"""控制台健康检查：带授权的 ``/api/health`` 探测。

健康检查同时覆盖两件事：

1. **授权**：``/api/health`` 不豁免令牌校验，未授权返回 401 就算不健康；
2. **版本**：响应里的 ``version`` 必须与安装版本一致，``build`` 在后端回报时
   也必须一致，避免「装的是新包、跑的是旧进程」这种静默错配。
"""

from __future__ import annotations

import ipaddress
import json
import socket
import urllib.error
import urllib.request
from dataclasses import dataclass
from typing import Any, Callable

DEFAULT_TIMEOUT = 5.0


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
