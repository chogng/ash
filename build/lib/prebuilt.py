"""Read administrator-provisioned, immutable native inputs on dedicated runners."""

import json
import os
import re
import sys
from pathlib import Path

from build.download.artifacts import sha256


def prebuilt(runtime: str, target: str, lock: Path) -> Path | None:
    """Use only a complete snapshot of this exact lock and target, never write it."""
    root = os.environ.get("ASH_PREBUILT_ROOT")
    if (
        not root
        or not Path(root).is_absolute()
        or not re.fullmatch(r"[a-zA-Z0-9_-]+", target)
        or not re.fullmatch(r"[a-z0-9_-]+", runtime)
    ):
        return None
    try:
        folder = Path(root) / runtime / target / sha256(lock)
        if (
            folder.resolve() != folder
            or (folder.parent / "current").read_text(encoding="ascii").strip()
            != folder.name
            or (folder / "files.json").resolve() != folder / "files.json"
        ):
            return None
        files = json.loads((folder / "files.json").read_text(encoding="utf-8"))
        data = folder / "data"
        if not isinstance(files, dict) or not files or data.resolve() != data:
            return None
        actual = {}
        for path in data.rglob("*"):
            if path.resolve() != path:
                return None
            if path.is_file():
                actual[path.relative_to(data).as_posix()] = sha256(path)
        if actual == files:
            print(f"Verified prebuilt {runtime} for {target}", file=sys.stderr)
            return data
    except (OSError, ValueError, RuntimeError):
        pass
    return None
