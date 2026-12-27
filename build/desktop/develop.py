#!/usr/bin/env python3
"""Publish incremental Desktop backend builds against prepared shared resources."""

import argparse
import json
import os
import re
import sys
import subprocess
import tempfile
import uuid
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from build.lib.package_binaries import build_binaries
from build.lib.development_build import test_only_sources
from build.lib.development_store import publish_generation
from build.lib.development_store import publish_binary_generation
from build.lib.development_store import publish_language_generation
from build.lib.development_store import publish_product_generation
from build.lib.product_resources import (
    GITHUB_TOOL_CATALOG_LIMIT,
    PRODUCT_RESOURCES,
    read_product_resource,
)
from build.lib.development_store import frozen_binary
from build.lib.file_lock import exclusive_lock
from build.lib.cargo_cache import leased_cache
from build.lib.cargo import read_source_layout
from build.prepare import (
    PROFILE,
    current_package,
    development_binary_inputs,
    development_root,
    parse_arguments,
    prepare_development_package,
)
from build.lib.targets import TARGETS, TargetSpec, default_target
from build.desktop.live import build_live, live_directory, select_native_host

ROOT = Path(__file__).resolve().parents[2]
SOURCE_LAYOUT = read_source_layout()
NATIVE_BINARIES = {
    **SOURCE_LAYOUT["nativeExtensionBinaries"],
    **{
        name: entry["program"]
        for name, entry in SOURCE_LAYOUT["internalExtensionBinaries"].items()
    },
}
LANGUAGE_FIELDS = SOURCE_LAYOUT["languageExtensionFields"]


def _snapshot_product(root: Path, directory: Path, name: str) -> Path:
    data = read_product_resource(root / "resources", name)
    snapshot = directory / PRODUCT_RESOURCES[name]
    snapshot.parent.mkdir(parents=True, exist_ok=True)
    snapshot.write_bytes(data)
    return snapshot


def _github_catalog(binary: Path, lifetime: ExitStack) -> Path:
    # Read the compiled input, never a second (potentially newer) editor save.
    output = Path(lifetime.enter_context(tempfile.TemporaryDirectory())) / "tools.yaml"
    with output.open("wb") as stream:
        subprocess.run(
            [str(binary), "--export-agent-catalog"],
            stdin=subprocess.DEVNULL,
            stdout=stream,
            check=True,
            timeout=15,
        )
    if not 0 < output.stat().st_size <= GITHUB_TOOL_CATALOG_LIMIT:
        raise ValueError("Invalid GitHub tool catalog size")
    return output


