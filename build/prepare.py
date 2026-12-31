#!/usr/bin/env python3
"""Build and publish the shared development package."""

import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import uuid
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from build.download.artifacts import sha256
from build.lib.aws_lc import ARTIFACT_ROOT as AWS_LC_ARTIFACT_ROOT
from build.lib.aws_lc import configured_manifest as aws_lc_manifest
from build.lib.cargo import read_source_layout
from build.lib.development_build import test_only_sources
from build.lib.product_resources import PRODUCT_RESOURCES
from build.lib.targets import TARGETS, TargetSpec, default_target
from build.lib.bubblewrap import BubblewrapResolution, load_vendored_source
from build.lib.executable import resolve_ffmpeg, resolve_github_mcp
from build.lib.package_binaries import INTERNAL_PROGRAMS, build_binaries
from build.lib.cloud_device import cloud_device_binary
from build.lib.package import (
    EXTENSION_HOST_RESOURCES,
    LAYOUT,
    TGREP_POLICY,
    build_package_directory,
    load_protocol_metadata,
)
from build.lib.file_lock import exclusive_lock
from build.lib.livekit import resolve_livekit
from build.lib.node import resolve_node
from build.lib.ripgrep import resolve_ripgrep
from build.lib.tgrep import resolve_tgrep
from build.lib.version import read_workspace_version

from build.protocol.generate import generate_protocol


ROOT = Path(__file__).resolve().parents[1]
PROFILE = "dev-small"
MANIFEST_NAME = re.compile(r"\d{20}\.json\Z")
PACKAGE_DIRECTORY = re.compile(r"packages/[0-9A-Za-z][0-9A-Za-z.+-]*/[a-f0-9]{64}\Z")
BUILD_ENVIRONMENT_VARIABLES = frozenset(
    {
        "AR",
        AWS_LC_ARTIFACT_ROOT,
        "ASH_RUST_LIVE_DIRECTORY",
        "CC",
        "CXX",
        "CMAKE",
        "CUDA_HOME",
        "DOCS_RS",
        "INCLUDE",
        "LIB",
        "LIBCLANG_PATH",
        "LK_JETSON_MMAPI_DIR",
        "VCPKG_ROOT",
    }
)
BUILD_ENVIRONMENT_PREFIXES = (
    "AR_",
    "ASH_BUILD_",
    "AWS_LC_SYS_",
    "CARGO_",
    "CC_",
    "CFLAGS",
    "CMAKE_",
    "CXX_",
    "CXXFLAGS",
    "LDFLAGS",
    "OPENSSL_",
    "PKG_CONFIG_",
    "RUST",
    "V8_",
    "VSCMD_",
    "VSINSTALLDIR",
)
BUILD_TOOLS = ("cargo", "rustc", "cl", "link", "cc", "c++", "cmake")


def parse_arguments(arguments: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Publish the shared Ash development package."
    )
    parser.add_argument(
        "--javascript-runtime",
        choices=("host-provided-node", "packaged-node"),
        default="host-provided-node",
    )
    parser.add_argument("--remote-runtime-bundle", type=Path)
    parser.add_argument("--remote-runtime-catalog-url")
    parser.add_argument("--remote-runtime-catalog-sha256")
    args = parser.parse_args(arguments)
    if (args.remote_runtime_catalog_url is None) != (
        args.remote_runtime_catalog_sha256 is None
    ):
        parser.error("Remote runtime catalog URL and SHA-256 must be supplied together")
    if args.remote_runtime_catalog_sha256 is not None:
        if re.fullmatch(r"[a-f0-9]{64}", args.remote_runtime_catalog_sha256) is None:
            parser.error(
                "Remote runtime catalog SHA-256 must be 64 lowercase hex digits"
            )
        validate_catalog_url(args.remote_runtime_catalog_url)
    if args.remote_runtime_bundle is not None:
        args.remote_runtime_bundle = args.remote_runtime_bundle.expanduser().resolve()
    return args


def validate_catalog_url(value: str) -> None:
    url = urlsplit(value)
    if (
        url.scheme != "https"
        or not url.hostname
        or url.username
        or url.password
        or url.query
        or url.fragment
        or not url.path.endswith("/catalog.json")
    ):
        raise ValueError(
            "Remote runtime catalog URL must be a credential-free HTTPS catalog.json URL without query or fragment"
        )


def development_root(root: Path, target: str, javascript_runtime: str) -> Path:
    return root / ".build/runtime/dev/store-v1" / target / javascript_runtime / PROFILE


