#!/usr/bin/python3 -I
"""沙箱平台 Linux 安装器命令行入口。

由 ``install.sh`` 以 ``/usr/bin/python3 -I <包根>/scripts/linux/install.py``
调用；已安装副本位于 ``/opt/sandbox-platform/<uid>/scripts/linux/install.py``，
卸载时可在无网络条件下再次执行。

用法::

    install.py install   [--host IP] [--port PORT] [--data-root PATH] [--version vX.Y.Z]
                         [--web-ui on|off]
    install.py upgrade   [--version vX.Y.Z] [--web-ui on|off]
    install.py rollback  [--version vX.Y.Z] [--web-ui on|off]
    install.py uninstall

约束：

- 安装、升级、回退、卸载都以 root 身份执行（由 sudo 提权），部署者 UID 取
  ``SUDO_UID``；
- 全程无交互：所有可调项都有默认值，命令行参数可覆盖；
- 令牌只输出「安全查看」的命令，不输出明文；
- ``--web-ui`` 控制网页控制台是否随服务同端口自托管：首次安装默认 ``on``，
  开关写进 ``config.json``，升级、回退与失败回滚都保留；不传则沿用配置里的值。
"""

from __future__ import annotations

import argparse
import ipaddress
import os
import re
import sys
from pathlib import Path

_HERE = Path(__file__).resolve().parent
if str(_HERE) not in sys.path:  # /usr/bin/python3 -I 不把脚本目录放进 sys.path
    sys.path.insert(0, str(_HERE))

from lifecycle import InstallError, Installer, Options  # noqa: E402  同目录模块
from sysops import HostError, SystemHost  # noqa: E402  同目录模块

COMMANDS = ("install", "upgrade", "rollback", "uninstall")

#: 升级与回退时必须提前告知的中断影响。
UPGRADE_NOTICE = "升级会中断终端会话与端口转发，终端内正在运行的任务可能中断。"


def _port(value: str) -> int:
    try:
        port = int(value)
    except ValueError as exc:
        raise argparse.ArgumentTypeError("端口必须是整数") from exc
    if not 1 <= port <= 65535:
        raise argparse.ArgumentTypeError("端口必须在 1~65535 之间")
    return port


def _timeout(value: str) -> float:
    try:
        timeout = float(value)
    except ValueError as exc:
        raise argparse.ArgumentTypeError("健康检查超时必须是数字") from exc
    if not 1 <= timeout <= 3600:
        raise argparse.ArgumentTypeError("健康检查超时必须在 1~3600 秒之间")
    return timeout


def _host(value: str) -> str:
    try:
        return ipaddress.ip_address(value).compressed
    except ValueError as exc:
        raise argparse.ArgumentTypeError("监听地址必须是 IPv4 或 IPv6 地址") from exc


def _data_root(value: str) -> str:
    path = Path(value)
    if not path.is_absolute() or path == Path("/"):
        raise argparse.ArgumentTypeError("数据根必须是非根绝对路径")
    return str(path)


def _version(value: str) -> str:
    if not re.fullmatch(r"v?\d+\.\d+\.\d+", value):
        raise argparse.ArgumentTypeError("版本必须形如 vX.Y.Z 或 X.Y.Z")
    return value


def _web_ui(value: str) -> bool:
    """网页控制台开关：只接受 on / off。"""
    text = str(value or "").strip().lower()
    if text == "on":
        return True
    if text == "off":
        return False
    raise argparse.ArgumentTypeError("网页控制台开关只接受 on 或 off")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="install.py",
        description="沙箱平台 Linux 安装器（安装、升级、回退、卸载）",
    )
    sub = parser.add_subparsers(dest="command", required=True)
    helps = {
        "install": "首次安装或重装（复用既有实例时保留配置、令牌与数据）",
        "upgrade": "升级到指定版本（配置、令牌与沙箱数据保留）",
        "rollback": "回退到指定版本（配置、令牌与沙箱数据保留）",
        "uninstall": "停止本实例服务与沙箱，保留可恢复数据",
    }
    for name in COMMANDS:
        command = sub.add_parser(name, help=helps[name])
        command.add_argument("--host", type=_host, default=None, help="监听地址（默认 0.0.0.0）")
        command.add_argument("--port", type=_port, default=None, help="监听端口（默认 28642，被占用时自动改用可用端口）")
        command.add_argument("--data-root", type=_data_root, default=None, help="数据根目录（仅首次安装可指定，之后固定不迁移）")
        command.add_argument("--version", type=_version, default=None, help="目标版本，形如 vX.Y.Z")
        command.add_argument("--health-timeout", type=_timeout, default=60.0, help="健康检查等待秒数（默认 60）")
        command.add_argument(
            "--web-ui",
            type=_web_ui,
            default=None,
            help="网页控制台开关：on 随服务同端口自托管，off 只提供 API（首次安装默认 on）",
        )
    return parser


def format_summary(summary: dict[str, object]) -> str:
    lines = ["安装流程完成"]
    status = summary.get("status")
    if status:
        lines.append(f"  状态：{status}")
    lines.append(f"  版本：{summary.get('version')}（构建 {summary.get('build')}）")
    if summary.get("status") != "uninstalled":
        if summary.get("web_ui"):
            lines.append("  网页控制台：已启用（与 API 同端口，根路径提供网页）")
        else:
            lines.append("  网页控制台：已关闭（只提供 API）")
    lines.append(f"  控制台：{summary.get('url')}")
    bind = summary.get("bind")
    if bind:
        lines.append(f"  监听地址：{bind}")
    lines.append(f"  数据根：{summary.get('data_root')}")
    lines.append(f"  服务账号：{summary.get('service_account')}")
    lines.append(f"  服务单元：{summary.get('unit')}")
    lines.append(f"  查看访问令牌：{summary.get('token_command')}")
    for note in summary.get("access_notes", []) or []:
        lines.append(f"  提示：{note}")
    preserved = summary.get("preserved")
    if preserved:
        lines.append("  已保留（供重装恢复）：" + "、".join(str(item) for item in preserved))
    for notice in summary.get("notices", []) or []:
        lines.append(f"  提示：{notice}")
    for warning in summary.get("warnings", []) or []:
        lines.append(f"  告警：{warning}")
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    raw_uid = os.environ.get("SUDO_UID", "")
    if not re.fullmatch(r"[1-9]\d*", raw_uid):
        parser.error("部署者身份无效：必须通过 sudo 提供非零 SUDO_UID")
    options = Options(
        version=args.version,
        host=args.host,
        port=args.port,
        data_root=args.data_root,
        web_ui=args.web_ui,
        deployer_uid=int(raw_uid),
        health_timeout=args.health_timeout,
    )
    try:
        installer = Installer(SystemHost(), options)
        summary = installer.run(args.command)
    except (InstallError, HostError) as exc:
        print(f"安装失败：{exc}", file=sys.stderr)
        return 1
    except Exception as exc:  # 兜底：安装失败必须给出可定位结论
        print(f"安装失败（未预期错误）：{exc}", file=sys.stderr)
        return 2
    if args.command in ("upgrade", "rollback"):
        summary.setdefault("notices", []).append(UPGRADE_NOTICE)
    print(format_summary(summary))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
