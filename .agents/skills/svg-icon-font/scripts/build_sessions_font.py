"""Bake the Sessions stroke profile into a font without changing IDE artwork.

Ordinary SVG strokes are expanded at the requested width. Explicitly classified
filled outlines are offset before clipping; solid shapes and brands keep their
artwork. The existing four variable glyphs remain variable, while all other
glyphs have a fixed Sessions outline at every weight coordinate.
"""

import json
from copy import deepcopy
import math
from pathlib import Path
import xml.etree.ElementTree as ET

from fontTools.colorLib.builder import buildCOLR, buildCPAL
from fontTools.otlLib.builder import buildStatTable
from fontTools.ttLib import TTFont
from fontTools.ttLib.tables._f_v_a_r import Axis
from fontTools.ttLib.tables.otTables import PaintFormat
from fontTools.varLib.featureVars import addFeatureVariations
from picosvg.svg_types import SVGPath, difference, union

from build_font import SVG_NS, build as build_static, read_manifest

SHAPES = {"path", "rect", "circle", "ellipse", "line", "polygon", "polyline"}
DEFINITIONS = {"defs", "mask", "clipPath"}


def design_stroke_width(optical, size):
    return round(optical["strokeWidth"] * 16 / size, 3)


def prepare_svg(path, profile, size=None):
    root = ET.fromstring(path.read_text())
    optical = profile["opticalSizes"][str(size)] if size is not None else None
    width = profile.get("strokeWidths", {}).get(path.stem, profile["strokeWidth"] if optical is None else design_stroke_width(optical, size))
    if not isinstance(width, (int, float)) or not math.isfinite(width) or width <= 0:
        raise ValueError(f"{path}: Sessions stroke width must be a finite positive number")
    viewbox = [float(value) for value in root.attrib["viewBox"].replace(",", " ").split()]
    scale = max(viewbox[2:]) / 16
    outlined = set(profile.get("outlinedFills", {}).get(path.stem, []))
    hollow = set(profile.get("outlineShapes", {}).get(path.stem, []))
    omitted = set(profile.get("omitShapes", {}).get(path.stem, []))
    inset = set(profile.get("insetStrokes", {}).get(path.stem, []))
    source_width = profile.get("sourceWidths", {}).get(path.stem, 1) * scale
    found, hollowed, removed = set(), set(), set()
    changed = {"strokes": 0, "filledOutlines": 0, "outlineShapes": 0, "omittedShapes": 0}
    native_path = optical and optical.get("centerlines", {}).get(path.stem)
    if native_path:
        root = ET.Element(f"{{{SVG_NS}}}svg", {"viewBox": f"0 0 {size} {size}", "fill": "none"})
        ET.SubElement(root, f"{{{SVG_NS}}}path", {"d": native_path, "stroke": "#000",
            "stroke-width": str(optical["strokeWidth"]), "stroke-linecap": "round", "stroke-linejoin": "round"})
        changed["strokes"] = 1
        return ET.tostring(root, encoding="unicode"), changed
    index = 0

    def walk(element, inherited, parent=None):
        nonlocal index
        tag = element.tag.rsplit("}", 1)[-1]
        if tag in DEFINITIONS:
            return
        style = {**inherited, **element.attrib}
        if tag in SHAPES:
            current = index
            index += 1
            fill, stroke = style.get("fill", "black"), style.get("stroke", "none")
            if current in omitted:
                parent.remove(element)
                removed.add(current)
                changed["omittedShapes"] += 1
                return
            if current in hollow:
                if fill == "none":
                    raise ValueError(f"{path}: outlineShapes[{current}] no longer has a fill")
                element.set("fill", "none")
                stroke = stroke if stroke != "none" else fill
                element.set("stroke", stroke)
                fill = "none"
                hollowed.add(current)
                changed["outlineShapes"] += 1
            if stroke != "none" or current in outlined:
                if style.get("mask") and current not in inset:
                    raise ValueError(f"{path}: classify masked outline {current} in insetStrokes")
                multiplier = 2 if current in inset else 1
                if stroke != "none":
                    element.set("stroke-width", str(width * scale * multiplier))
                    changed["strokes"] += 1
                elif fill != "none" and tag == "path":
                    # Resolve winding and discard degenerate subpaths before
                    # offsetting, so exported stroke contours do not grow spurs.
                    outline = SVGPath(d=element.attrib["d"], fill_rule=style.get("fill-rule", "nonzero")).remove_overlaps()
                    delta = (width * scale - source_width) * multiplier
                    if abs(delta) > 1e-9:
                        outline.stroke_width = abs(delta)
                        outline.stroke_linejoin = "round"
                        border = SVGPath.from_commands(outline.stroke_commands(0.001))
                        operation = union if delta > 0 else difference
                        outline = SVGPath.from_commands(operation([outline, border]))
                    element.set("d", outline.d)
                    element.set("fill-rule", "nonzero")
                    changed["filledOutlines"] += 1
                    found.add(current)
                else:
                    raise ValueError(f"{path}: outlinedFills[{current}] must be a filled path")
        for child in list(element):
            walk(child, style, element)

    walk(root, {})
    if found != outlined or hollowed != hollow or removed != omitted or any(value < 0 or value >= index for value in inset):
        raise ValueError(f"{path}: stroke profile no longer matches its SVG shapes")
    return ET.tostring(root, encoding="unicode"), changed


