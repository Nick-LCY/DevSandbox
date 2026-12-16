"""挂载声明解析与校验的单元测试。"""

from __future__ import annotations

from pathlib import Path

import pytest

from sandbox_platform import (
    MountSpec,
    ValidationError,
    mounts_to_docker_args,
    parse_mount_declaration,
    parse_mounts,
    socket_mount,
)


def test_parse_two_part_declaration(tmp_path: Path) -> None:
    """宿主路径:容器路径 形式可解析。"""
    host = tmp_path / "data"
    host.mkdir()
    spec = parse_mount_declaration(f"{host}:/data")
    assert spec.host_path == str(host)
    assert spec.container_path == "/data"
    assert spec.read_only is False


def test_parse_readonly_declaration(tmp_path: Path) -> None:
    """ro 标记被识别为只读。"""
    host = tmp_path / "data"
    host.mkdir()
    spec = parse_mount_declaration(f"{host}:/data:ro")
    assert spec.read_only is True
    assert spec.bind_spec.endswith(":ro")


def test_relative_host_path_rejected(tmp_path: Path) -> None:
    """宿主路径必须是绝对路径。"""
    with pytest.raises(ValidationError):
        parse_mount_declaration("relative/path:/data")


def test_relative_container_path_rejected(tmp_path: Path) -> None:
    """容器内路径必须是绝对路径。"""
    host = tmp_path / "data"
    host.mkdir()
    with pytest.raises(ValidationError):
        parse_mount_declaration(f"{host}:data")


def test_missing_host_path_rejected(tmp_path: Path) -> None:
    """宿主路径不存在时报错——平台不代为创建。"""
    with pytest.raises(ValidationError):
        parse_mount_declaration(f"{tmp_path / 'missing'}:/data")


def test_unknown_mode_rejected(tmp_path: Path) -> None:
    """只支持 ro / rw 标记。"""
    host = tmp_path / "data"
    host.mkdir()
    with pytest.raises(ValidationError):
        parse_mount_declaration(f"{host}:/data:zz")


def test_too_many_parts_rejected(tmp_path: Path) -> None:
    """声明最多三段。"""
    host = tmp_path / "data"
    host.mkdir()
    with pytest.raises(ValidationError):
        parse_mount_declaration(f"{host}:/data:ro:extra")


def test_duplicate_container_path_rejected(tmp_path: Path) -> None:
    """同一容器内路径不能重复声明。"""
    first = tmp_path / "a"
    second = tmp_path / "b"
    first.mkdir()
    second.mkdir()
    with pytest.raises(ValidationError):
        parse_mounts([f"{first}:/data", f"{second}:/data"])


def test_multiple_mounts_parsed(tmp_path: Path) -> None:
    """多条挂载按声明顺序解析。"""
    first = tmp_path / "a"
    second = tmp_path / "b"
    first.mkdir()
    second.mkdir()
    specs = parse_mounts([f"{first}:/data", f"{second}:/creds:ro"])
    assert [spec.container_path for spec in specs] == ["/data", "/creds"]
    assert [spec.read_only for spec in specs] == [False, True]


def test_docker_args_use_bind_mount_syntax(tmp_path: Path) -> None:
    """生成的 docker 参数是 bind 挂载写法。"""
    host = tmp_path / "data"
    host.mkdir()
    spec = parse_mount_declaration(f"{host}:/data:ro")
    args = spec.to_docker_args()
    assert args[0] == "--mount"
    assert "type=bind" in args[1]
    assert f"src={host}" in args[1]
    assert "dst=/data" in args[1]
    assert "readonly" in args[1]


def test_mounts_to_docker_args_concatenates(tmp_path: Path) -> None:
    """多条挂载拼成一段参数。"""
    host = tmp_path / "data"
    host.mkdir()
    specs = parse_mounts([f"{host}:/data"])
    args = mounts_to_docker_args(specs)
    assert len(args) == 2
    assert args[0] == "--mount"


