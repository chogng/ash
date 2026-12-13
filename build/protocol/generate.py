"""Prepare the Rust-owned wire contract once for all product build consumers."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from build.lib.cargo import (  # noqa: E402
    build_script_inputs,
    cargo_artifact_executable,
    dep_info_inputs,
)
from build.lib.cargo_cache import leased_cache  # noqa: E402
from build.lib.file_lock import exclusive_lock  # noqa: E402
from build.protocol.artifacts import (  # noqa: E402
    REQUIRED_ARTIFACTS,
    SOURCE_MANIFEST,
    artifact_digests,
    copy_artifacts,
    matching_package_contract,
    portable_sources,
    protocol_packages,
)


def protocol_source_directories(
    *, root: Path = ROOT, cargo: str = "cargo"
) -> list[str]:
    tree = subprocess.check_output(
        [
            cargo,
            "tree",
            "--locked",
            "-p",
            "ash-app-server-protocol",
            "--features",
            "export",
            "--edges",
            "normal,build",
            "--prefix",
            "none",
            "--format",
            "{p}",
        ],
        cwd=root,
        text=True,
    )
    directories = set()
    for line in tree.splitlines():
        # Cargo versions differ on which side of the path carries the macro marker.
        line = line.removesuffix(" (*)").removesuffix(" (proc-macro)")
        line = line.replace(" (proc-macro) (", " (", 1)
        if " (" not in line or not line.endswith(")"):
            continue
        directory = line.split(" (", 1)[1][:-1]
        if Path(directory).is_absolute():
            directories.add(directory)
    if not directories:
        raise RuntimeError("Cargo did not report the protocol's source directories")
    return sorted(directories)


def _cargo_dependencies(root: Path, messages: list[dict]) -> dict:
    """Use the final binary's transitive dep-info, plus local build script inputs."""
    manifests = {}
    executable = None
    for message in messages:
        if message.get("reason") != "compiler-artifact":
            continue
        manifest = Path(message["manifest_path"]).resolve()
        if manifest.is_relative_to(root):
            manifests[message["package_id"]] = manifest
        if binary := cargo_artifact_executable(message, "generate_protocol"):
            executable = Path(binary)
    if not executable or not manifests:
        raise ValueError("Cargo did not report the protocol generator")
    files = set(manifests.values())
    for name in dep_info_inputs(executable.with_suffix(".d")):
        path = (root / name).resolve()
        if path.is_relative_to(root) and not path.is_relative_to(root / ".build"):
            files.add(path)
    if not any(path.suffix == ".rs" for path in files):
        raise ValueError("Missing local protocol source dependencies")
    watch, environment = set(), set()
    for message in messages:
        if message.get("reason") != "build-script-executed":
            continue
        manifest = manifests.get(message["package_id"])
        if manifest is None:
            continue
        paths, variables = build_script_inputs(
            Path(message["out_dir"]).parent / "output"
        )
        environment.update(variables)
        for name in paths:
            path = (manifest.parent / name).resolve()
            watch.add(path.relative_to(root).as_posix())
    return {
        "files": sorted(path.relative_to(root).as_posix() for path in files),
        "watch": sorted(watch),
        "env": sorted(environment),
    }


def _export(root: Path, cargo: str, staging: Path) -> tuple[dict, dict[str, str]]:
    with leased_cache(root, profile="dev-small"):
        result = subprocess.run(
            [
                cargo,
                "run",
                "--quiet",
                "--locked",
                "--profile",
                "dev-small",
                "-p",
                "ash-app-server-protocol",
                "--features",
                "export",
                "--bin",
                "generate_protocol",
                "--message-format=json-render-diagnostics",
                "--",
                "all",
                "--out",
                str(staging),
            ],
            cwd=root,
            check=True,
            stdout=subprocess.PIPE,
            encoding="utf-8",
        )
        # Cargo emits JSON messages before handing stdout to the exporter.
        lines = result.stdout.splitlines()
        names = json.loads(lines.pop()) if lines else None
        if (
            not isinstance(names, list)
            or not all(isinstance(n, str) for n in names)
            or not REQUIRED_ARTIFACTS.issubset(names)
            or len(names) != len(set(names))
        ):
            raise RuntimeError("Protocol export did not produce the complete contract")
        dependencies = _cargo_dependencies(root, [json.loads(line) for line in lines])
    generated = artifact_digests(staging, names)
    if len(generated) != len(names):
        raise RuntimeError("Protocol export did not produce the complete contract")
    return dependencies, generated


def _input_digest(sources: dict, cargo: str) -> str:
    environment = {
        key: value
        for key, value in os.environ.items()
        if key.startswith(("CARGO_", "RUSTUP_", "RUSTC", "RUSTFLAGS"))
    }
    return hashlib.sha256(
        json.dumps([sources, cargo, environment], sort_keys=True).encode()
    ).hexdigest()


def _changed_inputs(root: Path, before: dict, after: dict, started: int) -> list[str]:
    previous, current = before["files"], after["files"]
    changed = [
        name
        for name in previous.keys() & current.keys()
        if previous[name] != current[name]
    ]
    # Cold builds and new modules only reveal their dependency set after compilation.
    # If a newly discovered input was written in that window, confirm with a fresh run.
    for name in current.keys() - previous.keys():
        try:
            stat = (root / name).stat()
        except FileNotFoundError:
            if current[name] is not None or name in after["dependencies"]["files"]:
                changed.append(name)
        else:
            if max(stat.st_mtime_ns, stat.st_ctime_ns) >= started:
                changed.append(name)
    if before["dependencies"] == after["dependencies"]:
        changed.extend(previous.keys() - current.keys())
    return sorted(changed)