def build_development_server(
    *,
    root: Path = ROOT,
    prepare: bool = False,
    protocol_prepared: bool = False,
    pdf_worker_only: bool = False,
    extension_only: str | None = None,
    context_file: str | None = None,
) -> tuple[bool, str]:
    spec = TARGETS[default_target()]
    publication = _build_context(prepare, context_file)
    shared_directory = root / ".build/desktop/dev/app-server"
    directory = shared_directory
    if os.environ.get("ASH_DEV_SUBSECOND") == "1":
        pointer = Path(os.environ["ASH_DEV_APP_SERVER_GENERATION"])
        if not pointer.is_absolute() or pointer.name != "current.json":
            raise ValueError(
                "Subsecond requires an isolated development runtime pointer"
            )
        directory = pointer.parent
    directory.mkdir(parents=True, exist_ok=True)
    shared_directory.mkdir(parents=True, exist_ok=True)
    test_index = directory / "test-only.json"
    if extension_only in PRODUCT_RESOURCES:
        with exclusive_lock(shared_directory / "build.lock", create=True):
            runtime = _serving_runtime(directory)
            with tempfile.TemporaryDirectory() as temporary:
                result = publish_product_generation(
                    _snapshot_product(root, Path(temporary), extension_only),
                    directory / extension_only,
                    name=extension_only,
                    base_runtime=Path(runtime).name,
                )
            print(f"[{extension_only}] Published {result[1]}")
            return result
    if extension_only in LANGUAGE_FIELDS:
        with exclusive_lock(shared_directory / "build.lock", create=True):
            return _publish_language(root, directory, extension_only)
    if pdf_worker_only or extension_only is not None:
        binary = (
            "ash-pdf-worker" if pdf_worker_only else NATIVE_BINARIES[extension_only]
        )
        store = "pdf-worker" if pdf_worker_only else binary
        with exclusive_lock(shared_directory / "build.lock", create=True):
            # A standalone build can add production reads outside its own crate.
            test_index.unlink(missing_ok=True)
            return _build_helper(root, spec, directory, binary, store)
    with ExitStack() as frozen, ThreadPoolExecutor(max_workers=1) as startup:
        if not prepare:
            frozen.enter_context(
                leased_cache(
                    root,
                    profile=PROFILE,
                    target_triple=spec.target if spec.is_windows else None,
                )
            )
        preloads = []
        replacements = {}

        def preload(name: str, executable: Path) -> None:
            if spec.is_windows and name == "ash-app-server":
                executable = frozen.enter_context(frozen_binary(executable, directory))
                replacements[name] = executable
                # Windows first-image loading can block CreateProcess for seconds.
                # Start its read-only version command while the isolated media
                # groups and publication still run. No backend/profile is opened.
                preloads.append(startup.submit(_load_app_server, executable))

        with exclusive_lock(shared_directory / "build.lock", create=True):
            test_index.unlink(missing_ok=True)
            store = development_root(root, spec.target, "host-provided-node")
            inputs = development_binary_inputs(spec, desktop=True)
            package = (
                prepare_development_package(parse_arguments([]), root=root)
                if prepare
                else current_package(store)
            )
            binaries = (
                {}
                if prepare
                else build_binaries(
                    root,
                    spec,
                    inputs,
                    cargo="cargo",
                    cargo_profile=PROFILE,
                    host_build=True,
                    protocol_prepared=protocol_prepared,
                    on_rebuilt_binary=preload if spec.is_windows else None,
                    plan_directory=directory,
                )
            )
            # Cargo outputs are mutable until publication freezes them. Keep the
            # build lock through selection so another watcher cannot overtake us.
            binaries.update(replacements)
            live = live_directory()
            namespace = None
            if live is not None:
                host = binaries.get(
                    "ash-app-server",
                    package
                    / "bin"
                    / ("ash-app-server.exe" if spec.is_windows else "ash-app-server"),
                )
                namespace = build_live(
                    root, protocol_prepared=protocol_prepared, native_host=host
                )
            if os.environ.get("ASH_DEV_SUBSECOND") == "1" and not prepare:
                # Even a build identical to the prepared binaries must replace the
                # externally started Subsecond process on the first fallback.
                marker = directory / "ash-subsecond-fallback"
                marker.write_text("normal runtime\n")
                binaries[marker.name] = marker
            products = None
            if not prepare:
                products = Path(frozen.enter_context(tempfile.TemporaryDirectory()))
                for name in PRODUCT_RESOURCES:
                    _snapshot_product(root, products, name)
            result = publish_generation(
                package,
                binaries,
                directory,
                product_resources=products,
                publication=publication,
                github_catalog=(
                    _github_catalog(binaries["ash-github-extension"], frozen)
                    if "ash-github-extension" in binaries
                    else None
                ),
            )
            if live is not None and namespace is not None:
                select_native_host(live, namespace)
            files = test_only_sources(root, store if prepare else directory, inputs)
            if files:
                test_index.write_text(
                    json.dumps({"runtime": f"generations/{result[1]}", "files": files}),
                    encoding="utf-8",
                )
        print(
            f"[app-server] {'Published' if result[0] else 'Unchanged'} {result[1]}",
            flush=True,
        )
        for preload_result in preloads:
            preload_result.result()
    return result


def _serving_runtime(directory: Path) -> str:
    pointer = json.loads((directory / "current.json").read_text(encoding="utf-8"))
    runtime = pointer.get("runtime") if isinstance(pointer, dict) else None
    if (
        not isinstance(runtime, str)
        or pointer.get("version") != 3
        or not re.fullmatch(r"generations/[a-f0-9]{64}", runtime)
    ):
        raise ValueError("Invalid App Server generation")
    return runtime


def _publish_language(root: Path, directory: Path, name: str) -> tuple[bool, str]:
    runtime = _serving_runtime(directory)
    package = root / "extensions" / name
    manifest = json.loads((package / "package.json").read_text(encoding="utf-8"))
    base = directory / runtime / "ash-resources/extensions" / name / "package.json"
    original = json.loads(base.read_text(encoding="utf-8"))
    fields = LANGUAGE_FIELDS[name]
    (server,) = manifest["ashLanguageServers"]["servers"]
    (serving,) = original["ashLanguageServers"]["servers"]
    patch = {key: server[key] for key in fields if key in server}
    for key in fields:
        server.pop(key, None)
        serving.pop(key, None)
    if manifest != original:
        raise ValueError("Language extension requires full resource preparation")
    if not isinstance(patch.get("initializeFromSettings", False), bool):
        raise ValueError("initializeFromSettings must be boolean")
    if not isinstance(patch.get("initializationOptions", {}), dict):
        raise ValueError("initializationOptions must be an object")
    with tempfile.TemporaryDirectory() as temporary:
        output = Path(temporary)
        if "entrypoint" in fields:
            subprocess.run(
                [
                    "node",
                    str(ROOT / "build/builtin/bundleLanguage.ts"),
                    str(package),
                    str(output),
                    json.dumps({**server, **patch}),
                ],
                cwd=root,
                check=True,
            )
        data = json.dumps(patch, sort_keys=True).encode()
        if len(data) > 256 * 1024:
            raise ValueError("Language settings exceed the resource budget")
        (output / "language.json").write_bytes(data)
        result = publish_language_generation(
            output, directory / f"language-{name}", base_runtime=Path(runtime).name
        )
    print(
        f"[{name}] {'Published' if result[0] else 'Unchanged'} {result[1]}", flush=True
    )
    return result


