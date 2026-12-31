"""The browser bindings must follow Rust inputs and recover from missing artifacts."""

import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from build import browser_wasm as wasm


class ArkdownBuildTests(unittest.TestCase):
    module = wasm.ARKDOWN

    def setUp(self) -> None:
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        for name in (
            "Cargo.toml",
            "Cargo.lock",
            "rust-toolchain.toml",
            "build/browser_wasm.py",
            "scripts/cargo.py",
            ".cargo/config.toml",
            f"crates/{self.module.name}/Cargo.toml",
            "crates/collab-text/Cargo.toml",
            "crates/collab-text/src/lib.rs",
            "crates/utils/markdown-math/Cargo.toml",
            f"crates/{self.module.name}/src/lib.rs",
        ):
            path = self.root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text("input")
        (self.root / "Cargo.toml").write_text(
            '[workspace.dependencies]\nwasm-bindgen = "=0.2.126"\n'
        )
        self.output = self.root / f".build/{self.module.name}/web"
        self.output.mkdir(parents=True)
        for name in self.module.outputs:
            (self.output / name).write_text("generated")
        self.stamp = self.output.parent / "browser-inputs.json"
        self.stamp.write_text(
            json.dumps(
                {
                    "digest": wasm.input_digest(self.root, self.module),
                    "outputs": wasm.output_hashes(self.output, self.module),
                }
            )
        )

    def test_only_arkdown_depends_on_collab_text(self) -> None:
        digest = wasm.input_digest(self.root, self.module)
        (self.root / "crates/collab-text/src/lib.rs").write_text("changed")
        changed = digest != wasm.input_digest(self.root, self.module)
        self.assertEqual(changed, self.module == wasm.ARKDOWN)

    def test_valid_cache_needs_no_rust_toolchain(self) -> None:
        with (
            patch("build.browser_wasm.subprocess.run") as run,
            patch("build.browser_wasm.subprocess.check_output") as version,
        ):
            self.assertEqual(self.output, wasm.prepare(self.module, self.root))
        run.assert_not_called()
        version.assert_not_called()

    def test_missing_corrupt_or_stale_artifacts_require_regeneration(self) -> None:
        mutations = ("missing", "corrupt", "source", "lock", "wrapper", "config")
        for mutation in mutations:
            with self.subTest(mutation=mutation):
                for name in self.module.outputs:
                    (self.output / name).write_text("generated")
                self.stamp.write_text(
                    json.dumps(
                        {
                            "digest": wasm.input_digest(self.root, self.module),
                            "outputs": wasm.output_hashes(self.output, self.module),
                        }
                    )
                )
                if mutation == "missing":
                    (self.output / self.module.outputs[1]).unlink()
                elif mutation == "corrupt":
                    (self.output / self.module.outputs[0]).write_text("corrupt")
                else:
                    name = {
                        "source": f"crates/{self.module.name}/src/lib.rs",
                        "lock": "Cargo.lock",
                        "wrapper": "scripts/cargo.py",
                        "config": ".cargo/config.toml",
                    }[mutation]
                    (self.root / name).write_text("changed")
                with patch(
                    "build.browser_wasm.subprocess.run",
                    side_effect=RuntimeError("regenerate"),
                ) as run:
                    with self.assertRaisesRegex(RuntimeError, "regenerate"):
                        wasm.prepare(self.module, self.root)
                    self.assertIn("wasm-bindgen-cli", run.call_args.args[0])

    def test_failed_compilation_does_not_publish_a_success_stamp(self) -> None:
        self.stamp.unlink()
        with (
            patch(
                "build.browser_wasm.subprocess.run",
                side_effect=[None, None, RuntimeError("compile failed")],
            ),
            patch(
                "build.browser_wasm.subprocess.check_output",
                return_value="wasm-bindgen 0.2.126\n",
            ),
        ):
            with self.assertRaisesRegex(RuntimeError, "compile failed"):
                wasm.prepare(self.module, self.root)
        self.assertFalse(self.stamp.exists())


class CanvasBuildTests(ArkdownBuildTests):
    module = wasm.CANVAS

    def test_canvas_runtime_exports_the_editor_api_without_dom_loader_types(
        self,
    ) -> None:
        declarations = self.output / "ash_canvas.d.ts"
        api = "export class CanvasStore {}\nexport function encodeCanvas(data: string): string;\n"
        declarations.write_text(api + "export type InitInput = Request | URL;\n")
        wasm.common_runtime(self.module, self.output)
        runtime = (self.output / "ash_canvas_runtime.d.ts").read_text()
        self.assertTrue(runtime.startswith(api))
        self.assertIn("function initialize()", runtime)
        self.assertNotIn("Request", runtime)
        self.assertIn(
            "export { default }", (self.output / "ash_canvas_runtime.js").read_text()
        )
        declarations.write_text(api)
        with self.assertRaisesRegex(RuntimeError, "Unexpected canvas"):
            wasm.common_runtime(self.module, self.output)


class DiffBuildTests(ArkdownBuildTests):
    module = wasm.DIFF


class SheetCalcBuildTests(ArkdownBuildTests):
    module = wasm.SHEET_CALC

    def test_synchronous_and_worker_entries_share_one_binary(self) -> None:
        self.assertEqual(
            set(self.module.outputs),
            {
                "ash_sheet_calc.js",
                "ash_sheet_calc.d.ts",
                "ash_sheet_calc_bg.wasm",
                "ash_sheet_calc_bg.wasm.d.ts",
                "ash_sheet_calc_runtime.js",
                "ash_sheet_calc_runtime.d.ts",
            },
        )
        api = "export class Worksheet {}\nexport function maskKind(code: string): number;\n"
        (self.output / "ash_sheet_calc.d.ts").write_text(
            api + "export type InitInput = Response | WebAssembly.Module;\n"
        )
        wasm.common_runtime(self.module, self.output)
        runtime = (self.output / "ash_sheet_calc_runtime.d.ts").read_text()
        self.assertTrue(runtime.startswith(api))
        self.assertNotIn("WebAssembly", runtime)
        self.assertIn(
            "export * from './ash_sheet_calc.js'",
            (self.output / "ash_sheet_calc_runtime.js").read_text(),
        )


class EditorViewBuildTests(ArkdownBuildTests):
    module = wasm.EDITOR_VIEW

    def test_cargo_artifact_name(self) -> None:
        self.assertIn("ash_editor_view_bg.wasm", self.module.outputs)


class TextBuildTests(ArkdownBuildTests):
    module = wasm.TEXT


class SyntaxViewportBuildTests(ArkdownBuildTests):
    module = wasm.SYNTAX_VIEWPORT
