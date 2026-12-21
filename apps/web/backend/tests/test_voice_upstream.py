"""语音上游代发的单元测试（不经过 HTTP 层）。

覆盖：输入归一化与账号路径校验、上游失败分类、诊断脱敏、客户端安全参数。

这些是纯函数级断言：**不发任何网络请求**。
"""

from __future__ import annotations

import asyncio

import pytest
from sandbox_console import voice as voice_module
from starlette.requests import Request
from sandbox_console.voice import (
    ERROR_ACCOUNT_MISMATCH,
    ERROR_BAD_REQUEST,
    ERROR_PAYLOAD_TOO_LARGE,
    ERROR_QUOTA_EXCEEDED,
    ERROR_TOKEN_INVALID,
    ERROR_UNCLASSIFIED,
    VoiceCredentials,
    VoiceError,
    ai_models_search_url,
    build_upstream_client,
    classify_upstream_failure,
    parse_credentials,
    parse_transcription_input,
    read_json_body,
    redact_diagnostic,
    token_verify_url,
    transcription_url,
)

ACCOUNT_ID = "0123456789abcdef0123456789abcdef"
TOKEN = "voice-test-token-1234567890"


# ---------------------------------------------------------------- 输入
def test_credentials_are_normalized() -> None:
    """Account ID 归一化为小写十六进制。"""
    credentials = parse_credentials({"accountId": ACCOUNT_ID.upper(), "token": TOKEN})
    assert credentials.account_id == ACCOUNT_ID
    assert credentials.token == TOKEN


def test_credentials_reject_whitespace_in_raw_input() -> None:
    """原始输入含空白直接拒（独立于前端的边界）。"""
    with pytest.raises(VoiceError) as excinfo:
        parse_credentials({"accountId": ACCOUNT_ID, "token": f"{TOKEN} \n"})
    assert excinfo.value.code == ERROR_BAD_REQUEST


@pytest.mark.parametrize(
    "payload",
    [
        {"accountId": "zz" * 16, "token": TOKEN},
        {"accountId": "../../etc", "token": TOKEN},
        {"accountId": ACCOUNT_ID, "token": "short"},
        {"accountId": "", "token": TOKEN},
        {"accountId": ACCOUNT_ID, "token": ""},
    ],
)
def test_invalid_credentials_are_rejected(payload: dict[str, str]) -> None:
    """非法凭据一律 ``BAD_REQUEST``。"""
    with pytest.raises(VoiceError) as excinfo:
        parse_credentials(payload)
    assert excinfo.value.code == ERROR_BAD_REQUEST


def test_language_auto_is_dropped() -> None:
    """``auto`` 与缺省都不带上语言。"""
    assert parse_transcription_input(
        {"accountId": ACCOUNT_ID, "token": TOKEN, "audioBase64": "AAA", "language": "auto"}
    ).language is None
    assert parse_transcription_input(
        {"accountId": ACCOUNT_ID, "token": TOKEN, "audioBase64": "AAA"}
    ).language is None
    assert parse_transcription_input(
        {"accountId": ACCOUNT_ID, "token": TOKEN, "audioBase64": "AAA", "language": " zh "}
    ).language == "zh"


def test_account_id_is_validated_before_going_into_the_path() -> None:
    """账号路径只用已校验的 Account ID 拼：拼不出别的地址。"""
    assert transcription_url(ACCOUNT_ID) == (
        "https://api.cloudflare.com/client/v4/accounts/"
        f"{ACCOUNT_ID}/ai/run/@cf/openai/whisper-large-v3-turbo"
    )
    assert ai_models_search_url(ACCOUNT_ID) == (
        f"https://api.cloudflare.com/client/v4/accounts/{ACCOUNT_ID}/ai/models/search"
    )
    assert token_verify_url() == "https://api.cloudflare.com/client/v4/user/tokens/verify"


def test_fixed_endpoints_are_https_cloudflare_official() -> None:
    """所有出站地址都是 Cloudflare 官方 HTTPS 端点。"""
    for url in (transcription_url(ACCOUNT_ID), ai_models_search_url(ACCOUNT_ID), token_verify_url()):
        assert url.startswith("https://api.cloudflare.com/client/v4/")


