"""语音输入路由测试（自托管 BYOK 代发）。

覆盖三块：

- **接口鉴权**：缺令牌 / 错令牌一律 401，令牌只用于准入；
- **与 Worker 对齐的模拟上游**：转写成功、校验两步、错误码与状态码一一对应
  （``TOKEN_INVALID`` / ``ACCOUNT_MISMATCH`` / ``QUOTA_EXCEEDED`` /
  ``NETWORK_ERROR`` / ``UNCLASSIFIED`` / ``BAD_REQUEST`` / ``PAYLOAD_TOO_LARGE``）；
- **边界与防泄漏**：请求体上限（含**没有长度头**的分块请求）、上游响应体上限、
  只向固定 Cloudflare 端点发、不跟随重定向、凭据与音频不进日志与响应。

**测试绝不发真实请求**：上游是进程内的 MockTransport，凭据是测试专用的假值。
"""

from __future__ import annotations

import json
import logging
from dataclasses import dataclass
from typing import Any

import httpx2 as httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sandbox_platform import PlatformConfig
from sandbox_console import voice as voice_module
from sandbox_console.auth import AUTH_FAILED_DETAIL, BearerAuthMiddleware
from sandbox_console.routes.voice import get_voice_client
from sandbox_console.routes.voice import router as voice_router

from conftest import TEST_TOKEN, auth_headers

# 测试用的假凭据（不是真的 Cloudflare 账号 / 令牌）
ACCOUNT_ID = "0123456789abcdef0123456789abcdef"
BYOK_TOKEN = "voice-test-token-1234567890"
AUDIO_BASE64 = "QUJDREVGRw=="


@dataclass
class RecordedCall:
    """一次上游调用的记录。"""

    method: str
    url: str
    headers: dict[str, str]
    body: bytes


class FakeUpstream:
    """进程内的假上游：按队列应答，**不发任何网络请求**。"""

    def __init__(self) -> None:
        self.calls: list[RecordedCall] = []
        self._queue: list[Any] = []
        self._default: Any = None

    def respond(self, status: int = 200, json_body: Any = None, text: str | None = None) -> "FakeUpstream":
        """排一个应答（按调用顺序消费）。"""
        self._queue.append(("response", status, json_body, text))
        return self

    def fail_with(self, exc: Exception) -> "FakeUpstream":
        """排一个网络层异常。"""
        self._queue.append(("error", exc, None, None))
        return self

    def always(self, status: int = 200, json_body: Any = None, text: str | None = None) -> "FakeUpstream":
        """兜底应答（队列空了就用这个）。"""
        self._default = ("response", status, json_body, text)
        return self

    def transport(self) -> httpx.MockTransport:
        async def handler(request: httpx.Request) -> httpx.Response:
            await request.aread()
            self.calls.append(
                RecordedCall(
                    method=request.method,
                    url=str(request.url),
                    headers=dict(request.headers),
                    body=request.content,
                )
            )
            item = self._queue.pop(0) if self._queue else self._default
            if item is None:
                return httpx.Response(500, json={"success": False})
            kind = item[0]
            if kind == "error":
                raise item[1]
            _, status, json_body, text = item
            if json_body is not None:
                return httpx.Response(status, json=json_body)
            return httpx.Response(status, text=text or "")

        return httpx.MockTransport(handler)

    @property
    def paths(self) -> list[str]:
        """已调用上游的路径列表。"""
        return [httpx.URL(call.url).path for call in self.calls]


@pytest.fixture
def upstream() -> FakeUpstream:
    """假上游。"""
    return FakeUpstream()


@pytest.fixture
def voice_client(upstream: FakeUpstream, platform_home):
    """带鉴权与假上游的测试客户端。

    应用装配与生产一致：语音路由挂在 ``/api`` 下，外加平台 Bearer 中间件。
    平台数据根由 ``platform_home`` 夹具重定向到临时目录，不碰宿主。
    """
    app = FastAPI()
    app.state.platform_config = PlatformConfig.from_env()
    app.include_router(voice_router, prefix="/api")
    app.add_middleware(BearerAuthMiddleware, api_prefix="/api")

    def _client_factory() -> httpx.AsyncClient:
        return httpx.AsyncClient(
            transport=upstream.transport(),
            follow_redirects=False,
            trust_env=False,
            timeout=5.0,
        )

    app.dependency_overrides[get_voice_client] = _client_factory
    with TestClient(app, headers=auth_headers()) as client:
        yield client


