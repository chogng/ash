"""Development package selection and publication contracts."""

import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from build import prepare
from build.lib.targets import TARGETS


class PrepareTests(unittest.TestCase):
    def setUp(self) -> None:
        boundary = patch("build.prepare.generate_protocol", return_value=False)
        boundary.start()
        self.addCleanup(boundary.stop)

    def test_assembly_changes_invalidate_the_package_without_tracking_frontend_or_tests(
        self,
    ) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            for relative in (
                "Cargo.toml",
                "crates/tgrep/managed-policy.json",
                "resources/extension-host/host.mjs",
                "build/source-layout.json",
                "build/download/artifacts.py",
                "build/prepare.py",
                "resources/extension-host/node.mjs",
                "resources/extension-host/development.mjs",
                "resources/extension-host/ash.js",
                "resources/extension-host/scm.js",
                "resources/extension-host/host.mjs",
                "build/desktop/appServer.ts",
                "build/lib/package-layout.json",
                "build/lib/package.py",
                "build/lib/test_package.py",
                "build/lib/package_test_support.py",
            ):
                path = root / relative
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text("first")
            first = prepare.package_input_digest(prepare.package_sources(root), {})
            for relative in (
                "build/desktop/appServer.ts",
                "build/lib/test_package.py",
                "build/lib/package_test_support.py",
            ):
                (root / relative).write_text("unrelated update")
            self.assertEqual(
                first, prepare.package_input_digest(prepare.package_sources(root), {})
            )
            (root / "crates/tgrep/managed-policy.json").write_text("updated policy")
            self.assertNotEqual(
                first, prepare.package_input_digest(prepare.package_sources(root), {})
            )
            (root / "crates/tgrep/managed-policy.json").write_text("first")
            (root / "resources/extension-host/node.mjs").write_text("updated host")
            self.assertNotEqual(
                first, prepare.package_input_digest(prepare.package_sources(root), {})
            )
            (root / "resources/extension-host/node.mjs").write_text("first")
            (root / "resources/extension-host/ash.js").write_text("updated Ash SDK")
            self.assertNotEqual(
                first, prepare.package_input_digest(prepare.package_sources(root), {})
            )
            (root / "resources/extension-host/ash.js").write_text("first")
            (root / "build/lib/package-layout.json").write_text("updated layout")
            self.assertNotEqual(
                first, prepare.package_input_digest(prepare.package_sources(root), {})
            )
            after_layout = prepare.package_input_digest(
                prepare.package_sources(root), {}
            )
            (root / "resources/extension-host/host.mjs").write_text(
                "updated embedded SDK"
            )
            self.assertNotEqual(
                after_layout,
                prepare.package_input_digest(prepare.package_sources(root), {}),
            )

            before_scm = prepare.package_input_digest(prepare.package_sources(root), {})
            (root / "resources/extension-host/scm.js").write_text("updated SCM SDK")
            self.assertNotEqual(
                before_scm,
                prepare.package_input_digest(prepare.package_sources(root), {}),
            )

    def test_development_modes_and_remote_catalog_are_explicit(self) -> None:
        self.assertEqual(
            "host-provided-node", prepare.parse_arguments([]).javascript_runtime
        )
        options = prepare.parse_arguments(
            [
                "--javascript-runtime",
                "packaged-node",
                "--remote-runtime-catalog-url",
                "https://example.com/catalog.json",
                "--remote-runtime-catalog-sha256",
                "a" * 64,
            ]
        )
        self.assertEqual("packaged-node", options.javascript_runtime)
        self.assertEqual(
            "https://example.com/catalog.json", options.remote_runtime_catalog_url
        )
        for url in (
            "http://example.com/catalog.json",
            "https://user@example.com/catalog.json",
            "https://example.com/catalog.json?token=1",
        ):
            with self.subTest(url=url), self.assertRaises(ValueError):
                prepare.validate_catalog_url(url)
        with self.assertRaises(SystemExit):
            prepare.parse_arguments(
                ["--remote-runtime-catalog-url", "https://example.com/catalog.json"]
            )

    def test_input_digest_changes_with_source_and_settings(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "source"
            source.mkdir()
            (source / "file").write_text("first")
            original = prepare.package_input_digest(
                [source], {"runtime": "host-provided-node"}
            )
            self.assertEqual(
                original,
                prepare.package_input_digest(
                    [source, source], {"runtime": "host-provided-node"}
                ),
            )
            self.assertNotEqual(
                original,
                prepare.package_input_digest([source], {"runtime": "packaged-node"}),
            )
            (source / "file").write_text("second content")
            self.assertNotEqual(
                original,
                prepare.package_input_digest(
                    [source], {"runtime": "host-provided-node"}
                ),
            )

    def test_development_source_digest_tracks_packaged_backend_and_resource_changes(
        self,
    ) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            for directory in (
                "crates",
                "crates/terminal",
                "crates/tui/src",
                "cli",
                "crates/mermaid",
                "src/ash/workbench",
                "build/code/update-sign",
                ".cargo",
                "extensions",
                "resources",
                "third_party",
                "remote-server",
                "livekit-server",
            ):
                (root / directory).mkdir(parents=True)
            (root / "Cargo.lock").write_text("lock")
            (root / "rust-toolchain.toml").write_text("toolchain")
            (root / "livekit-server/runtime.json").write_text("{}")
            backend = root / "crates/server.rs"
            backend.write_text("first")
            editor_backend = root / "crates/terminal/terminal.rs"
            editor_backend.write_text("first")
            cli_source = root / "cli/cli.rs"
            cli_source.write_text("first")
            tui_source = root / "crates/tui/src/lib.rs"
            tui_source.write_text("first")
            code_backend = root / "crates/mermaid/mermaid.rs"
            code_backend.write_text("first")
            code_signer = root / "build/code/update-sign/sign.py"
            code_signer.write_text("first")
            frontend = root / "src/ash/workbench/view.ts"
            frontend.write_text("first")
            resource = root / "resources/icon.svg"
            resource.write_text("first")
            args = prepare.parse_arguments([])
            with patch.object(prepare, "package_sources", return_value=[]):
                original = prepare.development_source_inputs(
                    root, args, "target", {}
                ).digest()
                frontend.write_text("second content")
                self.assertEqual(
                    original,
                    prepare.development_source_inputs(
                        root, args, "target", {}
                    ).digest(),
                )
                for unrelated in (
                    editor_backend,
                    code_backend,
                    cli_source,
                    tui_source,
                    code_signer,
                ):
                    unrelated.write_text("second content")
                    self.assertEqual(
                        original,
                        prepare.development_source_inputs(
                            root, args, "target", {}
                        ).digest(),
                    )
                backend.write_text("second content")
                after_backend = prepare.development_source_inputs(
                    root, args, "target", {}
                ).digest()
                resource.write_text("second content")
                after_resource = prepare.development_source_inputs(
                    root, args, "target", {}
                ).digest()
                (root / "Cargo.lock").write_text("updated lock")
                after_lock = prepare.development_source_inputs(
                    root, args, "target", {}
                ).digest()
                after_protocol = prepare.development_source_inputs(
                    root, args, "target", {"schemaHash": "updated"}
                ).digest()
            self.assertNotEqual(original, after_backend)
            self.assertNotEqual(after_backend, after_resource)
            self.assertNotEqual(after_resource, after_lock)
            self.assertNotEqual(after_lock, after_protocol)

    def test_source_snapshot_can_apply_cargo_discovery_without_accepting_later_edits(
        self,
    ):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            crate = root / "crates/demo"
            crate.mkdir(parents=True)
            test = crate / "unit_tests.rs"
            lib = crate / "lib.rs"
            test.write_text("first")
            lib.write_text("production")
            args = prepare.parse_arguments([])
            self.enterContext(
                patch.object(prepare, "development_source_paths", return_value=[crate])
            )

            def snapshot():
                return prepare.development_source_inputs(root, args, "target", {})

            before = snapshot()
            known = {str(test)}
            test.write_text("second version")
            self.assertNotEqual(before.digest(), snapshot().digest())
            self.assertEqual(before.digest(known), snapshot().digest(known))
            lib.write_text("production edit while building")
            self.assertNotEqual(before.digest(known), snapshot().digest(known))
            before = snapshot()
            test.unlink()
            self.assertNotEqual(before.digest(known), snapshot().digest(known))

    def test_development_source_digest_ignores_unrelated_git_commit_and_path(
        self,
    ) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            for directory in (
                "crates",
                "crates/terminal",
                "cli",
                "crates/mermaid",
                "build/code/update-sign",
                ".cargo",
                "extensions",
                "resources",
                "third_party",
                "remote-server",
                "livekit-server",
            ):
                (root / directory).mkdir(parents=True)
            (root / "Cargo.lock").write_text("lock")
            (root / "rust-toolchain.toml").write_text("toolchain")
            (root / "livekit-server/runtime.json").write_text("{}")
            (root / ".git").mkdir()
            args = prepare.parse_arguments([])
            with (
                patch.object(prepare, "package_sources", return_value=[]),
                patch.object(prepare.shutil, "which", return_value="tool"),
            ):
                with (
                    patch.dict(prepare.os.environ, {"PATH": "first"}),
                    patch.object(
                        prepare.subprocess,
                        "run",
                        return_value=SimpleNamespace(returncode=0, stdout="a" * 40),
                    ),
                ):
                    first = prepare.development_source_inputs(
                        root, args, "target", {}
                    ).digest()
                with (
                    patch.dict(prepare.os.environ, {"PATH": "second"}),
                    patch.object(
                        prepare.subprocess,
                        "run",
                        return_value=SimpleNamespace(returncode=0, stdout="b" * 40),
                    ),
                ):
                    second = prepare.development_source_inputs(
                        root, args, "target", {}
                    ).digest()
            self.assertEqual(first, second)

    def test_reuse_requires_the_current_published_manifest(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            store = Path(temporary)
            manifests = store / "manifests"
            manifests.mkdir()
            package = store / "packages/0.1.0" / ("a" * 64)
            package.mkdir(parents=True)
            (package / "ash-package.json").write_text("{}")
            (manifests / "00000000000000000001.json").write_text(
                json.dumps(
                    {
                        "formatVersion": 1,
                        "sequence": 1,
                        "directory": f"packages/0.1.0/{'a' * 64}",
                    }
                )
            )
            cache = store / "prepare-inputs.json"
            prepare.record_package_inputs(cache, "digest", "source", package)
            self.assertEqual(package, prepare.reusable_package(cache, "digest", store))
            self.assertEqual(
                package,
                prepare.reusable_package(
                    cache, "source", store, digest_key="sourceDigest"
                ),
            )
            self.assertIsNone(prepare.reusable_package(cache, "changed", store))
            self.assertIsNone(
                prepare.reusable_package(
                    cache, "changed", store, digest_key="sourceDigest"
                )
            )
            (manifests / "00000000000000000002.json").write_text(
                json.dumps(
                    {
                        "formatVersion": 1,
                        "sequence": 2,
                        "directory": f"packages/0.1.0/{'b' * 64}",
                    }
                )
            )
            self.assertIsNone(prepare.reusable_package(cache, "digest", store))
            (manifests / "00000000000000000002.json").write_text("[]")
            with self.assertRaisesRegex(
                RuntimeError, "Invalid Ash development package"
            ):
                prepare.current_package(store)

    def test_unchanged_development_sources_skip_cargo(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            package = root / "published"
            file = "crates/demo/src/selector_tests.rs"
            source = root / file
            source.parent.mkdir(parents=True)
            source.write_text("test")
            args = prepare.parse_arguments([])
            target = "x86_64-pc-windows-msvc"
            with (
                patch.object(prepare, "default_target", return_value=target),
                patch.object(prepare, "load_protocol_metadata", return_value={}),
                patch.object(
                    prepare, "development_source_paths", return_value=[source.parent]
                ),
                patch.object(prepare, "test_only_sources", return_value=[file]),
                patch.object(
                    prepare, "reusable_package", return_value=package
                ) as reuse,
                patch.object(prepare, "build_binaries") as build,
            ):
                expected = prepare.development_source_inputs(
                    root, args, target, {}
                ).digest({str(source)})
                source.write_text("changed test only")
                result = prepare.prepare_development_package(args, root=root)
            self.assertEqual(package, result)
            self.assertEqual(expected, reuse.call_args.args[1])
            self.assertEqual("sourceDigest", reuse.call_args.kwargs["digest_key"])
            build.assert_not_called()

    def test_protocol_failure_stops_before_cache_selection_and_build(self) -> None:
        with (
            patch.object(
                prepare, "generate_protocol", side_effect=RuntimeError("export failed")
            ),
            patch.object(prepare, "reusable_package") as reuse,
            patch.object(prepare, "build_binaries") as build,
        ):
            with self.assertRaisesRegex(RuntimeError, "export failed"):
                prepare.prepare_development_package(prepare.parse_arguments([]))
        reuse.assert_not_called()
        build.assert_not_called()

    def test_preparation_builds_one_backend_set_and_delegates_assembly(self) -> None:
        self.assert_preparation_contract("x86_64-pc-windows-msvc")

    def test_web_preparation_provides_the_media_capability(self) -> None:
        self.assert_preparation_contract(
            "x86_64-pc-windows-msvc", runtime_name="packaged-node"
        )

    def test_linux_preparation_preserves_both_bubblewrap_licenses(self) -> None:
        self.assert_preparation_contract("x86_64-unknown-linux-gnu")

    def assert_preparation_contract(
        self,
        target: str,
        *,
        runtime_name: str = "host-provided-node",
    ) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            for name in (
                "livekit-server/runtime.json",
                "third_party/livekit/runtime-lock.json",
            ):
                descriptor = root / name
                descriptor.parent.mkdir(parents=True, exist_ok=True)
                descriptor.write_text("{}")
            spec = TARGETS[target]
            binaries = {}
            for name in (
                "ash-package-store",
                "ash-app-server",
                "ash-remote",
                "ash-remote-host",
                "ash-remote-server",
                "ash-exec-server",
                "ash-app-server-daemon",
                "ash-code-mode-host",
                "ash-git-extension",
                "ash-markdown-math",
                "ash-media-processing",
                "ash-pdf-worker",
                "ash-app-tools-verdict",
                "ash-connectors-catalog",
                "ash-dictation-policy",
                "ash-voice-policy",
                "ash-chatgpt-usage",
                "ash-glm-usage",
                "ash-kimi-usage",
                "ash-supergrok-usage",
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
                "ash-windows-sandbox",
                "ash-windows-sandbox-service",
            ):
                path = root / name
                path.write_text(name)
                binaries[name] = path
            if (
                target == "x86_64-pc-windows-msvc"
                and runtime_name == "host-provided-node"
            ):
                provider = root / "ash-computer-use"
                provider.write_text("ash-computer-use")
                binaries["ash-computer-use"] = provider
            if spec.is_linux:
                for name in ("ash-windows-sandbox", "ash-windows-sandbox-service"):
                    binaries.pop(name)
                binaries["bwrap"] = root / "bwrap"
                binaries["bwrap"].write_text("bwrap")
            source = prepare.load_vendored_source(
                Path(__file__).resolve().parents[1] / "crates/vendor/bubblewrap"
            )
            runtime = SimpleNamespace(
                executable=root / "rg",
                version="test",
                source="upstream-release",
                binary_sha256="a" * 64,
                archive="rg.zip",
                archive_sha256="b" * 64,
            )
            runtime.executable.write_text("rg")
            args = prepare.parse_arguments(["--javascript-runtime", runtime_name])

            def capability(output, *_):
                output.mkdir(parents=True)
                (output / "ash-package.json").write_text(
                    json.dumps({"buildId": "livekit-test"})
                )
                return output

            with (
                patch(
                    "build.lib.media_package.assemble_capability_package",
                    side_effect=capability,
                ),
                patch.object(prepare, "default_target", return_value=spec.target),
                patch.object(
                    prepare,
                    "development_source_inputs",
                    return_value=prepare.PackageInputs([], {}),
                ),
                patch.object(
                    prepare,
                    "load_protocol_metadata",
                    return_value={
                        "major": 1,
                        "schemaHash": "sha256:" + "c" * 64,
                    },
                ),
                patch.object(prepare, "build_binaries", return_value=binaries) as build,
                patch.object(
                    prepare, "resolve_livekit", return_value=binaries["ash-app-server"]
                ) as livekit,
                patch.object(
                    prepare,
                    "resolve_node",
                    return_value=SimpleNamespace(
                        executable=root / "node", license_file=root / "node-license"
                    ),
                ),
                patch.object(prepare, "resolve_ripgrep", return_value=runtime),
                patch.object(prepare, "resolve_ffmpeg", return_value=runtime),
                patch.object(prepare, "resolve_github_mcp", return_value=runtime),
                patch.object(prepare, "resolve_tgrep", return_value=runtime),
                patch.object(prepare, "load_vendored_source", return_value=source),
                patch.object(prepare, "package_input_digest", return_value="digest"),
                patch.object(prepare, "reusable_package", return_value=None),
                patch.object(
                    prepare, "publish_package", return_value=root / "published"
                ) as publish,
                patch.object(prepare, "record_package_inputs"),
            ):
                result = prepare.prepare_development_package(args, root=root)
            self.assertEqual(root / "published", result)
            self.assertEqual(1, build.call_count)
            self.assertTrue(build.call_args.kwargs["protocol_prepared"])
            self.assertEqual(set(binaries), set(build.call_args.args[2]))
            self.assertEqual(binaries["ash-package-store"], publish.call_args.args[1])
            livekit.assert_called_once_with(target, root=root)
            with (
                patch.object(prepare, "build_package_directory") as assemble,
                patch.object(prepare, "read_workspace_version", return_value="0.1.0"),
            ):
                publish.call_args.args[2](root / "staging")
            bundled = runtime_name == "host-provided-node"
            self.assertEqual(bundled, assemble.call_args.kwargs["bundle_agent_tools"])
            for field, name in (
                ("livekit_client_binary", "ash-livekit-client"),
                ("voice_host_binary", "ash-voice-host"),
                ("recognizer_binary", "ash-realtime-voice"),
            ):
                self.assertEqual(
                    binaries[name] if bundled else None,
                    assemble.call_args.kwargs[field],
                )
            self.assertIsNotNone(assemble.call_args.kwargs["livekit_package"])
            self.assertEqual(
                runtime_name == "packaged-node",
                assemble.call_args.kwargs["media_package"] is not None,
            )
            self.assertEqual(
                binaries.get("ash-computer-use"),
                assemble.call_args.kwargs["computer_use_binary"],
            )
            bubblewrap = assemble.call_args.args[14]
            if spec.is_linux:
                self.assertEqual(binaries["bwrap"], bubblewrap.executable)
                self.assertEqual("vendored-source-build", bubblewrap.source)
                self.assertEqual(
                    {source.directory / "COPYING", source.directory / "COPYING.LIB"},
                    set(bubblewrap.license_files),
                )
            else:
                self.assertIsNone(bubblewrap)
