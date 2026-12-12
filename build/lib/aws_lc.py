"""Verify and select an explicitly prepared AWS-LC static install for Cargo."""

import argparse
import hashlib
import json
import tomllib
from collections.abc import Mapping
from pathlib import Path

from build.lib.targets import TARGETS, TargetSpec

ROOT = Path(__file__).resolve().parents[2]
MANIFEST = "ash-aws-lc.json"
ARTIFACT_ROOT = "ASH_AWS_LC_ARTIFACT"
BINDINGS = "share/rust/aws_lc_bindings.rs"


def configured_manifest(environment: Mapping[str, str]) -> Path | None:
    configured = environment.get(ARTIFACT_ROOT)
    return Path(configured).resolve() / MANIFEST if configured else None


def _version(root: Path) -> str:
    lock = tomllib.loads((root / "Cargo.lock").read_text(encoding="utf-8"))
    versions = [
        entry["version"] for entry in lock["package"] if entry["name"] == "aws-lc-sys"
    ]
    if len(versions) != 1:
        raise ValueError(
            "AWS-LC artifacts require exactly one locked aws-lc-sys version"
        )
    return versions[0]


def _files(prefix: Path, spec: TargetSpec) -> dict[str, str]:
    library = "lib/crypto.lib" if spec.is_windows else "lib/libcrypto.a"
    ssl = "lib/ssl.lib" if spec.is_windows else "lib/libssl.a"
    required = [BINDINGS, "include/openssl/base.h", library]
    names = set(required)
    names.update(
        path.relative_to(prefix).as_posix()
        for path in (prefix / "include").rglob("*")
        if path.is_file()
    )
    if (prefix / ssl).exists():
        names.add(ssl)
    # MSVC uses .lib for both static archives and DLL import libraries.
    if spec.is_windows and any(
        (prefix / "bin" / name).exists() for name in ("crypto.dll", "ssl.dll")
    ):
        raise ValueError("AWS-LC artifact contains a DLL instead of a static library")
    files = {}
    for name in sorted(names):
        path = prefix / name
        if not path.is_file() or not path.resolve().is_relative_to(prefix):
            raise ValueError(
                f"AWS-LC artifact member is missing or outside its directory: {name}"
            )
        with path.open("rb") as source:
            files[name] = hashlib.file_digest(source, "sha256").hexdigest()
    return files


def _metadata(prefix: Path, spec: TargetSpec, root: Path) -> dict:
    return {
        "version": 1,
        "target": spec.target,
        "awsLcSysVersion": _version(root),
        "files": _files(prefix, spec),
    }


def resolve_aws_lc_cargo_env(
    spec: TargetSpec,
    environment: Mapping[str, str],
    *,
    root: Path = ROOT,
) -> dict[str, str]:
    manifest = configured_manifest(environment)
    if manifest is None:
        return {}
    prefix = manifest.parent
    locked = json.loads(manifest.read_text(encoding="utf-8"))
    if locked != _metadata(prefix, spec, root):
        raise ValueError(
            f"AWS-LC artifact does not match its hashes, target or Cargo.lock: {prefix}"
        )
    if any(
        environment.get(key)
        for key in ("AWS_LC_SYS_SYSTEM_DIR", "AWS_LC_SYS_SYSTEM_BINDINGS")
    ):
        raise ValueError(
            f"{ARTIFACT_ROOT} cannot be combined with a manual AWS-LC system install"
        )
    return {
        "AWS_LC_SYS_SYSTEM_DIR": str(prefix),
        "AWS_LC_SYS_SYSTEM_BINDINGS": str(prefix / BINDINGS),
        "AWS_LC_SYS_STATIC": "1",
    }


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Record a prepared AWS-LC static install's file hashes"
    )
    parser.add_argument("install", type=Path)
    parser.add_argument("--target", choices=TARGETS, required=True)
    options = parser.parse_args()
    prefix = options.install.resolve(strict=True)
    manifest = prefix / MANIFEST
    data = _metadata(prefix, TARGETS[options.target], ROOT)
    # An install is immutable once selected. Use a new prefix for a replacement.
    with manifest.open("x", encoding="utf-8", newline="\n") as destination:
        destination.write(json.dumps(data, indent=2) + "\n")


if __name__ == "__main__":
    main()