def stt_body(**overrides: Any) -> dict[str, Any]:
    """一份合法的转写请求体。"""
    body: dict[str, Any] = {
        "accountId": ACCOUNT_ID,
        "token": BYOK_TOKEN,
        "audioBase64": AUDIO_BASE64,
    }
    body.update(overrides)
    return body


def service_logs(caplog) -> str:
    """只取服务端自己的日志文本（第三方库的日志不算在防泄漏口径里）。"""
    return "\n".join(
        record.getMessage() for record in caplog.records if record.name.startswith("sandbox_console")
    )


# ---------------------------------------------------------------- 鉴权
def test_missing_bearer_token_is_rejected(upstream: FakeUpstream, platform_home) -> None:
    """没有平台令牌 → 401，且不触达上游。"""
    app = FastAPI()
    app.state.platform_config = PlatformConfig.from_env()
    app.include_router(voice_router, prefix="/api")
    app.add_middleware(BearerAuthMiddleware, api_prefix="/api")
    with TestClient(app) as client:
        response = client.post("/api/voice/stt", json=stt_body())
    assert response.status_code == 401
    assert response.json()["detail"] == AUTH_FAILED_DETAIL
    assert upstream.calls == []


def test_wrong_bearer_token_is_rejected(upstream: FakeUpstream, platform_home) -> None:
    """错误令牌 → 401（缺失与错误不区分）。"""
    app = FastAPI()
    app.state.platform_config = PlatformConfig.from_env()
    app.include_router(voice_router, prefix="/api")
    app.add_middleware(BearerAuthMiddleware, api_prefix="/api")
    with TestClient(app, headers={"Authorization": "Bearer sbx_wrong_token_value"}) as client:
        response = client.post("/api/voice/stt", json=stt_body())
    assert response.status_code == 401
    assert upstream.calls == []


def test_route_level_bearer_check_rejects_direct_mount(upstream: FakeUpstream, platform_home) -> None:
    """路由内二次校验：即使没挂中间件，没令牌也进不来。"""
    app = FastAPI()
    app.state.platform_config = PlatformConfig.from_env()
    app.include_router(voice_router, prefix="/api")
    with TestClient(app) as client:
        response = client.post("/api/voice/verify", json={"accountId": ACCOUNT_ID, "token": BYOK_TOKEN})
    assert response.status_code == 401
    assert response.json()["detail"] == AUTH_FAILED_DETAIL
    assert upstream.calls == []


# ---------------------------------------------------------------- 转写
def test_transcription_success_matches_worker_envelope(voice_client: TestClient, upstream: FakeUpstream) -> None:
    """转写成功：``{"ok": true, "text": ...}``，上游请求与 Worker 完全一致。"""
    upstream.respond(200, json_body={"success": True, "result": {"text": "转写文本"}})

    response = voice_client.post("/api/voice/stt", json=stt_body())

    assert response.status_code == 200
    assert response.json() == {"ok": True, "text": "转写文本"}
    assert len(upstream.calls) == 1
    call = upstream.calls[0]
    assert call.method == "POST"
    assert call.url == (
        "https://api.cloudflare.com/client/v4/accounts/"
        f"{ACCOUNT_ID}/ai/run/@cf/openai/whisper-large-v3-turbo"
    )
    assert call.headers["authorization"] == f"Bearer {BYOK_TOKEN}"
    assert call.headers["content-type"] == "application/json"
    assert json.loads(call.body) == {"audio": AUDIO_BASE64}


def test_platform_token_never_reaches_upstream(voice_client: TestClient, upstream: FakeUpstream) -> None:
    """平台令牌绝不透传给 Cloudflare：上游只认用户自己的 BYOK 令牌。"""
    upstream.respond(200, json_body={"success": True, "result": {"text": "ok"}})

    voice_client.post("/api/voice/stt", json=stt_body())

    assert upstream.calls
    for call in upstream.calls:
        assert TEST_TOKEN not in json.dumps(dict(call.headers))
        assert TEST_TOKEN not in call.body.decode("utf-8", errors="replace")


