"""Protocol watch inputs follow Cargo's selected export dependency graph."""

import subprocess
import json
import os
import shutil
import tempfile
import unittest
import io
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

from build.protocol.generate import protocol_source_directories


class ProtocolWatchInputTests(unittest.TestCase):
    def test_frontend_cli_forbids_implicit_cargo_builds(self):
        from build.protocol.generate import main

        with (
            patch("sys.argv", ["generate.py", "--no-build"]),
            patch("build.protocol.generate.generate_protocol") as prepare,
        ):
            main()
        prepare.assert_called_once_with(package_root=None, allow_build=False)

    def test_directory_query_does_not_prepare_or_rewrite_protocol_artifacts(self):
        from build.protocol.generate import main

        with (
            patch("sys.argv", ["generate.py", "--source-directories"]),
            patch(
                "build.protocol.generate.protocol_source_directories",
                return_value=["/workspace/crates/protocol"],
            ) as discovery,
            patch(
                "build.protocol.generate.generate_protocol",
                side_effect=AssertionError(
                    "directory discovery must not prepare protocols"
                ),
            ),
            redirect_stdout(io.StringIO()) as output,
        ):
            main()
        discovery.assert_called_once_with()
        self.assertEqual(json.loads(output.getvalue()), ["/workspace/crates/protocol"])

    def test_path_contracts_and_macros_are_included_without_registry_or_git_sources(
        self,
    ):
        with tempfile.TemporaryDirectory(prefix="ash (protocol) ") as temporary:
            root = Path(temporary).resolve()
            protocol = root / "crates/app-server-protocol"
            contract = root / "crates/queue-contract"
            macros = root / "crates/app-server-protocol-noop-macros"
            tree = "\n".join(
                [
                    f"ash-app-server-protocol v0.1.0 ({protocol})",
                    f"ash-queue-contract v0.1.0 ({contract})",
                    f"ash-queue-contract v0.1.0 ({contract}) (*)",
                    f"noop v0.1.0 ({macros}) (proc-macro)",
                    f"noop v0.1.0 ({macros}) (proc-macro) (*)",
                    "serde v1.0.0",
                    "serde_derive v1.0.0 (proc-macro)",
                    "matcher v0.3.0 (https://example.com/matcher#1234)",
                ]
            )
            with patch(
                "build.protocol.generate.subprocess.check_output", return_value=tree
            ) as cargo:
                self.assertEqual(
                    sorted(map(str, [protocol, contract, macros])),
                    protocol_source_directories(root=root),
                )
            arguments = cargo.call_args.args[0]
            self.assertEqual(root, cargo.call_args.kwargs["cwd"])
            self.assertIn("--locked", arguments)
            self.assertEqual("export", arguments[arguments.index("--features") + 1])
            self.assertEqual("normal,build", arguments[arguments.index("--edges") + 1])

    def test_an_invalid_dependency_graph_stops_discovery(self):
        error = subprocess.CalledProcessError(101, ["cargo", "tree"])
        with patch(
            "build.protocol.generate.subprocess.check_output", side_effect=error
        ):
            with self.assertRaises(subprocess.CalledProcessError):
                protocol_source_directories()


class ProtocolPreparationTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="ash protocol cache ")
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.protocol = self.root / "crates/app-server-protocol"
        self.contract = self.root / "crates/queue-contract"
        for directory in [self.protocol, self.contract]:
            (directory / "src").mkdir(parents=True)
            (directory / "Cargo.toml").write_text("[package]\n")
            (directory / "src/lib.rs").write_text("contract")
        for name in ["Cargo.toml", "Cargo.lock"]:
            (self.root / name).write_text("workspace")
        self.tree = patch(
            "build.protocol.generate.protocol_source_directories",
            return_value=[str(self.protocol), str(self.contract)],
        )
        self.discovery = self.tree.start()
        self.addCleanup(self.tree.stop)
        self.run = patch(
            "build.protocol.generate.subprocess.run", side_effect=self.export
        )
        self.exporter = self.run.start()
        self.addCleanup(self.run.stop)

    def export(self, command, **options):
        output = Path(command[-1])
        contents = {
            "metadata.json": '{"major":1,"schemaHash":"sha256:' + "a" * 64 + '"}',
            "json/schema.json": "{}",
            "typescript/index.ts": "export type Contract = string;",
            "typescript/protocol.ts": "export const APP_SERVER_PROTOCOL_MAJOR = 1;",
        }
        from build.protocol.artifacts import REQUIRED_ARTIFACTS

        # These fixtures model export completeness; production decoder behavior is
        # verified from the real Rust export by the frontend and protocol suites.
        for name in REQUIRED_ARTIFACTS:
            contents.setdefault(name, "export {};\n")
        for name, value in contents.items():
            path = output / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(value)
        return subprocess.CompletedProcess(command, 0)

    def prepare(self):
        from build.protocol.generate import generate_protocol

        generate_protocol(root=self.root)

    def test_frontend_cold_preparation_fails_without_discovery_or_compilation(self):
        from build.protocol.generate import generate_protocol

        with self.assertRaisesRegex(RuntimeError, "pnpm protocol:generate"):
            generate_protocol(root=self.root, allow_build=False)
        self.discovery.assert_not_called()
        self.exporter.assert_not_called()
        self.assertFalse((self.root / ".build/protocol/metadata.json").exists())

    def test_frontend_reuses_validated_artifacts_without_cargo(self):
        from build.protocol.generate import generate_protocol

        self.prepare()
        self.discovery.reset_mock()
        self.exporter.reset_mock()
        output = self.root / ".build/protocol/typescript/index.ts"
        modified = output.stat().st_mtime_ns
        with patch("build.protocol.generate.portable_sources") as describe_sources:
            generate_protocol(root=self.root, allow_build=False)
        describe_sources.assert_not_called()
        self.discovery.assert_not_called()
        self.exporter.assert_not_called()
        self.assertEqual(modified, output.stat().st_mtime_ns)

    def test_frontend_repairs_the_source_manifest_without_cargo(self):
        from build.protocol.generate import generate_protocol

        self.prepare()
        manifest = self.root / ".build/protocol-sources.json"
        original = manifest.read_bytes()
        self.discovery.reset_mock()
        self.exporter.reset_mock()
        for invalidate in (lambda: manifest.write_text("{}"), manifest.unlink):
            with self.subTest(invalidate=invalidate):
                invalidate()
                generate_protocol(root=self.root, allow_build=False)
                self.assertEqual(manifest.read_bytes(), original)
        self.discovery.assert_not_called()
        self.exporter.assert_not_called()

    def test_frontend_rejects_stale_and_incomplete_contracts_without_rebuilding(self):
        from build.protocol.generate import generate_protocol

        for change in [
            lambda: (self.contract / "src/lib.rs").write_text("changed"),
            lambda: (self.root / ".build/protocol/typescript/index.ts").write_text(
                "tampered"
            ),
            lambda: (
                self.root / ".build/protocol/typescript/AppServerProtocolDecoder.ts"
            ).unlink(),
        ]:
            with self.subTest(change=change):
                self.prepare()
                self.discovery.reset_mock()
                self.exporter.reset_mock()
                change()
                with self.assertRaisesRegex(RuntimeError, "does not run Cargo"):
                    generate_protocol(root=self.root, allow_build=False)
                self.discovery.assert_not_called()
                self.exporter.assert_not_called()

    def test_frontend_restores_a_matching_package_without_cargo(self):
        from build.protocol.generate import generate_protocol

        package = self.package_contract()
        self.clear_contract()
        generate_protocol(root=self.root, package_root=package, allow_build=False)
        self.discovery.assert_not_called()
        self.exporter.assert_not_called()
        self.assertTrue((self.root / ".build/protocol/typescript/index.ts").is_file())

    def test_restored_protocol_updates_timestamps_only_for_changed_files(self):
        from build.protocol.generate import generate_protocol

        package = self.package_contract()
        output = self.root / ".build/protocol"
        metadata = output / "metadata.json"
        unchanged = output / "typescript/index.ts"
        packaged_metadata = package / "ash-resources/protocol/metadata.json"
        old_package_time = 1_000_000_000
        newer_build_time = old_package_time + 1
        os.utime(packaged_metadata, (old_package_time, old_package_time))
        metadata.write_text("previous protocol")
        os.utime(metadata, (newer_build_time, newer_build_time))
        unchanged_time = unchanged.stat().st_mtime_ns

        generate_protocol(root=self.root, package_root=package, allow_build=False)

        self.assertEqual(metadata.read_bytes(), packaged_metadata.read_bytes())
        self.assertGreater(metadata.stat().st_mtime, newer_build_time)
        self.assertEqual(unchanged.stat().st_mtime_ns, unchanged_time)
        self.discovery.assert_not_called()
        self.exporter.assert_not_called()

    def test_cold_preparation_and_cache_hits_do_not_write_source_or_run_cargo(self):
        self.prepare()
        output = self.root / ".build/protocol/typescript/index.ts"
        modified = output.stat().st_mtime_ns
        self.prepare()
        self.discovery.assert_called_once()
        self.exporter.assert_called_once()
        self.assertEqual(output.stat().st_mtime_ns, modified)
        self.assertFalse((self.protocol / "schema").exists())
        self.assertIn("--locked", self.exporter.call_args.args[0])

    def test_transitive_changes_added_sources_and_tampered_or_missing_outputs_refresh_the_contract(
        self,
    ):
        self.prepare()
        changes = [
            lambda: (self.contract / "src/lib.rs").write_text("changed"),
            lambda: (self.contract / "src/new.rs").write_text("new contract"),
            lambda: (self.root / ".build/protocol/typescript/index.ts").write_text(
                "tampered"
            ),
            lambda: (self.root / ".build/protocol/json/schema.json").unlink(),
        ]
        for change in changes:
            with self.subTest(change=change):
                self.exporter.reset_mock()
                change()
                self.prepare()
                self.exporter.assert_called_once()
        self.discovery.assert_called_once()
        (self.contract / "Cargo.toml").write_text("[package]\nversion='2'\n")
        self.prepare()
        self.assertEqual(self.discovery.call_count, 2)

    def test_matching_cache_cannot_reuse_a_contract_missing_its_decoder(self):
        from build.protocol.artifacts import artifact_digests

        self.prepare()
        output = self.root / ".build/protocol"
        (output / "typescript/AppServerProtocolDecoder.ts").unlink()
        cache_path = self.root / ".build/protocol-inputs.json"
        cache = json.loads(cache_path.read_text())
        # Even a cache whose digest inventory matches must satisfy completeness.
        cache["artifacts"] = artifact_digests(output)
        cache_path.write_text(json.dumps(cache))
        self.exporter.reset_mock()
        self.prepare()
        self.exporter.assert_called_once()
        self.assertTrue((output / "typescript/AppServerProtocolDecoder.ts").is_file())

    def test_partial_maps_or_decoder_never_replace_the_previous_contract(self):
        from build.protocol.artifacts import artifact_digests

        self.prepare()
        output = self.root / ".build/protocol"
        original = artifact_digests(output)
        (self.contract / "src/lib.rs").write_text("changed")
        for name in [
            "AppServerRequestMap.ts",
            "AppServerServerRequestMap.ts",
            "AppServerProtocolDecoder.ts",
            "AppServerProtocolSchema0.ts",
        ]:
            with self.subTest(missing=name):

                def partial(command, **options):
                    self.export(command, **options)
                    (Path(command[-1]) / "typescript" / name).unlink()

                self.exporter.side_effect = partial
                with self.assertRaisesRegex(RuntimeError, "complete contract"):
                    self.prepare()
                self.assertEqual(artifact_digests(output), original)

    def test_failed_or_partial_exports_preserve_the_previous_complete_contract_and_retry(
        self,
    ):
        self.prepare()
        output = self.root / ".build/protocol/typescript/index.ts"
        cache = self.root / ".build/protocol-inputs.json"
        original = cache.read_bytes()
        (self.contract / "src/lib.rs").write_text("changed")
        self.exporter.side_effect = subprocess.CalledProcessError(101, ["cargo"])
        with self.assertRaises(subprocess.CalledProcessError):
            self.prepare()
        self.assertEqual(cache.read_bytes(), original)
        self.assertEqual(output.read_text(), "export type Contract = string;")
        self.exporter.side_effect = lambda *args, **kwargs: None
        with self.assertRaisesRegex(RuntimeError, "complete contract"):
            self.prepare()
        self.assertEqual(cache.read_bytes(), original)
        self.exporter.side_effect = self.export
        self.prepare()
        self.assertNotEqual(cache.read_bytes(), original)

    def test_concurrent_consumers_share_one_export(self):
        from concurrent.futures import ThreadPoolExecutor

        with ThreadPoolExecutor(max_workers=2) as pool:
            list(pool.map(lambda _: self.prepare(), range(2)))
        self.exporter.assert_called_once()

    def test_saves_during_export_cannot_publish_a_stale_cache(self):
        def changing_export(command, **options):
            self.export(command, **options)
            (self.contract / "src/new.rs").write_text("saved during export")

        self.exporter.side_effect = changing_export
        with self.assertRaisesRegex(RuntimeError, "changed during export"):
            self.prepare()
        self.assertFalse((self.root / ".build/protocol-inputs.json").exists())
        self.assertFalse((self.root / ".build/protocol/metadata.json").exists())

    def package_contract(self):
        from build.protocol.artifacts import copy_prepared_contract, PACKAGE_PROTOCOL

        self.prepare()
        package = self.root / "backend-package"
        metadata = json.loads((self.root / ".build/protocol/metadata.json").read_text())
        copy_prepared_contract(self.root, package / PACKAGE_PROTOCOL, metadata)
        from build.lib.package import package_files

        (package / "ash-package.json").write_text(
            json.dumps({"protocol": metadata, "files": package_files(package)})
        )
        self.discovery.reset_mock()
        self.exporter.reset_mock()
        return package

    def clear_contract(self, root=None):
        root = root or self.root
        shutil.rmtree(root / ".build/protocol")
        (root / ".build/protocol-inputs.json").unlink()
        (root / ".build/protocol-sources.json").unlink()

    def test_another_checkout_restores_a_complete_contract_without_cargo(self):
        from build.protocol.generate import generate_protocol

        package = self.package_contract()
        with tempfile.TemporaryDirectory(prefix="ash second device ") as temporary:
            other = Path(temporary)
            shutil.copytree(self.root, other, dirs_exist_ok=True)
            self.clear_contract(other)
            generate_protocol(
                root=other, package_root=package, cargo="no-cargo-installed"
            )
            self.discovery.assert_not_called()
            self.exporter.assert_not_called()
            expected = (
                package / "ash-resources/protocol/typescript/index.ts"
            ).read_bytes()
            self.assertEqual(
                expected, (other / ".build/protocol/typescript/index.ts").read_bytes()
            )
            modified = (other / ".build/protocol/metadata.json").stat().st_mtime_ns
            generate_protocol(root=other, cargo="no-cargo-installed")
            self.assertEqual(
                modified, (other / ".build/protocol/metadata.json").stat().st_mtime_ns
            )

    def test_source_or_manifest_changes_require_a_fresh_export(self):
        from build.protocol.generate import generate_protocol

        for name in [
            "crates/queue-contract/src/new.rs",
            "Cargo.lock",
            "crates/new/Cargo.toml",
        ]:
            with self.subTest(name=name), tempfile.TemporaryDirectory() as temporary:
                package = (
                    self.package_contract()
                    if not (self.root / "backend-package").exists()
                    else self.root / "backend-package"
                )
                other = Path(temporary)
                shutil.copytree(self.root, other, dirs_exist_ok=True)
                self.clear_contract(other)
                changed = other / name
                changed.parent.mkdir(parents=True, exist_ok=True)
                changed.write_text("new contract")
                self.discovery.return_value = [
                    str(other / "crates/app-server-protocol"),
                    str(other / "crates/queue-contract"),
                ]
                self.exporter.reset_mock()
                generate_protocol(root=other, package_root=package)
                self.exporter.assert_called_once()

    def test_tampered_incomplete_or_incompatible_packages_are_not_reused(self):
        from build.protocol.generate import generate_protocol

        package = self.package_contract()
        for mode in ["tampered", "missing", "identity", "manifest", "path"]:
            with self.subTest(mode=mode), tempfile.TemporaryDirectory() as temporary:
                bad = Path(temporary) / "package"
                shutil.copytree(package, bad)
                artifact = bad / "ash-resources/protocol/typescript/index.ts"
                if mode == "tampered":
                    artifact.write_text("tampered")
                elif mode == "missing":
                    artifact.unlink()
                elif mode == "identity":
                    metadata = json.loads((bad / "ash-package.json").read_text())
                    metadata["protocol"]["major"] = 99
                    (bad / "ash-package.json").write_text(json.dumps(metadata))
                elif mode == "manifest":
                    (bad / "ash-resources/protocol-sources.json").write_text("[]")
                else:
                    manifest = json.loads(
                        (bad / "ash-resources/protocol-sources.json").read_text()
                    )
                    manifest["artifacts"]["../escape.ts"] = "a" * 64
                    (bad / "ash-resources/protocol-sources.json").write_text(
                        json.dumps(manifest)
                    )
                self.clear_contract()
                self.discovery.reset_mock()
                self.exporter.reset_mock()
                generate_protocol(root=self.root, package_root=bad)
                self.discovery.assert_called_once()
                self.exporter.assert_called_once()

    def test_only_current_development_publications_are_candidates(self):
        from build.protocol.generate import generate_protocol
        from build.lib.targets import default_target

        package = self.package_contract()
        store = (
            self.root
            / ".build/runtime/dev/store-v1"
            / default_target()
            / "host-provided-node/dev-small"
        )
        selected = store / "packages/0.1.0" / ("a" * 64)
        shutil.copytree(package, selected)
        manifests = store / "manifests"
        manifests.mkdir()
        (manifests / "00000000000000000001.json").write_text(
            json.dumps(
                {
                    "formatVersion": 1,
                    "sequence": 1,
                    "directory": "packages/0.1.0/" + "a" * 64,
                }
            )
        )
        self.clear_contract()
        generate_protocol(root=self.root)
        self.exporter.assert_not_called()
        (manifests / "00000000000000000002.json").write_text(
            json.dumps(
                {
                    "formatVersion": 1,
                    "sequence": 2,
                    "directory": "packages/0.1.0/" + "b" * 64,
                }
            )
        )
        self.clear_contract()
        generate_protocol(root=self.root)
        self.exporter.assert_called_once()

    def test_foreign_host_publications_are_only_inspected_when_explicitly_selected(
        self,
    ):
        from build.protocol.generate import generate_protocol

        package = self.package_contract()
        store = self.root / (
            ".build/runtime/dev/store-v1/x86_64-pc-windows-msvc/"
            "host-provided-node/dev-small"
        )
        selected = store / "packages/0.1.0" / ("a" * 64)
        shutil.copytree(package, selected)
        manifests = store / "manifests"
        manifests.mkdir()
        (manifests / "00000000000000000001.json").write_text(
            json.dumps(
                {
                    "formatVersion": 1,
                    "sequence": 1,
                    "directory": "packages/0.1.0/" + "a" * 64,
                }
            )
        )
        self.clear_contract()
        self.exporter.reset_mock()
        with (
            patch(
                "build.protocol.artifacts.default_target",
                return_value="x86_64-unknown-linux-gnu",
            ),
            patch(
                "build.protocol.generate.matching_package_contract",
                side_effect=AssertionError("foreign publication must not be inspected"),
            ),
        ):
            generate_protocol(root=self.root)
        self.exporter.assert_called_once()

        self.clear_contract()
        self.exporter.reset_mock()
        generate_protocol(root=self.root, package_root=selected)
        self.exporter.assert_not_called()

    def test_packaging_rejects_sources_or_metadata_that_do_not_match_the_contract(self):
        from build.protocol.artifacts import copy_prepared_contract

        self.prepare()
        metadata = json.loads((self.root / ".build/protocol/metadata.json").read_text())
        with self.assertRaisesRegex(ValueError, "does not match"):
            copy_prepared_contract(
                self.root, self.root / "bad", {**metadata, "major": 99}
            )
        (self.contract / "src/new.rs").write_text("changed before packaging")
        with self.assertRaisesRegex(ValueError, "does not match"):
            copy_prepared_contract(self.root, self.root / "bad", metadata)

    def test_source_saves_after_selecting_a_package_cannot_publish_old_artifacts(self):
        from build.protocol.generate import generate_protocol
        from build.protocol.artifacts import matching_package_contract

        package = self.package_contract()
        self.clear_contract()

        def saved_after_selection(root, candidate):
            contract = matching_package_contract(root, candidate)
            (self.contract / "src/lib.rs").write_text("saved before export staging")
            return contract

        with patch(
            "build.protocol.generate.matching_package_contract",
            side_effect=saved_after_selection,
        ):
            with self.assertRaisesRegex(
                RuntimeError, "changed during package preparation"
            ):
                generate_protocol(root=self.root, package_root=package)
        self.assertFalse((self.root / ".build/protocol/metadata.json").exists())
        self.assertFalse((self.root / ".build/protocol-inputs.json").exists())