def build_sessions(manifest, profile_path, out, color_glyphs=(), size=None):
    _, sources = read_manifest(manifest)
    profile = json.loads(profile_path.read_text())
    known = {name for name, _, _ in sources}
    for field in ("outlinedFills", "outlineShapes", "omitShapes", "insetStrokes", "sourceWidths", "strokeWidths"):
        if set(profile.get(field, {})) - known:
            raise ValueError(f"Unknown Sessions glyphs in {field}")
    aliases = {}
    if size is not None:
        optical = profile["opticalSizes"][str(size)]
        aliases = optical.get("aliases", {})
        centerlines = set(optical.get("centerlines", {}))
        selected = set(aliases) | set(aliases.values()) | centerlines
        if selected - known or selected & set(color_glyphs) or centerlines & set(aliases):
            raise ValueError(f"Invalid Sessions artwork for {size}px")
    prepared = out / "sources"
    prepared.mkdir(parents=True, exist_ok=True)
    glyphs, changes = [], {}
    for name, codepoint, path in sources:
        if size is not None and (name in color_glyphs or name in profile.get("strokeWidths", {}) or name in aliases):
            continue
        # Both standard strokes have the same ratio to their em square. Reuse
        # the base outline when the proportional stroke and artwork agree.
        if size is not None and name not in centerlines and design_stroke_width(optical, size) == profile["strokeWidth"]:
            continue
        artwork, changes[name] = prepare_svg(path, profile, size)
        if size is not None and not any(changes[name].values()):
            continue
        (prepared / path.name).write_text(artwork)
        glyphs.append({"id": name, "unicode": f"{codepoint:04X}", "source": str((prepared / path.name).resolve())})
    generated = out / "manifest.json"
    generated.write_text(json.dumps({"family": "Ash UI Sessions", "glyphs": glyphs}, indent=2) + "\n")
    report = build_static(generated, out / "font", color_glyphs if size is None else ())
    report.update({"strokeWidth": profile["strokeWidth"] if size is None else optical["strokeWidth"], "changes": changes, "aliases": aliases})
    (out / "validation.json").write_text(json.dumps(report, indent=2) + "\n")
    return report


