from __future__ import annotations

import asyncio
from pathlib import Path

from fastapi.testclient import TestClient
import pytest
from sandbox_platform import PlatformConfig

from sandbox_console import app as app_module
from sandbox_console.auth import read_token, resolve_instance_token, token_file_path
from sandbox_console.deps import _scan_instance_cache
from sandbox_console.sessions import sessions_dir
from sandbox_console.templates import templates_dir


@pytest.fixture
def bound_config(tmp_path: Path) -> PlatformConfig:
    return PlatformConfig(
        home=tmp_path / "root-managed-home",
        instance_id="a" * 30,
        deployer_uid=1000,
        service_uid=1001,
        host_state=tmp_path / "host-state",
    )


def test_instance_writable_data_uses_service_home(bound_config: PlatformConfig) -> None:
    assert bound_config.service_home == bound_config.home / "console"
    assert token_file_path(bound_config) == bound_config.service_home / "console-token.json"
    assert templates_dir(bound_config) == bound_config.service_home / "templates"
    assert sessions_dir(bound_config) == bound_config.service_home / "terminal-sessions"


def test_instance_token_ignores_shared_environment_and_persists(
    bound_config: PlatformConfig, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("SANDBOX_CONSOLE_TOKEN", "shared-env-secret")

    first = resolve_instance_token(bound_config)
    second = resolve_instance_token(bound_config)

    assert read_token(bound_config).token == first.token
    assert first.injected is False
    assert first.path == token_file_path(bound_config)
    assert first.token != "shared-env-secret"
    assert second.token == first.token


def test_bound_instances_reject_each_others_api_tokens(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("SANDBOX_CONSOLE_TOKEN", "shared-env-secret")
    configs = [
        PlatformConfig(
            home=tmp_path / name,
            instance_id=instance_id,
            deployer_uid=1000 + index,
            service_uid=2000 + index,
            host_state=tmp_path / "host-state",
        )
        for index, (name, instance_id) in enumerate((("one", "a" * 30), ("two", "b" * 30)))
    ]
    tokens = []
    clients = []
    for config in configs:
        config.service_home.mkdir(parents=True)
        token = resolve_instance_token(config).token
        app = app_module.create_app(config=config)
        app.state.console_token = token
        clients.append(TestClient(app))
        tokens.append(token)

    assert tokens[0] != tokens[1]
    assert tokens[0] != "shared-env-secret"
    assert clients[0].get("/api/__auth_probe", headers={"Authorization": f"Bearer {tokens[0]}"}).status_code == 404
    assert clients[0].get("/api/__auth_probe", headers={"Authorization": f"Bearer {tokens[1]}"}).status_code == 401
    assert clients[1].get("/api/__auth_probe", headers={"Authorization": f"Bearer {tokens[1]}"}).status_code == 404
    assert clients[1].get("/api/__auth_probe", headers={"Authorization": f"Bearer {tokens[0]}"}).status_code == 401


def test_bound_cache_scanner_uses_root_cache_rpc(
    bound_config: PlatformConfig, monkeypatch: pytest.MonkeyPatch
) -> None:
    from sandbox_platform._root_rpc import RootClient

    expected = {
        "generated_at": "2026-12-16T12:00:00Z",
        "images": [{
            "repo": "example/image", "tags": ["stable"], "digest": "sha256:" + "c" * 64,
            "total_size_bytes": 123, "cached_at": "2026-12-16T11:00:00Z",
        }],
        "total_files": 2,
        "blob_files": 1,
        "skipped_files": 0,
    }
    calls = []

    def call(self, op: str, payload: dict[str, object]) -> dict[str, object]:
        calls.append((op, payload))
        return expected

    monkeypatch.setattr(RootClient, "call", call)
    result = _scan_instance_cache(bound_config).scan()

    assert calls == [("cache.list_images", {})]
    assert result.generated_at == expected["generated_at"]
    assert result.images[0].tags == ("stable",)
    assert result.total_files == 2


def test_bound_lifespan_does_not_create_root_runtime_directories(
    bound_config: PlatformConfig, monkeypatch: pytest.MonkeyPatch
) -> None:
    bound_config.home.mkdir()
    bound_config.home.chmod(0o711)
    bound_config.service_home.mkdir(mode=0o700)
    app = app_module.create_app(config=bound_config)
    app.state.sandbox_service = object()

    def forbidden_runtime_setup(self) -> None:
        raise AssertionError("bound service must not initialize root-managed runtime paths")

    class Manager:
        def __init__(self, *args, **kwargs) -> None:
            pass

        def close_all(self) -> None:
            pass

    monkeypatch.setattr(PlatformConfig, "ensure_directories", forbidden_runtime_setup)
    monkeypatch.setattr(app_module, "ensure_cache_token", lambda config: None)
    monkeypatch.setattr(app_module, "prepare_sessions_dir", lambda config: config.service_home)
    monkeypatch.setattr(app_module, "prepare_templates_dir", lambda config: config.service_home)
    monkeypatch.setattr(app_module, "ensure_builtin_templates", lambda config: [])
    monkeypatch.setattr(app_module, "purge_leftover_sessions", lambda *args, **kwargs: [])
    monkeypatch.setattr(app_module, "_purge_leftover_forwards", lambda service: None)
    monkeypatch.setattr(app_module, "TerminalSessionManager", Manager)
    monkeypatch.setattr(app_module, "FileTransferManager", lambda **kwargs: object())

    async def run_lifespan() -> None:
        async with app.router.lifespan_context(app):
            assert app.state.console_token
            assert not (bound_config.home / "sandboxes").exists()
            assert not (bound_config.home / "locks").exists()
            assert not (bound_config.home / "tmp").exists()

    asyncio.run(run_lifespan())


def test_default_app_requires_root_published_binding(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def reject_unbound() -> PlatformConfig:
        raise RuntimeError("no registered instance")

    monkeypatch.setattr(app_module, "_default_platform_config", reject_unbound)
    with pytest.raises(RuntimeError, match="no registered instance"):
        app_module.create_app()


def test_injected_app_config_remains_supported(bound_config: PlatformConfig) -> None:
    app = app_module.create_app(config=bound_config)
    assert app.state.platform_config is bound_config