def _build_helper(
    root: Path, spec: TargetSpec, directory: Path, binary: str, name: str
) -> tuple[bool, str]:
    runtime = _serving_runtime(directory)
    store = directory / name
    with (
        ExitStack() as frozen,
        leased_cache(
            root,
            profile=PROFILE,
            target_triple=spec.target if spec.is_windows else None,
        ),
    ):
        binaries = build_binaries(
            root,
            spec,
            {binary: None},
            cargo="cargo",
            cargo_profile=PROFILE,
            host_build=True,
            plan_directory=store,
        )
        changed, generation = publish_binary_generation(
            binaries[binary],
            store,
            base_runtime=Path(runtime).name,
            github_catalog=(
                _github_catalog(binaries[binary], frozen)
                if binary == "ash-github-extension"
                else None
            ),
            # The JS adapter and auto-attach bootstrap resolve assets relative to current_exe.
            resources=(
                directory / runtime / "ash-resources/extensions/debug-javascript"
                if binary == "ash-debug-javascript"
                else None
            ),
        )
    print(
        f"[{name}] {'Published' if changed else 'Unchanged'} {generation}",
        flush=True,
    )
    return changed, generation


def _build_context(prepare: bool, source: str | None) -> dict:
    if source is None:
        return {
            "buildId": str(uuid.uuid4()),
            "reason": "prepared-runtime-selection" if prepare else "manual-build",
            "files": [],
            "omittedFileCount": 0,
        }
    data = Path(source).read_bytes()
    if len(data) > 262_144:
        raise ValueError("Development build context is oversized")
    context = json.loads(data)
    if not isinstance(context, dict) or set(context) - {
        "buildId",
        "reason",
        "files",
        "buildLog",
        "omittedFileCount",
    }:
        raise ValueError("Invalid development build context")
    if not isinstance(context.get("buildId"), str):
        raise ValueError("Invalid development build ID")
    uuid.UUID(context["buildId"])
    if context.get("reason") not in {"source-change", "initial-build"}:
        raise ValueError("Invalid development build reason")
    files = context.get("files")
    if (
        not isinstance(files, list)
        or len(files) > 128
        or any(
            not isinstance(file, str)
            or not file
            or len(file) > 1024
            or file.startswith("/")
            or "\\" in file
            or ":" in file
            or any(part in {"", ".", ".."} for part in file.split("/"))
            or "\0" in file
            for file in files
        )
    ):
        raise ValueError("Invalid development build source paths")
    omitted = context.get("omittedFileCount")
    if type(omitted) is not int or omitted < 0:
        raise ValueError("Invalid development build omitted file count")
    if "buildLog" in context and (
        not isinstance(context["buildLog"], str)
        or not Path(context["buildLog"]).is_absolute()
        or len(context["buildLog"]) > 4096
    ):
        raise ValueError("Invalid development build log path")
    return context


def _load_app_server(executable: Path) -> None:
    subprocess.run(
        [str(executable), "--version"],
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
        check=True,
        timeout=30,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--protocol-prepared",
        action="store_true",
        help="Reuse the protocol already prepared by the source watcher",
    )
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument(
        "--prepare",
        action="store_true",
        help="Prepare the shared package and publish its Desktop generation",
    )
    mode.add_argument("--pdf-worker-only", action="store_true")
    mode.add_argument(
        "--extension-only",
        choices=[*NATIVE_BINARIES, *LANGUAGE_FIELDS, *PRODUCT_RESOURCES],
    )
    arguments = parser.parse_args()
    build_development_server(
        prepare=arguments.prepare,
        protocol_prepared=arguments.protocol_prepared,
        pdf_worker_only=arguments.pdf_worker_only,
        extension_only=arguments.extension_only,
        # Every watcher save uses a new diagnostic path. Consume it before
        # computing Cargo input identity or launching compiler subprocesses.
        context_file=os.environ.pop("ASH_DEV_BUILD_CONTEXT_FILE", None),
    )