def merge_sessions(variable_path, static_path, codepoints, optical_fonts=()):
    """Keep true variation for four glyphs and add fixed-width Sessions glyphs."""
    with TTFont(variable_path) as variable, TTFont(static_path) as static:
        names = set(static.getBestCmap().values())
        order = list(variable.getGlyphOrder())
        varying = {name for name, variations in variable["gvar"].variations.items() if variations}
        for name in static.getGlyphOrder():
            if name not in order:
                variable["glyf"][name] = static["glyf"][name]
                variable["hmtx"].metrics[name] = static["hmtx"].metrics[name]
                variable["gvar"].variations[name] = []
                order.append(name)
        variable.setGlyphOrder(order)
        variable["glyf"].setGlyphOrder(order)
        cmap = dict(static.getBestCmap())
        expected = {int(codepoints[name], 16): name for name in names}
        for table in variable["cmap"].tables:
            if table.isUnicode():
                table.cmap = dict(cmap)
        variable["OS/2"].usFirstCharIndex = min(cmap)
        variable["OS/2"].usLastCharIndex = max(cmap)
        for tag in ("COLR", "CPAL"):
            if tag in static:
                variable[tag] = deepcopy(static[tag])
        optical_mappings = add_optical_sizes(variable, optical_fonts) if optical_fonts else {}
        optical_glyphs = {name for mapping in optical_mappings.values() for name in mapping.values()}
        add_foreground_paints(variable, names | optical_glyphs)
        variable.recalcTimestamp = False
        variable["head"].created = variable["head"].modified = 3029529600
        variable.save(variable_path)
    with TTFont(variable_path) as font:
        if font.getBestCmap() != expected:
            raise ValueError("Sessions font lost a semantic glyph mapping")
        optical_varying = {mapping[name] for mapping in optical_mappings.values() for name in varying & mapping.keys()}
        if {name for name, variations in font["gvar"].variations.items() if variations} != varying | optical_varying:
            raise ValueError("Sessions font changed the variable glyph set")
        return {"codepoints": len(expected), "glyphs": len(font.getGlyphOrder()) - 1, "variableGlyphs": len(varying),
                "opticalSizes": {size: len(mapping) for size, mapping in optical_mappings.items()}}


def add_foreground_paints(font, names):
    # Foreground paints use the same glyf outlines, including weight deltas.
    # Drawing them as shapes avoids LCD text fringing on Sessions glyph edges.
    existing = font["COLR"].table.BaseGlyphList if "COLR" in font else None
    painted = {record.BaseGlyph for record in existing.BaseGlyphPaintRecord} if existing is not None else set()
    paints = {
        name: {"Format": PaintFormat.PaintGlyph, "Glyph": name,
               "Paint": {"Format": PaintFormat.PaintSolid, "PaletteIndex": 0xFFFF, "Alpha": 1}}
        for name in sorted(names - painted)
    }
    if not paints:
        return
    glyph_map = font.getReverseGlyphMap()
    foreground = buildCOLR(paints, version=1, glyphMap=glyph_map)
    if existing is None:
        font["COLR"] = foreground
        font["CPAL"] = buildCPAL([[(0, 0, 0, 1)]])
    else:
        # These paints have no LayerList references. Existing color records and
        # their palettes can stay exactly as authored.
        records = existing.BaseGlyphPaintRecord
        records.extend(foreground.table.BaseGlyphList.BaseGlyphPaintRecord)
        records.sort(key=lambda record: glyph_map[record.BaseGlyph])
        existing.BaseGlyphCount = len(records)


def add_optical_sizes(font, optical_fonts):
    # Size selects a different outline, while wght still interpolates each of
    # the compatible sidebar families. GSUB keeps the public cmap stable.
    axis = Axis()
    axis.axisTag = "opsz"
    axis.minValue, axis.defaultValue, axis.maxValue = 12, 16, 24
    axis.flags = 0
    axis.axisNameID = font["name"].addName("Optical Size")
    font["fvar"].axes.append(axis)
    buildStatTable(font, [{"tag": entry.axisTag, "name": entry.axisNameID} for entry in font["fvar"].axes])
    order = list(font.getGlyphOrder())
    mappings = {}
    for size, static_path, variable_path, aliases in optical_fonts:
        mapping = dict(aliases)
        with TTFont(static_path) as static, TTFont(variable_path) as variable:
            varying = set(variable.getBestCmap().values())
            for name in sorted(static.getBestCmap().values()):
                source = variable if name in varying else static
                variant = f"{name}.size{size}"
                if name not in varying and source["glyf"][name].getCoordinates(source["glyf"]) == font["glyf"][name].getCoordinates(font["glyf"]):
                    continue
                order.append(variant)
                mapping[name] = variant
                font["glyf"][variant] = deepcopy(source["glyf"][name])
                font["hmtx"][variant] = source["hmtx"][name]
                font["gvar"].variations[variant] = source["gvar"].variations[name] if name in varying else []
        mappings[size] = mapping
    font.setGlyphOrder(order)
    font["glyf"].setGlyphOrder(order)
    # Use size-specific artwork near the two CSS sizes only. The base drawing
    # remains the default at 16px and at the larger activity-bar sizes.
    zones = {12: (-1, -0.875), 18: (0.1875, 0.3125)}
    addFeatureVariations(font, [([{"opsz": zones[size]}], mapping) for size, mapping in mappings.items()])
    return mappings
