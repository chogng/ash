"""Test runtime executable preparation for Cargo library tests."""

import json
from pathlib import Path
import subprocess
import sys
import unittest
from tempfile import TemporaryDirectory
from contextlib import nullcontext
from unittest.mock import patch

from build.lib.package_binaries import INTERNAL_PROGRAMS
from scripts.cargo import (
    cli_artifacts,
    main,
    prepare_test_executable,
    run_process_tests,
)


class CodeModeHostTests(unittest.TestCase):
    @patch(
        "scripts.cargo.cargo_command_packages",
        return_value={"ash-arkdown", "wasm-bindgen"},
    )
    @patch("scripts.cargo.cargo_environment")
    @patch("scripts.cargo.subprocess.run")
    def test_wasm_library_preserves_target_without_native_input_preparation(
        self, run, environment, packages
    ):
        run.return_value = subprocess.CompletedProcess([], 0)
        arguments = [
            "check",
            "-p",
            "ash-arkdown",
            "--target",
            "wasm32-unknown-unknown",
            "--features",
            "wasm",
        ]
        self.assertEqual(main(arguments), 0)
        self.assertIn("wasm32-unknown-unknown", run.call_args.args[0])
        environment.assert_not_called()

    @patch("scripts.cargo.cargo_environment")
    @patch("scripts.cargo.cargo_command_packages")
    def test_wasm_rejects_native_artifact_graphs(self, packages, environment):
        for dependency in [
            "v8",
            "sherpa-onnx-sys",
            "ash-grammars",
            "ash-cli",
            "ash-tgrep",
        ]:
            with self.subTest(dependency=dependency):
                packages.return_value = {dependency}
                with self.assertRaises(SystemExit) as error:
                    main(["check", "-p", "native", "--target=wasm32-unknown-unknown"])
                self.assertEqual(error.exception.code, 2)
        environment.assert_not_called()

    def setUp(self) -> None:
        # These command tests exercise helper selection without fetching PDFium.
        pdfium = patch("build.lib.cargo_inputs.prepare_pdfium", return_value=None)
        pdfium.start()
        self.addCleanup(pdfium.stop)
        ripgrep = patch("build.lib.ripgrep.resolve_ripgrep")
        self.ripgrep = ripgrep.start()
        self.ripgrep.return_value.executable = Path("/runtime/rg")
        self.addCleanup(ripgrep.stop)
        protocol = patch("scripts.cargo.generate_protocol")
        self.protocol = protocol.start()
        self.addCleanup(protocol.stop)
        cache = patch(
            "scripts.cargo.leased_cache",
            side_effect=lambda _root, **_options: nullcontext(),
        )
        cache.start()
        self.addCleanup(cache.stop)
        # These tests replace subprocess.run, including platform.py's Windows
        # version probe. Keep host detection outside the mocked process boundary.
        target = patch(
            "scripts.cargo.default_target", return_value="x86_64-pc-windows-msvc"
        )
        target.start()
        self.addCleanup(target.stop)

    @patch.dict("scripts.cargo.os.environ", {}, clear=True)
    @patch("scripts.cargo.cargo_command_packages", return_value={"ash-tgrep"})
    @patch("build.lib.tgrep.resolve_tgrep")
    @patch("scripts.cargo.subprocess.run")
    def test_resolves_the_locked_tgrep(self, run, resolve, packages):
        run.return_value = subprocess.CompletedProcess([], 0)
        resolve.return_value.executable = Path("/runtime/verified/tgrep")
        self.assertEqual(main(["test", "-p", "ash-tgrep", "--lib"]), 0)
        self.assertEqual(
            resolve.call_args.args[2],
            Path(__file__).resolve().parents[1] / "third_party/.cache/tgrep",
        )
        self.assertEqual(
            run.call_args.kwargs["env"]["ASH_TGREP_PATH"],
            str(resolve.return_value.executable),
        )

    @patch.dict(
        "scripts.cargo.os.environ", {"ASH_TGREP_PATH": "/runtime/tgrep"}, clear=True
    )
    @patch("scripts.cargo.cargo_command_packages", return_value={"ash-cli"})
    @patch("scripts.cargo.subprocess.run")
    def test_cli_runs_prepare_pinned_ripgrep_and_respect_an_explicit_override(
        self, run, packages
    ):
        run.return_value = subprocess.CompletedProcess([], 0)
        self.assertEqual(
            main(["test", "-p", "ash-cli", "--test", "tui_real_scenarios"]), 0
        )
        self.assertEqual(
            run.call_args.kwargs["env"]["ASH_RG_PATH"], str(Path("/runtime/rg"))
        )
        self.ripgrep.assert_called_once()
        self.ripgrep.reset_mock()
        with patch.dict("scripts.cargo.os.environ", {"ASH_RG_PATH": "/custom/rg"}):
            self.assertEqual(main(["run", "-p", "ash-cli"]), 0)
            self.assertEqual(run.call_args.kwargs["env"]["ASH_RG_PATH"], "/custom/rg")
        self.ripgrep.assert_not_called()

    @patch.dict("scripts.cargo.os.environ", {}, clear=True)
    @patch("scripts.cargo.cargo_command_packages", return_value={"ash-search"})
    @patch("scripts.cargo.subprocess.run")
    def test_search_parity_uses_the_pinned_executable(self, run, packages):
        run.return_value = subprocess.CompletedProcess([], 0)
        self.assertEqual(main(["test", "-p", "ash-search", "--lib"]), 0)
        self.assertEqual(
            run.call_args.kwargs["env"]["ASH_RG_PATH"], str(Path("/runtime/rg"))
        )

    @patch.dict("scripts.cargo.os.environ", {}, clear=True)
    @patch(
        "scripts.cargo.cargo_command_packages", return_value={"ash-app-server-runtime"}
    )
    @patch("scripts.cargo.prepare_test_executable", return_value="/runtime/program")
    @patch("scripts.cargo.subprocess.run")
    def test_backend_library_tests_receive_the_locked_search_program(
        self, run, prepare, packages
    ):
        run.return_value = subprocess.CompletedProcess([], 0)
        self.assertEqual(main(["test", "-p", "ash-app-server-runtime", "--lib"]), 0)
        self.assertEqual(
            run.call_args.kwargs["env"]["ASH_RG_PATH"], str(Path("/runtime/rg"))
        )
        self.ripgrep.assert_called_once()
        self.assertEqual(run.call_args.kwargs["env"]["RUST_MIN_STACK"], "8388608")
        with patch.dict("scripts.cargo.os.environ", {"RUST_MIN_STACK": "16777216"}):
            self.assertEqual(main(["test", "-p", "ash-app-server-runtime", "--lib"]), 0)
            self.assertEqual(run.call_args.kwargs["env"]["RUST_MIN_STACK"], "16777216")

    @patch("scripts.cargo.cargo_command_packages", return_value=set())
    @patch("scripts.cargo.subprocess.run")
    def test_shared_profile_respects_explicit_settings_and_program_arguments(
        self, run, packages
    ):
        run.return_value = subprocess.CompletedProcess([], 0)
        for arguments, expected in [
            (
                ["test", "-p", "app", "--", "--profile=release"],
                [
                    "test",
                    "--profile",
                    "ci-test",
                    "-p",
                    "app",
                    "--",
                    "--profile=release",
                ],
            ),
            (
                ["check", "--profile=dev-small", "-p", "app"],
                ["check", "--profile=dev-small", "-p", "app"],
            ),
            (["build", "--release", "-p", "app"], ["build", "--release", "-p", "app"]),
            (["run", "-r", "-p", "app"], ["run", "-r", "-p", "app"]),
        ]:
            with self.subTest(arguments=arguments):
                self.assertEqual(main(arguments), 0)
                self.assertEqual(run.call_args.args[0], ["cargo", *expected])

    @patch.dict("scripts.cargo.os.environ", {}, clear=True)
    @patch(
        "build.lib.cargo_inputs.resolve_v8_cargo_env",
        return_value={"RUSTY_V8_ARCHIVE": "v8"},
    )
    @patch(
        "build.lib.cargo_inputs.resolve_sherpa_cargo_env",
        return_value={"SHERPA_ONNX_LIB_DIR": "speech"},
    )
    @patch("scripts.cargo.subprocess.run")
    def test_one_graph_query_prepares_all_selected_inputs(self, run, speech, v8):
        run.side_effect = [
            subprocess.CompletedProcess(
                [],
                0,
                "app v1\nash-app-server-protocol v1\nv8 v152.2.0\nsherpa-onnx-sys v1\n",
            ),
            subprocess.CompletedProcess([], 0),
        ]
        self.assertEqual(main(["check", "-p", "app"]), 0)
        self.assertEqual(2, run.call_count)
        query, compile = run.call_args_list
        self.assertEqual(["cargo", "tree"], query.args[0][:2])
        self.assertEqual(
            ["cargo", "check", "--profile", "ci-test", "-p", "app"], compile.args[0]
        )
        self.assertEqual(
            {"RUSTY_V8_ARCHIVE": "v8", "SHERPA_ONNX_LIB_DIR": "speech"},
            compile.kwargs["env"],
        )
        self.protocol.assert_called_once()
        v8.assert_called_once()
        speech.assert_called_once()

    @patch.dict("scripts.cargo.os.environ", {}, clear=True)
    @patch("scripts.cargo.cargo_command_packages", return_value={"v8"})
    @patch("scripts.cargo.subprocess.run")
    @patch("build.lib.v8.load_v8_lock", side_effect=AssertionError)
    def test_explicit_v8_inputs_reach_cargo_without_default_pair_preparation(
        self, lock, run, packages
    ):
        run.return_value = subprocess.CompletedProcess([], 0)
        for environment in (
            {"RUSTY_V8_ARCHIVE": "/artifact-directory"},
            {
                "RUSTY_V8_ARCHIVE": "/archive",
                "RUSTY_V8_ARCHIVE_SHA256": "a" * 64,
                "RUSTY_V8_SRC_BINDING_URL": "/binding",
            },
            {
                "RUSTY_V8_MIRROR": "https://example.invalid/{tag}/{file}",
                "RUSTY_V8_MIRROR_TAG": "custom-tag",
                "RUSTY_V8_MIRROR_FALLBACK": "1",
            },
        ):
            with (
                self.subTest(environment=environment),
                patch.dict("scripts.cargo.os.environ", environment, clear=True),
            ):
                self.assertEqual(main(["check", "-p", "ash-v8-poc"]), 0)
                self.assertEqual(run.call_args.kwargs["env"], environment)
        lock.assert_not_called()

    @patch("scripts.cargo.subprocess.run")
    @patch("scripts.cargo.cargo_command_packages")
    def test_protocol_preparation_precedes_compilation_and_failures_stop_cargo(
        self, packages, run
    ):
        packages.return_value = {"ash-app-server-protocol"}
        run.return_value = subprocess.CompletedProcess([], 0)
        self.assertEqual(main(["check", "-p", "ash-app-server-protocol"]), 0)
        self.protocol.assert_called_once()
        run.reset_mock()
        self.protocol.side_effect = RuntimeError("export failed")
        with self.assertRaisesRegex(RuntimeError, "export failed"):
            main(["check", "-p", "ash-app-server-protocol"])
        run.assert_not_called()

    @patch.dict(
        "scripts.cargo.os.environ",
        {"RUSTFLAGS": "--cfg probe", "CARGO_ENCODED_RUSTFLAGS": "--cfg\x1fprobe"},
        clear=True,
    )
    @patch("scripts.cargo.subprocess.run")
    @patch("scripts.cargo.cargo_command_packages", return_value=set())
    def test_warning_gate_preserves_the_compiler_artifact_identity(self, packages, run):
        run.return_value = subprocess.CompletedProcess([], 0)
        self.assertEqual(
            main(["--deny-warnings", "check", "-p", "ash-package-store"]), 0
        )
        environment = run.call_args.kwargs["env"]
        self.assertEqual(environment["CARGO_BUILD_WARNINGS"], "deny")
        self.assertEqual(environment["RUSTFLAGS"], "--cfg probe")
        self.assertEqual(environment["CARGO_ENCODED_RUSTFLAGS"], "--cfg\x1fprobe")

    @patch.dict("scripts.cargo.os.environ", {}, clear=True)
    @patch("scripts.cargo.subprocess.run")
    @patch(
        "build.lib.cargo_inputs.resolve_sherpa_cargo_env",
        return_value={"SHERPA_ONNX_LIB_DIR": "/locked/libs"},
    )
    @patch("scripts.cargo.cargo_command_packages")
    def test_speech_resources_are_prepared_only_for_the_selected_graph(
        self, packages, speech, run
    ) -> None:
        run.return_value = subprocess.CompletedProcess([], 0)
        packages.return_value = {"sherpa-onnx-sys"}
        self.assertEqual(main(["check", "-p", "ash-tui"]), 0)
        self.assertEqual(
            run.call_args.kwargs["env"]["SHERPA_ONNX_LIB_DIR"], "/locked/libs"
        )
        speech.assert_called_once()
        speech.reset_mock()
        packages.return_value = set()
        self.assertEqual(main(["check", "-p", "ash-build-info"]), 0)
        speech.assert_not_called()
        self.assertNotIn("SHERPA_ONNX_LIB_DIR", run.call_args.kwargs["env"])

    @patch.dict("scripts.cargo.os.environ", {}, clear=True)
    @patch("scripts.cargo.subprocess.run")
    @patch("scripts.cargo.prepare_test_executable", return_value="/runtime/app-server")
    @patch(
        "build.lib.cargo_inputs.resolve_v8_cargo_env",
        return_value={"RUSTY_V8_ARCHIVE": "locked"},
    )
    @patch("scripts.cargo.cargo_command_packages")
    def test_remote_tests_prepare_the_shared_backend(
        self, packages, resolve_v8, prepare, run
    ) -> None:
        packages.return_value = {"ash-remote-server", "v8"}
        run.return_value = subprocess.CompletedProcess([], 0)
        arguments = ["test", "-p", "ash-remote-server", "--test", "stdio"]
        self.assertEqual(main(arguments), 0)
        prepare.assert_called_once()
        self.assertEqual(
            prepare.call_args.args[:2],
            ("cargo", ["test", "--profile", "ci-test", *arguments[1:]]),
        )
        self.assertEqual(prepare.call_args.args[2]["RUSTY_V8_ARCHIVE"], "locked")
        self.assertEqual(prepare.call_args.args[3], "ash-app-server")
        self.assertEqual(
            run.call_args.kwargs["env"]["ASH_APP_SERVER_PATH"], "/runtime/app-server"
        )

    @patch("scripts.cargo.subprocess.run")
    @patch("scripts.cargo.prepare_test_executable")
    @patch("build.lib.cargo_inputs.resolve_v8_cargo_env", return_value={})
    @patch("scripts.cargo.cargo_command_packages")
    def test_remote_compile_only_and_explicit_backend_do_not_prepare(
        self, packages, resolve_v8, prepare, run
    ) -> None:
        packages.return_value = {"ash-remote-server"}
        run.return_value = subprocess.CompletedProcess([], 0)
        for environment, extra in [
            ({}, ["--no-run"]),
            ({"ASH_APP_SERVER_PATH": "/custom/backend"}, []),
        ]:
            with (
                self.subTest(extra=extra),
                patch.dict("scripts.cargo.os.environ", environment, clear=True),
            ):
                self.assertEqual(main(["test", "-p", "ash-remote-server", *extra]), 0)
                self.assertEqual(run.call_args.kwargs["env"], environment)
        prepare.assert_not_called()

    @patch.dict(
        "scripts.cargo.os.environ", {"ASH_TGREP_PATH": "/runtime/tgrep"}, clear=True
    )
    @patch("scripts.cargo.subprocess.run")
    @patch("scripts.cargo.prepare_test_executable", return_value="/runtime/helper")
    @patch("build.lib.cargo_inputs.resolve_v8_cargo_env", return_value={})
    @patch("scripts.cargo.cargo_command_packages")
    def test_real_tui_target_does_not_build_dependency_unit_test_helpers(
        self, packages, resolve_v8, prepare, run
    ) -> None:
        packages.return_value = {
            "ash-cli",
            "ash-app-server",
            "ash-app-server-runtime",
            "ash-code-mode",
            "ash-remote-server",
        }
        run.return_value = subprocess.CompletedProcess([], 0)
        arguments = ["test", "-p", "ash-cli", "--test", "tui_real_scenarios"]
        self.assertEqual(main(arguments), 0)
        prepare.assert_not_called()
        self.assertEqual(
            run.call_args.args[0],
            ["cargo", "test", "--profile", "ci-test", *arguments[1:]],
        )
        # A broader invocation still owns unit tests that require those programs.
        self.assertEqual(main([*arguments, "--lib"]), 0)
        self.assertEqual(len(prepare.call_args_list), 6 + len(INTERNAL_PROGRAMS))

    @patch.dict(
        "scripts.cargo.os.environ", {"ASH_TGREP_PATH": "/runtime/tgrep"}, clear=True
    )
    @patch("scripts.cargo.default_target")
    @patch("scripts.cargo.subprocess.run")
    @patch("scripts.cargo.prepare_test_executable", return_value="/runtime/watch_probe")
    @patch("build.lib.cargo_inputs.resolve_v8_cargo_env", return_value={})
    @patch("scripts.cargo.cargo_command_packages")
    def test_real_tui_embedded_server_gets_only_the_macos_watcher_host(
        self, packages, resolve_v8, prepare, run, target
    ) -> None:
        packages.return_value = {
            "ash-cli",
            "ash-file-watcher",
            "ash-app-server-runtime",
            "ash-code-mode",
        }
        run.return_value = subprocess.CompletedProcess([], 0)
        for triple in ("aarch64-apple-darwin", "x86_64-unknown-linux-gnu"):
            with self.subTest(target=triple):
                prepare.reset_mock()
                target.return_value = triple
                self.assertEqual(
                    main(["test", "-p", "ash-cli", "--test", "tui_real_scenarios"]), 0
                )
                environment = run.call_args.kwargs["env"]
                if "apple-darwin" in triple:
                    prepare.assert_called_once()
                    self.assertEqual(prepare.call_args.args[3], "ash-file-watcher")
                    self.assertEqual(
                        prepare.call_args.kwargs,
                        {"target_name": "watch_probe", "target_kind": "example"},
                    )
                    self.assertEqual(
                        environment["ASH_FILE_WATCHER_TEST_HOST"],
                        "/runtime/watch_probe",
                    )
                else:
                    prepare.assert_not_called()
                    self.assertNotIn("ASH_FILE_WATCHER_TEST_HOST", environment)

    @patch("scripts.cargo.subprocess.run")
    def test_uses_reported_executable_with_the_test_build_settings(self, run) -> None:
        run.return_value = subprocess.CompletedProcess(
            [],
            0,
            json.dumps(
                {
                    "reason": "compiler-artifact",
                    "target": {"name": "ash-code-mode-host", "kind": ["bin"]},
                    "executable": "/custom/target/host",
                }
            ),
        )
        environment = {"RUSTFLAGS": "-D warnings"}
        executable = prepare_test_executable(
            "cargo",
            [
                "test",
                "-p",
                "ash-app-server",
                "--lib",
                "--target-dir=/custom/target",
                "--target",
                "aarch64-unknown-linux-gnu",
                "--profile",
                "ci-test",
                "--locked",
                "test_filter",
                "--",
                "--exact",
            ],
            environment,
            "ash-code-mode-host",
        )
        self.assertEqual(executable, "/custom/target/host")
        self.assertEqual(
            run.call_args.args[0],
            [
                "cargo",
                "build",
                "-p",
                "ash-code-mode-host",
                "--bin",
                "ash-code-mode-host",
                "--message-format=json",
                "--target-dir=/custom/target",
                "--target",
                "aarch64-unknown-linux-gnu",
                "--profile",
                "ci-test",
                "--locked",
            ],
        )
        self.assertIs(run.call_args.kwargs["env"], environment)

    @patch.dict("scripts.cargo.os.environ", {}, clear=True)
    @patch("scripts.cargo.subprocess.run")
    @patch("scripts.cargo.prepare_test_executable", return_value="/runtime/helper")
    @patch("scripts.cargo.cargo_command_packages")
    def test_product_and_shared_runtime_tests_prepare_extension_helpers(
        self, packages, prepare, run
    ) -> None:
        run.return_value = subprocess.CompletedProcess([], 0)
        for package in ("ash-app-server", "ash-app-server-runtime"):
            with self.subTest(package=package):
                packages.return_value = {package}
                prepare.reset_mock()
                self.assertEqual(main(["test", "-p", package, "--lib"]), 0)
                self.assertEqual(
                    [call.args[3] for call in prepare.call_args_list],
                    [
                        "ash-markdown-math",
                        "ash-app-tools-verdict",
                        "ash-connectors-catalog",
                        "ash-dictation-policy",
                        "ash-voice-policy",
                        "ash-chatgpt-usage",
                        "ash-glm-usage",
                        "ash-kimi-usage",
                        "ash-supergrok-usage",
                        "ash-debug-lldb",
                    ]
                    + (
                        ["ash-app-server-runtime", "ash-app-server-runtime"]
                        if package == "ash-app-server-runtime"
                        else []
                    ),
                )
                environment = run.call_args.kwargs["env"]
                self.assertEqual(
                    environment["ASH_MARKDOWN_MATH_BIN"], "/runtime/helper"
                )
                self.assertEqual(
                    environment["ASH_CONNECTORS_CATALOG_BIN"], "/runtime/helper"
                )
                for owner in ("CHATGPT", "GLM", "KIMI", "SUPERGROK"):
                    self.assertEqual(
                        environment[f"ASH_{owner}_USAGE_BIN"], "/runtime/helper"
                    )
                self.assertEqual(environment["ASH_VOICE_POLICY_BIN"], "/runtime/helper")
                self.assertEqual(
                    environment["ASH_DICTATION_POLICY_BIN"], "/runtime/helper"
                )
                self.assertEqual(environment["ASH_DEBUG_LLDB_BIN"], "/runtime/helper")
                if package == "ash-app-server-runtime":
                    self.assertEqual(
                        environment["ASH_CONNECTOR_TEST_SERVER"], "/runtime/helper"
                    )
                    self.assertEqual(
                        prepare.call_args_list[-2].kwargs["target_name"],
                        "connector_fixture",
                    )
                    self.assertEqual(
                        environment["ASH_MANAGED_LIFECYCLE_TEST_HOST"],
                        "/runtime/helper",
                    )
                    self.assertEqual(
                        prepare.call_args.kwargs,
                        {"target_name": "managed_lifecycle", "target_kind": "example"},
                    )

    @patch("scripts.cargo.subprocess.run")
    def test_forwards_all_cargo_jobs_argument_forms(self, run) -> None:
        run.return_value = subprocess.CompletedProcess(
            [],
            0,
            json.dumps(
                {
                    "reason": "compiler-artifact",
                    "target": {"name": "ash-code-mode-host", "kind": ["bin"]},
                    "executable": "/runtime/host",
                }
            ),
        )
        for options in (["-j1"], ["-j", "1"], ["--jobs=1"], ["--jobs", "1"]):
            with self.subTest(options=options):
                prepare_test_executable(
                    "cargo", ["test", *options, "--", "-j8"], {}, "ash-code-mode-host"
                )
                self.assertEqual(
                    run.call_args.args[0][7:], [*options, "--profile", "test"]
                )

    @patch("scripts.cargo.subprocess.run")
    def test_default_uses_test_profile_and_rejects_missing_artifacts(self, run) -> None:
        run.return_value = subprocess.CompletedProcess([], 0, "")
        with self.assertRaisesRegex(RuntimeError, "did not report"):
            prepare_test_executable(
                "cargo", ["test", "-p", "ash-app-server"], {}, "ash-code-mode-host"
            )
        self.assertEqual(run.call_args.args[0][-2:], ["--profile", "test"])

    @patch("scripts.cargo.subprocess.run")
    def test_host_build_failure_stops_preparation(self, run) -> None:
        run.return_value = subprocess.CompletedProcess(["cargo", "build"], 1, "")
        with self.assertRaises(subprocess.CalledProcessError):
            prepare_test_executable(
                "cargo", ["test", "--release"], {}, "ash-code-mode-host"
            )
        self.assertNotIn("--profile", run.call_args.args[0])

    @patch.dict("scripts.cargo.os.environ", {}, clear=True)
    @patch("scripts.cargo.subprocess.run")
    @patch("scripts.cargo.prepare_test_executable", return_value="/runtime/host")
    @patch(
        "build.lib.cargo_inputs.resolve_v8_cargo_env",
        return_value={"RUSTY_V8_ARCHIVE": "locked"},
    )
    @patch("scripts.cargo.cargo_command_packages")
    def test_library_tests_prepare_the_separate_host_with_locked_v8(
        self, packages, resolve_v8, prepare, run
    ) -> None:
        packages.return_value = {"ash-code-mode"}
        run.return_value = subprocess.CompletedProcess([], 0)
        arguments = ["test", "-p", "ash-app-server", "--lib"]
        self.assertEqual(main(arguments), 0)
        expected = ["test", "--profile", "ci-test", *arguments[1:]]
        resolve_v8.assert_called_once()
        packages.assert_called_once_with(
            "cargo", expected, Path(__file__).resolve().parents[1]
        )
        self.assertEqual(prepare.call_args.args[1], expected)
        self.assertEqual(prepare.call_args.args[2]["RUSTY_V8_ARCHIVE"], "locked")
        self.assertEqual(
            run.call_args.kwargs["env"]["ASH_CODE_MODE_HOST_BIN"], "/runtime/host"
        )

    @patch("scripts.cargo.subprocess.run")
    @patch("scripts.cargo.prepare_test_executable")
    @patch("build.lib.cargo_inputs.resolve_v8_cargo_env")
    @patch("scripts.cargo.cargo_command_packages", return_value=set())
    def test_compile_only_and_explicit_host_do_not_prepare_a_host(
        self, packages, resolve_v8, prepare, run
    ) -> None:
        run.return_value = subprocess.CompletedProcess([], 0)
        for environment, extra in [
            ({}, ["--no-run"]),
            ({"ASH_CODE_MODE_HOST_BIN": "/custom/host"}, []),
        ]:
            with (
                self.subTest(extra=extra),
                patch.dict("scripts.cargo.os.environ", environment, clear=True),
            ):
                self.assertEqual(main(["test", "-p", "ash-app-server", *extra]), 0)
                self.assertEqual(run.call_args.kwargs["env"], environment)
        prepare.assert_not_called()
        resolve_v8.assert_not_called()

    @patch.dict("scripts.cargo.os.environ", {}, clear=True)
    @patch("scripts.cargo.subprocess.run")
    @patch("scripts.cargo.prepare_test_executable", return_value="/runtime/watch_probe")
    @patch(
        "scripts.cargo.cargo_command_packages",
        return_value={"ash-file-watcher", "ash-skills-extension"},
    )
    def test_macos_library_tests_prepare_a_matching_watcher_host(
        self, packages, prepare, run
    ):
        run.return_value = subprocess.CompletedProcess([], 0)
        with patch("scripts.cargo.default_target", return_value="aarch64-apple-darwin"):
            self.assertEqual(main(["test", "-p", "ash-skills-extension", "--lib"]), 0)
        self.assertEqual(prepare.call_args.args[3], "ash-file-watcher")
        self.assertEqual(
            prepare.call_args.kwargs,
            {"target_name": "watch_probe", "target_kind": "example"},
        )
        self.assertEqual(
            run.call_args.kwargs["env"]["ASH_FILE_WATCHER_TEST_HOST"],
            "/runtime/watch_probe",
        )
        prepare.reset_mock()
        with patch("scripts.cargo.default_target", return_value="aarch64-apple-darwin"):
            self.assertEqual(
                main(["test", "-p", "ash-skills-extension", "--no-run"]), 0
            )
        prepare.assert_not_called()
        with (
            patch.dict(
                "scripts.cargo.os.environ",
                {"ASH_FILE_WATCHER_TEST_HOST": "/explicit/helper"},
            ),
            patch("scripts.cargo.default_target", return_value="aarch64-apple-darwin"),
        ):
            self.assertEqual(main(["test", "-p", "ash-skills-extension", "--lib"]), 0)
        prepare.assert_not_called()
        self.assertEqual(
            run.call_args.kwargs["env"]["ASH_FILE_WATCHER_TEST_HOST"],
            "/explicit/helper",
        )

    @patch("scripts.cargo.subprocess.run")
    def test_helper_examples_use_the_reported_artifact_and_same_profile(self, run):
        run.return_value = subprocess.CompletedProcess(
            [],
            0,
            json.dumps(
                {
                    "reason": "compiler-artifact",
                    "target": {"name": "watch_probe", "kind": ["example"]},
                    "executable": "/matching/watch_probe",
                }
            ),
        )
        self.assertEqual(
            prepare_test_executable(
                "cargo",
                ["test", "--profile", "ci-test", "--lib"],
                {},
                "ash-file-watcher",
                target_name="watch_probe",
                target_kind="example",
            ),
            "/matching/watch_probe",
        )
        self.assertEqual(
            run.call_args.args[0],
            [
                "cargo",
                "build",
                "-p",
                "ash-file-watcher",
                "--example",
                "watch_probe",
                "--message-format=json",
                "--profile",
                "ci-test",
            ],
        )


