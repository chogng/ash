"""Prepare the browser Wasm modules from their owning Rust workspace crates."""

from dataclasses import dataclass
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import tomllib

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from build.lib.file_lock import exclusive_lock  # noqa: E402


@dataclass(frozen=True)
class BrowserModule:
    name: str
    profile: str
    dependencies: tuple[str, ...] = ()
    runtime_export: str | None = None
    source_root: str = "crates"

    @property
    def stem(self) -> str:
        return "ash_" + self.name.replace("-", "_")

    @property
    def outputs(self) -> tuple[str, ...]:
        suffixes = (".js", "_bg.wasm", ".d.ts", "_bg.wasm.d.ts")
        if self.runtime_export:
            suffixes += ("_runtime.js", "_runtime.d.ts")
        if self.name in ("canvas", "canvas-geometry", "canvas-render"):
            suffixes += ("_bg.wasm.gz.bin",)
        return tuple(f"{self.stem}{suffix}" for suffix in suffixes)


ARKDOWN = BrowserModule("arkdown", "dev-small", ("collab-text", "utils/markdown-math"))
CANVAS = BrowserModule("canvas", "canvas-wasm", runtime_export="class CanvasStore ")
CANVAS_RENDER = BrowserModule("canvas-render", "release", ("canvas",))
CANVAS_GEOMETRY = BrowserModule(
    "canvas-geometry", "canvas-wasm", runtime_export="function contours("
)
DIFF = BrowserModule("diff", "release")
EDITOR_VIEW = BrowserModule("editor-view", "release")
SYNTAX_VIEWPORT = BrowserModule("syntax-viewport", "release")
TEXT = BrowserModule("text", "release")
FOLDING = BrowserModule("folding", "release")
SHEET_CALC = BrowserModule(
    "sheet-calc", "sheet-wasm", runtime_export="class Worksheet "
)
MEDIA_PROCESSING = BrowserModule(
    "media-processing", "release", source_root="extensions"
)


def common_runtime(module: BrowserModule, directory: Path) -> None:
    """Expose the same bindings to common code without the web loader types."""
    stem = module.stem
    declarations = (directory / f"{stem}.d.ts").read_text()
    api, marker, _ = declarations.partition("export type InitInput =")
    if not marker or f"export {module.runtime_export}" not in api:
        raise RuntimeError(f"Unexpected {module.name} binding declarations")
    (directory / f"{stem}_runtime.d.ts").write_text(
        api + "export default function initialize(): Promise<unknown>;\n"
    )
    (directory / f"{stem}_runtime.js").write_text(
        f"export {{ default }} from './{stem}.js';\nexport * from './{stem}.js';\n"
    )


def optimize_canvas(root: Path, path: Path) -> None:
    """Reduce the published binary without changing the Cargo profiling artifact."""
    subprocess.run(
        [
            "node",
            str(root / "build/node_modules/binaryen/bin/wasm-opt"),
            str(path),
            "-o",
            str(path),
            "--enable-bulk-memory",
            "--enable-sign-ext",
            "--enable-multivalue",
            "--enable-nontrapping-float-to-int",
            "--enable-reference-types",
            "--enable-mutable-globals",
            "--strip-debug",
            "--strip-producers",
            # Keep short single-caller wrappers inline for startup. Inlining
            # larger routines again after LTO increases the gzip payload.
            "--one-caller-inline-max-function-size=250",
            "-Oz",
        ],
        check=True,
        cwd=root,
    )


def compress_canvas(directory: Path, module: BrowserModule) -> None:
    """Stream the packaged asset into WebAssembly. Keep raw bytes for initSync."""
    import zopfli.gzip

    asset = f"{module.stem}_bg.wasm"
    binding = directory / f"{module.stem}.js"
    source = binding.read_text()
    marker = f"module_or_path = new URL('{asset}', import.meta.url);"
    if source.count(marker) != 1:
        raise RuntimeError(f"Unexpected browser initializer for {module.stem}")
    packed = asset + ".gz.bin"
    raw = (directory / asset).read_bytes()
    (directory / packed).write_bytes(zopfli.gzip.compress(raw, numiterations=3))
    # wasm-bindgen prepares imports before awaiting module_or_path. Start
    # fetching immediately and advertise the decoded size on the new stream.
    initializer = (
        f"module_or_path = fetch(new URL('{packed}', import.meta.url)).then(response => {{\n"
        "            if (!response.ok || !response.body) throw new Error('Canvas WASM load failed (' + response.status + ')');\n"
        "            return new Response(response.body.pipeThrough(new DecompressionStream('gzip')), "
        f"{{ headers: {{ 'Content-Length': '{len(raw)}', 'Content-Type': 'application/wasm' }} }});\n"
        "        });"
    )
    binding.write_text(source.replace(marker, initializer))


def input_digest(root: Path, module: BrowserModule) -> str:
    files = [
        root / name
        for name in (
            "Cargo.toml",
            "Cargo.lock",
            "rust-toolchain.toml",
            "build/browser_wasm.py",
            "scripts/cargo.py",
            ".cargo/config.toml",
        )
    ]
    if module in (CANVAS, CANVAS_GEOMETRY, CANVAS_RENDER):
        files.extend(
            [
                root / "build/package.json",
                root / "package.json",
                root / "scripts/uv.lock",
            ]
        )
    if module == CANVAS_RENDER:
        files += sorted((root / "resources/fonts").glob("*/*.ttf"))
    for crate in (module.name, *module.dependencies):
        directory = root / module.source_root / crate
        files += sorted(directory.rglob("*.rs"))
        files.append(directory / "Cargo.toml")
    digest = hashlib.sha256()
    for path in files:
        digest.update(path.relative_to(root).as_posix().encode())
        digest.update(path.read_bytes())
    return digest.hexdigest()