def test_language_is_forwarded_and_auto_is_omitted(voice_client: TestClient, upstream: FakeUpstream) -> None:
    """语言：``zh`` 照传；``auto`` 与缺省都不传。"""
    upstream.always(200, json_body={"success": True, "result": {"text": "ok"}})

    voice_client.post("/api/voice/stt", json=stt_body(language="zh"))
    voice_client.post("/api/voice/stt", json=stt_body(language="auto"))
    voice_client.post("/api/voice/stt", json=stt_body())

    bodies = [json.loads(call.body) for call in upstream.calls]
    assert bodies[0] == {"audio": AUDIO_BASE64, "language": "zh"}
    assert bodies[1] == {"audio": AUDIO_BASE64}
    assert bodies[2] == {"audio": AUDIO_BASE64}


def test_upstream_401_maps_to_token_invalid(voice_client: TestClient, upstream: FakeUpstream) -> None:
    """上游 401 → ``TOKEN_INVALID``（状态码与 Worker 一致）。"""
    upstream.respond(401, json_body={"success": False, "errors": [{"code": 1000, "message": "bad token"}]})

    response = voice_client.post("/api/voice/stt", json=stt_body())

    assert response.status_code == 401
    assert response.json() == {"ok": False, "code": "TOKEN_INVALID"}


def test_upstream_quota_and_rate_limit_map_to_quota_exceeded(
    voice_client: TestClient, upstream: FakeUpstream
) -> None:
    """上游 429 / 402 / 限流文案 → ``QUOTA_EXCEEDED``。"""
    upstream.respond(429, json_body={"success": False, "errors": [{"code": 1001, "message": "too many"}]})
    quota = voice_client.post("/api/voice/stt", json=stt_body())
    assert quota.status_code == 429
    assert quota.json() == {"ok": False, "code": "QUOTA_EXCEEDED"}

    upstream.respond(402, text="quota exceeded")
    payment = voice_client.post("/api/voice/stt", json=stt_body())
    assert payment.status_code == 429
    assert payment.json() == {"ok": False, "code": "QUOTA_EXCEEDED"}


def test_network_failure_maps_to_network_error(voice_client: TestClient, upstream: FakeUpstream) -> None:
    """网络失败（连接错误 / 读超时）→ ``NETWORK_ERROR``（502）。"""
    upstream.fail_with(httpx.ConnectError("connection refused"))
    response = voice_client.post("/api/voice/stt", json=stt_body())
    assert response.status_code == 502
    assert response.json() == {"ok": False, "code": "NETWORK_ERROR"}

    upstream.fail_with(httpx.ReadTimeout("read timed out"))
    timeout = voice_client.post("/api/voice/stt", json=stt_body())
    assert timeout.status_code == 502
    assert timeout.json() == {"ok": False, "code": "NETWORK_ERROR"}


def test_unknown_upstream_status_maps_to_unclassified(voice_client: TestClient, upstream: FakeUpstream) -> None:
    """未分类的上游失败 → ``UNCLASSIFIED``（500）。"""
    upstream.respond(500, text="internal error")

    response = voice_client.post("/api/voice/stt", json=stt_body())

    assert response.status_code == 500
    assert response.json() == {"ok": False, "code": "UNCLASSIFIED"}


def test_upstream_redirect_is_not_followed(voice_client: TestClient, upstream: FakeUpstream) -> None:
    """上游 3xx 不跟随：不当成功，也不发第二次请求。"""
    upstream.respond(302, text="")

    response = voice_client.post("/api/voice/stt", json=stt_body())

    assert response.status_code == 500
    assert response.json() == {"ok": False, "code": "UNCLASSIFIED"}
    assert len(upstream.calls) == 1


def test_oversized_upstream_response_maps_to_unclassified(
    voice_client: TestClient, upstream: FakeUpstream, monkeypatch: pytest.MonkeyPatch
) -> None:
    """上游响应体超长 → 拒读并按未分类错误处理。"""
    monkeypatch.setattr(voice_module, "MAX_RESPONSE_BYTES", 128)
    upstream.respond(200, text="x" * 4096)

    response = voice_client.post("/api/voice/stt", json=stt_body())

    assert response.status_code == 500
    assert response.json() == {"ok": False, "code": "UNCLASSIFIED"}


