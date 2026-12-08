from __future__ import annotations

import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from build.code import debug


class NativeDebugPreparationTests(unittest.TestCase):
    def setUp(self):
        target = patch.object(
            debug, "default_target", return_value="x86_64-pc-windows-msvc"
        )
        target.start()
        self.addCleanup(target.stop)

    def prepared_runtime(self, root):
        package = root / "shared resources"
        paths = {
            "ASH_DEV_RUNTIME_ROOT": package,
            "ASH_APP_SERVER_PATH": package / "bin/ash-app-server.exe",
            "ASH_APP_SERVER_DAEMON_PATH": package / "bin/ash-app-server-daemon.exe",
            "ASH_CODE_MODE_HOST_BIN": package / "bin/ash-code-mode-host.exe",
            "ASH_RG_PATH": package / "ash-path/rg.exe",
            "ASH_TGREP_PATH": package / "ash-resources/tgrep/tgrep.exe",
            "ASH_PRODUCT_SERVICES_PATH": package
            / "ash-resources/product-services/product-services.json",
        }
        for key, path in paths.items():
            if key != "ASH_DEV_RUNTIME_ROOT":
                path.parent.mkdir(parents=True, exist_ok=True)
                path.touch()
        return paths

    def test_success_publishes_literal_tool_paths_after_a_symbol_build(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            paths = self.prepared_runtime(root)
            with (
                patch.object(debug, "ROOT", root),
                patch.object(
                    debug,
                    "prepare_runtime_environment",
                    return_value=(
                        0,
                        {"ASH_DEV_RUNTIME_ROOT": str(paths["ASH_DEV_RUNTIME_ROOT"])},
                    ),
                ),
                patch.object(debug.subprocess, "run") as run,
            ):
                run.return_value = subprocess.CompletedProcess([], 0)
                self.assertEqual(debug.main(), 0)
                run.assert_called_once()
                arguments = run.call_args.args[0]
                self.assertEqual(
                    arguments[2:9],
                    [
                        "scripts/cargo.py",
                        "build",
                        "-p",
                        "ash-cli",
                        "--bin",
                        "ash",
                        "--profile",
                    ],
                )
                self.assertEqual(arguments.count("-p"), 1)
                self.assertEqual(arguments.count("--bin"), 1)
                self.assertIn("profile.ci-test.package.ash-cli.debug=2", arguments)
                self.assertIn("profile.ci-test.package.ash-tui.debug=2", arguments)
                self.assertEqual(run.call_args.kwargs["cwd"], root)
                values = {
                    key: json.loads(value)
                    for key, value in (
                        line.split("=", 1)
                        for line in (root / ".build/code/debug.env")
                        .read_text()
                        .splitlines()
                    )
                }
                self.assertEqual(
                    values,
                    {key: path.resolve().as_posix() for key, path in paths.items()},
                )
                self.assertFalse((root / ".build/code/debug.env.partial").exists())

    def test_failed_build_preserves_the_previous_environment_and_its_failure_status(
        self,
    ):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            output = root / ".build/code/debug.env"
            output.parent.mkdir(parents=True)
            output.write_text("previous")
            paths = self.prepared_runtime(root)
            with (
                patch.object(debug, "ROOT", root),
                patch.object(
                    debug,
                    "prepare_runtime_environment",
                    return_value=(
                        0,
                        {"ASH_DEV_RUNTIME_ROOT": str(paths["ASH_DEV_RUNTIME_ROOT"])},
                    ),
                ),
                patch.object(
                    debug.subprocess,
                    "run",
                    return_value=subprocess.CompletedProcess([], 23),
                ),
            ):
                self.assertEqual(debug.main(), 23)
                self.assertEqual(output.read_text(), "previous")

    def test_incomplete_runtime_does_not_use_a_stale_cargo_connector(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            paths = self.prepared_runtime(root)
            paths["ASH_APP_SERVER_DAEMON_PATH"].unlink()
            with (
                patch.object(debug, "ROOT", root),
                patch.object(
                    debug,
                    "prepare_runtime_environment",
                    return_value=(
                        0,
                        {"ASH_DEV_RUNTIME_ROOT": str(paths["ASH_DEV_RUNTIME_ROOT"])},
                    ),
                ),
                patch.object(debug.subprocess, "run") as run,
            ):
                with self.assertRaisesRegex(FileNotFoundError, "ash-app-server-daemon"):
                    debug.main()
                run.assert_not_called()
                self.assertFalse((root / ".build/code/debug.env").exists())

    def test_failed_runtime_preparation_stops_the_symbol_build(self):
        with (
            patch.object(debug, "prepare_runtime_environment", return_value=(17, {})),
            patch.object(debug.subprocess, "run") as run,
        ):
            self.assertEqual(debug.main(), 17)
            run.assert_not_called()


if __name__ == "__main__":
    unittest.main()
