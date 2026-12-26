#!/usr/bin/env python3
"""Build a canonical Ash package directory."""

import argparse
import os
import subprocess
import sys
from pathlib import Path
from typing import Optional, Sequence

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from build.lib.targets import TARGETS, default_target

from build.lib.bubblewrap import resolve_bubblewrap
from build.lib.executable import resolve_github_mcp
from build.lib.package_binaries import build_binaries
from build.lib.package import build_package_directory, load_protocol_metadata
from build.lib.node import resolve_node
from build.lib.ripgrep import resolve_ripgrep
from build.lib.tgrep import resolve_tgrep
from build.lib.version import read_workspace_version

from build.protocol.generate import generate_protocol

REPOSITORY_ROOT = Path(__file__).resolve().parents[1]


DEFAULT_LOCK = REPOSITORY_ROOT / "third_party" / "ripgrep" / "runtime-lock.json"
DEFAULT_CACHE = REPOSITORY_ROOT / "third_party" / ".cache" / "ripgrep"
DEFAULT_NODE_LOCK = REPOSITORY_ROOT / "third_party" / "node" / "runtime-lock.json"
DEFAULT_NODE_CACHE = REPOSITORY_ROOT / "third_party" / ".cache" / "node"


def parse_arguments(
    arguments: Optional[Sequence[str]] = None,
    *,
    default_media_distribution: str = "optional",
) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description=(
            "Build the canonical Ash package directory with pinned, "
            "checksum-verified runtime executables."
        ),
        formatter_class=argparse.ArgumentDefaultsHelpFormatter,
    )
    parser.add_argument(
        "--remote-bin", type=Path, help="Prebuilt local Remote management executable."
    )
    parser.add_argument(
        "--remote-server-bin", type=Path, help="Prebuilt remote runtime executable."
    )
    parser.add_argument(
        "--exec-server-bin", type=Path, help="Prebuilt execution service executable."
    )
    parser.add_argument("--windows-sandbox-service-bin", type=Path)
    parser.add_argument(
        "--media-distribution",
        choices=("none", "optional", "bundled"),
        default=default_media_distribution,
        help="Remote omits media; local hosts install it on demand or bundle it.",
    )
    parser.add_argument(
        "--recognizer-bin", type=Path, help="Prebuilt local recognizer."
    )
    parser.add_argument(
        "--livekit-client-bin", type=Path, help="Prebuilt local LiveKit client."
    )
    parser.add_argument(
        "--capability-archive-dir",
        type=Path,
        help="Persistent output for independent capability release archives.",
    )
    parser.add_argument(
        "--livekit-package-dir",
        type=Path,
        help="Separate on-demand local call server package output.",
    )
    parser.add_argument(
        "--livekit-package-url",
        help="HTTPS release URL for the standalone LiveKit package archive.",
    )
    parser.add_argument(
        "--media-package-dir",
        type=Path,
        help="Separate on-demand media package output.",
    )
    parser.add_argument(
        "--media-package-url",
        help="HTTPS release URL for the standalone media package archive.",
    )
    parser.add_argument(
        "--windows-sandbox-bin",
        type=Path,
        help="Prebuilt Windows sandbox installation and execution helper.",
    )
    parser.add_argument(
        "--target",
        choices=sorted(TARGETS),
        default=None,
        help="Rust target triple. Defaults to the current host target.",
    )
    parser.add_argument(
        "--package-dir",
        type=Path,
        required=True,
        help="New directory to create as the package root.",
    )
    parser.add_argument(
        "--server-bin",
        type=Path,
        help="Prebuilt product-neutral Ash server executable. If omitted, Cargo builds it.",
    )
    parser.add_argument(
        "--app-server-daemon-bin",
        type=Path,
        help="Prebuilt profile-scoped App Server daemon executable. If omitted, Cargo builds it.",
    )
    parser.add_argument(
        "--pdf-worker-bin", type=Path, help="Prebuilt native PDF worker."
    )
    parser.add_argument(
        "--app-tools-verdict-bin",
        type=Path,
        help="Prebuilt app-tools comparison validator.",
    )
    parser.add_argument(
        "--connectors-catalog-bin",
        type=Path,
        help="Prebuilt connector action catalog.",
    )
    parser.add_argument(
        "--dictation-policy-bin",
        type=Path,
        help="Prebuilt dictation policy.",
    )
    parser.add_argument(
        "--voice-policy-bin",
        type=Path,
        help="Prebuilt voice policy.",
    )
    parser.add_argument(
        "--code-mode-host-bin",
        type=Path,
        help="Prebuilt isolated Code Mode Host executable. If omitted, Cargo builds it.",
    )
    parser.add_argument(
        "--git-extension-bin", type=Path, help="Prebuilt Rust Git extension."
    )
    parser.add_argument(
        "--markdown-math-bin", type=Path, help="Prebuilt Rust math extension."
    )
    parser.add_argument(
        "--markdown-extension-bin",
        type=Path,
        help="Prebuilt Rust Markdown language features extension.",
    )
    parser.add_argument(
        "--remote-ssh-extension-bin",
        type=Path,
        help="Prebuilt Rust Remote SSH extension.",
    )
    parser.add_argument(
        "--javascript-debug-extension-bin",
        type=Path,
        help="Prebuilt Rust JavaScript debug provider.",
    )
    parser.add_argument(
        "--server-ready-extension-bin",
        type=Path,
        help="Prebuilt Rust server-ready provider.",
    )
    parser.add_argument(
        "--lldb-extension-bin",
        type=Path,
        help="Optional prebuilt Rust LLDB debugger extension. If omitted, Cargo builds it.",
    )
    parser.add_argument(
        "--dev-container-provider-bin",
        type=Path,
        help="Optional prebuilt Rust Dev Container Provider. If omitted, Cargo builds it.",
    )
    parser.add_argument(
        "--github-authentication-bin",
        type=Path,
        help="Prebuilt Rust GitHub authentication extension.",
    )
    parser.add_argument(
        "--github-extension-bin",
        type=Path,
        help="Prebuilt Rust GitHub API extension.",
    )
    parser.add_argument(
        "--external-js-ext-bin",
        type=Path,
        help="Optional prebuilt Rust/V8 JavaScript extension host. Default packages omit it.",
    )
    parser.add_argument(
        "--rg-bin",
        type=Path,
        help="Local ripgrep executable override instead of the locked download.",
    )
    parser.add_argument(
        "--node-bin",
        type=Path,
        help=(
            "Managed Node.js executable override instead of the locked download. "
            "Required for musl targets."
        ),
    )
    parser.add_argument(
        "--javascript-runtime",
        choices=("packaged-node", "host-provided-node"),
        default="packaged-node",
        help=(
            "Package the locked standalone Node runtime, or require a product host "
            "such as Electron to inject an exact Node-compatible executable."
        ),
    )
    parser.add_argument(
        "--update-public-key",
        default=os.environ.get("ASH_UPDATE_PUBLIC_KEY"),
        help="Ed25519 public key trusted by the independently updated App Server.",
    )
    parser.add_argument(
        "--electron-version",
        help="Exact Electron version required by a Desktop host-provided runtime package.",
    )
    parser.add_argument(
        "--bwrap-bin",
        type=Path,
        help=(
            "Prebuilt Linux Bubblewrap executable. If omitted for Linux, "
            "the vendored upstream source is built with Cargo."
        ),
    )
    parser.add_argument(
        "--cargo",
        default="cargo",
        help="Cargo executable used to build first-party package binaries.",
    )
    parser.add_argument(
        "--cargo-profile",
        default="release",
        help="Cargo profile used to build first-party package binaries.",
    )
    parser.add_argument(
        "--desktop-native-grammars",
        action="store_true",
        help="Link only the built-in grammar set for the Windows Desktop package.",
    )
    parser.add_argument(
        "--ripgrep-lock",
        type=Path,
        default=DEFAULT_LOCK,
        help="Pinned ripgrep runtime lock.",
    )
    parser.add_argument(
        "--cache-root",
        type=Path,
        default=DEFAULT_CACHE,
        help="Verified ripgrep download and extraction cache.",
    )
    parser.add_argument(
        "--node-lock",
        type=Path,
        default=DEFAULT_NODE_LOCK,
        help="Pinned Node.js runtime lock.",
    )
    parser.add_argument(
        "--node-cache-root",
        type=Path,
        default=DEFAULT_NODE_CACHE,
        help="Verified Node.js download and extraction cache.",
    )
    parser.add_argument("--tgrep-bin", type=Path)
    parser.add_argument(
        "--tgrep-lock",
        type=Path,
        default=REPOSITORY_ROOT / "third_party/tgrep/runtime-lock.json",
    )
    parser.add_argument(
        "--tgrep-cache-root",
        type=Path,
        default=REPOSITORY_ROOT / "third_party/.cache/tgrep",
    )
    parser.add_argument(
        "--symbols-dir", type=Path, default=os.environ.get("ASH_SYMBOLS_DIR")
    )
    return parser.parse_args(arguments)


