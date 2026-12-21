"""语音输入的上游代发（自托管形态）。

自托管部署没有 Cloudflare Worker 那一层中介：控制台后端自己扮演 Worker 的角色，
把用户自带的 Cloudflare 凭据（BYOK）代发到 Cloudflare 官方 API。

**与 Worker 完全对齐的契约**（对齐对象：``infra/worker/src/index.js``）：

- 请求体：``{"accountId": ..., "token": ..., "audioBase64": ...}``（``language`` 可选）；
- 成功响应：``{"ok": true, "text": "..."}``（``/verify`` 只有 ``{"ok": true}``）；
- 失败响应：``{"ok": false, "code": "..."}``，错误码与 Worker 一一对应；
- 上游地址固定为 ``https://api.cloudflare.com/client/v4``：**调用方给不了地址**，
  请求体里的任何字段都拼不进 URL。

安全边界（这一层是「用户凭据出站」的关口，规矩要比一般代理严）：

- **只向固定端点发**：地址、模型、路径全在本模块常量里；Account ID 先过格式
  校验（32 位十六进制）再进路径，路径穿越与拼接注入都不成立。
- **不跟随重定向、不吃环境代理**：``follow_redirects=False``、``trust_env=False``、
  ``proxy=None``——上游即便回 3xx 也只当普通响应处理，宿主环境的 ``HTTPS_PROXY``
  之类也进不来。
- **只透传用户自己的 Token**：平台访问令牌（控制台 Bearer）**绝不**出站。
- **凭据与音频不留痕**：令牌与音频只活在请求作用域内；日志、异常与响应里
  只有错误码和脱敏后的诊断信息。
- **体积有上限**：请求体 100 MB（与 Worker 一致）；读 body 时按**实际字节数**
  兜底（不信任 ``Content-Length``，没有这个头也要拦）；上游响应体同样限长。
"""

from __future__ import annotations

import json
import logging
import re
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import quote

import httpx2 as httpx

logger = logging.getLogger(__name__)

# ---------------------------------------------------------------- 固定上游
# Cloudflare 官方 API 根：**唯一**出站基址，不可被请求内容影响
UPSTREAM_BASE = "https://api.cloudflare.com/client/v4"
# 转写模型固定（与 Worker 一致）
WHISPER_MODEL = "@cf/openai/whisper-large-v3-turbo"

# ---------------------------------------------------------------- 体积与超时
# 请求体上限：与 Worker 的 100 MB 一致（含 base64 音频与 JSON 包装）
MAX_REQUEST_BODY_BYTES = 100 * 1024 * 1024
# 上游响应体上限：转写文本与错误体都很小，1 MB 足够；超了按未分类错误处理
MAX_RESPONSE_BYTES = 1024 * 1024
# 连接超时：上游握手不该拖很久
UPSTREAM_CONNECT_TIMEOUT = 10.0
# 读超时：长音频转写可能偏慢，但必须有上限，不能无限挂着
UPSTREAM_READ_TIMEOUT = 120.0
# 写超时：上传大音频可能偏慢
UPSTREAM_WRITE_TIMEOUT = 120.0
# 连接池等待超时
UPSTREAM_POOL_TIMEOUT = 10.0

# ---------------------------------------------------------------- 错误码
# 错误码与 HTTP 状态码的映射**与 Worker 完全一致**（前端按错误码出文案）
ERROR_TOKEN_INVALID = "TOKEN_INVALID"
ERROR_ACCOUNT_MISMATCH = "ACCOUNT_MISMATCH"
ERROR_QUOTA_EXCEEDED = "QUOTA_EXCEEDED"
ERROR_PAYLOAD_TOO_LARGE = "PAYLOAD_TOO_LARGE"
ERROR_NETWORK_ERROR = "NETWORK_ERROR"
ERROR_UNCLASSIFIED = "UNCLASSIFIED"
ERROR_BAD_REQUEST = "BAD_REQUEST"

#: 错误码 → HTTP 状态码
ERROR_STATUS: dict[str, int] = {
    ERROR_TOKEN_INVALID: 401,
    ERROR_ACCOUNT_MISMATCH: 403,
    ERROR_QUOTA_EXCEEDED: 429,
    ERROR_PAYLOAD_TOO_LARGE: 413,
    ERROR_NETWORK_ERROR: 502,
    ERROR_BAD_REQUEST: 400,
    ERROR_UNCLASSIFIED: 500,
}

# 诊断文本（脱敏后）的日志长度上限
MAX_DIAGNOSTIC_CHARS = 200