def current_package(store: Path) -> Path:
    manifests = store / "manifests"
    names = sorted(
        path.name for path in manifests.iterdir() if MANIFEST_NAME.fullmatch(path.name)
    )
    if not names:
        raise RuntimeError(
            f"Ash development package has no published manifest: {manifests}"
        )
    manifest = json.loads((manifests / names[-1]).read_text(encoding="utf-8"))
    sequence = int(names[-1][:20])
    if (
        not isinstance(manifest, dict)
        or manifest.get("formatVersion") != 1
        or manifest.get("sequence") != sequence
        or not isinstance(manifest.get("directory"), str)
        or PACKAGE_DIRECTORY.fullmatch(manifest["directory"]) is None
    ):
        raise RuntimeError(
            f"Invalid Ash development package manifest: {manifests / names[-1]}"
        )
    return store.joinpath(*manifest["directory"].split("/"))


@dataclass
class PackageInputs:
    entries: list[tuple[str, ...] | str]
    settings: dict

    def digest(self, membership_only: set[str] | None = None) -> str:
        entries = self.entries
        if membership_only:
            # Keep the path and file mode, including transitions to symlinks.
            entries = [
                entry[:2]
                if isinstance(entry, tuple) and entry[0] in membership_only
                else entry
                for entry in entries
            ]
        payload = json.dumps(
            {"settings": self.settings, "entries": entries}, sort_keys=True, default=str
        )
        return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def _package_inputs(paths: list[Path], settings: dict) -> PackageInputs:
    """Fingerprint file metadata so the launch-time scan does not read source bodies."""
    entries = []

    def collect(path: Path) -> None:
        metadata = path.lstat()
        entries.append(
            (
                str(path),
                str(metadata.st_mode),
                str(metadata.st_size),
                str(metadata.st_mtime_ns),
            )
        )
        if path.is_symlink():
            entries.append(os.readlink(path))
        elif path.is_dir():
            for child in sorted(path.iterdir()):
                collect(child)

    for path in sorted(set(paths)):
        collect(path)
    return PackageInputs(entries, settings)


def package_input_digest(paths: list[Path], settings: dict) -> str:
    return _package_inputs(paths, settings).digest()


def reusable_package(
    cache_path: Path, digest: str, store: Path, *, digest_key: str = "digest"
) -> Path | None:
    """Reuse only the package selected by the latest published manifest."""
    if not cache_path.is_file():
        return None
    try:
        cached = json.loads(cache_path.read_text(encoding="utf-8"))
        package = current_package(store)
    except (FileNotFoundError, json.JSONDecodeError, RuntimeError):
        return None
    if (
        not isinstance(cached, dict)
        or cached.get(digest_key) != digest
        or cached.get("packageRoot") != str(package)
        or not (package / "ash-package.json").is_file()
    ):
        return None
    return package


def record_package_inputs(
    cache_path: Path, digest: str, source_digest: str, package: Path
) -> None:
    """Record both the pre-Cargo source key and the resolved package-input key."""
    temporary = cache_path.with_name(f"{cache_path.name}.partial-{uuid.uuid4()}")
    try:
        temporary.write_text(
            json.dumps(
                {
                    "digest": digest,
                    "sourceDigest": source_digest,
                    "packageRoot": str(package),
                }
            ),
            encoding="utf-8",
        )
        temporary.replace(cache_path)
    finally:
        temporary.unlink(missing_ok=True)


def package_sources(root: Path) -> list[Path]:
    # Track assembly and preparation inputs, without making Desktop source or
    # unrelated product entrypoints invalidate the shared development package.
    sources = [
        root / "build/lib/package-layout.json",
        root / TGREP_POLICY,
        root / "build/prepare.py",
        root / "Cargo.toml",
    ]
    # SDK imports are part of the runtime package identity, including supporting modules.
    sources += [root / source for source, _ in EXTENSION_HOST_RESOURCES]
    sources += [
        path
        for path in (root / "build/lib").glob("*.py")
        if not path.name.startswith("test_")
        and path.name not in {"__init__.py", "package_test_support.py"}
    ]
    sources.append(root / "build/download/artifacts.py")
    sources.append(root / "build/source-layout.json")
    sources += [
        path
        for path in (root / "build/protocol").glob("*.py")
        if not path.name.startswith("test_")
    ]
    return sources


def development_source_paths(root: Path) -> list[Path]:
    """Collect packaged backend sources and resources that can invalidate a published package."""
    return package_sources(root) + [
        *(
            path
            for path in (root / "crates").iterdir()
            if path.name not in read_source_layout()["terminalCrates"]
        ),
        root / "Cargo.lock",
        root / ".cargo",
        root / "rust-toolchain.toml",
        root / "extensions",
        root / "remote-server",
        root / "livekit-server/runtime.json",
        root / "resources",
        # Downloaded archives are pinned by tracked locks and are not source inputs.
        *(path for path in (root / "third_party").iterdir() if path.name != ".cache"),
    ]