def output_hashes(output: Path, module: BrowserModule) -> dict[str, str] | None:
    try:
        return {
            name: hashlib.sha256((output / name).read_bytes()).hexdigest()
            for name in module.outputs
        }
    except FileNotFoundError:
        return None


def prepare(module: BrowserModule, root: Path = ROOT) -> Path:
    directory = root / ".build" / module.name
    directory.mkdir(parents=True, exist_ok=True)
    output = directory / "web"
    stamp = directory / "browser-inputs.json"
    with exclusive_lock(directory / "prepare.lock", create=True):
        digest = input_digest(root, module)
        try:
            cached = json.loads(stamp.read_text())
        except (FileNotFoundError, ValueError):
            cached = None
        artifacts = output_hashes(output, module)
        if artifacts is not None and cached == {"digest": digest, "outputs": artifacts}:
            return output
        manifest = tomllib.loads((root / "Cargo.toml").read_text())
        version = manifest["workspace"]["dependencies"]["wasm-bindgen"].removeprefix(
            "="
        )
        tools = root / ".build/tools/arkdown"
        executable = (
            tools / "bin" / ("wasm-bindgen.exe" if os.name == "nt" else "wasm-bindgen")
        )
        if not executable.is_file():
            subprocess.run(
                [
                    "cargo",
                    "install",
                    "wasm-bindgen-cli",
                    "--version",
                    version,
                    "--locked",
                    "--root",
                    str(tools),
                ],
                cwd=root,
                check=True,
            )
        actual = subprocess.check_output(
            [str(executable), "--version"], text=True
        ).strip()
        if actual != f"wasm-bindgen {version}":
            raise RuntimeError(f"Expected wasm-bindgen {version}, got {actual}")
        subprocess.run(
            ["rustup", "target", "add", "wasm32-unknown-unknown"], cwd=root, check=True
        )
        # Keep the LTO inlining budget explicit for the size-optimized
        # canvas profile. The ASH4 readers share many small scalar helpers.
        rustc_args = []
        if module in (CANVAS, CANVAS_GEOMETRY):
            rustc_args = [
                "--",
                "-Cllvm-args=-inline-threshold=28 -inlinehint-threshold=28",
            ]
        subprocess.run(
            [
                sys.executable,
                "-B",
                "scripts/cargo.py",
                "rustc" if rustc_args else "build",
                "-p",
                f"ash-{module.name}",
                "--profile",
                module.profile,
                "--target",
                "wasm32-unknown-unknown",
                "--features",
                "wasm",
                "--lib",
                *rustc_args,
            ],
            cwd=root,
            check=True,
        )
        wasm = (
            root
            / ".build/cargo/wasm32-unknown-unknown"
            / module.profile
            / f"{module.stem}.wasm"
        )
        with tempfile.TemporaryDirectory(
            prefix="bindings-", dir=directory
        ) as temporary:
            bindings = [
                str(executable),
                str(wasm),
                "--target",
                "web",
                "--out-dir",
                temporary,
            ]
            if module in (CANVAS, CANVAS_GEOMETRY, CANVAS_RENDER, SHEET_CALC):
                # Keep Rust names in the Cargo artifact for profiling.
                bindings.append("--remove-name-section")
            subprocess.run(bindings, cwd=root, check=True)
            if module in (CANVAS, CANVAS_GEOMETRY):
                optimize_canvas(root, Path(temporary) / f"{module.stem}_bg.wasm")
            if module in (CANVAS, CANVAS_GEOMETRY, CANVAS_RENDER):
                compress_canvas(Path(temporary), module)
                # Reduce parsing work for unbundled consumers too. Preserve
                # ESM exports and import.meta.url for the renderer bundler.
                subprocess.run(
                    [
                        "node",
                        "-e",
                        "const fs=require('node:fs'),p=process.argv[1];"
                        "const {code}=require('esbuild').transformSync(fs.readFileSync(p),"
                        "{minify:true,format:'esm',target:'esnext'}); fs.writeFileSync(p,code);",
                        str(Path(temporary) / f"{module.stem}.js"),
                    ],
                    cwd=root,
                    check=True,
                )
            if module.runtime_export:
                common_runtime(module, Path(temporary))
            output.mkdir(exist_ok=True)
            for path in Path(temporary).iterdir():
                path.replace(output / path.name)
        temporary_stamp = stamp.with_suffix(".tmp")
        artifacts = output_hashes(output, module)
        if artifacts is None:
            raise RuntimeError(f"Missing browser bindings for ash-{module.name}")
        temporary_stamp.write_text(
            json.dumps({"digest": digest, "outputs": artifacts}) + "\n"
        )
        temporary_stamp.replace(stamp)
    return output


if __name__ == "__main__":
    for module in (
        ARKDOWN,
        CANVAS,
        CANVAS_GEOMETRY,
        CANVAS_RENDER,
        DIFF,
        EDITOR_VIEW,
        SYNTAX_VIEWPORT,
        TEXT,
        FOLDING,
        SHEET_CALC,
        MEDIA_PROCESSING,
    ):
        print(f"Prepared {module.name}: {prepare(module)}")