# ---------------------------------------------------------------- 凭据格式
# Account ID：32 位十六进制（Cloudflare 的固定形态）
ACCOUNT_ID_PATTERN = re.compile(r"^[0-9a-f]{32}$")
# Token 最小长度（与 Worker 一致：太短的令牌没有意义）
MIN_TOKEN_LENGTH = 20
# 空白字符（判定「原始输入含空白」用）
WHITESPACE_PATTERN = re.compile(r"\s")


class VoiceError(Exception):
    """语音接口的失败：**只带错误码**。

    异常消息就是错误码本身：凭据、音频、上游响应原文都不进异常，
    异常回溯里也就不会带出敏感内容。
    """

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


@dataclass(frozen=True)
class VoiceCredentials:
    """一次请求用的 BYOK 凭据。

    ``token`` 的 ``repr`` 被关掉：随手打印这个对象也不会带出令牌本体。
    """

    account_id: str
    token: str = field(repr=False)


@dataclass(frozen=True)
class TranscriptionRequest:
    """一次转写请求的输入（已归一化）。"""

    credentials: VoiceCredentials
    audio_base64: str = field(repr=False)
    language: str | None = None


def build_upstream_client() -> httpx.AsyncClient:
    """装配上游客户端。

    这一层的三道「不许」都落在构造参数上：

    - ``follow_redirects=False``：上游 3xx 不跟随（避免被重定向到别处）；
    - ``trust_env=False`` + ``proxy=None``：不吃环境变量里的代理设置，
      宿主环境改不了出站走向；
    - ``verify=True``：TLS 证书校验保持开启。
    """
    timeout = httpx.Timeout(
        connect=UPSTREAM_CONNECT_TIMEOUT,
        read=UPSTREAM_READ_TIMEOUT,
        write=UPSTREAM_WRITE_TIMEOUT,
        pool=UPSTREAM_POOL_TIMEOUT,
    )
    return httpx.AsyncClient(
        timeout=timeout,
        follow_redirects=False,
        trust_env=False,
        proxy=None,
        verify=True,
    )


# ---------------------------------------------------------------- 输入解析
def _normalize_credential(value: str) -> str:
    """去掉首尾空白与内部空白（粘贴时常见）。"""
    return WHITESPACE_PATTERN.sub("", value.strip())


def parse_credentials(body: dict[str, Any]) -> VoiceCredentials:
    """解析并校验 Account ID 与 Token。

    口径与 Worker 一致：归一化之后必须是 32 位十六进制 Account ID 与
    长度不少于 20 的 Token；**原始输入含空白直接拒**（前端发送前已归一化，
    这里是不依赖前端的独立边界）。
    """
    raw_account = body.get("accountId")
    raw_token = body.get("token")
    if not isinstance(raw_account, str) or not isinstance(raw_token, str):
        raise VoiceError(ERROR_BAD_REQUEST)
    if not raw_account.strip() or not raw_token.strip():
        raise VoiceError(ERROR_BAD_REQUEST)

    account_id = _normalize_credential(raw_account).lower()
    token = _normalize_credential(raw_token)
    if (
        WHITESPACE_PATTERN.search(raw_account)
        or WHITESPACE_PATTERN.search(raw_token)
        or not ACCOUNT_ID_PATTERN.match(account_id)
        or len(token) < MIN_TOKEN_LENGTH
    ):
        raise VoiceError(ERROR_BAD_REQUEST)
    return VoiceCredentials(account_id=account_id, token=token)


def parse_transcription_input(body: dict[str, Any]) -> TranscriptionRequest:
    """解析转写请求体。

    ``language`` 缺省、空串或 ``auto`` 都不传给上游（自动检测）；
    其它取值原样带上（前端只给 ``zh`` / ``en``）。
    """
    audio_base64 = body.get("audioBase64")
    if not isinstance(audio_base64, str) or not audio_base64.strip():
        raise VoiceError(ERROR_BAD_REQUEST)
    raw_language = body.get("language")
    if raw_language is not None and not isinstance(raw_language, str):
        raise VoiceError(ERROR_BAD_REQUEST)

    credentials = parse_credentials(body)
    language = raw_language.strip() if isinstance(raw_language, str) else ""
    if not language or language.lower() == "auto":
        language = ""
    return TranscriptionRequest(
        credentials=credentials,
        audio_base64=audio_base64,
        language=language or None,
    )


