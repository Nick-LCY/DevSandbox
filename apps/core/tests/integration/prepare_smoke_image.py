#!/usr/bin/env python3
"""Build a reusable local dependency image for remote_lifecycle_smoke.py.

The build context contains only this generated Dockerfile. It never includes
platform source, credentials, host paths, or other workspace files.
"""
from __future__ import annotations

import argparse
import subprocess
import sys
import tempfile
from pathlib import Path

IMAGE = "devsandbox-integration-deps:ubuntu-24.04"
DOCKERFILE = """FROM ubuntu:24.04
ENV DEBIAN_FRONTEND=noninteractive
RUN timeout 180s sh -ec 'apt-get update -qq && apt-get install -y -qq --no-install-recommends python3 sudo passwd util-linux procps ca-certificates && rm -rf /var/lib/apt/lists/*'
"""


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image", default=IMAGE, help=f"local image tag (default: {IMAGE})")
    args = parser.parse_args()

    try:
        with tempfile.TemporaryDirectory(prefix="devsandbox-smoke-image-") as context:
            dockerfile = Path(context) / "Dockerfile"
            dockerfile.write_text(DOCKERFILE, encoding="utf-8")
            try:
                result = subprocess.run(
                    ["docker", "build", "--tag", args.image, context],
                    check=False,
                    timeout=240,
                )
            except subprocess.TimeoutExpired:
                print("dependency image build exceeded its 240 second limit", file=sys.stderr)
                return 124
            if result.returncode:
                return result.returncode
    except OSError as exc:
        print(f"cannot prepare dependency image: {exc}", file=sys.stderr)
        return 2

    print(f"Prepared local smoke dependency image: {args.image}")
    print("The image contains Ubuntu packages only; source and credentials are not included.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
