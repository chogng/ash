"""The browser bindings must follow Rust inputs and recover from missing artifacts."""

import gzip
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
            "build/package.json",
            "package.json",
            "scripts/cargo.py",
            "scripts/uv.lock",
            ".cargo/config.toml",
            f"{self.module.source_root}/{self.module.name}/Cargo.toml",
            "crates/canvas/Cargo.toml",
            "resources/fonts/runtime/AshSans-Regular.ttf",
            "crates/collab-text/Cargo.toml",
            "crates/collab-text/src/lib.rs",
            "crates/utils/markdown-math/Cargo.toml",
            f"{self.module.source_root}/{self.module.name}/src/lib.rs",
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

    def test_canvas_optimizer_is_part_of_the_cache_key(self) -> None:
        digest = wasm.input_digest(self.root, self.module)
        for name in ("build/package.json", "package.json", "scripts/uv.lock"):
            with self.subTest(name=name):
                (self.root / name).write_text("new optimizer")
                updated = wasm.input_digest(self.root, self.module)
                self.assertEqual(
                    updated != digest,
                    self.module
                    in (wasm.CANVAS, wasm.CANVAS_GEOMETRY, wasm.CANVAS_RENDER),
                )
                digest = updated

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
                        "source": f"{self.module.source_root}/{self.module.name}/src/lib.rs",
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


class CanvasStreaming:
    def test_browser_streams_exact_binary(self) -> None:
        stem = self.module.stem
        self.assertIn(f"{stem}_bg.wasm.gz.bin", self.module.outputs)
        script = self.output / f"{stem}.js"
        with self.assertRaisesRegex(RuntimeError, "initializer"):
            wasm.compress_canvas(self.output, self.module)
        script.write_text(
            f"module_or_path = new URL('{stem}_bg.wasm', import.meta.url);"
        )
        wasm.compress_canvas(self.output, self.module)
        self.assertIn("module_or_path = fetch(", script.read_text())
        self.assertIn("DecompressionStream", script.read_text())
        size = (self.output / f"{stem}_bg.wasm").stat().st_size
        self.assertIn(f"'Content-Length': '{size}'", script.read_text())
        self.assertIn(f"{stem}_bg.wasm.gz.bin", script.read_text())
        self.assertEqual(
            gzip.decompress((self.output / f"{stem}_bg.wasm.gz.bin").read_bytes()),
            (self.output / f"{stem}_bg.wasm").read_bytes(),
        )


class CanvasBuildTests(CanvasStreaming, ArkdownBuildTests):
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


class GeometryBuildTests(CanvasStreaming, ArkdownBuildTests):
    module = wasm.CANVAS_GEOMETRY

    def test_geometry_exposes_a_separate_browser_entry(self) -> None:
        api = "export function contours(input: Float64Array): Float64Array;\n"
        (self.output / "ash_canvas_geometry.d.ts").write_text(
            api + "export type InitInput = Request | URL;\n"
        )
        wasm.common_runtime(self.module, self.output)
        runtime = (self.output / "ash_canvas_geometry_runtime.js").read_text()
        self.assertIn("from './ash_canvas_geometry.js'", runtime)


class CanvasRenderBuildTests(CanvasStreaming, ArkdownBuildTests):
    module = wasm.CANVAS_RENDER

    def test_canvas_model_and_font_inputs(self) -> None:
        for name in (
            "crates/canvas/Cargo.toml",
            "resources/fonts/runtime/AshSans-Regular.ttf",
        ):
            with self.subTest(name=name):
                digest = wasm.input_digest(self.root, self.module)
                (self.root / name).write_text("changed")
                self.assertNotEqual(digest, wasm.input_digest(self.root, self.module))


class MediaProcessingBuildTests(ArkdownBuildTests):
    module = wasm.MEDIA_PROCESSING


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