async def read_json_body(request) -> dict[str, Any]:
    """读请求体并解析成 JSON 对象，**带体积上限**。

    两道体积闸：

    1. ``Content-Length`` 头存在且超限 → 立刻拒（省掉读 body 的开销）；
    2. 读的时候按**实际字节数**累加，超限就拒——**没有长度头也拦得住**
       （分块传输、伪造长度头都绕不过去）。
    """
    declared = request.headers.get("content-length")
    if declared:
        try:
            declared_bytes = int(declared)
        except ValueError:
            declared_bytes = None
        if declared_bytes is not None and declared_bytes > MAX_REQUEST_BODY_BYTES:
            raise VoiceError(ERROR_PAYLOAD_TOO_LARGE)

    buffer = bytearray()
    async for chunk in request.stream():
        buffer.extend(chunk)
        if len(buffer) > MAX_REQUEST_BODY_BYTES:
            raise VoiceError(ERROR_PAYLOAD_TOO_LARGE)

    try:
        payload = json.loads(buffer.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        raise VoiceError(ERROR_BAD_REQUEST) from None
    if not isinstance(payload, dict):
        raise VoiceError(ERROR_BAD_REQUEST)
    return payload


# ---------------------------------------------------------------- 上游请求
def transcription_url(account_id: str) -> str:
    """转写上游地址（固定路径 + 已校验的 Account ID）。"""
    return f"{UPSTREAM_BASE}/accounts/{quote(account_id, safe='')}/ai/run/{WHISPER_MODEL}"


def token_verify_url() -> str:
    """令牌校验上游地址。"""
    return f"{UPSTREAM_BASE}/user/tokens/verify"


def ai_models_search_url(account_id: str) -> str:
    """账户 Workers AI 可用性校验上游地址。"""
    return f"{UPSTREAM_BASE}/accounts/{quote(account_id, safe='')}/ai/models/search"


def _auth_headers(token: str) -> dict[str, str]:
    """上游认证头：**只有**用户自己的 Token，没有平台令牌。"""
    return {"Authorization": f"Bearer {token}"}


def _response_text_suggests_quota(text: str) -> bool:
    """响应文本是否指向配额 / 限流。"""
    lower = text.lower()
    return (
        "quota" in lower
        or "rate limit" in lower
        or "ratelimit" in lower
        or "too many requests" in lower
        or "throttl" in lower
        or "limit exceeded" in lower
        or "exceeded quota" in lower
    )


def _response_text_suggests_token_failure(text: str) -> bool:
    """响应文本是否指向凭据失效。"""
    lower = text.lower()
    return (
        "token" in lower
        or "authentication" in lower
        or "unauthorized" in lower
        or "invalid credential" in lower
        or "invalid request" in lower
    )


def classify_upstream_failure(status: int, body_text: str, stage: str) -> str:
    """把上游失败映射成错误码（口径与 Worker 一致）。

    ``stage`` 是失败发生的步骤（``token_verify`` / ``ai_models_search`` /
    ``ai_run``）：同一个状态码在不同步骤含义不同，账户归属类错误尤其如此。
    """
    if status == 413 or "payload too large" in body_text.lower():
        return ERROR_PAYLOAD_TOO_LARGE
    if status == 429 or status == 402 or _response_text_suggests_quota(body_text):
        return ERROR_QUOTA_EXCEEDED

    if stage == "token_verify" and status in (401, 403):
        return ERROR_TOKEN_INVALID
    if stage == "ai_models_search" and status == 401:
        return ERROR_TOKEN_INVALID
    if stage == "ai_models_search" and status in (403, 404):
        return ERROR_ACCOUNT_MISMATCH

    if stage == "token_verify" and _response_text_suggests_token_failure(body_text):
        return ERROR_TOKEN_INVALID

    if status == 401 or (status == 403 and _response_text_suggests_token_failure(body_text)):
        return ERROR_TOKEN_INVALID
    if status == 403 or (stage == "ai_run" and status == 404):
        return ERROR_ACCOUNT_MISMATCH
    return ERROR_UNCLASSIFIED


def _upstream_error_codes(value: Any) -> list[Any]:
    """上游错误码列表（只取代码，不取消息原文）。"""
    if not isinstance(value, dict):
        return []
    errors = value.get("errors")
    if not isinstance(errors, list):
        return []
    return [
        error.get("code")
        for error in errors
        if isinstance(error, dict)
        and isinstance(error.get("code"), (int, str))
    ]


def _upstream_error_message(value: Any) -> str | None:
    """上游错误消息（**只用于脱敏后的日志**，不进响应）。"""
    if not isinstance(value, dict):
        return None
    errors = value.get("errors")
    if not isinstance(errors, list):
        return None
    for error in errors:
        if isinstance(error, dict) and isinstance(error.get("message"), str):
            return error["message"]
    return None


def redact_diagnostic(value: str | None, credentials: VoiceCredentials) -> str | None:
    """把诊断文本里的 Account ID 与 Token 换成 ``[redacted]``。

    文本还会被截断：上游消息不进日志的长度上限，免得日志被撑大。
    """
    if not isinstance(value, str):
        return None
    secrets = [credentials.account_id, credentials.token]
    redacted = value
    for secret in sorted((s for s in secrets if s), key=len, reverse=True):
        redacted = redacted.replace(secret, "[redacted]")
    return redacted[:MAX_DIAGNOSTIC_CHARS]


def warn_upstream_failure(
    endpoint: str,
    code: str,
    stage: str,
    status: int | None,
    credentials: VoiceCredentials,
    upstream_message: str | None = None,
    upstream_codes: list[Any] | None = None,
) -> None:
    """记录一次上游失败。

    **只记**：端点、步骤、状态码、上游错误码与脱敏后的消息。
    令牌、音频、转写结果都不进日志。
    """
    logger.warning(
        "语音上游失败：endpoint=%s code=%s step=%s status=%s cf_errors=%s message=%s",
        endpoint,
        code,
        stage,
        status,
        upstream_codes or [],
        redact_diagnostic(upstream_message, credentials),
    )


# ---------------------------------------------------------------- 上游调用
async def _fetch_upstream(
    client: httpx.AsyncClient,
    method: str,
    url: str,
    headers: dict[str, str],
    stage: str,
    endpoint: str,
    credentials: VoiceCredentials,
    json_body: dict[str, Any] | None = None,
) -> str:
    """调一次上游，返回响应文本（JSON 解析在调用方做）。

    - 网络失败（连接、超时、协议错误）→ ``NETWORK_ERROR``；
    - 响应体超长 → ``UNCLASSIFIED``（不把超大响应体读进内存）；
    - 上游失败 → 按 :func:`classify_upstream_failure` 映射错误码。
    """
    try:
        async with client.stream(
            method,
            url,
            headers=headers,
            json=json_body,
        ) as response:
            status = response.status_code
            buffer = bytearray()
            async for chunk in response.aiter_bytes():
                buffer.extend(chunk)
                if len(buffer) > MAX_RESPONSE_BYTES:
                    raise VoiceError(ERROR_UNCLASSIFIED)
            body_text = buffer.decode("utf-8", errors="replace")
    except VoiceError:
        raise
    except httpx.HTTPError:
        # 连接失败、超时、协议错误都算「网络错误」：请求发不出去或没读完
        raise VoiceError(ERROR_NETWORK_ERROR) from None

    value: Any = None
    if body_text:
        try:
            value = json.loads(body_text)
        except json.JSONDecodeError:
            value = None

    envelope_failed = isinstance(value, dict) and value.get("success") is False
    # 2xx 之外（含 3xx）都算失败：上游重定向不跟随，也不当成功
    if not 200 <= status < 300 or envelope_failed:
        code = classify_upstream_failure(status, body_text, stage)
        warn_upstream_failure(
            endpoint,
            code,
            stage,
            status,
            credentials,
            upstream_message=_upstream_error_message(value),
            upstream_codes=_upstream_error_codes(value),
        )
        raise VoiceError(code)
    return body_text


async def transcribe(
    client: httpx.AsyncClient,
    request: TranscriptionRequest,
) -> str:
    """调上游做一次批量转写，返回转写文本。

    上游音频体形态与 Worker 一致：``{"audio": <base64>}``，需要时带 ``language``。
    """
    credentials = request.credentials
    body: dict[str, Any] = {"audio": request.audio_base64}
    if request.language:
        body["language"] = request.language

    body_text = await _fetch_upstream(
        client,
        "POST",
        transcription_url(credentials.account_id),
        {
            **_auth_headers(credentials.token),
            "Content-Type": "application/json",
        },
        "ai_run",
        "stt",
        credentials,
        json_body=body,
    )

    try:
        payload = json.loads(body_text) if body_text else None
    except json.JSONDecodeError:
        raise VoiceError(ERROR_UNCLASSIFIED) from None

    text: Any = None
    if isinstance(payload, dict):
        result = payload.get("result")
        if isinstance(result, dict):
            text = result.get("text")
        if text is None:
            text = payload.get("text")
    if not isinstance(text, str):
        raise VoiceError(ERROR_UNCLASSIFIED)
    return text


async def verify_credentials(
    client: httpx.AsyncClient,
    credentials: VoiceCredentials,
) -> None:
    """两步校验：先验 Token 本身，再验目标账户的 Workers AI 可用性。

    顺序与 Worker 一致（先 Token 后账户）：Token 无效时不该先撞账户接口，
    账户归属类错误的判定才立得住。
    """
    await _fetch_upstream(
        client,
        "GET",
        token_verify_url(),
        _auth_headers(credentials.token),
        "token_verify",
        "verify",
        credentials,
    )
    await _fetch_upstream(
        client,
        "GET",
        ai_models_search_url(credentials.account_id),
        _auth_headers(credentials.token),
        "ai_models_search",
        "verify",
        credentials,
    )
