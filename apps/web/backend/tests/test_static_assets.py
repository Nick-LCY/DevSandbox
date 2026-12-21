"""自托管静态前端路由的安全边界与缓存契约。

测试仅使用临时目录与 ASGI TestClient，不启动真实服务，不触碰真实部署目录。
"""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sandbox_platform import ConfigError, PlatformConfig

from sandbox_console import create_app
from sandbox_console.static_assets import (
    ASSET_CACHE_CONTROL,
    HOSTING_META_TAG,
    IMMUTABLE_CACHE_CONTROL,
    INDEX_CACHE_CONTROL,
    StaticSite,
)

from conftest import auth_headers


def _dist(tmp_path: Path) -> Path:
    """生成私有临时的最小 dist。"""
    root = tmp_path / "frontend" / "dist"
    root.mkdir(parents=True)
    (root / "index.html").write_text(
        '<!doctype html><html><head><title>Console</title></head><body></body></html>',
        encoding="utf-8",
    )
    assets = root / "assets"
    assets.mkdir()
    (assets / "index-AbCdEf012.js").write_text("console.log('ok')", encoding="utf-8")
    (assets / "runtime.js").write_text("console.log('runtime')", encoding="utf-8")
    (assets / "icon.svg").write_text("<svg xmlns='http://www.w3.org/2000/svg'/>", encoding="utf-8")
    for entry in root.rglob("*"):
        entry.chmod(0o555 if entry.is_dir() else 0o444)
    root.chmod(0o555)
    return root


