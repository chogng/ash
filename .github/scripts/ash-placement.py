"""Preinstall on the Ash guests. A missing or inconclusive probe means pool routing."""

import os
from pathlib import Path
import subprocess
import sys
import time


def processes():
    if os.name == "nt":
        paths = subprocess.check_output(
            [
                "powershell.exe",
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "Get-Process Runner.Listener,Runner.Worker -ErrorAction SilentlyContinue | ForEach-Object Path; exit 0",
            ],
            text=True,
            timeout=10,
        ).splitlines()
        return {Path(path) for path in paths if path}
    result = set()
    for item in Path("/proc").iterdir():
        if item.name.isdecimal():
            try:
                result.add((item / "exe").readlink())
            except OSError:
                continue
    return result


def idle(directory, paths, windows):
    suffix = ".exe" if windows else ""
    if directory / "bin" / ("Runner.Listener" + suffix) not in paths:
        return False
    worker = directory / "bin" / ("Runner.Worker" + suffix) in paths
    # A listener can be reconnecting. Do not infer readiness from its PID alone.
    try:
        log = max((directory / "_diag").glob("Runner_*.log"))
        with log.open("rb") as stream:
            stream.seek(max(0, log.stat().st_size - 131072))
            for line in reversed(stream.readlines()):
                # Concurrent placement jobs release their workers before the builds
                # start. Never treat a real build or a stalled probe as available.
                if worker and b"INFO Terminal]" in line:
                    platform = b"windows" if windows else b"linux"
                    return (
                        b"Running job: " in line
                        and line.rstrip().endswith(b"placement / " + platform)
                        and time.time() - log.stat().st_mtime < 20
                    )
                # Finishing a job cancels the old long poll before taking more work.
                if b"Get messages has been cancelled using local token source" in line:
                    return not worker
                if b"ERR  Broker" in line or b"connect error" in line:
                    return False
                if b"INFO Terminal]" in line:
                    return (
                        b"Listening for Jobs" in line
                        or b"completed with result:" in line
                    )
    except (OSError, ValueError):
        pass
    return False


def reserve(path):
    # Two short routing jobs can finish before either build starts.
    try:
        if path.exists() and time.time() - path.stat().st_mtime > 90:
            path.unlink()
        path.touch(exist_ok=False)
        return True
    except OSError:
        return False


def select(domain, windows, current, paths, base, leases):
    slots = {
        "app-server": "1" if windows else "12",
        "media": "2" if windows else "",
        "rust-warnings": "3",
        "mcp-isolation": "2" if windows else "3",
    }[domain]
    pool = "ash-windows" if windows else "ash-linux"
    result = ""
    for index in slots:
        name = pool + "-" + index
        directory = base / ("runner" if windows else "actions-runner")
        if index != "1":
            directory = directory.with_name(directory.name + "-" + index)
        if (current == name or idle(directory, paths, windows)) and reserve(
            leases / name
        ):
            result += index
    return result


if __name__ == "__main__":
    windows = os.name == "nt"
    leases = Path("S:/Ash/placement" if windows else "/mnt/ash/placement")
    leases.mkdir(exist_ok=True)
    result = select(
        sys.argv[1],
        windows,
        os.environ["RUNNER_NAME"],
        processes(),
        Path("C:/") if windows else Path.home(),
        leases,
    )
    print(f"Available preferred slots for {sys.argv[1]}: {result or 'use pool'}")
    with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as stream:
        print("available=" + result, file=stream)