def main(arguments: Optional[Sequence[str]] = None) -> int:
    return build_package(parse_arguments(arguments))


def _prepare_builtin_extensions() -> None:
    subprocess.run(
        ["node", "build/resources/localization.ts"],
        cwd=REPOSITORY_ROOT,
        check=True,
    )
    subprocess.run(
        ["node", "build/builtin/extensions.ts"],
        cwd=REPOSITORY_ROOT,
        check=True,
    )


def build_package(args: argparse.Namespace) -> int:
    media_distribution = args.media_distribution
    if media_distribution == "none" and any(
        value is not None
        for value in (
            args.media_package_dir,
            args.media_package_url,
            args.livekit_package_dir,
            args.livekit_package_url,
            args.recognizer_bin,
            args.livekit_client_bin,
        )
    ):
        raise ValueError("Media-free packages cannot select local media artifacts")
    if media_distribution == "bundled" and (
        args.media_package_dir is not None or args.media_package_url is not None
    ):
        raise ValueError("Bundled media cannot also declare an on-demand media package")
    target = args.target or default_target()
    spec = TARGETS[target]
    if args.desktop_native_grammars and (
        target != "x86_64-pc-windows-msvc" or args.electron_version is None
    ):
        raise ValueError(
            "Downloadable native grammars require Windows x64 Desktop packaging"
        )
    if media_distribution == "bundled":
        from build.lib.sherpa import SUPPORTED_TARGETS

        if target not in SUPPORTED_TARGETS:
            raise ValueError(f"Bundled media is not supported for {target}")
    generate_protocol(root=REPOSITORY_ROOT, cargo=args.cargo)
    _prepare_builtin_extensions()
    protocol_metadata = load_protocol_metadata(REPOSITORY_ROOT)
    inputs = {
        "ash-collab-server": None,
        "ash-app-server": args.server_bin,
        "ash-pdf-worker": args.pdf_worker_bin,
        "ash-app-tools-verdict": args.app_tools_verdict_bin,
        "ash-connectors-catalog": args.connectors_catalog_bin,
        "ash-dictation-policy": args.dictation_policy_bin,
        "ash-voice-policy": args.voice_policy_bin,
        "ash-app-server-daemon": args.app_server_daemon_bin,
        "ash-code-mode-host": args.code_mode_host_bin,
        "ash-git-extension": args.git_extension_bin,
        "ash-markdown-math": args.markdown_math_bin,
        "ash-markdown-language-features": args.markdown_extension_bin,
        "ash-github-authentication": args.github_authentication_bin,
        "ash-github-extension": args.github_extension_bin,
        "ash-remote-ssh-extension": args.remote_ssh_extension_bin,
        "ash-dev-container-provider": args.dev_container_provider_bin,
        "ash-debug-lldb": args.lldb_extension_bin,
        "ash-debug-javascript": args.javascript_debug_extension_bin,
        "ash-debug-server-ready": args.server_ready_extension_bin,
        "ash-remote": args.remote_bin,
        "ash-remote-host": None,
        "ash-remote-server": args.remote_server_bin,
        "ash-exec-server": args.exec_server_bin,
    }
    if media_distribution == "bundled":
        inputs["ash-realtime-voice"] = args.recognizer_bin
        inputs["ash-voice-host"] = None
        inputs["ash-livekit-client"] = args.livekit_client_bin
    elif media_distribution not in ("none", "optional"):
        raise ValueError("Unknown media distribution")
    if args.external_js_ext_bin is not None:
        inputs["ash-external-js-ext"] = args.external_js_ext_bin
    if spec.is_windows:
        inputs["ash-windows-sandbox"] = args.windows_sandbox_bin
        inputs["ash-windows-sandbox-service"] = args.windows_sandbox_service_bin
    elif (
        args.windows_sandbox_bin is not None
        or args.windows_sandbox_service_bin is not None
    ):
        raise RuntimeError("Windows sandbox executable requires a Windows target")
    binaries = build_binaries(
        REPOSITORY_ROOT,
        spec,
        inputs,
        cargo=args.cargo,
        cargo_profile=args.cargo_profile,
        environ=os.environ | {"ASH_DESKTOP_NATIVE_GRAMMARS": "1"}
        if args.desktop_native_grammars
        else None,
    )
    ripgrep = resolve_ripgrep(
        spec,
        args.ripgrep_lock.expanduser().resolve(),
        args.cache_root.expanduser().resolve(),
        explicit_binary=args.rg_bin,
    )
    if args.javascript_runtime == "host-provided-node" and args.node_bin is not None:
        raise RuntimeError(
            "--node-bin cannot be used with --javascript-runtime host-provided-node"
        )
    if (
        args.electron_version is not None
        and args.javascript_runtime != "host-provided-node"
    ):
        raise ValueError(
            "--electron-version requires --javascript-runtime host-provided-node"
        )
    github_mcp = resolve_github_mcp(spec, REPOSITORY_ROOT)
    tgrep = resolve_tgrep(
        spec, args.tgrep_lock, args.tgrep_cache_root, args.tgrep_bin, cargo=args.cargo
    )
    node = (
        resolve_node(
            spec,
            args.node_lock.expanduser().resolve(),
            args.node_cache_root.expanduser().resolve(),
            explicit_binary=args.node_bin,
        )
        if args.javascript_runtime == "packaged-node"
        else None
    )
    bubblewrap = resolve_bubblewrap(
        REPOSITORY_ROOT,
        spec,
        explicit_binary=args.bwrap_bin,
        cargo=args.cargo,
        cargo_profile=args.cargo_profile,
    )
    output = args.package_dir.expanduser().resolve()
    livekit_package = None
    if media_distribution != "none":
        from build.lib.media_package import build_livekit_package

        livekit_package = build_livekit_package(
            args.livekit_package_dir or output.with_name(output.name + "-livekit"),
            REPOSITORY_ROOT,
            spec,
            args.cargo_profile,
            args.livekit_package_url,
            archive_dir=args.capability_archive_dir,
        )

    media_package = None
    if media_distribution == "optional":
        from build.lib.media_package import build_media_package
        from build.lib.media_package import capability_release
        from build.lib.sherpa import SUPPORTED_TARGETS

        if spec.target in SUPPORTED_TARGETS:
            media_root = build_media_package(
                args.media_package_dir or output.with_name(output.name + "-media"),
                REPOSITORY_ROOT,
                spec,
                cargo=args.cargo,
                cargo_profile=args.cargo_profile,
                livekit_client=args.livekit_client_bin,
                recognizer=args.recognizer_bin,
                symbols_dir=args.symbols_dir,
            )
            media_package = capability_release(
                media_root,
                spec,
                args.cargo_profile,
                "media",
                args.media_package_url,
                archive_dir=args.capability_archive_dir,
            )
        elif (
            args.media_package_dir is not None
            or args.livekit_client_bin is not None
            or args.recognizer_bin is not None
        ):
            raise ValueError(
                f"Optional media package is not supported for {spec.target}"
            )
    version = read_workspace_version(REPOSITORY_ROOT / "Cargo.toml")
    output = args.package_dir.expanduser().resolve()
    build_package_directory(
        output,
        REPOSITORY_ROOT,
        version,
        spec,
        binaries["ash-app-server"],
        binaries["ash-remote"],
        binaries["ash-remote-server"],
        binaries["ash-exec-server"],
        binaries["ash-app-server-daemon"],
        binaries["ash-code-mode-host"],
        binaries.get("ash-external-js-ext"),
        ripgrep,
        tgrep,
        node,
        bubblewrap,
        livekit_package=livekit_package,
        media_package=media_package,
        git_extension_binary=binaries["ash-git-extension"],
        markdown_math_binary=binaries["ash-markdown-math"],
        markdown_extension_binary=binaries["ash-markdown-language-features"],
        github_authentication_binary=binaries["ash-github-authentication"],
        github_extension_binary=binaries["ash-github-extension"],
        github_mcp_binary=github_mcp.executable,
        remote_ssh_extension_binary=binaries["ash-remote-ssh-extension"],
        dev_container_provider_binary=binaries["ash-dev-container-provider"],
        lldb_extension_binary=binaries["ash-debug-lldb"],
        javascript_debug_extension_binary=binaries["ash-debug-javascript"],
        server_ready_extension_binary=binaries["ash-debug-server-ready"],
        remote_host_binary=binaries["ash-remote-host"],
        voice_host_binary=binaries.get("ash-voice-host")
        if media_distribution == "bundled"
        else None,
        livekit_client_binary=binaries.get("ash-livekit-client")
        if media_distribution == "bundled"
        else None,
        recognizer_binary=binaries.get("ash-realtime-voice")
        if media_distribution == "bundled"
        else None,
        collaboration_server_binary=binaries["ash-collab-server"],
        protocol_metadata=protocol_metadata,
        pdf_worker_binary=binaries["ash-pdf-worker"],
        app_tools_verdict_binary=binaries["ash-app-tools-verdict"],
        connectors_catalog_binary=binaries["ash-connectors-catalog"],
        dictation_policy_binary=binaries["ash-dictation-policy"],
        voice_policy_binary=binaries["ash-voice-policy"],
        update_public_key=args.update_public_key,
        build_profile=args.cargo_profile,
        electron_version=args.electron_version,
        symbols_dir=args.symbols_dir,
        windows_sandbox_service_binary=binaries.get("ash-windows-sandbox-service"),
        windows_sandbox_binary=binaries["ash-windows-sandbox"]
        if spec.is_windows
        else None,
    )
    print("Built Ash {} package at {}".format(target, output))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