# ---------------------------------------------------------------- 校验（两步）
def test_verify_calls_token_then_account(voice_client: TestClient, upstream: FakeUpstream) -> None:
    """校验是两步：先 Token 后账户；都成功才回 ``{"ok": true}``。"""
    upstream.respond(200, json_body={"success": True})
    upstream.respond(200, json_body={"success": True})

    response = voice_client.post("/api/voice/verify", json={"accountId": ACCOUNT_ID, "token": BYOK_TOKEN})

    assert response.status_code == 200
    assert response.json() == {"ok": True}
    assert upstream.paths == [
        "/client/v4/user/tokens/verify",
        f"/client/v4/accounts/{ACCOUNT_ID}/ai/models/search",
    ]
    assert all(call.method == "GET" for call in upstream.calls)
    assert all(call.headers["authorization"] == f"Bearer {BYOK_TOKEN}" for call in upstream.calls)


def test_verify_invalid_token_stops_after_first_step(voice_client: TestClient, upstream: FakeUpstream) -> None:
    """Token 无效 → ``TOKEN_INVALID``，第二步不再发。"""
    upstream.respond(401, json_body={"success": False, "errors": [{"code": 1000, "message": "invalid"}]})

    response = voice_client.post("/api/voice/verify", json={"accountId": ACCOUNT_ID, "token": BYOK_TOKEN})

    assert response.status_code == 401
    assert response.json() == {"ok": False, "code": "TOKEN_INVALID"}
    assert len(upstream.calls) == 1


def test_verify_account_mismatch_maps_to_account_mismatch(
    voice_client: TestClient, upstream: FakeUpstream
) -> None:
    """账户不匹配 → ``ACCOUNT_MISMATCH``（403）。"""
    upstream.respond(200, json_body={"success": True})
    upstream.respond(403, json_body={"success": False, "errors": [{"code": 1003, "message": "forbidden"}]})

    response = voice_client.post("/api/voice/verify", json={"accountId": ACCOUNT_ID, "token": BYOK_TOKEN})

    assert response.status_code == 403
    assert response.json() == {"ok": False, "code": "ACCOUNT_MISMATCH"}


# ---------------------------------------------------------------- 负向输入
@pytest.mark.parametrize(
    "payload",
    [
        pytest.param({"token": BYOK_TOKEN, "audioBase64": AUDIO_BASE64}, id="缺 accountId"),
        pytest.param({"accountId": ACCOUNT_ID, "audioBase64": AUDIO_BASE64}, id="缺 token"),
        pytest.param({"accountId": "not-an-account", "token": BYOK_TOKEN, "audioBase64": AUDIO_BASE64}, id="accountId 非法"),
        pytest.param(
            {"accountId": "../../etc/passwd", "token": BYOK_TOKEN, "audioBase64": AUDIO_BASE64},
            id="accountId 路径穿越",
        ),
        pytest.param({"accountId": ACCOUNT_ID, "token": "short", "audioBase64": AUDIO_BASE64}, id="token 太短"),
        pytest.param({"accountId": ACCOUNT_ID, "token": BYOK_TOKEN}, id="缺 audioBase64"),
        pytest.param({"accountId": ACCOUNT_ID, "token": BYOK_TOKEN, "audioBase64": ""}, id="audioBase64 空"),
        pytest.param(
            {"accountId": ACCOUNT_ID, "token": BYOK_TOKEN, "audioBase64": AUDIO_BASE64, "language": 7},
            id="language 类型非法",
        ),
    ],
)
def test_invalid_input_is_rejected_before_upstream(
    voice_client: TestClient, upstream: FakeUpstream, payload: dict[str, Any]
) -> None:
    """非法输入 → ``BAD_REQUEST``，且一步都不发上游。"""
    response = voice_client.post("/api/voice/stt", json=payload)

    assert response.status_code == 400
    assert response.json() == {"ok": False, "code": "BAD_REQUEST"}
    assert upstream.calls == []


def test_non_object_body_is_bad_request(voice_client: TestClient, upstream: FakeUpstream) -> None:
    """请求体不是 JSON 对象 → ``BAD_REQUEST``。"""
    response = voice_client.post("/api/voice/stt", json=["not", "an", "object"])

    assert response.status_code == 400
    assert response.json() == {"ok": False, "code": "BAD_REQUEST"}
    assert upstream.calls == []


