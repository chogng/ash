"""Prepare the Rust-owned wire contract once for all product build consumers."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from build.lib.cargo_cache import leased_cache  # noqa: E402
from build.lib.file_lock import exclusive_lock  # noqa: E402
from build.protocol.artifacts import (  # noqa: E402
    REQUIRED_ARTIFACTS,
    SOURCE_MANIFEST,
    artifact_digests,
    graph_source_files,
    matching_package_contract,
    owned_path,
    portable_sources,
    protocol_packages,
    source_files,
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
        # Cargo annotates shared dependencies and procedural macros after the path.
        line = line.removesuffix(" (*)").removesuffix(" (proc-macro)")
        if " (" not in line or not line.endswith(")"):
            continue
        directory = line.split(" (", 1)[1][:-1]
        if Path(directory).is_absolute():
            directories.add(directory)
    if not directories:
        raise RuntimeError("Cargo did not report the protocol's source directories")
    # The optional native adapter exports its private bindings separately from
    # the public schema. Track its source even when the directory is absent.
    directories.add(str(root / "crates/chatgpt/src/web"))
    return sorted(directories)


def digest_files(files: list[Path], *, root: Path) -> str:
    digest = hashlib.sha256()
    for path in sorted(set(files)):
        digest.update(os.path.relpath(path, root).encode())
        digest.update(b"\0")
        content = path.read_bytes()
        digest.update(len(content).to_bytes(8, "big"))
        digest.update(content)
    return digest.hexdigest()


def graph_digest(root: Path, cargo: str, directories: list[str]) -> str:
    files = graph_source_files(root, directories)
    environment = {
        key: value
        for key, value in os.environ.items()
        if key.startswith(("CARGO_", "RUSTUP_", "RUSTC", "RUSTFLAGS"))
    }
    return hashlib.sha256(
        json.dumps(
            [digest_files(files, root=root), cargo, environment], sort_keys=True
        ).encode()
    ).hexdigest()


def protocol_inputs(directories: list[str], root: Path) -> str:
    return digest_files(
        [path for directory in directories for path in source_files(Path(directory))],
        root=root,
    )


def generate_protocol(
    *,
    root: Path = ROOT,
    cargo: str = "cargo",
    package_root: Path | None = None,
    allow_build: bool = True,
) -> None:
    build = root / ".build"
    build.mkdir(exist_ok=True)
    output = build / "protocol"
    cache_path = build / "protocol-inputs.json"
    sources_path = build / SOURCE_MANIFEST
    if package_root is None and os.environ.get("ASH_PROTOCOL_PACKAGE"):
        package_root = Path(os.environ["ASH_PROTOCOL_PACKAGE"])
    # Frontend preparation and backend preparation can run concurrently. OS locks
    # release on cancellation/crash, unlike a persistent lock-directory marker.
    with exclusive_lock(build / "protocol.lock", create=True):
        try:
            cache = json.loads(cache_path.read_text())
        except (OSError, ValueError):
            cache = {}
        if not isinstance(cache, dict):
            cache = {}
        directories = cache.get("directories")
        if not isinstance(directories, list) or not all(
            isinstance(path, str) for path in directories
        ):
            directories = []
        graph = graph_digest(root, cargo, directories)
        inputs = protocol_inputs(directories, root)
        artifacts = artifact_digests(output)
        if (
            directories
            and cache.get("graph") == graph
            and cache.get("inputs") == inputs
            and REQUIRED_ARTIFACTS.issubset(artifacts)
            and cache.get("artifacts") == artifacts
        ):
            # The validated cache also owns the published source manifest.
            # Rebuild it only if its contents are missing or have changed.
            try:
                manifest_hash = hashlib.sha256(sources_path.read_bytes()).hexdigest()
            except OSError:
                manifest_hash = None
            if manifest_hash is not None and manifest_hash == cache.get(
                "sourceManifest"
            ):
                return
            sources = portable_sources(root, directories)
            if (
                graph_digest(root, cargo, directories) != graph
                or protocol_inputs(directories, root) != inputs
            ):
                raise RuntimeError(
                    "Protocol sources changed during preparation; retry preparation"
                )
            cache["sourceManifest"] = write_source_manifest(
                sources_path, sources, artifacts
            )
            cache_path.write_text(json.dumps(cache, sort_keys=True))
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
        if package_contract is not None:
            directories = [
                str(owned_path(root, name))
                for name in package_contract[1]["directories"]
            ]
        elif not directories or cache.get("graph") != graph:
            directories = protocol_source_directories(root=root, cargo=cargo)
        graph = graph_digest(root, cargo, directories)
        inputs = protocol_inputs(directories, root)
        with tempfile.TemporaryDirectory(
            prefix="protocol-export-", dir=build
        ) as temporary:
            staging = Path(temporary)
            if package_contract is not None:
                # A changed artifact must look newly written to Cargo even if
                # the package predates the last local build.
                shutil.copytree(
                    package_contract[0],
                    staging,
                    dirs_exist_ok=True,
                    copy_function=shutil.copyfile,
                )
                if artifact_digests(staging) != package_contract[1]["artifacts"]:
                    raise RuntimeError("Packaged protocol changed during preparation")
            else:
                with leased_cache(root, profile="dev-small"):
                    subprocess.run(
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
                            "--",
                            "all",
                            "--out",
                            str(staging),
                        ],
                        cwd=root,
                        check=True,
                    )
            sources = portable_sources(root, directories)
            if package_contract is not None and sources != {
                key: value
                for key, value in package_contract[1].items()
                if key != "artifacts"
            }:
                raise RuntimeError(
                    "Protocol sources changed during package preparation; retry preparation"
                )
            if (
                graph_digest(root, cargo, directories) != graph
                or protocol_inputs(directories, root) != inputs
            ):
                raise RuntimeError(
                    "Protocol sources changed during export; retry preparation"
                )
            generated = artifact_digests(staging)
            if not REQUIRED_ARTIFACTS.issubset(generated):
                raise RuntimeError(
                    "Protocol export did not produce the complete contract"
                )
            # Stage the complete export before publishing. Preserve unchanged file
            # timestamps so repeated preparation does not invalidate Cargo or Vite.
            for name in sorted(
                generated, key=lambda name: (name == "metadata.json", name)
            ):
                digest = generated[name]
                if artifacts.get(name) == digest:
                    continue
                destination = output / name
                destination.parent.mkdir(parents=True, exist_ok=True)
                os.replace(staging / name, destination)
            for name in artifacts.keys() - generated.keys():
                (output / name).unlink()
            manifest_hash = write_source_manifest(sources_path, sources, generated)
            cache_path.write_text(
                json.dumps(
                    {
                        "graph": graph,
                        "directories": directories,
                        "inputs": inputs,
                        "artifacts": generated,
                        "sourceManifest": manifest_hash,
                    },
                    sort_keys=True,
                )
            )


def write_source_manifest(path: Path, sources: dict, artifacts: dict[str, str]) -> str:
    contents = json.dumps({**sources, "artifacts": artifacts}, sort_keys=True).encode()
    if not path.is_file() or path.read_bytes() != contents:
        temporary = path.with_suffix(".partial")
        temporary.write_bytes(contents)
        temporary.replace(path)
    return hashlib.sha256(contents).hexdigest()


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
