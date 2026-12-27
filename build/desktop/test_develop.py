"""Incremental development runtime publication contracts."""

import json
import multiprocessing
import os
import re
import shutil
import subprocess
import tempfile
import unittest
import threading
import uuid
from contextlib import contextmanager
from pathlib import Path
from unittest.mock import patch
from build.desktop import develop
from build.lib import development_store


def hold_process_lease(path, connection):
    with Path(path).open("r+b") as file:
        if os.name == "nt":
            import msvcrt

            msvcrt.locking(file.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl

            fcntl.flock(file, fcntl.LOCK_SH)
        connection.send("ready")
        connection.recv()


@contextmanager
def process_lease(path):
    context = multiprocessing.get_context("spawn")
    parent, child = context.Pipe()
    process = context.Process(target=hold_process_lease, args=(str(path), child))
    process.start()
    child.close()
    try:
        if not parent.poll(10) or parent.recv() != "ready":
            raise AssertionError("lease process did not become ready")
        yield
        parent.send("release")
        process.join(10)
        if process.exitcode != 0:
            raise AssertionError(f"lease process failed: {process.exitcode}")
    finally:
        if process.is_alive():
            process.terminate()
            process.join(10)
        parent.close()


def publish_in_process(package, binary, directory, start, connection):
    start.wait(10)
    try:
        connection.send(
            development_store.publish_generation(
                Path(package), {"ash-app-server": Path(binary)}, Path(directory)
            )
        )
    except Exception as error:
        connection.send(repr(error))
    finally:
        connection.close()


def prepared_package(root: Path) -> Path:
    package = root / "package"
    for directory in (
        "bin",
        "ash-path",
        "ash-resources/tgrep",
        "ash-resources/extensions/rust",
    ):
        (package / directory).mkdir(parents=True)
    for name, contents in {
        "bin/ash-app-server": "old",
        "bin/ash-app-server-daemon": "daemon",
        "bin/ash-code-mode-host": "host",
        "ash-path/rg": "rg",
        "ash-resources/tgrep/tgrep": "tgrep",
        "ash-resources/extensions/rust/package.json": '{"name":"rust"}',
    }.items():
        (package / name).write_text(contents)
    for relative in develop.PRODUCT_RESOURCES.values():
        for tree in (package / "ash-resources", root / "resources"):
            path = tree / relative
            path.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(develop.ROOT / "resources" / relative, path)
    return package


class DevelopTests(unittest.TestCase):
    def test_editor_implementations_are_not_app_server_compile_inputs(self):
        # Cargo's package graph does not reveal include_str!/include_bytes! edges.
        server = develop.ROOT / "crates/app-server"
        embedded = re.compile(r'include(?:_str|_bytes)?!\s*\(\s*"([^"]+)"')
        sources = [server / "build.rs", *(server / "src").rglob("*.rs")]
        for source in sources:
            for entry in embedded.findall(source.read_text(encoding="utf-8")):
                for relative in develop.PRODUCT_RESOURCES.values():
                    self.assertNotIn(f"resources/{relative}", entry, str(source))
                for name in develop.LANGUAGE_FIELDS:
                    self.assertNotIn(
                        f"extensions/{name}/package.json", entry, str(source)
                    )
                for name in develop.SOURCE_LAYOUT["nativeExtensionBinaries"]:
                    self.assertNotIn(f"extensions/{name}/", entry, str(source))
                for helper in develop.SOURCE_LAYOUT[
                    "internalExtensionBinaries"
                ].values():
                    source_dir = develop.ROOT / helper["source"]
                    self.assertFalse(
                        (source.parent / entry).resolve().is_relative_to(source_dir),
                        str(source),
                    )

    def test_product_documents_publish_separately_without_building_or_replacing_host(
        self,
    ):
        with (
            tempfile.TemporaryDirectory() as temporary,
            patch.object(develop, "build_binaries") as cargo,
        ):
            root = Path(temporary)
            directory = root / ".build/desktop/dev/app-server"
            package = prepared_package(root)
            _, base = development_store.publish_generation(package, {}, directory)
            pointer = (directory / "current.json").read_bytes()
            for name, relative in develop.PRODUCT_RESOURCES.items():
                source = root / "resources" / relative
                original = source.read_bytes()
                source.write_bytes(original + b"\n")
                changed, generation = develop.build_development_server(
                    root=root, extension_only=name
                )
                self.assertTrue(changed)
                store = directory / name
                selected = (store / "current.json").read_bytes()
                runtime = store / "generations" / generation
                published = runtime / "ash-resources" / relative
                self.assertEqual(published.read_bytes(), original + b"\n")
                metadata = json.loads((runtime / "ash-development.json").read_bytes())
                self.assertEqual(metadata["base_runtime"], base)
                self.assertEqual(
                    metadata["binaries"],
                    {"ash-resources/" + relative: development_store.sha256(published)},
                )
                for invalid in (b"{", b"null", b" " * (1024 * 1024 + 1)):
                    source.write_bytes(invalid)
                    with self.assertRaises(ValueError):
                        develop.build_development_server(root=root, extension_only=name)
                    self.assertEqual((store / "current.json").read_bytes(), selected)
                source.unlink()
                os.link(published, source)
                with self.assertRaises(ValueError):
                    develop.build_development_server(root=root, extension_only=name)
                source.unlink()
                source.write_bytes(original)
                self.assertEqual((directory / "current.json").read_bytes(), pointer)
                self.assertEqual(
                    (
                        directory / "generations" / base / "ash-resources" / relative
                    ).read_bytes(),
                    original,
                )
            cargo.assert_not_called()

    @unittest.skipIf(os.name == "nt", "Creating symlinks can require elevation")
    def test_product_publisher_rejects_redirected_source_root(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            package = prepared_package(root)
            directory = root / ".build/desktop/dev/app-server"
            development_store.publish_generation(package, {}, directory)
            resources = root / "resources"
            resources.rename(root / "redirect")
            resources.symlink_to(root / "redirect", target_is_directory=True)
            for name in develop.PRODUCT_RESOURCES:
                with self.assertRaises(ValueError):
                    develop.build_development_server(root=root, extension_only=name)
                self.assertFalse((directory / name / "current.json").exists())

    def test_language_settings_publish_without_cargo_and_fail_closed(self):
        with (
            tempfile.TemporaryDirectory() as temporary,
            patch.object(develop, "build_binaries") as cargo,
        ):
            root = Path(temporary)
            directory = root / ".build/desktop/dev/app-server"
            package = prepared_package(root)
            source = root / "extensions/rust/package.json"
            source.parent.mkdir(parents=True)
            manifest = json.loads(
                (develop.ROOT / "extensions/rust/package.json").read_bytes()
            )
            installed = package / "ash-resources/extensions/rust/package.json"
            installed.write_text(json.dumps(manifest))
            _, base = development_store.publish_generation(package, {}, directory)
            pointer = (directory / "current.json").read_bytes()
            (server,) = manifest["ashLanguageServers"]["servers"]
            server["initializationOptions"] = {"checkOnSave": False}
            source.write_text(json.dumps(manifest))

            def publish():
                return develop.build_development_server(
                    root=root, extension_only="rust"
                )

            changed, generation = publish()
            self.assertTrue(changed)
            self.assertEqual(publish(), (False, generation))
            store = directory / "language-rust"
            selected = (store / "current.json").read_bytes()
            runtime = store / json.loads(selected)["runtime"]
            data = json.loads((runtime / "ash-resources/language.json").read_bytes())
            self.assertEqual(
                data,
                {
                    "initializeFromSettings": True,
                    "initializationOptions": {"checkOnSave": False},
                },
            )
            self.assertEqual(
                json.loads((runtime / "ash-development.json").read_bytes())[
                    "base_runtime"
                ],
                base,
            )
            for key, value in (
                ("initializeFromSettings", "other"),
                ("executable", "other"),
            ):
                source.write_text(
                    json.dumps(
                        manifest
                        | {
                            "ashLanguageServers": {
                                "version": 1,
                                "servers": [server | {key: value}],
                            }
                        }
                    )
                )
                with self.assertRaises(ValueError):
                    publish()
            self.assertEqual((directory / "current.json").read_bytes(), pointer)
            self.assertEqual((store / "current.json").read_bytes(), selected)
            cargo.assert_not_called()

    def test_typescript_publication_freezes_the_selected_entry_and_keeps_last_good_bundle(
        self,
    ):
        with (
            tempfile.TemporaryDirectory() as temporary,
            patch.object(develop, "build_binaries") as cargo,
        ):
            root = Path(temporary)
            directory = root / ".build/desktop/dev/app-server"
            package = prepared_package(root)
            source = root / "extensions/typescript-basics"
            source.mkdir(parents=True)
            installed = package / "ash-resources/extensions/typescript-basics"
            installed.mkdir()
            manifest = json.loads(
                (
                    develop.ROOT / "extensions/typescript-basics/package.json"
                ).read_bytes()
            )
            server = manifest["ashLanguageServers"]["servers"][0]
            server["runtimePackages"] = []
            (installed / "package.json").write_text(json.dumps(manifest))
            development_store.publish_generation(package, {}, directory)
            pointer = (directory / "current.json").read_bytes()
            server["entrypoint"] = "custom.mjs"
            (source / "package.json").write_text(json.dumps(manifest))
            (source / "custom.mjs").write_text("console.log('first adapter')")

            # Run the real bundler from its checkout with only the isolated source as input.
            def publish():
                return develop.build_development_server(
                    root=root, extension_only="typescript-basics"
                )

            changed, _ = publish()
            self.assertTrue(changed)
            store = directory / "language-typescript-basics"
            selected = (store / "current.json").read_bytes()
            resources = store / json.loads(selected)["runtime"] / "ash-resources"
            (source / "custom.mjs").write_text("console.log('second adapter')")
            self.assertIn("first adapter", (resources / "custom.mjs").read_text())
            self.assertEqual(
                json.loads((resources / "language.json").read_bytes()),
                {"entrypoint": "custom.mjs"},
            )
            server["entrypoint"] = "../escape.mjs"
            (source / "package.json").write_text(json.dumps(manifest))
            with self.assertRaises(subprocess.CalledProcessError):
                publish()
            self.assertEqual((store / "current.json").read_bytes(), selected)
            self.assertEqual((directory / "current.json").read_bytes(), pointer)
            cargo.assert_not_called()

    @patch.object(develop, "_github_catalog")
    def test_native_extension_is_published_against_the_serving_runtime(self, export):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            directory = root / ".build/desktop/dev/app-server"
            package = prepared_package(root)
            adapter = Path(
                "ash-resources/extensions/debug-javascript/src/adapter-runtime.cjs"
            )
            (package / adapter).parent.mkdir(parents=True)
            (package / adapter).write_text("adapter")
            _, base = development_store.publish_generation(package, {}, directory)
            pointer = (directory / "current.json").read_bytes()
            catalog = root / "tools.yaml"
            catalog.write_text("compiled GitHub catalog")
            export.return_value = catalog
            for name, program in develop.NATIVE_BINARIES.items():
                with self.subTest(extension=name):
                    binary = root / (program + (".exe" if os.name == "nt" else ""))
                    binary.write_text(name)
                    with patch.object(
                        develop, "build_binaries", return_value={program: binary}
                    ) as build:
                        changed, generation = develop.build_development_server(
                            root=root, extension_only=name
                        )
                        self.assertTrue(changed)
                        self.assertEqual(build.call_args.args[2], {program: None})
                        self.assertEqual(
                            develop.build_development_server(
                                root=root, extension_only=name
                            ),
                            (False, generation),
                        )
                        binary.write_text("changed")
                        build.side_effect = RuntimeError("compilation failed")
                        with self.assertRaisesRegex(RuntimeError, "compilation failed"):
                            develop.build_development_server(
                                root=root, extension_only=name
                            )
                    store = directory / program
                    selected = json.loads((store / "current.json").read_text())
                    self.assertEqual(selected["runtime"], f"generations/{generation}")
                    runtime = store / selected["runtime"]
                    self.assertEqual((runtime / "bin" / binary.name).read_text(), name)
                    metadata = json.loads(
                        (runtime / "ash-development.json").read_text()
                    )
                    self.assertEqual(metadata["base_runtime"], base)
                    if name == "github":
                        resource = runtime / development_store.GITHUB_CATALOG
                        self.assertEqual(resource.read_bytes(), catalog.read_bytes())
                        self.assertIn(
                            development_store.GITHUB_CATALOG, metadata["binaries"]
                        )
                    if name == "debug-javascript":
                        self.assertEqual((runtime / adapter).read_text(), "adapter")
                    else:
                        self.assertFalse((runtime / adapter).exists())
                    self.assertEqual((directory / "current.json").read_bytes(), pointer)

    def test_mixed_build_replaces_the_prepared_github_catalog(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            package = prepared_package(root)
            directory = root / "deployment"
            resource = package / development_store.GITHUB_CATALOG
            resource.parent.mkdir(parents=True)
            resource.write_text("old")
            compiled = root / "compiled"
            compiled.write_text("fresh")
            _, generation = development_store.publish_generation(
                package, {}, directory, github_catalog=compiled
            )
            published = directory / "generations" / generation
            self.assertEqual(
                (published / development_store.GITHUB_CATALOG).read_text(), "fresh"
            )
            self.assertEqual(resource.read_text(), "old")
            compiled.write_text("next")
            with development_store.shared_lock(published / ".lease"):
                self.assertTrue(
                    development_store.publish_generation(
                        package, {}, directory, github_catalog=compiled
                    )[0]
                )
                self.assertEqual(
                    (published / development_store.GITHUB_CATALOG).read_text(), "fresh"
                )

    def test_pdf_worker_only_updates_its_own_generation(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            package = prepared_package(root)
            directory = root / ".build/desktop/dev/app-server"
            _, base = development_store.publish_generation(package, {}, directory)
            pointer = (directory / "current.json").read_bytes()
            binary = root / f"ash-pdf-worker{'.exe' if os.name == 'nt' else ''}"
            binary.write_text("updated PDF worker")
            with patch.object(
                develop, "build_binaries", return_value={"ash-pdf-worker": binary}
            ) as build:
                changed, generation = develop.build_development_server(
                    root=root, pdf_worker_only=True
                )
            self.assertTrue(changed)
            self.assertEqual(build.call_args.args[2], {"ash-pdf-worker": None})
            self.assertEqual((directory / "current.json").read_bytes(), pointer)
            runtime = directory / "pdf-worker/generations" / generation
            self.assertEqual(
                (runtime / "bin" / binary.name).read_text(), "updated PDF worker"
            )
            metadata = json.loads((runtime / "ash-development.json").read_text())
            self.assertEqual(metadata["base_runtime"], base)

    def test_build_trigger_survives_publication_without_changing_runtime_identity(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            package = prepared_package(root)
            binary = root / "ash-app-server"
            binary.write_text("compiled")
            directory = root / ".build/desktop/dev/app-server"
            _, previous = development_store.publish_generation(package, {}, directory)
            context = {
                "buildId": str(uuid.uuid4()),
                "reason": "source-change",
                "files": ["crates/app-server/src/startup.rs"],
                "omittedFileCount": 0,
                "buildLog": str(root / "build.log"),
            }
            source = root / "context.json"
            source.write_text(json.dumps(context))
            with (
                patch.object(develop, "current_package", return_value=package),
                patch.object(
                    develop, "build_binaries", return_value={"ash-app-server": binary}
                ),
            ):
                changed, current = develop.build_development_server(
                    root=root, context_file=str(source)
                )
                self.assertTrue(changed)
                record = json.loads((directory / "publication.json").read_text())
                self.assertEqual(
                    {
                        **context,
                        "version": 1,
                        "timestampMillis": record["timestampMillis"],
                        "previousRuntime": f"generations/{previous}",
                        "runtime": f"generations/{current}",
                    },
                    record,
                )
                context["buildId"] = str(uuid.uuid4())
                source.write_text(json.dumps(context))
                self.assertEqual(
                    (False, current),
                    develop.build_development_server(
                        root=root, context_file=str(source)
                    ),
                )
                self.assertEqual(
                    record, json.loads((directory / "publication.json").read_text())
                )
            development_store.publish_generation(package, {}, directory)
            self.assertFalse((directory / "publication.json").exists())

    def test_invalid_build_context_is_rejected_before_building(self):
        with tempfile.TemporaryDirectory() as temporary:
            source = Path(temporary) / "context.json"
            for files in [
                ["../outside.rs"],
                ["/absolute.rs"],
                ["C:/outside.rs"],
                ["file\0.rs"],
            ]:
                source.write_text(
                    json.dumps(
                        {
                            "buildId": str(uuid.uuid4()),
                            "reason": "source-change",
                            "files": files,
                            "omittedFileCount": 0,
                        }
                    )
                )
                with (
                    patch.object(develop, "build_binaries") as build,
                ):
                    with self.assertRaisesRegex(ValueError, "source paths"):
                        develop.build_development_server(context_file=str(source))
                    build.assert_not_called()

    def test_publication_collects_an_abandoned_image_pin_and_its_unreferenced_object(
        self,
    ):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            package = prepared_package(root)
            directory = root / "development"
            development_store.publish_generation(package, {}, directory)
            binary = root / "unused-image"
            binary.write_text("abandoned executable")
            digest = development_store.sha256(binary)
            immutable = directory / "objects" / digest
            shutil.copy2(binary, immutable)
            pin = directory / f".loading-{uuid.uuid4()}"
            pin.mkdir()
            (pin / ".lease").touch()
            os.link(immutable, pin / binary.name)
            development_store.publish_generation(package, {}, directory)
            self.assertFalse(pin.exists())
            self.assertFalse(immutable.exists())

    def test_windows_image_loading_overlaps_remaining_build_and_publication(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            package = prepared_package(root)
            binary = root / "ash-app-server.exe"
            binary.write_text("compiled image")
            entered = threading.Event()
            published = threading.Event()

            def load(executable):
                self.assertEqual(binary.name, executable.name)
                self.assertEqual("compiled image", executable.read_text())
                self.assertNotEqual(binary, executable)
                entered.set()
                self.assertTrue(
                    published.wait(5), "version loading blocked publication"
                )

            def build(*args, on_rebuilt_binary, **kwargs):
                on_rebuilt_binary("ash-app-server", binary)
                self.assertTrue(
                    entered.wait(5), "image loading did not start during the build"
                )
                return {"ash-app-server": binary}

            def publish(*args, **kwargs):
                self.assertTrue(entered.is_set())
                self.assertEqual(
                    "compiled image", args[1]["ash-app-server"].read_text()
                )
                published.set()
                return True, "generation"

            with (
                patch.object(
                    develop, "default_target", return_value="x86_64-pc-windows-msvc"
                ),
                patch.object(develop, "current_package", return_value=package),
                patch.object(develop, "_load_app_server", side_effect=load),
                patch.object(develop, "build_binaries", side_effect=build),
                patch.object(develop, "publish_generation", side_effect=publish),
            ):
                self.assertEqual(
                    (True, "generation"), develop.build_development_server(root=root)
                )

    def test_frozen_image_survives_collection_and_is_reused_without_copying_cargo(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            package = prepared_package(root)
            directory = root / "development"
            binary = root / "ash-app-server"
            binary.write_text("compiled image")
            with development_store.frozen_binary(binary, directory) as frozen:
                binary.write_text("next Cargo write")
                self.assertEqual("compiled image", frozen.read_text())
                development_store.publish_generation(package, {}, directory)
                self.assertTrue(frozen.exists(), "collection removed a pinned image")
                _, generation = development_store.publish_generation(
                    package, {"ash-app-server": frozen}, directory
                )
                selected = directory / "generations" / generation / "bin/ash-app-server"
                self.assertTrue(os.path.samefile(frozen, selected))
            self.assertEqual("compiled image", selected.read_text())
            self.assertEqual([], list(directory.glob(".loading-*")))

    def test_publication_retries_a_transient_windows_directory_lock(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            package = prepared_package(root)
            directory = root / "development"
            original = Path.rename
            attempts = []

            def rename(source, target):
                if source.name.startswith(".staging-"):
                    attempts.append(source)
                    if len(attempts) == 1:
                        error = PermissionError("sharing conflict")
                        error.winerror = 5
                        raise error
                return original(source, target)

            with (
                patch.object(Path, "rename", rename),
                patch.object(development_store.time, "sleep") as sleep,
            ):
                changed, generation = development_store.publish_generation(
                    package, {}, directory
                )
            self.assertTrue(changed)
            self.assertEqual(2, len(attempts))
            sleep.assert_called_once_with(0.01)
            self.assertEqual(
                f"generations/{generation}",
                json.loads((directory / "current.json").read_text())["runtime"],
            )
            self.assertEqual([], list(directory.glob(".staging-*")))

    def test_permanent_windows_directory_lock_keeps_the_selected_generation(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            package = prepared_package(root)
            directory = root / "development"
            development_store.publish_generation(package, {}, directory)
            pointer = (directory / "current.json").read_bytes()
            binary = root / "changed"
            binary.write_text("changed")
            error = PermissionError("permanent access denial")
            error.winerror = 5
            with (
                patch.object(Path, "rename", side_effect=error) as rename,
                patch.object(development_store.time, "sleep") as sleep,
            ):
                with self.assertRaises(PermissionError):
                    development_store.publish_generation(
                        package, {"ash-app-server": binary}, directory
                    )
            self.assertEqual(7, rename.call_count)
            self.assertEqual(6, sleep.call_count)
            self.assertEqual(pointer, (directory / "current.json").read_bytes())
            self.assertEqual([], list(directory.glob(".staging-*")))

    def test_generations_keep_declarative_resources_readable_as_single_link_files(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            package = prepared_package(root)
            directory = root / "development"
            first = development_store.publish_generation(package, {}, directory)
            binary = root / "ash-app-server"
            binary.write_text("changed")
            first_runtime = directory / "generations" / first[1]
            resource = Path("ash-resources/extensions/rust/package.json")
            with process_lease(first_runtime / ".lease"):
                second = development_store.publish_generation(
                    package, {"ash-app-server": binary}, directory
                )
                for runtime in (
                    package,
                    first_runtime,
                    directory / "generations" / second[1],
                ):
                    self.assertEqual(1, (runtime / resource).stat().st_nlink)
                    self.assertEqual(
                        '{"name":"rust"}', (runtime / resource).read_text()
                    )

    @unittest.skipUnless(os.name == "nt", "Windows hard-link path boundary")
    def test_resource_links_support_long_windows_paths(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path("\\\\?\\" + temporary)
            try:
                package = prepared_package(root)
                resource = (
                    package
                    / "ash-resources"
                    / ("a" * 100)
                    / ("b" * 100)
                    / "grammar.json"
                )
                resource.parent.mkdir(parents=True)
                resource.write_text("long grammar")
                directory = root / "development"
                _, generation = development_store.publish_generation(
                    package, {}, directory
                )
                self.assertEqual(
                    "long grammar",
                    (
                        directory
                        / "generations"
                        / generation
                        / resource.relative_to(package)
                    ).read_text(),
                )
            finally:
                shutil.rmtree(root)

    def test_publication_reuses_unchanged_outputs_and_preserves_resources(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            package = prepared_package(root)
            directory = root / "development"
            first = development_store.publish_generation(package, {}, directory)
            pointer = directory / "current.json"
            self.assertEqual(
                {"version": 3, "runtime": "generations/" + first[1]},
                json.loads(pointer.read_text()),
            )
            self.assertEqual(
                (False, first[1]),
                development_store.publish_generation(package, {}, directory),
            )
            binary = root / "ash-app-server"
            binary.write_text("new")
            host_inode = (
                (directory / "generations" / first[1] / "bin/ash-code-mode-host")
                .stat()
                .st_ino
            )
            second = development_store.publish_generation(
                package, {"ash-app-server": binary}, directory
            )
            self.assertTrue(second[0])
            binary.write_text("next Cargo output")
            runtime = directory / "generations" / second[1]
            self.assertEqual("new", (runtime / "bin/ash-app-server").read_text())
            self.assertEqual(
                host_inode,
                (runtime / "bin/ash-code-mode-host").stat().st_ino,
            )
            shutil.rmtree(package)
            self.assertEqual("rg", (runtime / "ash-path/rg").read_text())
            self.assertEqual(
                "tgrep", (runtime / "ash-resources/tgrep/tgrep").read_text()
            )
            self.assertFalse((runtime / "ash-package.json").exists())

    def test_publication_collects_old_generations_and_unreferenced_objects(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            package = prepared_package(root)
            directory = root / "development"
            _, first = development_store.publish_generation(package, {}, directory)
            old_digest = development_store.sha256(package / "bin/ash-app-server")
            binary = root / "ash-app-server"
            binary.write_text("new")
            _, current = development_store.publish_generation(
                package, {"ash-app-server": binary}, directory
            )
            self.assertFalse((directory / "generations" / first).exists())
            self.assertEqual(
                [current], [path.name for path in (directory / "generations").iterdir()]
            )
            self.assertFalse((directory / "objects" / old_digest).exists())
            self.assertEqual(3, len(list((directory / "objects").iterdir())))
            for path in (directory / "objects").iterdir():
                self.assertEqual(2, path.stat().st_nlink)

    def test_leased_generation_survives_until_an_unchanged_publication_after_exit(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            package = prepared_package(root)
            directory = root / "development"
            _, first = development_store.publish_generation(package, {}, directory)
            runtime = directory / "generations" / first
            old_digest = development_store.sha256(package / "bin/ash-app-server")
            binary = root / "ash-app-server"
            binary.write_text("new")
            with process_lease(runtime / ".lease"):
                _, current = development_store.publish_generation(
                    package, {"ash-app-server": binary}, directory
                )
                self.assertEqual("old", (runtime / "bin/ash-app-server").read_text())
                self.assertTrue((directory / "objects" / old_digest).exists())
                self.assertEqual(2, len(list((directory / "generations").iterdir())))
            orphan = directory / "objects" / ("a" * 64)
            orphan.write_text("unreferenced")
            self.assertEqual(
                (False, current),
                development_store.publish_generation(
                    package, {"ash-app-server": binary}, directory
                ),
            )
            self.assertFalse(runtime.exists())
            self.assertFalse((directory / "objects" / old_digest).exists())
            self.assertFalse(orphan.exists())

    def test_concurrent_publishers_preserve_the_selected_runtime_and_its_objects(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            package = prepared_package(root)
            directory = root / "development"
            context = multiprocessing.get_context("spawn")
            start = context.Event()
            processes = []
            connections = []
            try:
                for index in range(4):
                    binary = root / f"build-{index}" / "ash-app-server"
                    binary.parent.mkdir()
                    binary.write_text(f"binary-{index}")
                    parent, child = context.Pipe()
                    process = context.Process(
                        target=publish_in_process,
                        args=(str(package), str(binary), str(directory), start, child),
                    )
                    process.start()
                    child.close()
                    processes.append(process)
                    connections.append(parent)
                start.set()
                results = []
                for connection, process in zip(connections, processes):
                    self.assertTrue(connection.poll(15), "publisher did not finish")
                    result = connection.recv()
                    self.assertIsInstance(result, tuple, result)
                    self.assertTrue(result[0])
                    results.append(result[1])
                    process.join(10)
                    self.assertEqual(0, process.exitcode)
                pointer = json.loads((directory / "current.json").read_text())
                runtime = directory / pointer["runtime"]
                self.assertIn(runtime.name, results)
                self.assertEqual([runtime], list((directory / "generations").iterdir()))
                self.assertIn(
                    (runtime / "bin/ash-app-server").read_text(),
                    {f"binary-{index}" for index in range(4)},
                )
                for immutable in (directory / "objects").iterdir():
                    self.assertEqual(2, immutable.stat().st_nlink)
                    self.assertEqual(
                        immutable.name, development_store.sha256(immutable)
                    )
            finally:
                for process in processes:
                    if process.is_alive():
                        process.terminate()
                    process.join(10)
                for connection in connections:
                    connection.close()

    def test_incremental_build_uses_existing_resources_without_package_assembly(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            package = prepared_package(root)
            binary = root / "ash-app-server"
            binary.write_text("incremental")
            directory = root / ".build/desktop/dev/app-server"
            development_store.publish_generation(package, {}, directory)
            for name, relative in develop.PRODUCT_RESOURCES.items():
                source = root / "resources" / relative
                source.write_bytes(source.read_bytes() + b"\n")
                develop.build_development_server(root=root, extension_only=name)
            with (
                patch.object(develop, "current_package", return_value=package),
                patch.object(
                    develop, "build_binaries", return_value={"ash-app-server": binary}
                ) as build,
            ):
                changed, generation = develop.build_development_server(root=root)
            self.assertTrue(changed)
            runtime = directory / "generations" / generation
            for relative in develop.PRODUCT_RESOURCES.values():
                actual = (runtime / "ash-resources" / relative).read_bytes()
                self.assertEqual(actual, (root / "resources" / relative).read_bytes())
                self.assertNotEqual(
                    actual, (package / "ash-resources" / relative).read_bytes()
                )
            self.assertEqual(
                "incremental",
                (
                    root
                    / ".build/desktop/dev/app-server/generations"
                    / generation
                    / "bin/ash-app-server"
                ).read_text(),
            )
            self.assertEqual("dev-small", build.call_args.kwargs["cargo_profile"])
            self.assertTrue(build.call_args.kwargs["host_build"])
            self.assertFalse(build.call_args.kwargs["protocol_prepared"])

    def test_watcher_passes_its_prepared_protocol_to_the_binary_builder(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            package = prepared_package(root)
            with (
                patch.object(develop, "current_package", return_value=package),
                patch.object(develop, "build_binaries", return_value={}) as build,
            ):
                develop.build_development_server(root=root, protocol_prepared=True)
            self.assertTrue(build.call_args.kwargs["protocol_prepared"])

    def test_preparation_publishes_the_package_without_a_second_build(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            package = prepared_package(root)
            lock = root / ".build/desktop/dev/app-server/build.lock"

            def assert_build_lock_held():
                with develop.exclusive_lock(lock, blocking=False) as acquired:
                    self.assertFalse(acquired)

            def prepare_package(*args, **kwargs):
                assert_build_lock_held()
                return package

            def publish(*args, **kwargs):
                assert_build_lock_held()
                return development_store.publish_generation(*args, **kwargs)

            with (
                patch.object(
                    develop, "prepare_development_package", side_effect=prepare_package
                ) as prepare,
                patch.object(
                    develop,
                    "test_only_sources",
                    return_value=["crates/demo/src/tests.rs"],
                ) as sources,
                patch.object(develop, "publish_generation", side_effect=publish),
                patch.object(develop, "build_binaries") as build,
            ):
                changed, generation = develop.build_development_server(
                    root=root, prepare=True
                )
            self.assertTrue(changed)
            prepare.assert_called_once()
            build.assert_not_called()
            self.assertEqual(
                develop.development_root(
                    root, develop.default_target(), "host-provided-node"
                ),
                sources.call_args.args[1],
            )
            self.assertEqual(
                {
                    "runtime": f"generations/{generation}",
                    "files": ["crates/demo/src/tests.rs"],
                },
                json.loads((lock.parent / "test-only.json").read_text()),
            )

    def test_failed_build_preserves_selected_generation(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            package = prepared_package(root)
            pointer = root / ".build/desktop/dev/app-server/current.json"
            pointer.parent.mkdir(parents=True)
            pointer.write_text("selected")
            index = pointer.parent / "test-only.json"
            index.write_text("old inputs")
            with (
                patch.object(develop, "current_package", return_value=package),
                patch.object(
                    develop, "build_binaries", side_effect=RuntimeError("build failed")
                ),
            ):
                with self.assertRaisesRegex(RuntimeError, "build failed"):
                    develop.build_development_server(root=root)
            self.assertEqual("selected", pointer.read_text())
            self.assertFalse(index.exists())

    def test_incomplete_resources_do_not_publish_or_leave_staging(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            package = prepared_package(root)
            directory = root / "development"
            development_store.publish_generation(package, {}, directory)
            selected = (directory / "current.json").read_text()
            shutil.rmtree(package / "ash-resources")
            binary = root / "ash-app-server"
            binary.write_text("new")
            with self.assertRaises(FileNotFoundError):
                development_store.publish_generation(
                    package, {"ash-app-server": binary}, directory
                )
            self.assertEqual(selected, (directory / "current.json").read_text())
            self.assertEqual([], list(directory.glob(".staging-*")))


if __name__ == "__main__":
    unittest.main()
