"""Exercise SVG fidelity, stable mappings and serialized font output."""

import errno
import json
import math
import os
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from xml.etree import ElementTree

from fontTools.fontBuilder import FontBuilder
from fontTools.misc.transform import Transform
from fontTools.pens.areaPen import AreaPen
from fontTools.pens.boundsPen import BoundsPen
from fontTools.pens.pointInsidePen import PointInsidePen
from fontTools.pens.statisticsPen import StatisticsPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont
from fontTools.ttLib.tables import otTables
from fontTools.varLib.instancer import instantiateVariableFont

from build_font import UPM, build, make_glyph, normalize_svg
from build_sidebar_variable import outlines
from build_sessions_font import build_sessions, merge_sessions, prepare_svg
from build_product_font import ROOT, compile_directory, publish, rebuild, validate_layers, write_manifest


class SvgFontTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)

    def svg(self, body, name="sample", attributes=""):
        path = self.root / f"{name}.svg"
        path.write_text(f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" {attributes}>{body}</svg>')
        return path

    def manifest(self, sources):
        path = self.root / "manifest.json"
        path.write_text(json.dumps({"family": "Ash Test Icons", "glyphs": sources}))
        return path

    def test_variable_font_cli_builds_and_previews_compatible_masters(self):
        start = self.svg('<path d="M2 4H14V12H2Z"/>', "start")
        end = self.svg('<path d="M2 2H14V14H2Z"/>', "end")
        manifest = self.root / "variable.yaml"
        manifest.write_text(f"""family: Variable Icons
axis: {{name: Animation, tag: ANIM, min: 0, default: 0, max: 100}}
glyphs:
  - name: panel
    unicode: E001
    start: {start.name}
    end: {end.name}
""")
        out = self.root / "build"
        compiler = Path(__file__).with_name("vifont.py")
        result = subprocess.run([sys.executable, str(compiler), "all", str(manifest), "--out", str(out)],
                                text=True, capture_output=True)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertTrue(json.loads((out / "validation.json").read_text())["ok"])
        self.assertTrue((out / "preview/panel/ANIM-050.svg").is_file())
        for suffix in ("ttf", "woff2"):
            with self.subTest(suffix=suffix), TTFont(out / f"VariableIcons.{suffix}") as font:
                self.assertEqual(font.getBestCmap()[0xE001], "panel")
                middle = instantiateVariableFont(font, {"ANIM": 50})
                glyph = middle["glyf"]["panel"]
                self.assertEqual(glyph.yMax - glyph.yMin, 625)

    def test_product_manifest_formatting_preserves_data_and_avoids_republication(self):
        path = self.root / "manifest.json"
        table = {"family": "Ash Test Icons", "layers": {"ash-mark": [
            {"id": "petal-north", "origin": [0.5, 0.2333984375]},
        ]}}
        write_manifest(path, table)
        content = path.read_bytes()
        self.assertEqual(json.loads(content), table)
        self.assertIn(b'"origin": [0.5, 0.2333984375]', content)
        self.assertNotIn(b"\r", content)
        destination = self.root / "published.json"
        self.assertTrue(publish(destination, content))
        modified = destination.stat().st_mtime_ns
        write_manifest(path, table)
        self.assertFalse(publish(destination, path.read_bytes()))
        self.assertEqual(destination.stat().st_mtime_ns, modified)

    def test_product_manifest_formatter_failure_keeps_previous_contents(self):
        path = self.root / "manifest.json"
        path.write_bytes(b"previous generation")
        with patch("build_product_font.subprocess.run", side_effect=subprocess.CalledProcessError(1, "formatter")):
            with self.assertRaises(subprocess.CalledProcessError):
                write_manifest(path, {"layers": {}})
        self.assertEqual(path.read_bytes(), b"previous generation")

    def test_product_manifest_formats_ignored_build_staging_paths(self):
        with tempfile.TemporaryDirectory(prefix="manifest-format-", dir=ROOT / ".build") as temporary:
            path = Path(temporary) / "manifest.json"
            table = {"layers": {"ash-mark": [{"origin": [0.5, 0.2333984375]}]}}
            write_manifest(path, table)
            self.assertEqual(json.loads(path.read_bytes()), table)
            self.assertIn(b'"origin": [0.5, 0.2333984375]', path.read_bytes())

    def test_microphone_layers_allow_the_stem_joint_but_reject_a_missing_stem(self):
        parts = {
            "capsule": '<rect x="5" y="1" width="6" height="8" rx="3"/>',
            "cradle": '<path d="M2 7q0 5 5 5h2q5 0 5-5" stroke="black" fill="none"/>',
            "stem": '<path d="M8 12v3" stroke="black" stroke-linecap="round"/>',
        }
        artwork = {"mic": "".join(parts.values()), **parts}
        manifest = self.manifest([
            {"id": name, "unicode": f"E00{index}", "source": self.svg(body, name).name}
            for index, (name, body) in enumerate(artwork.items(), 1)
        ])
        font = build(manifest, self.root / "font")["woff2"]
        layers = [{"glyph": name} for name in parts]
        validate_layers(font, {"mic": layers})
        with self.assertRaisesRegex(ValueError, "Microphone layers"):
            validate_layers(font, {"mic": layers[:-1]})

    def test_stroked_circle_keeps_its_hole_and_metrics(self):
        source = self.svg('<circle cx="8" cy="8" r="5" fill="none" stroke="currentColor"/>')
        manifest = self.manifest([{"id": "ring", "unicode": "E001", "source": source.name}])
        out = self.root / "font"
        report = build(manifest, out)
        self.assertTrue(report["ok"])
        with TTFont(report["woff2"]) as font:
            glyphs = font.getGlyphSet()
            pen = AreaPen(glyphs)
            glyphs["ring"].draw(pen)
            expected = math.pi * (5.5 ** 2 - 4.5 ** 2) * (UPM / 16) ** 2
            self.assertAlmostEqual(abs(pen.value) / expected, 1, delta=0.025)
            glyph = font["glyf"]["ring"]
            self.assertEqual(font["hmtx"].metrics["ring"], (UPM, glyph.xMin))
            self.assertEqual((font["hhea"].ascent, font["hhea"].descent, font["hhea"].lineGap), (UPM, 0, 0))
            self.assertNotIn("fvar", font)

    def test_small_arc_strokes_are_expanded_at_font_scale(self):
        source = self.svg('<path fill="none" stroke="currentColor" d="M4.5 10.5a2 2 0 1 1 0 4 2 2 0 0 1 0-4Z"/>', "small-ring")
        report = build(self.manifest([{"id": "small-ring", "unicode": "E001", "source": source.name}]), self.root / "font")
        with TTFont(report["woff2"]) as font:
            glyphs = font.getGlyphSet()
            pen = AreaPen(glyphs)
            glyphs["small-ring"].draw(pen)
            expected = math.pi * (2.5 ** 2 - 1.5 ** 2) * (UPM / 16) ** 2
            self.assertAlmostEqual(abs(pen.value) / expected, 1, delta=.01)

    def test_product_cleanup_retries_when_finder_recreates_directory_metadata(self):
        rmdir = os.rmdir
        inserted = False

        def remove_directory(path, **kwargs):
            nonlocal inserted
            if Path(path).name == "sessions" and not inserted:
                inserted = True
                (stage / "sessions/.DS_Store").touch()
            rmdir(path, **kwargs)

        with patch("os.rmdir", side_effect=remove_directory):
            with compile_directory(self.root) as stage:
                (stage / "sessions").mkdir()
        self.assertTrue(inserted)
        self.assertFalse(stage.exists())

    def test_product_cleanup_propagates_persistent_and_unrelated_errors(self):
        for code, attempts in ((errno.ENOTEMPTY, 3), (errno.EACCES, 1)):
            with self.subTest(code=code), patch("shutil.rmtree", side_effect=OSError(code, os.strerror(code))) as remove:
                with self.assertRaises(OSError) as failure:
                    with compile_directory(self.root):
                        pass
                self.assertEqual(failure.exception.errno, code)
                self.assertEqual(remove.call_count, attempts)

    def test_product_publication_discards_a_snapshot_superseded_during_conversion(self):
        source = self.root / "icons"
        source.mkdir()
        for name in ("font/manifest.json", "font/sessions.json", "agent-window/variable/sidebar/manifest.yaml", "agent-window/variable/sidebar/preview.html"):
            path = source / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text("{}")
        artwork = source / "agent-window/sample.svg"
        artwork.write_text("old")
        args = SimpleNamespace(source_directory=source, font_directory=self.root / "fonts",
                               typescript_file=self.root / "catalog.ts", out=self.root / "build")
        args.out.mkdir()
        conversions = []

        def convert(staged_source, media, typescript, _out):
            content = (staged_source / "agent-window/sample.svg").read_text()
            conversions.append(content)
            self.assertFalse(args.typescript_file.exists(), "the superseded result must never be published")
            media.mkdir()
            for name in ("lxicon.woff2", "lxicon-variable.woff2"):
                (media / name).write_text(content)
            (staged_source / "manifest.json").write_text(content)
            typescript.write_text(content)
            if content == "old":
                artwork.write_text("new")
            return {}

        with patch("build_product_font.compile_fonts", side_effect=convert):
            self.assertTrue(rebuild(args, args.out / "stamp")["changed"])
        self.assertEqual(conversions, ["old", "new"])
        self.assertEqual(artwork.read_text(), "new")
        for path in (args.typescript_file, args.font_directory / "lxicon.woff2", args.font_directory / "lxicon-variable.woff2"):
            self.assertEqual(path.read_text(), "new")

    def test_curves_group_transforms_and_reordered_manifest(self):
        a = self.svg('<g transform="translate(1 2)"><path d="M1 4 C4 0 8 0 11 4" fill="none" stroke="#000" stroke-linecap="round"/></g>', "curve")
        b = self.svg('<rect x="2" y="2" width="12" height="12"/>', "box")
        entries = [{"id": "curve", "unicode": "E002", "source": a.name}, {"id": "box", "unicode": "E001", "source": b.name}]
        one = build(self.manifest(entries), self.root / "one")
        two = build(self.manifest(list(reversed(entries))), self.root / "two")
        self.assertEqual(one["woff2Sha256"], two["woff2Sha256"])
        with TTFont(one["woff2"]) as font:
            self.assertEqual(font.getBestCmap(), {0xE001: "box", 0xE002: "curve"})
            self.assertGreater(font["glyf"]["curve"].numberOfContours, 0)

    def test_evenodd_hole_survives_union(self):
        source = self.svg('<path fill-rule="evenodd" d="M1 1H15V15H1Z M4 4H12V12H4Z"/>')
        report = build(self.manifest([{"id": "hole", "unicode": "E001", "source": source.name}]), self.root / "font")
        with TTFont(report["woff2"]) as font:
            glyphs = font.getGlyphSet()
            pen = AreaPen(glyphs)
            glyphs["hole"].draw(pen)
            self.assertAlmostEqual(abs(pen.value), (14 ** 2 - 8 ** 2) * (UPM / 16) ** 2)

    def test_nearly_touching_clipped_outlines_keep_both_card_interiors(self):
        # This fixed geometry loses both holes when union runs at SVG scale.
        source = Path(__file__).with_name("fixtures") / "near-touching-card-outlines.svg"
        profile = {"strokeWidth": 1.25, "insetStrokes": {source.stem: [0]}}
        self.assert_card_outlines(source, profile, (
            (5.5, 9, False), (11, 6, False), (2.2, 9, True), (7.8, 2.5, True),
        ))

    def test_artifacts_font_preserves_both_card_outlines(self):
        source = ROOT / "resources/icons/ide/artifacts.svg"
        profile = json.loads((ROOT / "resources/icons/font/sessions.json").read_text())
        # Sample the hollow centers and the straight edges of the front and back cards.
        self.assert_card_outlines(source, profile, (
            (6, 10, False), (10, 4, False), (1.65, 11.15, True), (14.31, 7.29, True),
        ))

    def assert_card_outlines(self, source, profile, samples):
        sessions = self.root / source.name
        sessions.write_text(prepare_svg(source, profile)[0])
        for variant, artwork in (("ide", source), ("sessions", sessions)):
            with self.subTest(variant=variant):
                report = build(self.manifest([
                    {"id": source.stem, "unicode": "E001", "source": str(artwork)}
                ]), self.root / variant)
                with TTFont(report["woff2"]) as font:
                    glyphs = font.getGlyphSet()
                    for x, y, filled in samples:
                        pen = PointInsidePen(glyphs, (x * UPM / 16, (16 - y) * UPM / 16))
                        glyphs[source.stem].draw(pen)
                        self.assertEqual(pen.getResult(), filled, (x, y))

    def test_eraser_keeps_both_edges_straight_and_the_ink_mark_separate(self):
        icons = ROOT / "resources/icons"
        profile = json.loads((icons / "font/sessions.json").read_text())
        source = icons / "agent-window/eraser.svg"
        prepared = self.root / source.name
        for size in [None, *map(int, profile["opticalSizes"])]:
            with self.subTest(size=size):
                prepared.write_text(prepare_svg(source, profile, size)[0])
                _, _, viewbox, outline = normalize_svg(prepared)
                glyph = make_glyph(viewbox, outline)
                # The body encloses two openings. The ink mark is a separate stroke.
                self.assertEqual(glyph.numberOfContours, 4)
                # A tangent divider cap can split either long edge during stroke union.
                points = list(glyph.coordinates[:glyph.endPtsOfContours[0] + 1])
                edges = [(x2 - x1, y2 - y1) for (x1, y1), (x2, y2) in zip(points, points[1:] + points[:1])]
                self.assertEqual(sum(abs(dx) > 6 * UPM / 20 and abs(dx - dy) <= 1 for dx, dy in edges), 2)

    def test_contour_order_and_start_points_do_not_change_font_bytes(self):
        source = self.svg('<path d="M1 1H5V5H1Z M9 9Q13 9 13 13H9Z"/>')
        manifest = self.manifest([{"id": "sample", "unicode": "E001", "source": source.name}])
        one = build(manifest, self.root / "one")
        source.write_text(source.read_text().replace(
            "M1 1H5V5H1Z M9 9Q13 9 13 13H9Z",
            "M13 13H9V9Q13 9 13 13Z M5 5H1V1H5Z"))
        two = build(manifest, self.root / "two")
        self.assertEqual(one["woff2Sha256"], two["woff2Sha256"])

    def test_duplicate_on_curve_points_do_not_change_font_bytes(self):
        source = self.svg('<path d="M9 9Q13 9 13 13H9Z"/>')
        manifest = self.manifest([{"id": "sample", "unicode": "E001", "source": source.name}])
        artwork, svg, viewbox, _ = normalize_svg(source)
        # Simulate a converter emitting segments that collapse to points after rounding.
        with patch("build_font.normalize_svg", return_value=(artwork, svg, viewbox, "M9 9Q13 9 13 13H9Z")):
            one = build(manifest, self.root / "one")
        with patch("build_font.normalize_svg", return_value=(artwork, svg, viewbox, "M9 9Q13 9 13 13L13.001 13H9L9 9.001Z")):
            two = build(manifest, self.root / "two")
        self.assertEqual(one["woff2Sha256"], two["woff2Sha256"])

    def test_white_mask_and_viewport_clip_preserve_visible_area(self):
        source = self.svg('<defs><mask id="cut" fill="white"><path d="M0 0H8V16H0Z"/></mask></defs><path mask="url(#cut)" d="M-4 -4H20V20H-4Z"/>')
        report = build(self.manifest([{"id": "clipped", "unicode": "E001", "source": source.name}]), self.root / "font")
        with TTFont(report["woff2"]) as font:
            glyphs = font.getGlyphSet()
            pen = AreaPen(glyphs)
            glyphs["clipped"].draw(pen)
            self.assertAlmostEqual(abs(pen.value), UPM ** 2 / 2)

    def test_lossy_or_unsafe_inputs_fail_explicitly(self):
        inputs = [
            '<path fill="red" d="M1 1H4V4H1Z"/>',
            '<path fill="red" d="M1 1H4V4H1Z"/><path fill="blue" d="M8 8H12V12H8Z"/>',
            '<rect x="1" y="1" width="14" height="14" opacity="0.5"/>',
            '<text x="1" y="10">A</text>',
            '<image href="file:///secret"/>',
            '<path d="M1 1H8V8Z" onclick="alert(1)"/>',
            '<defs><linearGradient id="a"/></defs><path fill="url(#a)" d="M1 1H8V8Z"/>',
        ]
        for index, body in enumerate(inputs):
            with self.subTest(body=body), self.assertRaises(ValueError):
                normalize_svg(self.svg(body, f"bad{index}"))

    def test_duplicate_and_non_pua_mapping_fail(self):
        source = self.svg('<rect x="1" y="1" width="14" height="14"/>')
        for codepoint in ["0041", "E001"]:
            entries = [{"id": "one", "unicode": "E001", "source": source.name}, {"id": "two", "unicode": codepoint, "source": source.name}]
            with self.subTest(codepoint=codepoint), self.assertRaises(ValueError):
                build(self.manifest(entries), self.root / "font")

    def test_foreground_paint_reuses_the_monochrome_outline_and_keeps_its_metrics(self):
        source = self.svg('<path d="M7 1H8V14H7Z"/>')
        manifest = self.manifest([{"id": "bar", "unicode": "E001", "source": source.name}])
        plain = build(manifest, self.root / "plain")
        painted = build(manifest, self.root / "painted", paint_foreground=True)
        self.assertEqual(painted["colorGlyphs"], 0)
        with TTFont(plain["woff2"]) as original, TTFont(painted["woff2"]) as font:
            self.assertNotIn("COLR", original)
            self.assertEqual(font["glyf"]["bar"].coordinates, original["glyf"]["bar"].coordinates)
            self.assertEqual(font["hmtx"].metrics, original["hmtx"].metrics)
            record, = font["COLR"].table.BaseGlyphList.BaseGlyphPaintRecord
            self.assertEqual(record.BaseGlyph, "bar")
            self.assertEqual(record.Paint.Format, otTables.PaintFormat.PaintGlyph)
            self.assertEqual(record.Paint.Glyph, "bar")
            self.assertEqual(record.Paint.Paint.PaletteIndex, 0xFFFF)
            self.assertEqual(record.Paint.Paint.Alpha, 1)

    def test_color_font_preserves_palette_foreground_alpha_and_strokes(self):
        source = self.svg('<path fill="#d97757" d="M2 2H7V7H2Z"/><path fill="none" stroke="currentColor" stroke-opacity=".5" d="M9 2V7"/><circle cx="8" cy="12" r="2" fill="white"/>', "painted")
        manifest = self.manifest([{"id": "painted", "unicode": "E001", "source": source.name}])
        with self.assertRaises(ValueError):
            build(manifest, self.root / "mono")
        report = build(manifest, self.root / "color", {"painted"})
        with TTFont(report["woff2"]) as font:
            self.assertEqual(font.getBestCmap(), {0xE001: "painted"})
            self.assertEqual(font["COLR"].version, 1)
            palette = font["CPAL"].palettes[0]
            self.assertEqual([(c.red, c.green, c.blue, c.alpha) for c in palette], [(217, 119, 87, 255), (255, 255, 255, 255)])
            layers = font["COLR"].table.LayerList.Paint
            self.assertEqual([layer.Format for layer in layers], [otTables.PaintFormat.PaintGlyph] * 3)
            self.assertEqual([layer.Paint.PaletteIndex for layer in layers], [0, 0xFFFF, 1])
            self.assertEqual([layer.Paint.Alpha for layer in layers], [1, .5, 1])
            for layer in layers:
                self.assertGreater(font["glyf"][layer.Glyph].numberOfContours, 0)
                self.assertEqual(font["hmtx"].metrics[layer.Glyph][0], UPM)

    def test_color_font_rejects_group_compositing_instead_of_losing_opacity(self):
        source = self.svg('<g opacity=".5"><rect x="2" y="2" width="8" height="8" fill="red"/><rect x="6" y="6" width="8" height="8" fill="blue"/></g>', "group")
        with self.assertRaisesRegex(ValueError, "group opacity"):
            build(self.manifest([{"id": "group", "unicode": "E001", "source": source.name}]), self.root / "font", {"group"})

    def sessions(self, source, profile):
        manifest = self.manifest([{"id": source.stem, "unicode": "E001", "source": source.name}])
        path = self.root / "sessions.json"
        path.write_text(json.dumps({"strokeWidth": 1.25, **profile}))
        return build_sessions(manifest, path, self.root / "sessions")

    def glyph_area(self, report, name):
        with TTFont(report["woff2"]) as font:
            glyphs = font.getGlyphSet()
            pen = AreaPen(glyphs)
            glyphs[name].draw(pen)
            return abs(pen.value) / (UPM / 16) ** 2

    def test_sessions_preserves_authored_width_without_changing_source_or_ide_font(self):
        source = self.svg('<circle cx="8" cy="8" r="5" fill="none" stroke="#000" stroke-width="2"/>', "ring")
        original = source.read_bytes()
        manifest = self.manifest([{"id": "ring", "unicode": "E001", "source": source.name}])
        ide = build(manifest, self.root / "ide")
        sessions = self.sessions(source, {"opticalSizes": {"16": {}}})
        self.assertAlmostEqual(self.glyph_area(sessions, "ring"), 2 * math.pi * 5 * 2, delta=0.4)
        self.assertAlmostEqual(self.glyph_area(sessions, "ring.size16"), 2 * math.pi * 5 * 1.25, delta=0.4)
        self.assertEqual(source.read_bytes(), original)
        self.assertEqual(build(manifest, self.root / "ide-again")["woff2Sha256"], ide["woff2Sha256"])

    def test_only_selected_ide_artwork_is_shared_with_the_agent_window(self):
        source = self.svg('<rect width="8" height="8"/>', "simple-edit")
        ide = self.root / "ide"
        ide.mkdir()
        (ide / source.name).write_text(source.read_text().replace('width="8"', 'width="4"'))
        manifest = self.manifest([{"id": "simple-edit", "unicode": "E001", "source": source.name}])
        profile = self.root / "font/sessions.json"
        profile.parent.mkdir()
        profile.write_text(json.dumps({"strokeWidth": 1.25, "opticalSizes": {"16": {"shared": ["simple-edit"]}}}))
        report = build_sessions(manifest, profile, self.root / "sessions")
        self.assertAlmostEqual(self.glyph_area(report, "simple-edit.size16"), 32)
        (ide / source.name).unlink()
        with self.assertRaisesRegex(FileNotFoundError, "simple-edit"):
            build_sessions(manifest, profile, self.root / "sessions")

    def test_agent_window_drawing_names_match_their_native_sizes(self):
        suffixes = {8: "-micro", 12: "-compact", 16: "", 20: "-large", 32: "-32", 40: "-40"}
        families = {}
        for path in (ROOT / "resources/icons/agent-window").glob("*.svg"):
            size = int(ElementTree.parse(path).getroot().attrib["viewBox"].split()[2])
            family = re.sub(r"-(micro|compact|large|8|12|16|20|32|40)$", "", path.stem)
            families.setdefault(family, {})[path.stem] = size
        for family, drawings in families.items():
            if len(set(drawings.values())) < 2:
                continue
            for name, size in drawings.items():
                with self.subTest(name=name):
                    self.assertEqual(name, family + suffixes[size])

    def test_named_native_svg_keeps_its_own_stroke_and_codepoint(self):
        source = self.svg('<rect width="8" height="8"/>', "sample")
        native = self.root / "sample-32.svg"
        native.write_text('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">'
                          '<path d="M4 16H28" fill="none" stroke="#000" stroke-width="3"/></svg>')
        manifest = self.manifest([{"id": "sample", "unicode": "E001", "source": source.name},
                                  {"id": "sample-32", "unicode": "E002", "source": native.name}])
        profile = self.root / "sessions.json"
        profile.write_text(json.dumps({"strokeWidth": 1.25, "opticalSizes": {"32": {}}}))
        report = build_sessions(manifest, profile, self.root / "sessions", native_widths={"sample-32": 3 * 20 / 32})
        self.assertNotIn("sample-32", report["opticalSizes"][32])
        self.assertAlmostEqual(self.glyph_area(report, "sample-32"), 24 * 3 / 4, delta=0.1)
        with TTFont(report["woff2"]) as font:
            self.assertEqual(font.getBestCmap(), {0xE001: "sample", 0xE002: "sample-32"})

    def test_sessions_merge_keeps_distinct_outline_and_filled_semantic_glyphs(self):
        outline = self.svg('<rect x="2" y="2" width="12" height="12" fill="none" stroke="currentColor"/>', "shape")
        filled = self.svg('<rect x="2" y="2" width="12" height="12"/>', "shape-filled")
        manifest = self.manifest([
            {"id": "shape", "unicode": "E001", "source": outline.name},
            {"id": "shape-filled", "unicode": "E002", "source": filled.name},
        ])
        report = build(manifest, self.root / "static")
        variable = self.root / "variable.woff2"
        with TTFont(report["woff2"]) as font:
            builder = FontBuilder(font=font)
            builder.setupFvar([("wght", 400, 400, 700, "Weight")], [])
            builder.setupGvar({name: [] for name in font.getGlyphOrder()})
            builder.save(variable)
        merge_sessions(variable, Path(report["woff2"]), {"shape": "E001", "shape-filled": "E002"},
                       {"shape": 0.125, "shape-filled": 0.125})
        with TTFont(variable) as font:
            self.assertEqual(font.getBestCmap()[0xE002], "shape-filled")
        self.assertGreater(self.glyph_area({"woff2": variable}, "shape-filled"), self.glyph_area({"woff2": variable}, "shape"))

    def test_sessions_offsets_filled_outline_but_keeps_solid_dot(self):
        source = self.svg('<path fill-rule="evenodd" d="M2 2H14V14H2Z M3 3H13V13H3Z"/><circle cx="8" cy="8" r="1"/>', "mixed")
        report = self.sessions(source, {"strokeWidth": 1.5, "outlinedFills": {"mixed": [0]}})
        # The 16-unit source is rendered at 20px. Only the ring compensates for scale.
        half_offset = (1.5 * 16 / 20 - 1) / 2
        delta = 2 * round(half_offset * UPM / 16) * 16 / UPM
        expected = (12 + delta) ** 2 - (10 - delta) ** 2 + math.pi
        self.assertAlmostEqual(self.glyph_area(report, "mixed"), expected, delta=0.1)

    def test_variable_masters_use_each_centerline_width(self):
        self.svg('<path stroke="#000" d="M3 4H13"/><path stroke="#000" stroke-width="1.6" d="M3 12H13"/>',
                 "lines", 'stroke-width="1.2"')
        for scale in (1, 1.2):
            contours = outlines("lines", scale, self.root)
            self.assertEqual(len(contours), 2)
            for contour, width in zip(contours, (1.2, 1.6)):
                ys = [y for x, y in contour]
                self.assertAlmostEqual(max(ys) - min(ys), width * 20 / 16 * scale)

    def test_sessions_weights_cover_all_outlines_and_preserve_brand_geometry(self):
        icons = ROOT / "resources/icons/font"
        brands = set(json.loads((icons / "sessions.json").read_text())["fixedBrands"])
        layers = json.loads((icons / "manifest.json").read_text())["layers"]
        fixed = brands | {part["glyph"] for name in brands for part in layers.get(name, [])}
        self.assertTrue({"openai", "claude", "deepseek", "grok", "gemini", "kimi", "zhipu", "zai", "meta",
                         "github", "ash-mark"} <= brands)
        with TTFont(ROOT / "src/ash/base/browser/ui/lxicons/lxicon-variable.woff2") as font:
            axis = next(a for a in font["fvar"].axes if a.axisTag == "wght")
            self.assertEqual((axis.minValue, axis.defaultValue, axis.maxValue), (400, 400, 700))
            previous = {}
            for weight in (400, 500, 600, 700):
                glyphs = font.getGlyphSet(location={"wght": weight})
                for name in font.getGlyphOrder()[1:]:
                    glyph = glyphs[name]
                    self.assertEqual(glyph.width, UPM, name)
                    if name.split(".")[0] in fixed:
                        self.assertNotIn(".size", name)
                        self.assertFalse(font["gvar"].variations[name], name)
                        continue
                    pen = AreaPen(glyphs)
                    glyph.draw(pen)
                    self.assertGreater(abs(pen.value), previous.get(name, 0), (name, weight))
                    previous[name] = abs(pen.value)
                    if weight == 700:
                        bounds = BoundsPen(glyphs)
                        glyph.draw(bounds)
                        self.assertGreaterEqual(min(bounds.bounds), -1, name)
                        self.assertLessEqual(max(bounds.bounds), UPM + 1, name)
            for name in previous:
                if name.split(".")[0] == "language-server":
                    self.assertEqual(font["glyf"][name].numberOfContours, 4, name)

    def test_sessions_default_optical_size_and_visible_bounds(self):
        path = ROOT / "src/ash/base/browser/ui/lxicons/lxicon-variable.woff2"
        with TTFont(path) as font:
            self.assertEqual(next(axis.defaultValue for axis in font["fvar"].axes if axis.axisTag == "opsz"), 20)
            self.assertEqual(next(axis.defaultValue for axis in font["fvar"].axes if axis.axisTag == "wght"), 400)
            instance = instantiateVariableFont(font, {"wght": 400, "opsz": 20})
            glyphs = instance.getGlyphSet()
            for name, width, height in (("add-large", 14, 14), ("close-large", 12, 12), ("search-large", 15, 15),
                                        ("openai", 16, 16), ("gemini", 16, 16), ("meta", 16, 16 * 2 / 3),
                                        ("copy-large", 14, 14), ("edit", 13.95, 13.95), ("simple-edit", 13.95, 13.95),
                                        ("folder", 16, 13.25), ("mic", 14, 16),
                                        ("hourglass", 14, 15.5), ("projects", 14, 16), ("projects-filled", 14, 16),
                                        ("artifacts", 16, 16), ("artifacts-filled", 16, 16),
                                        ("briefcase", 15.5, 14.5), ("briefcase-filled", 15.5, 14.5)):
                with self.subTest(name=name):
                    # Off-curve control points can extend beyond the painted outline.
                    pen = BoundsPen(glyphs)
                    glyphs[name].draw(pen)
                    left, bottom, right, top = pen.bounds
                    self.assertEqual(instance["hmtx"][name][0], UPM)
                    for lo, hi, span in ((left, right, width), (bottom, top, height)):
                        self.assertAlmostEqual((hi - lo) * 20 / UPM, span, delta=0.05)
                        self.assertAlmostEqual((hi + lo) * 10 / UPM, 10, delta=0.05)

    def test_sessions_verified_badge_has_eight_equal_lobes(self):
        with TTFont(ROOT / "src/ash/base/browser/ui/lxicons/lxicon-variable.woff2") as font:
            for weight in (400, 500, 600, 700):
                glyphs = font.getGlyphSet(location={"wght": weight})
                for name in ("verified", "verified.size16"):
                    with self.subTest(name=name, weight=weight):
                        # Rotating the ink bounds by 45° measures the four diagonal tips as well.
                        radii = []
                        for angle in (0, math.pi / 4):
                            pen = BoundsPen(glyphs)
                            transform = Transform().rotate(angle).translate(-UPM / 2, -UPM / 2)
                            glyphs[name].draw(TransformPen(pen, transform))
                            radii.extend(abs(edge) for edge in pen.bounds)
                        self.assertLessEqual(max(radii) - min(radii), 2, radii)

    def test_creation_glyphs_keep_ink_centered_at_toolbar_size(self):
        with TTFont(ROOT / "src/ash/base/browser/ui/lxicons/lxicon-variable.woff2") as font:
            for weight in (400, 500, 600, 700):
                glyphs = font.getGlyphSet(location={"wght": weight, "opsz": 20})
                for name in ("docs", "slides", "design", "sheet", "whiteboard", "data", "motion"):
                    with self.subTest(name=name, weight=weight):
                        # A wide screen above thin legs can have centered bounds but top-heavy ink.
                        pen = StatisticsPen(glyphs)
                        glyphs[f"{name}-large"].draw(pen)
                        self.assertAlmostEqual(pen.meanX * 20 / UPM, 10, delta=0.75)
                        self.assertAlmostEqual(pen.meanY * 20 / UPM, 10, delta=0.75)

    def test_creation_glyphs_share_the_same_stroke_at_each_weight(self):
        # Measure the outer edge relative to the leftmost SVG centerline.
        left_edges = {"docs": (3.5, 6.5), "slides": (2, 3), "design": (2.25, 3), "sheet": (2.5, 4.5),
                      "whiteboard": (2.5, 3.5), "data": (3.5, 6), "motion": (1.5, 2.25)}
        with TTFont(ROOT / "src/ash/base/browser/ui/lxicons/lxicon-variable.woff2") as font:
            paints = {record.BaseGlyph: record.Paint for record in font["COLR"].table.BaseGlyphList.BaseGlyphPaintRecord}
            for weight in (400, 500, 600, 700):
                for index, (size, width) in enumerate(((20, 1.25), (40, 2.4))):
                    glyphs = font.getGlyphSet(location={"wght": weight, "opsz": size})
                    expected = width * (1 + (weight - 400) / 1500)
                    for kind, edges in left_edges.items():
                        name = f"{kind}-large" if size == 20 else f"{kind}-40"
                        with self.subTest(name=name, weight=weight):
                            self.assertEqual(paints[name].Paint.PaletteIndex, 0xFFFF)
                            pen = BoundsPen(glyphs)
                            glyphs[name].draw(pen)
                            stroke = 2 * (edges[index] - pen.bounds[0] * size / UPM)
                            self.assertAlmostEqual(stroke, expected, delta=1.5 * size / UPM)

    def test_sessions_uses_designed_strokes_across_optical_sizes(self):
        path = ROOT / "src/ash/base/browser/ui/lxicons/lxicon-variable.woff2"
        with TTFont(path) as source:
            base = source.getBestCmap()
            for size in (8, 12, 16, 20, 24, 28, 32, 40, 46, 56):
                with self.subTest(size=size):
                    stroke = 1.5 if size == 24 else 1.25
                    instance = instantiateVariableFont(source, {"opsz": size, "wght": 400})
                    self.assertEqual(instance.getBestCmap(), base)
                    substitutions = {}
                    if "GSUB" in instance:
                        gsub = instance["GSUB"].table
                        for record in gsub.FeatureList.FeatureRecord:
                            if record.FeatureTag == "rvrn":
                                for index in record.Feature.LookupListIndex:
                                    for subtable in gsub.LookupList.Lookup[index].SubTable:
                                        substitutions.update(subtable.mapping)

                    def glyph(name):
                        return instance["glyf"][substitutions.get(name, name)]

                    if size in (8, 12, 16, 20):
                        span = {8: 5, 12: 7, 16: 9, 20: 10}[size]
                        for direction in ("down", "up", "left", "right"):
                            suffix = {8: "-micro", 12: "-compact", 16: "", 20: "-large"}[size]
                            name = f"chevron-{direction}{suffix}"
                            self.assertNotIn(name, substitutions)
                            outline = glyph(name)
                            extent = max(outline.xMax - outline.xMin, outline.yMax - outline.yMin)
                            self.assertAlmostEqual(extent * size / UPM, span + (1 if size == 8 else stroke),
                                                   delta=1.5 * size / UPM, msg=name)
                        if size == 8:
                            self.assertEqual(substitutions["add-large"], "add-large.size12")
                            continue

                    if size in (40, 46):
                        # The separate 40px drawings never replace the toolbar icons.
                        for name in ("docs", "slides", "design", "sheet", "whiteboard", "data", "motion"):
                            self.assertNotIn(f"{name}-40", substitutions)
                            self.assertNotEqual(substitutions.get(f"{name}-large"), f"{name}-40")
                        self.assertEqual(substitutions["add-large"], "add-large.size32" if size == 40 else "add-large.size56")
                        continue

                    # Compare the distance between stroke centerlines to the ink bounds.
                    for name, span in (("briefcase", 14.25 * size / 20), ("clockface", 14.75 * size / 20),
                                       ("add" if size == 16 else "add-large", {12: 8, 16: 10}.get(size, 12.75 * size / 20))):
                        outline = glyph(name)
                        width = (outline.xMax - outline.xMin) * size / UPM
                        self.assertAlmostEqual(width - span, stroke, delta=1.5 * size / UPM, msg=name)
                    if size in (20, 24):
                        glyphs = instance.getGlyphSet()
                        # Sample away from the briefcase seam and other joins.
                        # Cover variable strokes, SVG strokes and rounded outlines.
                        for name in ("clockface", "briefcase", "inbox", "archive", "projects"):
                            expected = name if size == 20 else f"{name}.size{size}"
                            self.assertEqual(substitutions.get(name, name), expected)
                            glyph = glyphs[expected]
                            self.assertEqual(glyph.width, UPM)
                            width = 0
                            for offset in range(UPM // 4):
                                if name == "projects":
                                    point = (UPM / 2, UPM - offset - 0.5)
                                else:
                                    y = 12 if name in ("briefcase", "inbox", "archive") else 10
                                    point = (offset + 0.5, (20 - y) * UPM / 20)
                                pen = PointInsidePen(glyphs, point)
                                glyph.draw(pen)
                                width += pen.getResult()
                            self.assertAlmostEqual(width * size / UPM, stroke, delta=0.04, msg=name)
                    if size == 12:
                        # Sample the diagonals away from the joins and round caps.
                        glyphs = instance.getGlyphSet()
                        for name, x, y in (("chevron-down", 4, 6), ("chevron-right", 6, 4), ("chevron-left", 6, 4)):
                            for distance in (-0.67, -0.58, 0.58, 0.67):
                                point = (x * UPM / size, (size - y - distance * math.sqrt(2)) * UPM / size)
                                pen = PointInsidePen(glyphs, point)
                                glyphs[f"{name}-compact"].draw(pen)
                                self.assertEqual(pen.getResult(), abs(distance) < stroke / 2, msg=name)

    def test_product_fonts_only_encode_their_own_artwork_and_layers(self):
        icons = ROOT / "resources/icons"
        manifest = json.loads((icons / "font/manifest.json").read_text())
        for directory, filename in (("ide", "lxicon.woff2"), ("agent-window", "lxicon-variable.woff2")):
            with self.subTest(directory=directory), TTFont(ROOT / "src/ash/base/browser/ui/lxicons" / filename) as font:
                artwork = icons / directory
                self.assertEqual(set(artwork.rglob("*.svg")), set(artwork.glob("*.svg")))
                sources = {path.stem for path in artwork.glob("*.svg")}
                self.assertEqual(sources, set(manifest["sources"][directory]))
                layers = {layer["glyph"] for name in sources for layer in manifest["layers"].get(name, [])}
                expected = {int(manifest["codepoints"][name], 16): name for name in sources | layers}
                self.assertEqual(len(expected), len(sources | layers))
                self.assertEqual(font.getBestCmap(), expected)

    def test_sessions_default_and_optical_drawings_use_the_foreground_color(self):
        directory = ROOT / "src/ash/base/browser/ui/lxicons"
        with TTFont(directory / "lxicon-variable.woff2") as sessions:
            paints = {record.BaseGlyph: record.Paint for record in sessions["COLR"].table.BaseGlyphList.BaseGlyphPaintRecord}
            sessions_names = set(sessions.getBestCmap().values())
            optical_names = {name for name in sessions.getGlyphOrder() if ".size" in name and ".paint" not in name}
            self.assertTrue(sessions_names | optical_names <= paints.keys())
            for name in ("add-large", "add-large.size12", "add-large.size16", "briefcase.size24", "chevron-down-compact"):
                with self.subTest(glyph=name):
                    paint = paints[name]
                    self.assertEqual(paint.Format, otTables.PaintFormat.PaintGlyph)
                    self.assertEqual(paint.Glyph, name)
                    self.assertEqual(paint.Paint.Format, otTables.PaintFormat.PaintSolid)
                    self.assertEqual(paint.Paint.PaletteIndex, 0xFFFF)
                    self.assertEqual(paint.Paint.Alpha, 1)
            manifest = json.loads((ROOT / "resources/icons/font/manifest.json").read_text())
            for name in manifest["color"]["20"]:
                paint = paints[name]
                if paint.Format == otTables.PaintFormat.PaintGlyph:
                    self.assertNotEqual(paint.Paint.PaletteIndex, 0xFFFF, name)
                else:
                    self.assertEqual(paint.Format, otTables.PaintFormat.PaintColrLayers, name)

    def test_database_rims_keep_their_gaps_at_compact_and_card_sizes(self):
        with TTFont(ROOT / "src/ash/base/browser/ui/lxicons/lxicon-variable.woff2") as font:
            glyphs = font.getGlyphSet()
            for size in (12, 20, 28, 32, 40, 56):
                # The 12px drawing has an extra rim. Sample each centerline and the gaps between them.
                if size == 12:
                    rims = (1.5, 4.5, 6.5625, 8.625, 10.5)
                elif size == 40:
                    rims = (4.3, 16.1, 25.9, 35.7)
                else:
                    # The ellipse is centered at 5.25 with a 2.75 radius.
                    rims = tuple(y * size / 20 for y in (2.5, 8, 12.75, 17.5))
                # Offset gap samples so the ray misses the top ellipse's side vertices.
                samples = [(y, True) for y in rims] + [((a + b) / 2 + 0.125, False) for a, b in zip(rims, rims[1:])]
                name = {20: "data-large", 40: "data-40"}.get(size, f"database.size{size}")
                for y, filled in samples:
                    with self.subTest(size=size, y=y):
                        position = y / size
                        pen = PointInsidePen(glyphs, (UPM / 2, (1 - position) * UPM))
                        glyphs[name].draw(pen)
                        self.assertEqual(pen.getResult(), filled)

    def test_sessions_preserves_the_visible_width_of_an_inside_masked_stroke(self):
        source = self.svg('<mask id="edge" fill="white"><path d="M2 2H14V14H2Z"/></mask><path fill="none" stroke="#000" stroke-width="2" mask="url(#edge)" d="M2 2H14V14H2Z"/>', "inset")
        report = self.sessions(source, {"strokeWidth": 1, "strokeWidths": {"inset": 1.5625}, "insetStrokes": {"inset": [0]}})
        self.assertAlmostEqual(self.glyph_area(report, "inset"), 12 ** 2 - 9.5 ** 2)

    def test_sessions_rejects_stale_shape_classification(self):
        source = self.svg('<circle cx="8" cy="8" r="5" fill="none" stroke="#000"/>', "ring")
        with self.assertRaises(ValueError):
            self.sessions(source, {"outlinedFills": {"ring": [0]}})

    def test_sessions_can_use_outlines_in_place_of_solid_ui_shapes(self):
        source = self.svg('<circle cx="8" cy="8" r="5"/><path fill="#000" d="M1 1H2V2H1Z"/>', "solid")
        report = self.sessions(source, {"outlineShapes": {"solid": [0]}, "omitShapes": {"solid": [1]}})
        expected = 2 * math.pi * 5 * (1.25 * 16 / 20)
        self.assertAlmostEqual(self.glyph_area(report, "solid"), expected, delta=0.4)


if __name__ == "__main__":
    unittest.main()
