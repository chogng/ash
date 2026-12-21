"""Preinstall on the two dedicated guests. Git checkout remains the fallback."""

import hashlib
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import tarfile
import tempfile


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def unpack(path, sha, dest):
    prefix = f"ash-{sha}/"
    with tarfile.open(path, "r:gz") as archive:
        if archive.pax_headers.get("comment") != sha:
            raise ValueError("Archive does not match GITHUB_SHA")
        for entry in archive:
            if entry.name == prefix.rstrip("/") and entry.isdir():
                continue
            if not entry.name.startswith(prefix) or not (entry.isfile() or entry.isdir()):
                raise ValueError("Unexpected archive entry")
            entry.name = entry.name[len(prefix) :]
            archive.extract(entry, dest, filter="data")
    for name in ("Cargo.lock", ".github/actions/ash-cargo-cache/action.yml"):
        if not (dest / name).is_file():
            raise ValueError("Incomplete source archive")


def retry_readonly(function, path, error):
    if os.name != "nt" or not isinstance(error, PermissionError):
        raise error
    os.chmod(path, stat.S_IWRITE)
    function(path)


def main():
    sha = os.environ["GITHUB_SHA"]
    root = Path(os.environ["RUNNER_WORKSPACE"]).resolve(strict=True)
    workspace = Path(os.environ["GITHUB_WORKSPACE"])
    if (
        os.environ["GITHUB_REPOSITORY"] != "chogng/ash"
        or not re.fullmatch("[0-9a-f]{40}", sha)
        or root.name != "ash"
        or workspace.resolve(strict=True) != root / "ash"
        or Path.cwd() != root / "ash"
    ):
        raise ValueError("Expected the dedicated Ash checkout")
    cache = root / ".ash-source"
    if cache.resolve() != cache:
        raise ValueError("Unexpected cache location")
    cache.mkdir(exist_ok=True)
    saved = cache / "source.tar.gz"
    stamp = cache / "verified"
    with tempfile.TemporaryDirectory(dir=cache) as temp:
        stage = Path(temp) / "tree"
        stage.mkdir()
        if (
            stamp.is_file()
            and saved.is_file()
            and stamp.read_text() == f"{sha} {digest(saved)}"
        ):
            print("Reusing verified GitHub archive", sha)
            unpack(saved, sha, stage)
        else:
            fresh = Path(temp) / "download.tar.gz"
            subprocess.run(
                [
                    "curl.exe" if os.name == "nt" else "curl",
                    "-q",
                    "--fail",
                    "--silent",
                    "--show-error",
                    "--connect-timeout",
                    "8",
                    "--max-time",
                    "90",
                    "--retry",
                    "1",
                    "--retry-all-errors",
                    "--output",
                    str(fresh),
                    f"https://codeload.github.com/chogng/ash/tar.gz/{sha}",
                ],
                check=True,
            )
            unpack(fresh, sha, stage)
            fresh.replace(saved)
            stamp.write_text(f"{sha} {digest(saved)}")
            print("Verified GitHub archive", sha)
        # Keep the old Git checkout until a complete archive has been validated.
        for item in workspace.iterdir():
            if item.is_symlink() or not item.is_dir():
                item.unlink()
            else:
                shutil.rmtree(item, onexc=retry_readonly)
        for item in stage.iterdir():
            item.rename(workspace / item.name)


if __name__ == "__main__":
    main()
