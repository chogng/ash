from __future__ import annotations

import json
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from build.code import debug


class NativeDebugPreparationTests(unittest.TestCase):
    target = "x86_64-pc-windows-msvc"
    protocol = {"major": 13, "schemaHash": "sha256:" + "a" * 64}

    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.output = self.root / ".build/code/debug.env"
        self.store = debug.development_root(self.root, self.target, "packaged-node")
        self.enterContext(patch.object(debug, "ROOT", self.root))
        self.enterContext(
            patch.object(debug, "default_target", return_value=self.target)
        )
        metadata = self.root / ".build/protocol/metadata.json"
        metadata.parent.mkdir(parents=True)
        metadata.write_text(json.dumps(self.protocol), encoding="utf-8")
        self.prepare = self.enterContext(
            patch.object(debug, "prepare_runtime_environment")
        )
        self.build = self.enterContext(
            patch.object(
                debug.subprocess, "run", return_value=subprocess.CompletedProcess([], 0)
            )
        )

    def publish_runtime(self, sequence=1, *, protocol=None):
        directory = f"packages/0.1.0/{sequence:064x}"
        package = self.store / directory
        package.mkdir(parents=True)
        (package / "ash-package.json").write_text(
            json.dumps(
                {
                    "target": self.target,
                    "layoutVersion": debug.LAYOUT_VERSION,
                    "javascriptRuntime": {"kind": "packagedNode"},
                    "protocol": self.protocol if protocol is None else protocol,
                }
            ),
            encoding="utf-8",
        )
        manifests = self.store / "manifests"
        manifests.mkdir(exist_ok=True)
        (manifests / f"{sequence:020}.json").write_text(
            json.dumps(
                {"formatVersion": 1, "sequence": sequence, "directory": directory}
            ),
            encoding="utf-8",
        )
        sources = {
            "ASH_APP_SERVER_PATH": "bin/ash-app-server.exe",
            "ASH_APP_SERVER_DAEMON_PATH": "bin/ash-app-server-daemon.exe",
            "ASH_CODE_MODE_HOST_BIN": "bin/ash-code-mode-host.exe",
            "ASH_RG_PATH": "ash-path/rg.exe",
            "ASH_TGREP_PATH": "ash-resources/tgrep/tgrep.exe",
            "ASH_PRODUCT_SERVICES_PATH": "ash-resources/product-services/product-services.json",
        }
        for relative in [*sources.values(), "ash-resources/node/bin/node.exe"]:
            path = package / relative
            path.parent.mkdir(parents=True, exist_ok=True)
            path.touch()
        return {
            "ASH_DEV_RUNTIME_ROOT": package,
            **{key: package / relative for key, relative in sources.items()},
        }

    def assert_runtime(self, paths):
        values = {
            key: json.loads(value)
            for line in self.output.read_text(encoding="utf-8").splitlines()
            for key, value in [line.split("=", 1)]
        }
        self.assertEqual(
            values, {key: path.resolve().as_posix() for key, path in paths.items()}
        )

    def test_compatible_published_runtime_only_builds_the_debuggee(self):
        paths = self.publish_runtime()
        self.assertEqual(debug.main(), 0)

        self.prepare.assert_not_called()
        self.build.assert_called_once()
        arguments = self.build.call_args.args[0]
        self.assertEqual(
            arguments[2:12],
            [
                "scripts/cargo.py",
                "build",
                "-p",
                "ash-cli",
                "--bin",
                "ash",
                "--profile",
                "ci-test",
                "--config",
                "profile.ci-test.package.ash-cli.debug=2",
            ],
        )
        self.assertEqual(arguments.count("-p"), 1)
        self.assertEqual(arguments.count("--bin"), 1)
        self.assertIn("profile.ci-test.package.ash-tui.debug=2", arguments)
        self.assertEqual(self.build.call_args.kwargs["cwd"], self.root)
        self.assert_runtime(paths)

    def test_missing_runtime_prepares_a_package(self):
        def prepare(root):
            self.build.assert_called_once()
            return 0, {
                "ASH_DEV_RUNTIME_ROOT": str(
                    self.publish_runtime()["ASH_DEV_RUNTIME_ROOT"]
                )
            }

        self.prepare.side_effect = prepare
        self.assertEqual(debug.main(), 0)
        self.prepare.assert_called_once_with(self.root)
        package = debug.current_package(self.store)
        self.assertIn(package.as_posix(), self.output.read_text(encoding="utf-8"))

    def test_protocol_mismatch_prepares_and_selects_the_new_package(self):
        old = self.publish_runtime(
            protocol={**self.protocol, "schemaHash": "sha256:" + "b" * 64}
        )

        def prepare(root):
            paths = self.publish_runtime(2)
            return 0, {"ASH_DEV_RUNTIME_ROOT": str(paths["ASH_DEV_RUNTIME_ROOT"])}

        self.prepare.side_effect = prepare
        self.assertEqual(debug.main(), 0)
        self.prepare.assert_called_once_with(self.root)
        output = self.output.read_text(encoding="utf-8")
        self.assertNotIn(old["ASH_DEV_RUNTIME_ROOT"].as_posix(), output)
        self.assertIn(debug.current_package(self.store).as_posix(), output)

    def test_failed_debuggee_build_preserves_the_previous_environment(self):
        self.output.parent.mkdir()
        self.output.write_text("previous", encoding="utf-8")
        self.build.return_value = subprocess.CompletedProcess([], 23)
        self.assertEqual(debug.main(), 23)
        self.prepare.assert_not_called()
        self.assertEqual(self.output.read_text(encoding="utf-8"), "previous")

    def test_failed_fallback_does_not_publish_an_environment(self):
        self.prepare.return_value = (17, {})
        self.assertEqual(debug.main(), 17)
        self.assertFalse(self.output.exists())

    def test_incomplete_fallback_does_not_publish_an_environment(self):
        paths = self.publish_runtime()
        paths["ASH_APP_SERVER_DAEMON_PATH"].unlink()
        self.prepare.return_value = (
            0,
            {"ASH_DEV_RUNTIME_ROOT": str(paths["ASH_DEV_RUNTIME_ROOT"])},
        )
        with self.assertRaisesRegex(FileNotFoundError, "ash-app-server-daemon"):
            debug.main()
        self.prepare.assert_called_once_with(self.root)
        self.assertFalse(self.output.exists())


if __name__ == "__main__":
    unittest.main()
