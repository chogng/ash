"""Build a combined candidate without touching the published desktop or Web bindings."""

import os
from pathlib import Path
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))
from build.browser_wasm import (  # noqa: E402
    CANVAS,
    CANVAS_RENDER,
    compress_canvas,
    optimize_canvas,
    prepare,
)


def main() -> None:
    prepare(CANVAS)
    separate = prepare(CANVAS_RENDER)
    target = "wasm32-unknown-unknown"
    subprocess.run(
        [
            sys.executable, "-B", "scripts/cargo.py", "rustc",
            "-p", "ash-canvas-render", "--profile", CANVAS.profile,
            "--target", target, "--features", "wasm,ash-canvas/wasm",
            "--lib", "--", "-Cllvm-args=-inline-threshold=28 -inlinehint-threshold=28",
        ],
        cwd=ROOT, check=True,
    )
    tool = ROOT / ".build/tools/arkdown/bin" / (
        "wasm-bindgen.exe" if os.name == "nt" else "wasm-bindgen"
    )
    stem = CANVAS_RENDER.stem
    binary = ROOT / ".build/cargo" / target / CANVAS.profile / (stem + ".wasm")
    with tempfile.TemporaryDirectory(prefix="ash-canvas-combined-") as temporary:
        output = Path(temporary)
        subprocess.run(
            [str(tool), str(binary), "--target", "web", "--out-dir", temporary, "--remove-name-section"],
            cwd=ROOT, check=True,
        )
        bindings = (output / f"{stem}.d.ts").read_text()
        for binding in ("CanvasStore", "CanvasEditorRenderer"):
            if f"export class {binding} " not in bindings:
                raise RuntimeError(f"Missing combined binding {binding}")
        optimize_canvas(ROOT, output / f"{stem}_bg.wasm")
        compress_canvas(output, CANVAS_RENDER)
        # Build an uncompressed control with the same bindings and compiler
        # options. This must match the shipped renderer byte for byte.
        raw = output / "raw"
        subprocess.run(
            [
                sys.executable, "-B", "scripts/cargo.py", "build",
                "-p", "ash-canvas-render", "--profile", CANVAS_RENDER.profile,
                "--target", target, "--features", "wasm", "--lib",
            ],
            cwd=ROOT, check=True,
        )
        renderer = binary.parent.parent / CANVAS_RENDER.profile / binary.name
        subprocess.run(
            [str(tool), str(renderer), "--target", "web", "--out-dir", str(raw), "--remove-name-section"],
            cwd=ROOT, check=True,
        )
        wasm = f"{stem}_bg.wasm"
        if (raw / wasm).read_bytes() != (separate / wasm).read_bytes():
            raise RuntimeError("Uncompressed control differs from the production renderer")
        subprocess.run(
            ["node", str(Path(__file__).with_suffix(".mjs")), temporary, *sys.argv[1:]],
            cwd=ROOT, check=True,
        )


if __name__ == "__main__":
    main()
