"""Regression coverage for release version parsing across checkout line endings."""

from __future__ import annotations

import subprocess
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
LOCK_ENTRIES = [
    ("apps/desktop/src-tauri/Cargo.lock", "sandbox-console-desktop"),
    ("apps/uv.lock", "sandbox-apps"),
    ("apps/uv.lock", "sandbox-console-backend"),
    ("apps/uv.lock", "sandbox-platform-core"),
]


@pytest.mark.parametrize("line_ending", ["lf", "crlf"])
@pytest.mark.parametrize(("relative_path", "package_name"), LOCK_ENTRIES)
def test_lock_package_version_accepts_lf_and_crlf(
    tmp_path: Path, line_ending: str, relative_path: str, package_name: str
) -> None:
    """Cargo.lock and uv.lock entries remain readable after Windows checkout conversion."""
    source = (REPO_ROOT / relative_path).read_bytes()
    # Ensure both variants derive from the same LF source, then write an isolated copy.
    normalized = source.replace(b"\r\n", b"\n")
    payload = normalized if line_ending == "lf" else normalized.replace(b"\n", b"\r\n")
    lock_copy = tmp_path / Path(relative_path).name
    lock_copy.write_bytes(payload)

    script = (
        "import { readFile } from 'node:fs/promises'; "
        "import { readLockPackageVersion } from './scripts/release-version-fields.mjs'; "
        "const text = await readFile(process.argv[1], 'utf8'); "
        "console.log(readLockPackageVersion(text, process.argv[2]) ?? '<missing>');"
    )
    completed = subprocess.run(
        ["node", "--input-type=module", "-e", script, str(lock_copy), package_name],
        capture_output=True,
        text=True,
        cwd=REPO_ROOT,
        check=True,
    )
    assert completed.stdout.strip() == "0.7.0"