def development_build_environment() -> dict:
    """Track output-affecting settings without invalidating on each shell's PATH."""
    environment = {
        name: value
        for name, value in os.environ.items()
        if name in BUILD_ENVIRONMENT_VARIABLES
        or name.startswith(BUILD_ENVIRONMENT_PREFIXES)
    }
    environment["executables"] = {name: shutil.which(name) for name in BUILD_TOOLS}
    return environment


def development_source_inputs(
    root: Path, args: argparse.Namespace, target: str, protocol: dict
) -> PackageInputs:
    """Snapshot the fast-path inputs before Cargo and runtime archive resolution."""
    paths = development_source_paths(root)
    if args.remote_runtime_bundle:
        paths.append(args.remote_runtime_bundle)
    if manifest := aws_lc_manifest(os.environ):
        paths.append(manifest)
    # A frontend-only commit changes HEAD without changing the backend package inputs.
    return _package_inputs(
        paths,
        {
            "javascriptRuntime": args.javascript_runtime,
            "target": target,
            "protocol": protocol,
            "remoteRuntimeCatalogUrl": args.remote_runtime_catalog_url,
            "remoteRuntimeCatalogSha256": args.remote_runtime_catalog_sha256,
            "buildEnvironment": development_build_environment(),
        },
    )


def publish_package(store: Path, package_store: Path, build) -> Path:
    """Stage and publish a complete package through the shared package store."""
    store.mkdir(parents=True, exist_ok=True)
    staging = store / f".next-{uuid.uuid4()}"
    try:
        build(staging)
        result = subprocess.run(
            [
                str(package_store),
                "publish",
                "--root",
                str(store),
                "--staging",
                str(staging),
            ],
            cwd=ROOT,
            capture_output=True,
            text=True,
            check=True,
        )
        if result.stderr:
            sys.stderr.write(result.stderr)
        published = json.loads(result.stdout)
        if (
            not isinstance(published.get("packageRoot"), str)
            or type(published.get("sequence")) is not int
            or published["sequence"] <= 0
        ):
            raise RuntimeError(
                "ash-package-store returned an invalid publication result"
            )
        return Path(published["packageRoot"]).resolve()
    finally:
        if staging.exists():
            shutil.rmtree(staging)


def development_binary_inputs(spec: TargetSpec, *, desktop: bool) -> dict[str, None]:
    binaries = dict.fromkeys(
        [
            "ash-app-server",
            "ash-pdf-worker",
            *INTERNAL_PROGRAMS,
            "ash-remote",
            "ash-remote-host",
            "ash-remote-server",
            "ash-exec-server",
            "ash-app-server-daemon",
            "ash-code-mode-host",
            "ash-git-extension",
            "ash-markdown-math",
            "ash-media-processing",
            "ash-markdown-language-features",
            "ash-github-authentication",
            "ash-github-extension",
            "ash-remote-ssh-extension",
            "ash-dev-container-provider",
            "ash-debug-lldb",
            "ash-debug-javascript",
            "ash-debug-server-ready",
            "ash-voice-host",
            "ash-livekit-client",
            "ash-realtime-voice",
            "ash-collab-server",
        ]
    )
    if spec.is_windows:
        binaries["ash-windows-sandbox"] = None
        binaries["ash-windows-sandbox-service"] = None
    if desktop and spec.target == "x86_64-pc-windows-msvc":
        binaries["ash-computer-use"] = None
    if spec.is_linux:
        binaries["bwrap"] = None
    return binaries