def _manifest_bytes(sources: dict, artifacts: dict[str, str]) -> bytes:
    return json.dumps({**sources, "artifacts": artifacts}, sort_keys=True).encode()


def _write_if_changed(path: Path, contents: bytes) -> None:
    if not path.is_file() or path.read_bytes() != contents:
        temporary = path.with_suffix(".partial")
        temporary.write_bytes(contents)
        temporary.replace(path)


def _publish(
    build: Path,
    staging: Path,
    sources: dict,
    generated: dict[str, str],
    previous: dict[str, str],
    cargo: str,
) -> None:
    # Preserve unchanged timestamps for Cargo and Vite. Only retire previously
    # published paths whose contents still match the last successful export.
    output = build / "protocol"
    observed = artifact_digests(output, generated.keys() | previous.keys())
    for name in sorted(generated, key=lambda n: (n == "metadata.json", n)):
        if observed.get(name) == generated[name]:
            continue
        destination = output / name
        destination.parent.mkdir(parents=True, exist_ok=True)
        os.replace(staging / name, destination)
    for name in previous.keys() - generated.keys():
        if observed.get(name) == previous[name]:
            (output / name).unlink(missing_ok=True)
    manifest = _manifest_bytes(sources, generated)
    _write_if_changed(build / SOURCE_MANIFEST, manifest)
    cache = {
        "dependencies": sources["dependencies"],
        "inputs": _input_digest(sources, cargo),
        "artifacts": generated,
        "sourceManifest": hashlib.sha256(manifest).hexdigest(),
    }
    _write_if_changed(
        build / "protocol-inputs.json", json.dumps(cache, sort_keys=True).encode()
    )


def generate_protocol(
    *,
    root: Path = ROOT,
    cargo: str = "cargo",
    package_root: Path | None = None,
    allow_build: bool = True,
) -> None:
    root = root.resolve()
    build = root / ".build"
    build.mkdir(exist_ok=True)
    output = build / "protocol"
    cache_path = build / "protocol-inputs.json"
    sources_path = build / SOURCE_MANIFEST
    if package_root is None and os.environ.get("ASH_PROTOCOL_PACKAGE"):
        package_root = Path(os.environ["ASH_PROTOCOL_PACKAGE"])
    # Frontend and backend preparation share one publisher, including retries.
    with exclusive_lock(build / "protocol.lock", create=True):
        try:
            cache = json.loads(cache_path.read_text())
            dependencies = cache["dependencies"]
            sources = portable_sources(root, dependencies)
            previous = cache["artifacts"]
            if not isinstance(previous, dict) or not REQUIRED_ARTIFACTS.issubset(
                previous
            ):
                raise ValueError("Incomplete cached protocol")
            manifest = _manifest_bytes(sources, previous)
            hit = (
                dependencies["files"]
                and cache.get("inputs") == _input_digest(sources, cargo)
                and cache.get("sourceManifest") == hashlib.sha256(manifest).hexdigest()
                and artifact_digests(output, previous) == previous
            )
        except (OSError, KeyError, TypeError, ValueError):
            dependencies = {"files": [], "watch": [], "env": []}
            previous = {}
            hit = False
        if hit:
            _write_if_changed(sources_path, manifest)
            return
        package_contract = None
        for package in protocol_packages(root, package_root):
            package_contract = matching_package_contract(root, package)
            if package_contract is not None:
                break
        if package_contract is None and not allow_build:
            raise RuntimeError(
                "Protocol artifacts are missing, stale or incomplete. "
                "Run `pnpm protocol:generate` explicitly, or supply a matching "
                "prepared package through ASH_PROTOCOL_PACKAGE. "
                "Frontend preparation does not run Cargo."
            )
        for attempt in range(1, 4):
            with tempfile.TemporaryDirectory(
                prefix="protocol-export-", dir=build
            ) as temporary:
                staging = Path(temporary)
                if package_contract is not None:
                    directory, contract = package_contract
                    generated = contract["artifacts"]
                    copy_artifacts(directory, staging, generated)
                    if artifact_digests(staging, generated) != generated:
                        raise RuntimeError(
                            "Packaged protocol changed during preparation"
                        )
                    dependencies = contract["dependencies"]
                    sources = portable_sources(root, dependencies)
                    if {**sources, "artifacts": generated} != contract:
                        raise RuntimeError(
                            "Protocol sources changed during package preparation; retry preparation"
                        )
                else:
                    started = time.time_ns()
                    before = portable_sources(root, dependencies)
                    dependencies, generated = _export(root, cargo, staging)
                    sources = portable_sources(root, dependencies)
                    changed = _changed_inputs(root, before, sources, started)
                    if changed:
                        message = f"Protocol sources changed during export ({attempt}/3): {', '.join(changed)}"
                        if attempt == 3:
                            raise RuntimeError(message)
                        print(f"{message}; retrying", file=sys.stderr)
                        continue
                _publish(build, staging, sources, generated, previous, cargo)
                return


def main() -> None:
    parser = argparse.ArgumentParser()
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--source-directories", action="store_true")
    mode.add_argument(
        "--no-build",
        action="store_true",
        help="Reuse validated protocol artifacts or a matching package without Cargo",
    )
    parser.add_argument(
        "--package-root",
        type=Path,
        help="Backend package with matching protocol artifacts",
    )
    arguments = parser.parse_args()
    if arguments.source_directories:
        # Watcher discovery only needs Cargo's graph. Preparing artifacts here
        # reads every protocol source and can enqueue filesystem notifications
        # while the first live compilation is running on Windows.
        print(json.dumps(protocol_source_directories()))
    else:
        generate_protocol(
            package_root=arguments.package_root, allow_build=not arguments.no_build
        )


if __name__ == "__main__":
    main()