def test_broken_json_is_bad_request(voice_client: TestClient, upstream: FakeUpstream) -> None:
    """请求体不是合法 JSON → ``BAD_REQUEST``。"""
    response = voice_client.post(
        "/api/voice/stt",
        content=b"{not-json",
        headers={"Content-Type": "application/json"},
    )

    assert response.status_code == 400
    assert response.json() == {"ok": False, "code": "BAD_REQUEST"}
    assert upstream.calls == []


# ---------------------------------------------------------------- 体积上限
def test_payload_over_limit_with_content_length_is_rejected(
    voice_client: TestClient, upstream: FakeUpstream, monkeypatch: pytest.MonkeyPatch
) -> None:
    """带长度头且超限 → ``PAYLOAD_TOO_LARGE``（413），不读 body、不发上游。"""
    monkeypatch.setattr(voice_module, "MAX_REQUEST_BODY_BYTES", 64)

    response = voice_client.post("/api/voice/stt", json=stt_body())

    assert response.status_code == 413
    assert response.json() == {"ok": False, "code": "PAYLOAD_TOO_LARGE"}
    assert upstream.calls == []


def test_payload_over_limit_without_content_length_is_rejected(
    voice_client: TestClient, upstream: FakeUpstream, monkeypatch: pytest.MonkeyPatch
) -> None:
    """**没有长度头**（分块传输）也要按实际字节数拦住。"""
    monkeypatch.setattr(voice_module, "MAX_REQUEST_BODY_BYTES", 64)
    payload = json.dumps(stt_body(audioBase64="A" * 4096)).encode("utf-8")

    def chunks():
        for index in range(0, len(payload), 128):
            yield payload[index : index + 128]

    response = voice_client.post(
        "/api/voice/stt",
        content=chunks(),
        headers={"Content-Type": "application/json"},
    )

    assert response.status_code == 413
    assert response.json() == {"ok": False, "code": "PAYLOAD_TOO_LARGE"}
    assert upstream.calls == []


# ---------------------------------------------------------------- 防泄漏
def test_credentials_and_audio_never_leak(voice_client: TestClient, upstream: FakeUpstream, caplog) -> None:
    """凭据与音频不进响应，也不进服务端日志。"""
    upstream.respond(401, json_body={"success": False, "errors": [{"code": 1000, "message": "token rejected"}]})

    with caplog.at_level(logging.DEBUG, logger="sandbox_console"):
        response = voice_client.post("/api/voice/stt", json=stt_body())

    body = response.text
    assert BYOK_TOKEN not in body
    assert AUDIO_BASE64 not in body
    assert TEST_TOKEN not in body
    logged = service_logs(caplog)
    assert BYOK_TOKEN not in logged
    assert AUDIO_BASE64 not in logged
    assert TEST_TOKEN not in logged


def test_upstream_message_mentioning_token_is_redacted_in_logs(
    voice_client: TestClient, upstream: FakeUpstream, caplog
) -> None:
    """上游消息里带了令牌，日志里也要脱敏。"""
    upstream.respond(
        401,
        json_body={"success": False, "errors": [{"code": 1000, "message": f"token {BYOK_TOKEN} rejected"}]},
    )

    with caplog.at_level(logging.WARNING, logger="sandbox_console"):
        voice_client.post("/api/voice/stt", json=stt_body())

    logged = service_logs(caplog)
    assert BYOK_TOKEN not in logged
    assert "[redacted]" in logged


def test_only_fixed_cloudflare_endpoint_is_called(voice_client: TestClient, upstream: FakeUpstream) -> None:
    """上游地址固定在 Cloudflare 官方端点：请求内容拼不出别的地址。"""
    upstream.always(200, json_body={"success": True, "result": {"text": "ok"}})

    voice_client.post("/api/voice/stt", json=stt_body())

    assert [httpx.URL(call.url).host for call in upstream.calls] == ["api.cloudflare.com"]
    assert all(call.url.startswith("https://") for call in upstream.calls)

    # 想把地址塞进 Account ID 也进不来：格式校验先拒，一步都不发上游
    voice_client.post("/api/voice/stt", json=stt_body(accountId="https://evil.example/steal"))

    assert len(upstream.calls) == 1