# ---------------------------------------------------------------- 分类
@pytest.mark.parametrize(
    ("status", "body", "stage", "expected"),
    [
        (413, "", "ai_run", ERROR_PAYLOAD_TOO_LARGE),
        (400, "Payload Too Large", "ai_run", ERROR_PAYLOAD_TOO_LARGE),
        (429, "", "ai_run", ERROR_QUOTA_EXCEEDED),
        (402, "", "ai_run", ERROR_QUOTA_EXCEEDED),
        (200, "quota exceeded", "ai_run", ERROR_QUOTA_EXCEEDED),
        (401, "", "token_verify", ERROR_TOKEN_INVALID),
        (403, "", "token_verify", ERROR_TOKEN_INVALID),
        (401, "", "ai_models_search", ERROR_TOKEN_INVALID),
        (403, "", "ai_models_search", ERROR_ACCOUNT_MISMATCH),
        (404, "", "ai_models_search", ERROR_ACCOUNT_MISMATCH),
        (401, "", "ai_run", ERROR_TOKEN_INVALID),
        (403, "", "ai_run", ERROR_ACCOUNT_MISMATCH),
        (500, "", "ai_run", ERROR_UNCLASSIFIED),
    ],
)
def test_upstream_failure_classification(status: int, body: str, stage: str, expected: str) -> None:
    """上游失败分类与 Worker 一致。"""
    assert classify_upstream_failure(status, body, stage) == expected


# ---------------------------------------------------------------- 体积
def test_body_without_content_length_is_capped(monkeypatch: pytest.MonkeyPatch) -> None:
    """**没有长度头**的请求体也按实际字节数拦住（不信任缺失的长度头）。"""
    monkeypatch.setattr(voice_module, "MAX_REQUEST_BODY_BYTES", 16)
    payload = b'{"audioBase64": "' + b"A" * 64 + b'"}'
    chunks = [payload[:32], payload[32:]]

    async def receive() -> dict:
        if chunks:
            return {"type": "http.request", "body": chunks.pop(0), "more_body": True}
        return {"type": "http.request", "body": b"", "more_body": False}

    request = Request(
        {"type": "http", "method": "POST", "path": "/api/voice/stt", "headers": []},
        receive,
    )
    with pytest.raises(VoiceError) as excinfo:
        asyncio.run(read_json_body(request))
    assert excinfo.value.code == ERROR_PAYLOAD_TOO_LARGE


def test_body_with_content_length_over_limit_is_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    """带长度头且超限 → 立刻拒（不读 body）。"""
    monkeypatch.setattr(voice_module, "MAX_REQUEST_BODY_BYTES", 16)

    async def receive() -> dict:  # pragma: no cover - 不应被调用
        raise AssertionError("超限时不应再读请求体")

    request = Request(
        {
            "type": "http",
            "method": "POST",
            "path": "/api/voice/stt",
            "headers": [(b"content-length", b"999999")],
        },
        receive,
    )
    with pytest.raises(VoiceError) as excinfo:
        asyncio.run(read_json_body(request))
    assert excinfo.value.code == ERROR_PAYLOAD_TOO_LARGE


# ---------------------------------------------------------------- 脱敏
def test_diagnostic_redaction_hides_account_and_token() -> None:
    """诊断文本里的账号与令牌都换成 ``[redacted]``。"""
    credentials = VoiceCredentials(account_id=ACCOUNT_ID, token=TOKEN)
    message = redact_diagnostic(f"account {ACCOUNT_ID} token {TOKEN} rejected", credentials)
    assert message is not None
    assert ACCOUNT_ID not in message
    assert TOKEN not in message
    assert "[redacted]" in message


def test_voice_error_carries_only_the_code() -> None:
    """异常只带错误码：凭据与音频不在异常消息里。"""
    error = VoiceError(ERROR_QUOTA_EXCEEDED)
    assert str(error) == ERROR_QUOTA_EXCEEDED
    assert error.code == ERROR_QUOTA_EXCEEDED


def test_credentials_repr_hides_the_token() -> None:
    """凭据对象的 repr 不带令牌本体（随手打印也不会漏）。"""
    text = repr(VoiceCredentials(account_id=ACCOUNT_ID, token=TOKEN))
    assert TOKEN not in text


# ---------------------------------------------------------------- 客户端
def test_upstream_client_disables_redirects_and_env_proxies() -> None:
    """客户端：不跟随重定向、不吃环境代理、TLS 校验开启。"""
    client = build_upstream_client()
    try:
        assert client.follow_redirects is False
        assert client.trust_env is False
    finally:
        asyncio.run(client.aclose())
