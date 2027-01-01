"""Resolve the native Cloud execution client for an Ash package."""

import os
from pathlib import Path
import subprocess

from build.lib.targets import TargetSpec


def cloud_device_binary(root: Path, spec: TargetSpec) -> Path | None:
    supplied = os.environ.get("ASH_CLOUD_DEVICE_BIN")
    if supplied:
        binary = Path(supplied)
        if not binary.is_absolute() or not binary.is_file():
            raise ValueError("ASH_CLOUD_DEVICE_BIN must be an absolute executable path")
        return binary

    source = root.parent / "ash-cloud"
    if not (source / "src/cli/device/desktop.rs").is_file():
        return None  # Standalone Ash checkouts can still build without Cloud.
    output = source / "target"
    subprocess.run(
        [
            "cargo",
            "build",
            "--locked",
            "--release",
            "--target",
            spec.target,
            "--target-dir",
            str(output),
            "-p",
            "ash-cloud",
            "--bin",
            "ash-cloud",
        ],
        cwd=source,
        check=True,
    )
    return output / spec.target / "release" / ("ash-cloud" + spec.executable_suffix)
