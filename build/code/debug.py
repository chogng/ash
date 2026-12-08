"""Prepare the native Code TUI debugger and its checksum-locked runtime tools."""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from build.code.build import prepare_runtime_environment  # noqa: E402
from build.lib.package import (  # noqa: E402
    LAYOUT,
    LAYOUT_VERSION,
    METADATA_FILE,
    load_protocol_metadata,
)
from build.lib.targets import TARGETS, TargetSpec, default_target  # noqa: E402
from build.prepare import current_package, development_root  # noqa: E402


def _runtime_tools(
    package: Path, target: TargetSpec, protocol: dict[str, object]
) -> dict[str, Path]:
    metadata = json.loads((package / METADATA_FILE).read_text(encoding="utf-8"))
    if not isinstance(metadata, dict):
        raise ValueError(f"Invalid Ash development runtime metadata at {package}")
    for key, expected in {
        "target": target.target,
        "layoutVersion": LAYOUT_VERSION,
        "javascriptRuntime": {"kind": "packagedNode"},
        "protocol": protocol,
    }.items():
        if metadata.get(key) != expected:
            raise ValueError(
                f"Incompatible {key} in Ash development runtime at {package}"
            )

    suffix = target.executable_suffix
    resources = package / LAYOUT["resourcesDir"]
    tools = {
        "ASH_APP_SERVER_PATH": package / LAYOUT["entrypoint"].format(exe=suffix),
        "ASH_APP_SERVER_DAEMON_PATH": package
        / LAYOUT["binaries"]["appServerDaemon"].format(exe=suffix),
        "ASH_CODE_MODE_HOST_BIN": package
        / LAYOUT["binaries"]["codeModeHost"].format(exe=suffix),
        "ASH_RG_PATH": package / LAYOUT["pathDir"] / f"rg{suffix}",
        "ASH_TGREP_PATH": resources / "tgrep" / f"tgrep{suffix}",
        "ASH_PRODUCT_SERVICES_PATH": resources
        / "product-services/product-services.json",
    }
    for path in (*tools.values(), resources / "node" / "bin" / target.node_name):
        if not path.is_file():
            raise FileNotFoundError(f"Incomplete Ash development runtime: {path}")
    return {"ASH_DEV_RUNTIME_ROOT": package, **tools}


def main() -> int:
    # The published runtime owns all service executables. Only the process that
    # CodeLLDB debugs needs this profile and the CLI/TUI symbol overrides.
    command = [
        sys.executable,
        "-B",
        "scripts/cargo.py",
        "build",
        "-p",
        "ash-cli",
        "--bin",
        "ash",
        "--profile",
        "ci-test",
        "--config",
        "profile.ci-test.package.ash-cli.debug=2",
        "--config",
        "profile.ci-test.package.ash-cli.opt-level=0",
        "--config",
        "profile.ci-test.package.ash-tui.debug=2",
    ]
    result = subprocess.run(command, cwd=ROOT, check=False)
    if result.returncode:
        return result.returncode

    # The Cargo wrapper prepares the protocol used by the debuggee. Select the
    # runtime by that contract without consulting the backend source build plan.
    protocol = load_protocol_metadata(ROOT)
    target = TARGETS[default_target()]
    store = development_root(ROOT, target.target, "packaged-node")
    try:
        tools = _runtime_tools(current_package(store), target, protocol)
    except (FileNotFoundError, ValueError, RuntimeError) as error:
        print(f"Preparing Ash development runtime ({error})", flush=True)
        status, environment = prepare_runtime_environment(ROOT)
        if status:
            return status
        tools = _runtime_tools(
            Path(environment["ASH_DEV_RUNTIME_ROOT"]), target, protocol
        )
    else:
        print(
            f"Reused compatible Ash development runtime at {tools['ASH_DEV_RUNTIME_ROOT']}"
        )

    # CodeLLDB loads one runtime generation even though the debuggee lives in Cargo's output.
    output = ROOT / ".build/code/debug.env"
    output.parent.mkdir(parents=True, exist_ok=True)
    temporary = output.with_suffix(".env.partial")
    temporary.write_text(
        "".join(
            f"{key}={json.dumps(path.resolve().as_posix(), ensure_ascii=False)}\n"
            for key, path in tools.items()
        ),
        encoding="utf-8",
    )
    temporary.replace(output)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
