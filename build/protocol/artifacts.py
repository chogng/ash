"""Portable protocol artifacts shared by preparation and package assembly."""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import tomllib
from collections.abc import Iterable
from pathlib import Path, PurePosixPath

from build.lib.targets import default_target

PACKAGE_PROTOCOL = "ash-resources/protocol"
SOURCE_MANIFEST = "protocol-sources.json"
REQUIRED_ARTIFACTS = {
    "metadata.json",
    "json/schema.json",
    "typescript/index.ts",
    "typescript/protocol.ts",
    "typescript/types/index.ts",
    "typescript/AppServerRequestMap.ts",
    "typescript/AppServerNotificationMap.ts",
    "typescript/AppServerServerRequestMap.ts",
    "typescript/AppServerProtocolDecoder.ts",
    "typescript/AppServerProtocolSchema0.ts",
    "typescript/AppServerListenInfo.ts",
    "typescript/WebProtocolDecoder.ts",
    "typescript/WebListenInfo.ts",
    "typescript/WebSessionInfo.ts",
    "typescript/WebWorkspaceState.ts",
    "typescript/WebWorkspaceFolder.ts",
    "typescript/WebWorkspaceUpdateRequest.ts",
    "typescript/RemoteTunnelHostInfo.ts",
    "typescript/WebWorkspaceDirectory.ts",
    "typescript/WebWorkspaceListRequest.ts",
    "typescript/WebWorkspaceListResult.ts",
    "typescript/WebWorkspaceOpenRequest.ts",
    "typescript/ProductSlashCommands.ts",
    "typescript/ApprovalModes.ts",
}


def _artifact_paths(directory: Path, names: Iterable[str]):
    # Only the exporter can grant ownership of a path. Validate each distinct
    # parent once, since thousands of generated bindings share a few directories.
    parents = set()
    for name in names:
        if not isinstance(name, str) or not (
            name in {"json/schema.json", "metadata.json"}
            or (name.startswith("typescript/") and name.endswith(".ts"))
        ):
            raise ValueError("Invalid protocol artifact name")
        relative = _relative_path(name)
        if relative.parent not in parents:
            owned_path(directory, name)
            parents.add(relative.parent)
        path = directory / relative
        if path.is_symlink():
            raise ValueError("Symbolic protocol artifact")
        yield name, path


def artifact_digests(directory: Path, names: Iterable[str]) -> dict[str, str]:
    return {
        name: hashlib.sha256(path.read_bytes()).hexdigest()
        for name, path in _artifact_paths(directory, names)
        if path.is_file()
    }


def copy_artifacts(source: Path, destination: Path, artifacts: dict[str, str]) -> None:
    for name, path in _artifact_paths(source, artifacts):
        target = destination / name
        target.parent.mkdir(parents=True, exist_ok=True)
        # Cargo must observe a fresh timestamp even for an older package.
        shutil.copyfile(path, target)


def _validate_dependencies(dependencies: dict) -> None:
    if not isinstance(dependencies, dict) or any(
        not isinstance(dependencies.get(key), list)
        or not all(isinstance(item, str) and item for item in dependencies[key])
        for key in ("files", "watch", "env")
    ):
        raise ValueError("Invalid protocol dependencies")


def portable_sources(root: Path, dependencies: dict) -> dict:
    """Snapshot Cargo's actual inputs, including optional files and declared directories."""
    root = root.resolve()
    _validate_dependencies(dependencies)
    files = {owned_path(root, name) for name in dependencies["files"]}
    # Cargo auto-discovers build.rs even when a manifest hasn't changed.
    files.update([p.with_name("build.rs") for p in files if p.name == "Cargo.toml"])
    files.update(
        root / name
        for name in (
            "Cargo.toml",
            "Cargo.lock",
            ".cargo/config",
            ".cargo/config.toml",
            "rust-toolchain",
            "rust-toolchain.toml",
            "build/lib/cargo.py",
            "build/protocol/generate.py",
            "build/protocol/artifacts.py",
        )
    )
    # A newly matching workspace member can affect Cargo's feature resolution.
    workspace = tomllib.loads((root / "Cargo.toml").read_text(encoding="utf-8")).get(
        "workspace", {}
    )
    for member in workspace.get("members", []):
        if any(char in member for char in "*?["):
            files.update(root.glob(f"{member}/Cargo.toml"))
    for name in dependencies["watch"]:
        path = owned_path(root, name)
        if path.is_dir():
            files.update(
                owned_path(root, child.relative_to(root).as_posix())
                for child in path.rglob("*")
                if child.is_file() and child.name != ".DS_Store"
            )
        else:
            files.add(path)
    environment = set(dependencies["env"]) | {
        "RUSTFLAGS",
        "CARGO_ENCODED_RUSTFLAGS",
        "RUSTC_BOOTSTRAP",
    }
    return {
        "formatVersion": 2,
        "dependencies": dependencies,
        "files": {
            path.relative_to(root).as_posix(): (
                hashlib.sha256(path.read_bytes()).hexdigest()
                if path.is_file()
                else None
            )
            for path in sorted(files)
        },
        "compilerEnvironment": {
            name: hashlib.sha256(os.environ[name].encode()).hexdigest()
            for name in sorted(environment)
            if name in os.environ
        },
    }


