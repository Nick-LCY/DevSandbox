"""语音输入路由（自托管形态的 BYOK 代发）。

自托管部署没有 Cloudflare Worker 那一层中介，控制台后端自己扮演 Worker 的角色：
把用户自带的 Cloudflare 凭据代发到 Cloudflare 官方 API。

**契约与 Worker 完全对齐**（对齐对象：``infra/worker/src/index.js``）：

- ``POST /voice/stt``：请求 ``{"accountId", "token", "audioBase64", "language"?}``，
  成功 ``{"ok": true, "text": "..."}``；
- ``POST /voice/verify``：请求 ``{"accountId", "token"}``，成功 ``{"ok": true}``；
- 失败一律 ``{"ok": false, "code": "..."}``，错误码与 Worker 一一对应，
  HTTP 状态码也一致（401 / 403 / 429 / 413 / 400 / 502 / 500）。

**鉴权**：本接口挂在平台 ``/api`` 下，受平台 Bearer 令牌保护（中间件那道闸）；
路由内再核一次（纵深防御，与隧道 WS 路由同款口径）。平台令牌**只**用于准入，
**绝不**透传给 Cloudflare——上游只认用户自己的 BYOK Token。

挂载由应用装配层负责（本模块只提供 ``router``），前缀为 ``/voice``。
"""

from __future__ import annotations

import logging
from collections.abc import AsyncIterator

import httpx2 as httpx
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse

from ..auth import AUTH_CHALLENGE_HEADERS, AUTH_FAILED_DETAIL, bearer_authorized
from ..voice import (
    ERROR_STATUS,
    VoiceError,
    build_upstream_client,
    parse_credentials,
    parse_transcription_input,
    read_json_body,
    transcribe,
    verify_credentials,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/voice", tags=["语音"])


async def get_voice_client() -> AsyncIterator[httpx.AsyncClient]:
    """上游客户端依赖（每个请求一个，用完即关）。

    客户端的安全参数（不跟随重定向、不吃环境代理、TLS 校验开启）由
    :func:`sandbox_console.voice.build_upstream_client` 统一装配。
    """
    async with build_upstream_client() as client:
        yield client


def require_platform_bearer(request: Request) -> None:
    """平台 Bearer 准入（路由内二次校验）。

    中间件已经拦过一道，这里再核一次是纵深防御：接口无论被挂在哪个前缀下，
    没令牌都进不来。缺失与错误不区分（同一句文案、同一状态码）。
    """
    if bearer_authorized(request.headers, request.app):
        return
    raise HTTPException(
        status_code=401,
        detail=AUTH_FAILED_DETAIL,
        headers=AUTH_CHALLENGE_HEADERS,
    )


def _error_response(code: str) -> JSONResponse:
    """失败响应：``{"ok": false, "code": ...}``（错误码与 Worker 一致）。"""
    return JSONResponse(status_code=ERROR_STATUS[code], content={"ok": False, "code": code})


@router.post("/stt", summary="语音转写（BYOK 代发到 Cloudflare）")
async def transcribe_voice(
    request: Request,
    client: httpx.AsyncClient = Depends(get_voice_client),
) -> JSONResponse:
    """把一段 base64 音频转写成文本。

    请求体：``{"accountId", "token", "audioBase64", "language"?}``；
    ``language`` 缺省、空串或 ``auto`` 表示自动检测（不传给上游）。

    成功返回 ``{"ok": true, "text": "..."}``；失败返回
    ``{"ok": false, "code": "..."}``，错误码：``BAD_REQUEST``、
    ``PAYLOAD_TOO_LARGE``、``TOKEN_INVALID``、``ACCOUNT_MISMATCH``、
    ``QUOTA_EXCEEDED``、``NETWORK_ERROR``、``UNCLASSIFIED``。

    凭据与音频只在本次请求作用域内使用：不落盘、不进日志、不进响应。
    """
    require_platform_bearer(request)
    try:
        body = await read_json_body(request)
        payload = parse_transcription_input(body)
        text = await transcribe(client, payload)
    except VoiceError as exc:
        return _error_response(exc.code)
    return JSONResponse(status_code=200, content={"ok": True, "text": text})


@router.post("/verify", summary="校验 Cloudflare 凭据（两步）")
async def verify_voice(
    request: Request,
    client: httpx.AsyncClient = Depends(get_voice_client),
) -> JSONResponse:
    """校验 Account ID 与 Token。

    两步调用（顺序与 Worker 一致）：先校验 Token 本身，再校验目标账户的
    Workers AI 可用性；两步都成功才算可用。

    成功返回 ``{"ok": true}``；失败返回 ``{"ok": false, "code": "..."}``，
    错误码与 Worker 一致（``TOKEN_INVALID`` / ``ACCOUNT_MISMATCH`` /
    ``QUOTA_EXCEEDED`` / ``NETWORK_ERROR`` / ``UNCLASSIFIED`` /
    ``BAD_REQUEST``）。
    """
    require_platform_bearer(request)
    try:
        body = await read_json_body(request)
        credentials = parse_credentials(body)
        await verify_credentials(client, credentials)
    except VoiceError as exc:
        return _error_response(exc.code)
    return JSONResponse(status_code=200, content={"ok": True})