def prepare_development_package(args: argparse.Namespace, *, root: Path = ROOT) -> Path:
    """Reuse a current package, then build and publish only when its inputs changed."""
    generate_protocol(root=root)
    target = default_target()
    spec = TARGETS[target]
    protocol = load_protocol_metadata(root)
    store = development_root(root, target, args.javascript_runtime)
    cache_path = store / "prepare-inputs.json"
    requested_binaries = {
        "ash-package-store": None,
        **development_binary_inputs(
            spec, desktop=args.javascript_runtime == "host-provided-node"
        ),
    }
    snapshot = development_source_inputs(root, args, target, protocol)
    cloud_device = (
        cloud_device_binary(root, spec)
        if args.javascript_runtime == "host-provided-node"
        else None
    )
    if cloud_device:
        snapshot.settings["cloudDevice"] = package_input_digest([cloud_device], {})

    def source_key() -> str:
        # Only Rust sources can be excluded. Extensions and assets may also
        # ship as files independently of Cargo's compilation inputs.
        tests = {
            str(root / path)
            for path in test_only_sources(root, store, requested_binaries)
            if path.startswith("crates/") and ("/src/" in path or "/tests/" in path)
        }
        return snapshot.digest(tests)

    existing = reusable_package(
        cache_path, source_key(), store, digest_key="sourceDigest"
    )
    if existing:
        print(
            f"Reused Ash development package ({args.javascript_runtime}) at {existing}"
        )
        return existing
    store.mkdir(parents=True, exist_ok=True)
    with exclusive_lock(store / "build-plan.lock", create=True):
        binaries = build_binaries(
            root,
            spec,
            requested_binaries,
            cargo="cargo",
            cargo_profile=PROFILE,
            host_build=True,
            protocol_prepared=True,
            plan_directory=store,
        )
        # Apply the new plan to the original snapshot. A production save
        # during compilation still invalidates the next preparation.
        source_digest = source_key()
    from build.lib.media_package import assemble_capability_package

    livekit_binary = resolve_livekit(target, root=root)
    livekit_root = root / ".build/livekit-capability"
    # Content-address the development companion so a running generation is never replaced.
    livekit_root = (
        livekit_root
        / hashlib.sha256(
            livekit_binary.read_bytes()
            + (root / "livekit-server/runtime.json").read_bytes()
            + (root / "third_party/livekit/runtime-lock.json").read_bytes()
        ).hexdigest()
    )
    if not livekit_root.exists():
        assemble_capability_package(
            livekit_root,
            root,
            spec,
            {"livekit-server": livekit_binary},
            PROFILE,
            "livekit",
        )
    livekit_identity = json.loads((livekit_root / "ash-package.json").read_text())
    livekit_package = {
        "schemaVersion": 1,
        "target": target,
        "buildId": livekit_identity["buildId"],
        "source": {"kind": "directory", "path": str(livekit_root)},
    }
    media_package = None
    if args.javascript_runtime == "packaged-node":
        media_binaries = {
            name: binaries[name]
            for name in ("ash-livekit-client", "ash-realtime-voice", "ash-voice-host")
        }
        media_store = root / ".build/media-capability"
        media_store.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(
            prefix=".assemble-", dir=media_store
        ) as temporary:
            staged_media = assemble_capability_package(
                Path(temporary) / "package",
                root,
                spec,
                media_binaries,
                PROFILE,
                "media",
            )
            media_identity = json.loads((staged_media / "ash-package.json").read_text())
            media_root = media_store / media_identity["buildId"].removeprefix("sha256:")
            if not media_root.exists():
                try:
                    staged_media.rename(media_root)
                except OSError:
                    # A concurrent preparation may have published the same immutable generation.
                    if not media_root.is_dir():
                        raise
                    from build.lib.media_package import validate_media_package

                    validate_media_package(media_root, spec)
        media_package = {
            "schemaVersion": 1,
            "target": target,
            "buildId": media_identity["buildId"],
            "source": {"kind": "directory", "path": str(media_root)},
        }
    ripgrep = resolve_ripgrep(
        spec,
        root / "third_party/ripgrep/runtime-lock.json",
        root / "third_party/.cache/ripgrep",
    )
    ffmpeg = resolve_ffmpeg(spec, root)
    github_mcp = resolve_github_mcp(spec, root)
    tgrep = resolve_tgrep(
        spec,
        root / "third_party/tgrep/runtime-lock.json",
        root / "third_party/.cache/tgrep",
    )
    node = (
        resolve_node(
            spec,
            root / "third_party/node/runtime-lock.json",
            root / "third_party/.cache/node",
        )
        if args.javascript_runtime == "packaged-node"
        else None
    )
    bubblewrap = None
    if spec.is_linux:
        source = load_vendored_source(root / "crates/vendor/bubblewrap")
        executable = binaries["bwrap"]
        bubblewrap = BubblewrapResolution(
            executable,
            source.version,
            sha256(executable),
            source.archive_name,
            source.archive_sha256,
            [source.directory / name for name in ("COPYING", "COPYING.LIB")],
            "vendored-source-build",
        )
    remote_release = (
        {
            "url": args.remote_runtime_catalog_url,
            "sha256": args.remote_runtime_catalog_sha256,
        }
        if args.remote_runtime_catalog_url
        else None
    )
    # The second key checks the resolved binaries and locked runtime assets.
    package_paths = package_sources(root) + [
        # Protocol preparation verified the manifest and each declared artifact.
        root / ".build/protocol-sources.json",
        root / "crates/skills/assets",
        root / "extensions",
        root / "resources/product-services",
        *(root / "resources" / path for path in PRODUCT_RESOURCES.values()),
        *(root / license["source"] for license in LAYOUT["licenses"]),
        *binaries.values(),
        livekit_binary,
        ripgrep.executable,
        tgrep.executable,
        ffmpeg.executable,
        github_mcp.executable,
    ]
    if cloud_device:
        package_paths.append(cloud_device)
    if node:
        package_paths += [node.executable, node.license_file]
    else:
        package_paths.append(root / "crates/package-store/src/tool-releases.json")
    if spec.is_linux:
        package_paths += [root / "crates/vendor/bubblewrap"]
    if args.remote_runtime_bundle:
        package_paths += [args.remote_runtime_bundle]
    if manifest := aws_lc_manifest(os.environ):
        package_paths.append(manifest)
    package_digest = package_input_digest(
        package_paths,
        {
            "javascriptRuntime": args.javascript_runtime,
            "target": target,
            "protocol": protocol,
            "ripgrep": ripgrep.__dict__,
            "tgrep": tgrep.__dict__,
            "ffmpeg": ffmpeg.__dict__,
            "githubMcp": github_mcp.__dict__,
            "node": node.__dict__ if node else None,
            "remoteRuntimeRelease": remote_release,
        },
    )
    existing = reusable_package(cache_path, package_digest, store)
    if existing:
        record_package_inputs(cache_path, package_digest, source_digest, existing)
        print(
            f"Reused Ash development package ({args.javascript_runtime}) at {existing}"
        )
        return existing

    def build(staging: Path) -> None:
        build_package_directory(
            staging,
            root,
            read_workspace_version(root / "Cargo.toml"),
            spec,
            binaries["ash-app-server"],
            binaries["ash-remote"],
            binaries["ash-remote-server"],
            binaries["ash-exec-server"],
            binaries["ash-app-server-daemon"],
            binaries["ash-code-mode-host"],
            None,
            ripgrep,
            tgrep,
            node,
            bubblewrap,
            protocol_metadata=protocol,
            cloud_device_binary=cloud_device,
            bundle_agent_tools=args.javascript_runtime == "host-provided-node",
            pdf_worker_binary=binaries["ash-pdf-worker"],
            internal_programs={name: binaries[name] for name in INTERNAL_PROGRAMS},
            build_profile=PROFILE,
            windows_sandbox_binary=binaries.get("ash-windows-sandbox"),
            windows_sandbox_service_binary=binaries.get("ash-windows-sandbox-service"),
            git_extension_binary=binaries["ash-git-extension"],
            markdown_math_binary=binaries["ash-markdown-math"],
            media_processing_binary=binaries["ash-media-processing"],
            markdown_extension_binary=binaries["ash-markdown-language-features"],
            github_authentication_binary=binaries["ash-github-authentication"],
            github_extension_binary=binaries["ash-github-extension"],
            ffmpeg_binary=ffmpeg.executable,
            github_mcp_binary=github_mcp.executable,
            remote_ssh_extension_binary=binaries["ash-remote-ssh-extension"],
            dev_container_provider_binary=binaries["ash-dev-container-provider"],
            lldb_extension_binary=binaries["ash-debug-lldb"],
            javascript_debug_extension_binary=binaries["ash-debug-javascript"],
            server_ready_extension_binary=binaries["ash-debug-server-ready"],
            remote_host_binary=binaries["ash-remote-host"],
            voice_host_binary=binaries["ash-voice-host"]
            if args.javascript_runtime == "host-provided-node"
            else None,
            livekit_client_binary=binaries["ash-livekit-client"]
            if args.javascript_runtime == "host-provided-node"
            else None,
            recognizer_binary=binaries["ash-realtime-voice"]
            if args.javascript_runtime == "host-provided-node"
            else None,
            collaboration_server_binary=binaries["ash-collab-server"],
            computer_use_binary=binaries.get("ash-computer-use"),
            livekit_package=livekit_package,
            media_package=media_package,
            remote_runtime_bundle=args.remote_runtime_bundle,
            remote_runtime_release=remote_release,
        )

    package = publish_package(store, binaries["ash-package-store"], build)
    record_package_inputs(cache_path, package_digest, source_digest, package)
    print(f"Prepared Ash development package ({args.javascript_runtime}) at {package}")
    return package


if __name__ == "__main__":
    prepare_development_package(parse_arguments())