def test_socket_mount_is_fixed_role() -> None:
    """套接字挂载标记为固定角色。"""
    spec = socket_mount("/run/user/1001/docker.sock", "/var/run/docker.sock")
    assert spec.role == "socket"
    assert spec.container_path == "/var/run/docker.sock"
    assert spec.read_only is False


def test_user_mount_role_default() -> None:
    """用户声明挂载默认角色为 user。"""
    assert MountSpec("/tmp", "/data").role == "user"


def test_mount_access_check_uses_sandbox_identity_callback(tmp_path: Path) -> None:
    """直接挂载可按沙箱用户实际访问能力接受或拒绝。"""
    host = tmp_path / "data"
    host.mkdir()
    calls: list[tuple[str, bool]] = []
    accepted = parse_mount_declaration(
        f"{host}:/data",
        access_check=lambda path, read_only: calls.append((path, read_only)) or True,
    )
    assert accepted.host_path == str(host.resolve())
    assert calls == [(str(host.resolve()), False)]
    with pytest.raises(ValidationError, match="沙箱用户无权访问"):
        parse_mount_declaration(
            f"{host}:/data:ro", access_check=lambda _path, _read_only: False
        )


def test_mount_access_check_receives_read_only_and_write_intent(
    tmp_path: Path,
) -> None:
    host = tmp_path / "file"
    host.write_text("x", encoding="utf-8")
    received: list[tuple[str, bool]] = []
    parse_mount_declaration(
        f"{host}:/ro:ro",
        access_check=lambda path, read_only: received.append((path, read_only)) or True,
    )
    parse_mount_declaration(
        f"{host}:/rw:rw",
        access_check=lambda path, read_only: received.append((path, read_only)) or True,
    )
    assert received == [(str(host.resolve()), True), (str(host.resolve()), False)]


def test_mount_real_path_into_sensitive_root_is_rejected(tmp_path: Path) -> None:
    """中间符号链接解析到敏感目录时拒绝挂载。"""
    protected = tmp_path / "protected"
    protected.mkdir()
    target = protected / "data"
    target.mkdir()
    alias = tmp_path / "alias"
    alias.symlink_to(protected, target_is_directory=True)
    with pytest.raises(ValidationError, match="敏感清单"):
        parse_mount_declaration(
            f"{alias / 'data'}:/data",
            extra_forbidden=[protected],
        )


def test_sensitive_host_path_bypassed_by_dotdot_rejected() -> None:
    """``..`` 绕不过敏感清单：先归一化再比对。

    ``/tmp/../etc`` 词法上不在 ``/etc`` 之下，未归一化就会漏掉它。
    """
    with pytest.raises(ValidationError) as excinfo:
        parse_mount_declaration("/tmp/../etc:/data")
    assert "敏感清单" in str(excinfo.value)


def test_sensitive_host_file_bypassed_by_dotdot_rejected() -> None:
    """宿主敏感文件同样绕不过 ``..``。"""
    with pytest.raises(ValidationError) as excinfo:
        parse_mount_declaration("/tmp/../var/run/docker.sock:/data")
    assert "敏感清单" in str(excinfo.value)


def test_sensitive_host_path_bypassed_by_double_slash_rejected() -> None:
    """``//`` 前缀绕不过敏感清单。

    ``os.path.normpath`` 把**恰好两个**前导斜杠原样留着，``pathlib`` 又把
    ``//etc`` 当成独立根，于是 ``//etc`` 能绕开按 ``/etc`` 根的清单比对。
    """
    with pytest.raises(ValidationError) as excinfo:
        parse_mount_declaration("//etc:/data")
    assert "敏感清单" in str(excinfo.value)


def test_normalize_host_path_collapses_leading_slashes() -> None:
    """归一化把前导多斜杠压成单个：``//etc`` 与 ``/etc`` 同一条路径。"""
    from sandbox_platform import normalize_host_path

    assert normalize_host_path("//etc/shadow") == "/etc/shadow"
    assert normalize_host_path("///etc/shadow") == "/etc/shadow"
    assert normalize_host_path("//etc/../shadow") == "/shadow"
    assert normalize_host_path("/tmp/../etc") == "/etc"