def _relative_path(name: str) -> PurePosixPath:
    relative = PurePosixPath(name)
    if (
        not name
        or ":" in name
        or "\\" in name
        or relative.is_absolute()
        or any(part in {".", ".."} for part in name.split("/"))
    ):
        raise ValueError("Invalid protocol artifact path")
    return relative


def owned_path(root: Path, name: str) -> Path:
    path = root / _relative_path(name)
    if not path.resolve().is_relative_to(root.resolve()):
        raise ValueError("Protocol artifact escapes its owner")
    return path


def read_contract(directory: Path, manifest_path: Path) -> tuple[dict, dict]:
    manifest = json.loads(manifest_path.read_text())
    if not isinstance(manifest, dict) or manifest.get("formatVersion") != 2:
        raise ValueError("Invalid protocol source manifest")
    dependencies = manifest.get("dependencies")
    _validate_dependencies(dependencies)
    if not dependencies["files"]:
        raise ValueError("Missing protocol dependencies")
    for name in dependencies["files"] + dependencies["watch"]:
        _relative_path(name)
    artifacts = manifest.get("artifacts")
    if not isinstance(artifacts, dict) or not REQUIRED_ARTIFACTS.issubset(artifacts):
        raise ValueError("Protocol export did not produce the complete contract")
    if artifact_digests(directory, artifacts) != artifacts:
        raise ValueError("Protocol artifact digests do not match")
    metadata = json.loads((directory / "metadata.json").read_text())
    if (
        not isinstance(metadata, dict)
        or type(metadata.get("major")) is not int
        or metadata["major"] < 0
        or not isinstance(metadata.get("schemaHash"), str)
        or re.fullmatch(r"sha256:[a-f0-9]{64}", metadata["schemaHash"]) is None
    ):
        raise ValueError("Invalid protocol metadata")
    return manifest, metadata


def copy_prepared_contract(root: Path, destination: Path, metadata: dict) -> None:
    source = root / ".build/protocol"
    manifest, observed = read_contract(source, root / ".build" / SOURCE_MANIFEST)
    if {
        key: value for key, value in manifest.items() if key != "artifacts"
    } != portable_sources(root, manifest["dependencies"]) or observed != metadata:
        raise ValueError("Prepared protocol does not match package sources or metadata")
    copy_artifacts(source, destination, manifest["artifacts"])
    shutil.copyfile(
        root / ".build" / SOURCE_MANIFEST, destination.parent / SOURCE_MANIFEST
    )


def matching_package_contract(root: Path, package: Path) -> tuple[Path, dict] | None:
    directory = package / PACKAGE_PROTOCOL
    try:
        manifest, metadata = read_contract(
            directory, directory.parent / SOURCE_MANIFEST
        )
        if {
            key: value for key, value in manifest.items() if key != "artifacts"
        } != portable_sources(root, manifest["dependencies"]):
            return None
        package_metadata = json.loads((package / "ash-package.json").read_text())
        if package_metadata.get("protocol") != metadata:
            return None
        files = package_metadata.get("files", {})
        expected = {
            f"{PACKAGE_PROTOCOL}/{name}": digest
            for name, digest in manifest["artifacts"].items()
        }
        expected[f"ash-resources/{SOURCE_MANIFEST}"] = hashlib.sha256(
            (directory.parent / SOURCE_MANIFEST).read_bytes()
        ).hexdigest()
        if not isinstance(files, dict) or any(
            files.get(name) != digest for name, digest in expected.items()
        ):
            return None
        return directory, manifest
    except (OSError, ValueError, TypeError, AttributeError):
        return None


def protocol_packages(root: Path, explicit: Path | None):
    if explicit is not None:
        yield explicit.expanduser().resolve()
    # Use only the currently selected publication in each existing development
    # store. An older compatible package must not replace a newer selected backend.
    # WSL metadata reads can block on Windows publications in a shared checkout.
    # Discover this host's stores automatically; explicit selection still permits
    # portable contracts from another host after the same content validation.
    store_root = root / ".build/runtime/dev/store-v1" / default_target()
    for manifests in sorted(store_root.glob("*/*/manifests")):
        names = sorted(
            path
            for path in manifests.glob("*.json")
            if re.fullmatch(r"\d{20}\.json", path.name)
        )
        if not names:
            continue
        try:
            manifest = json.loads(names[-1].read_text())
            name = manifest["directory"]
            if (
                manifest.get("formatVersion") == 1
                and manifest.get("sequence") == int(names[-1].stem)
                and isinstance(name, str)
                and re.fullmatch(
                    r"packages/[0-9A-Za-z][0-9A-Za-z.+-]*/[a-f0-9]{64}", name
                )
            ):
                yield owned_path(manifests.parent, name)
        except (OSError, ValueError, TypeError, KeyError):
            continue