def _client(root: Path | None, platform_home: Path, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    """构造真实应用；静态站点是否启用仅由环境变量决定。"""
    if root is None:
        monkeypatch.delenv("SANDBOX_CONSOLE_DIST", raising=False)
    else:
        monkeypatch.setenv("SANDBOX_CONSOLE_DIST", str(root))
    return TestClient(create_app(config=PlatformConfig.from_env()))


def test_empty_dist_env_keeps_pure_api_404(platform_home: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """未设置与空值都不挂静态路由，根路径维持 404。"""
    monkeypatch.delenv("SANDBOX_CONSOLE_DIST", raising=False)
    app = create_app(config=PlatformConfig.from_env())
    with TestClient(app) as client:
        assert client.get("/").status_code == 404
        assert client.get("/index.html").status_code == 404
        assert client.get("/assets/no.js").status_code == 404
    monkeypatch.setenv("SANDBOX_CONSOLE_DIST", "   ")
    with TestClient(create_app(config=PlatformConfig.from_env())) as client:
        assert client.get("/").status_code == 404


def test_anonymous_index_injects_one_meta_and_has_no_cache_and_frame_guards(
    platform_home: Path, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """入口页匿名可取、只注入一次形态标记，带 no-cache 与 clickjack 防护。"""
    root = _dist(tmp_path)
    with _client(root, platform_home, monkeypatch) as client:
        for path in ("/", "/index.html"):
            response = client.get(path)
            assert response.status_code == 200
            assert response.text.count(HOSTING_META_TAG) == 1
            assert response.headers["cache-control"] == INDEX_CACHE_CONTROL
            assert response.headers["x-content-type-options"] == "nosniff"
            assert response.headers["x-frame-options"] == "DENY"
            assert "frame-ancestors 'none'" in response.headers["content-security-policy"]
            assert "Bearer" not in response.text
            assert "token" not in response.text.lower()


def test_asset_mime_cache_and_svg_execution_policy(
    platform_home: Path, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """哈希 JS 长缓存、普通 JS 回源校验，SVG MIME 正确且不允许脚本运行。"""
    root = _dist(tmp_path)
    with _client(root, platform_home, monkeypatch) as client:
        hashed = client.get("/assets/index-AbCdEf012.js")
        assert hashed.status_code == 200
        assert hashed.headers["content-type"].startswith("text/javascript")
        assert hashed.headers["cache-control"] == IMMUTABLE_CACHE_CONTROL
        assert hashed.headers["x-content-type-options"] == "nosniff"
        plain = client.get("/assets/runtime.js")
        assert plain.headers["cache-control"] == ASSET_CACHE_CONTROL
        svg = client.get("/assets/icon.svg")
        assert svg.headers["content-type"] == "image/svg+xml"
        assert "sandbox" in svg.headers["content-security-policy"]
        assert "default-src 'none'" in svg.headers["content-security-policy"]
        assert svg.headers["x-frame-options"] == "DENY"


def test_unknown_api_is_not_rewritten_to_index_and_voice_is_bearer_protected(
    platform_home: Path, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """静态 catch-all 不接管 API；语音路由按 /api 形态受 Bearer 中间件保护。"""
    root = _dist(tmp_path)
    with _client(root, platform_home, monkeypatch) as client:
        unknown = client.get("/api/this-route-does-not-exist", headers=auth_headers())
        assert unknown.status_code == 404
        assert "<html" not in unknown.text.lower()
        assert client.get("/api/this-route-does-not-exist").status_code == 401
        assert client.post("/api/voice/stt", json={}).status_code == 401
        assert client.post("/api/voice/verify", json={}).status_code == 401
        voice = client.post("/api/voice/stt", json={}, headers=auth_headers())
        assert voice.status_code == 400
        assert voice.json() == {"ok": False, "code": "BAD_REQUEST"}


def test_hidden_files_symlinks_and_nonfiles_return_404(
    platform_home: Path, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """静态路由只服务目录内普通文件，隐藏路径和每层符号链接均拒绝。"""
    root = _dist(tmp_path)
    with _client(root, platform_home, monkeypatch) as client:
        # 模拟启动后目录被本地管理员改坏：请求路径仍必须拒绝隐藏项、链接和特殊项。
        root.chmod(0o755)
        (root / ".secret").write_text("secret", encoding="utf-8")
        outside = tmp_path / "outside.js"
        outside.write_text("secret", encoding="utf-8")
        (root / "escape.js").symlink_to(outside)
        (root / ".hidden-dir").mkdir()
        (root / ".hidden-dir" / "asset.js").write_text("secret", encoding="utf-8")
        (root / "linked-dir").symlink_to(root / "assets", target_is_directory=True)
        for entry in root.rglob("*"):
            if not entry.is_symlink():
                entry.chmod(0o555 if entry.is_dir() else 0o444)
        root.chmod(0o555)
        for path in (
            "/.secret",
            "/assets/../outside.js",
            "/escape.js",
            "/.hidden-dir/asset.js",
            "/linked-dir/index-AbCdEf012.js",
            "/missing.js",
        ):
            response = client.get(path)
            assert response.status_code == 404, (path, response.status_code)
        for entry in root.rglob("*"):
            if not entry.is_symlink():
                entry.chmod(0o755 if entry.is_dir() else 0o644)
        root.chmod(0o755)


def test_explicit_missing_or_unsafe_dist_fails_startup(
    platform_home: Path, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """显式 dist 缺入口、不是目录、是链接或目录可写时启动清楚失败。"""
    missing = tmp_path / "missing"
    monkeypatch.setenv("SANDBOX_CONSOLE_DIST", str(missing))
    with pytest.raises(ConfigError, match="不可访问"):
        with TestClient(create_app(config=PlatformConfig.from_env())):
            pass

    empty = tmp_path / "empty"
    empty.mkdir()
    empty.chmod(0o555)
    monkeypatch.setenv("SANDBOX_CONSOLE_DIST", str(empty))
    with pytest.raises(ConfigError, match="入口页"):
        with TestClient(create_app(config=PlatformConfig.from_env())):
            pass

    not_directory = tmp_path / "file"
    not_directory.write_text("x", encoding="utf-8")
    monkeypatch.setenv("SANDBOX_CONSOLE_DIST", str(not_directory))
    with pytest.raises(ConfigError, match="不是目录"):
        with TestClient(create_app(config=PlatformConfig.from_env())):
            pass

    root = _dist(tmp_path)
    link = tmp_path / "dist-link"
    link.symlink_to(root, target_is_directory=True)
    monkeypatch.setenv("SANDBOX_CONSOLE_DIST", str(link))
    with pytest.raises(ConfigError, match="符号链接"):
        with TestClient(create_app(config=PlatformConfig.from_env())):
            pass

    root.chmod(0o775)
    monkeypatch.setenv("SANDBOX_CONSOLE_DIST", str(root))
    root = _dist(tmp_path / "nested-file")
    nested_script = root / "assets" / "runtime.js"
    nested_script.chmod(0o664)
    monkeypatch.setenv("SANDBOX_CONSOLE_DIST", str(root))
    with pytest.raises(ConfigError, match="可写的文件"):
        with TestClient(create_app(config=PlatformConfig.from_env())):
            pass


def test_static_site_rejects_relative_environment_value() -> None:
    """显式路径须绝对，防止工作目录变化带来的错误信任根。"""
    site = StaticSite.from_env({"SANDBOX_CONSOLE_DIST": "frontend/dist"})
    assert site is not None
    with pytest.raises(ConfigError, match="绝对路径"):
        site.validate()
