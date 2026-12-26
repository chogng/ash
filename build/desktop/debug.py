"""Prepare a symbol-bearing App Server generation for Desktop self debugging."""

import argparse
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from build.lib.cargo import cargo_artifact_executable, parse_cargo_message  # noqa: E402
from build.lib.development_store import publish_generation  # noqa: E402
from build.lib.targets import TARGETS, OperatingSystem, default_target  # noqa: E402
from build.prepare import PROFILE, current_package, development_root  # noqa: E402


def prepare_debug_backend() -> None:
    spec = TARGETS[default_target()]
    package = current_package(development_root(ROOT, spec.target, "host-provided-node"))
    command = [
        sys.executable,
        "-B",
        str(ROOT / "scripts/cargo.py"),
        "build",
        "--locked",
        "--package",
        "ash-app-server",
        "--bin",
        "ash-app-server",
        "--profile",
        PROFILE,
        "--message-format=json-render-diagnostics",
    ]
    # Keep dependency settings and the normal development profile. Only the
    # executable and its domain implementation need full variable information.
    # Pack macOS symbols with their lookup index and keep them beside the binary.
    split_debuginfo = (
        "packed" if spec.operating_system == OperatingSystem.MACOS else "off"
    )
    for name in ["ash-app-server", "ash-app-server-runtime"]:
        for key, value in [
            ("debug", '"full"'),
            ("strip", '"none"'),
            ("split-debuginfo", json.dumps(split_debuginfo)),
        ]:
            command.extend(
                ["--config", f"profile.{PROFILE}.package.{name}.{key}={value}"]
            )
    if spec.is_windows:
        command.extend(["--target", spec.target])
    result = subprocess.run(
        command, cwd=ROOT, stdout=subprocess.PIPE, text=True, check=False
    )
    executable = None
    symbols = []
    for line in result.stdout.splitlines():
        message = parse_cargo_message(line)
        candidate = cargo_artifact_executable(message, "ash-app-server")
        if candidate is not None:
            executable = Path(candidate)
            symbols = [
                Path(name)
                for name in message.get("filenames", [])
                if Path(name).suffix.lower() == ".pdb"
            ]
        if message and message.get("reason") == "compiler-message":
            rendered = message.get("message", {}).get("rendered")
            if rendered:
                sys.stderr.write(rendered)
    result.check_returncode()
    if executable is None:
        raise RuntimeError("Cargo did not report the debug App Server executable")
    binaries = {"ash-app-server": executable}
    for symbol in symbols:
        binaries[symbol.name] = symbol
    symbol_directories = {}
    if spec.operating_system == OperatingSystem.MACOS:
        source = Path(str(executable) + ".dSYM")
        if source.is_symlink():
            # Cargo's dSYM alias points into deps, just as in release packaging.
            resolved = source.resolve(strict=True)
            if not resolved.is_relative_to(executable.parent.resolve()):
                raise ValueError("dSYM alias leaves the compiler output directory")
            source = resolved
        if not source.is_dir() or any(path.is_symlink() for path in source.rglob("*")):
            raise ValueError("Debug App Server requires a packed dSYM without symlinks")
        symbol_directories[executable.name + ".dSYM"] = source
    _, generation = publish_generation(
        package,
        binaries,
        ROOT / ".build/desktop/debug/app-server",
        symbol_directories=symbol_directories,
    )
    print(f"Prepared debug App Server generation {generation}")


def debug_backend_status() -> None:
    spec = TARGETS[default_target()]
    package = current_package(development_root(ROOT, spec.target, "host-provided-node"))
    executable = (
        package
        / "bin"
        / ("ash-app-server-daemon.exe" if spec.is_windows else "ash-app-server-daemon")
    )
    temporary = (
        Path(os.environ.get("LOCALAPPDATA", str(Path.home() / "AppData/Local")))
        / "Temp"
        if spec.is_windows
        else Path(os.environ.get("ASH_RUN_TEMP_ROOT", tempfile.gettempdir()))
    )
    sessions = []
    for marker in temporary.glob("ash-run-*/native-debug.json"):
        if marker.is_symlink() or marker.parent.is_symlink():
            continue
        try:
            owner = json.loads(marker.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if not isinstance(owner, dict):
            continue
        workspace = owner.get("workspace")
        profile = owner.get("profile")
        if (
            not isinstance(workspace, str)
            or Path(workspace).resolve() != ROOT
            or not isinstance(profile, str)
            or not Path(profile).is_absolute()
            or not Path(profile).is_dir()
        ):
            continue
        result = subprocess.run(
            [str(executable), "version"],
            env={**os.environ, "ASH_HOME": profile},
            text=True,
            stdout=subprocess.PIPE,
            check=True,
        )
        status = json.loads(result.stdout)
        if status.get("pid"):
            sessions.append(status)
    if len(sessions) > 1:
        raise RuntimeError("Multiple active native debug backends for this checkout")
    print(json.dumps(sessions[0] if sessions else {"pid": None}, indent=2))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--status",
        action="store_true",
        help="Read the active native debug backend's PID without starting it",
    )
    arguments = parser.parse_args()
    if arguments.status:
        debug_backend_status()
    else:
        prepare_debug_backend()