class ProcessTestRunnerTests(unittest.TestCase):
    def setUp(self) -> None:
        cache = patch(
            "scripts.cargo.leased_cache",
            side_effect=lambda _root, **_options: nullcontext(),
        )
        cache.start()
        self.addCleanup(cache.stop)

    @unittest.skipIf(sys.platform == "win32", "Unix CLI and SSH job")
    @patch("scripts.cargo.subprocess.run")
    def test_cli_job_reuses_only_matching_intact_artifacts(self, run):
        with TemporaryDirectory() as tmp:
            env = {"RUNNER_TEMP": tmp, "ASH_REUSE_CLI_TESTS": "1", "GITHUB_SHA": "a"}
            artifacts = [
                self.artifact("ash", "bin"),
                self.artifact("stdio"),
                self.artifact("commands"),
            ]
            for record in artifacts:
                path = Path(tmp, record["target"]["name"])
                path.write_bytes(b"compiled")
                record["executable"] = str(path)
            build = subprocess.CompletedProcess(
                [], 0, "\n".join(map(json.dumps, artifacts))
            )
            ok = subprocess.CompletedProcess([], 0)
            run.side_effect = [build, ok, ok, ok, ok]

            host = Path(tmp, "host")
            host.write_bytes(b"helper")
            env["ASH_MARKDOWN_MATH_BIN"] = str(host)

            def invoke(targets, extra=""):
                args = f"test -p ash-cli --test {targets} --profile ci-test --locked {extra}".split()
                prepared = cli_artifacts(
                    args[: args.index("--")] if "--" in args else args, env, None
                )
                return run_process_tests("cargo", args, env, prepared=prepared)

            self.assertEqual(invoke("stdio --test commands", "-- --list"), 0)
            del env["ASH_MARKDOWN_MATH_BIN"]
            self.assertEqual(invoke("stdio"), 0)
            self.assertEqual(env["ASH_MARKDOWN_MATH_BIN"], str(host))
            self.assertEqual(invoke("commands daemon"), 0)
            self.assertEqual(
                run.call_args_list[3].args[0], [artifacts[1]["executable"]]
            )
            self.assertEqual(
                run.call_args_list[4].args[0], [artifacts[2]["executable"], "daemon"]
            )
            self.assertEqual(
                run.call_args.kwargs["env"]["CARGO_BIN_EXE_ash"],
                artifacts[0]["executable"],
            )
            run.side_effect = [subprocess.CompletedProcess([], 42, "")] * 4
            env["GITHUB_SHA"] = "b"
            self.assertEqual(invoke("stdio"), 42)
            env["GITHUB_SHA"] = "a"
            replacement = Path(tmp, "replacement")
            replacement.write_bytes(b"mutate")
            replacement.replace(host)
            self.assertEqual(invoke("stdio"), 42)
            # Re-record so the next fallback tests the CLI binary independently.
            run.side_effect = [build, ok, ok] + [
                subprocess.CompletedProcess([], 42, "")
            ] * 2
            self.assertEqual(invoke("stdio --test commands", "-- --list"), 0)
            Path(tmp, "ash").write_bytes(b"changed")
            self.assertEqual(invoke("commands daemon"), 42)
            Path(tmp, "ash-cli-tests.json").write_text("{")
            self.assertEqual(invoke("stdio"), 42)

    def artifact(self, name: str, kind: str = "test") -> dict:
        return {
            "reason": "compiler-artifact",
            "package_id": "app-server",
            "manifest_path": str(Path("crates/app-server/Cargo.toml").resolve()),
            "target": {"name": name, "kind": [kind]},
            "profile": {"test": kind == "test"},
            "executable": str(Path("test-output", name).resolve()),
        }

    @patch("scripts.cargo.subprocess.run")
    def test_runs_only_reported_tests_with_filters_runtime_and_package_directory(
        self, run
    ):
        test = self.artifact("managed_lifecycle")
        binary = self.artifact("ash-app-server", "bin")
        run.side_effect = [
            subprocess.CompletedProcess(
                [], 0, "\n".join(map(json.dumps, [binary, test]))
            ),
            subprocess.CompletedProcess([], 0),
        ]
        environment = {"PATH": "tools", "ASH_CODE_MODE_HOST_BIN": "host"}
        arguments = [
            "test",
            "-p",
            "ash-app-server",
            "--test=managed_lifecycle",
            "--profile",
            "ci-test",
            "stop_",
            "--",
            "--exact",
        ]
        self.assertEqual(run_process_tests("cargo", arguments, environment), 0)
        build, execute = run.call_args_list
        self.assertEqual(
            build.args[0],
            [
                "cargo",
                *arguments[: arguments.index("--")],
                "--no-run",
                "--message-format=json",
            ],
        )
        self.assertEqual(execute.args[0], [test["executable"], "stop_", "--exact"])
        self.assertEqual(execute.kwargs["cwd"], Path(test["manifest_path"]).parent)
        self.assertEqual(
            execute.kwargs["env"]["CARGO_BIN_EXE_ash-app-server"], binary["executable"]
        )
        self.assertEqual(execute.kwargs["env"]["ASH_CODE_MODE_HOST_BIN"], "host")
        self.assertEqual(
            environment, {"PATH": "tools", "ASH_CODE_MODE_HOST_BIN": "host"}
        )

    @patch("scripts.cargo.subprocess.run")
    def test_compile_failure_never_executes_partial_artifacts(self, run):
        run.return_value = subprocess.CompletedProcess(
            [], 23, json.dumps(self.artifact("partial"))
        )
        self.assertEqual(
            run_process_tests("cargo", ["test", "--test", "partial"], {}), 23
        )
        self.assertEqual(run.call_count, 1)

    @patch("scripts.cargo.subprocess.run")
    def test_no_selected_test_artifact_is_an_error(self, run):
        run.return_value = subprocess.CompletedProcess(
            [], 0, json.dumps(self.artifact("server", "bin"))
        )
        with self.assertRaisesRegex(RuntimeError, "integration test executables"):
            run_process_tests("cargo", ["test", "--test", "missing"], {})

    @patch("scripts.cargo.subprocess.run")
    def test_failure_is_preserved_and_no_fail_fast_runs_remaining_targets(self, run):
        artifacts = "\n".join(
            json.dumps(self.artifact(name)) for name in ["first", "second"]
        )
        for options, calls in [([], 2), (["--no-fail-fast"], 3)]:
            with self.subTest(options=options):
                run.reset_mock()
                run.side_effect = [
                    subprocess.CompletedProcess([], 0, artifacts),
                    subprocess.CompletedProcess([], 17),
                    subprocess.CompletedProcess([], 0),
                ]
                self.assertEqual(
                    run_process_tests("cargo", ["test", "--test", "*", *options], {}),
                    17,
                )
                self.assertEqual(run.call_count, calls)

    @patch("scripts.cargo.cargo_command_packages")
    @patch("scripts.cargo.sys.stderr")
    def test_rejects_target_selection_that_would_omit_unit_or_documentation_tests(
        self, stderr, packages
    ):
        for options in [
            [],
            ["--lib"],
            ["--doc"],
            ["--no-run"],
            ["--message-format=json"],
        ]:
            with self.subTest(options=options), self.assertRaises(SystemExit) as error:
                main(
                    [
                        "--process-tests",
                        "test",
                        "-p",
                        "ash-app-server",
                        *(["--test", "managed_lifecycle"] if options else []),
                        *options,
                    ]
                )
            self.assertEqual(error.exception.code, 2)
        packages.assert_not_called()


if __name__ == "__main__":
    unittest.main()
