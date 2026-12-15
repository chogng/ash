"""Build the Agent Window font with independent weight and optical size axes."""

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
from fontTools.ttLib.tables.TupleVariation import TupleVariation
from fontTools.varLib.featureVars import addFeatureVariations
from fontTools.varLib.models import normalizeValue
from picosvg.svg_types import SVGPath, difference, union

from build_font import SVG_NS, build as build_static, read_manifest

SHAPES = {"path", "rect", "circle", "ellipse", "line", "polygon", "polyline"}
DEFINITIONS = {"defs", "mask", "clipPath"}
BASE_SIZE = 20


def design_stroke_width(profile, size):
    # Convert the optical size’s CSS stroke to the variable masters’ em.
    optical = profile.get("opticalSizes", {}).get(str(size), {})
    width = optical.get("strokeWidth", profile["strokeWidth"])
    if not isinstance(width, (int, float)) or not math.isfinite(width) or width <= 0:
        raise ValueError("Sessions stroke width must be a finite positive number")
    return width * BASE_SIZE / size


def prepare_svg(path, profile, size=None):
    root = ET.fromstring(path.read_text())
    optical = profile["opticalSizes"][str(size)] if size is not None else None
    width = profile.get("strokeWidths", {}).get(path.stem, design_stroke_width(profile, size or BASE_SIZE))
    if not isinstance(width, (int, float)) or not math.isfinite(width) or width <= 0:
        raise ValueError(f"{path}: Sessions stroke width must be a finite positive number")
    viewbox = [float(value) for value in root.attrib["viewBox"].replace(",", " ").split()]
    scale = max(viewbox[2:]) / BASE_SIZE
    outlined = set(profile.get("outlinedFills", {}).get(path.stem, []))
    hollow = set(profile.get("outlineShapes", {}).get(path.stem, []))
    omitted = set(profile.get("omitShapes", {}).get(path.stem, []))
    inset = set(profile.get("insetStrokes", {}).get(path.stem, []))
    source_width = profile.get("sourceWidths", {}).get(path.stem, 1)
    found, hollowed, removed = set(), set(), set()
    changed = {"strokes": 0, "filledOutlines": 0, "outlineShapes": 0, "omittedShapes": 0}
    # Solid icons need a complete silhouette, including any negative space.
    if optical and path.stem in optical.get("filledPaths", {}):
        root = ET.Element(f"{{{SVG_NS}}}svg", {"viewBox": f"0 0 {size} {size}"})
        ET.SubElement(root, f"{{{SVG_NS}}}path", {"d": optical["filledPaths"][path.stem], "fill-rule": "evenodd"})
        return ET.tostring(root, encoding="unicode"), changed
    native_path = optical and optical.get("centerlines", {}).get(path.stem)
    if native_path:
        root = ET.Element(f"{{{SVG_NS}}}svg", {"viewBox": f"0 0 {size} {size}", "fill": "none"})
        ET.SubElement(root, f"{{{SVG_NS}}}path", {"d": native_path, "stroke": "#000",
            "stroke-width": str(width * size / BASE_SIZE), "stroke-linecap": "round", "stroke-linejoin": "round"})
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
                    # Use authored widths at 20px, including inherited and implicit SVG widths.
                    if size is not None or current in hollow or current in inset or path.stem in profile.get("strokeWidths", {}):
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


def build_sessions(manifest, profile_path, out, color_glyphs=(), *, layers=None, optical_sources=None):
    _, sources = read_manifest(manifest)
    profile = json.loads(profile_path.read_text())
    known = {name for name, _, _ in sources}
    for field in ("outlinedFills", "outlineShapes", "omitShapes", "insetStrokes", "sourceWidths", "strokeWidths", "fixedBrands"):
        if set(profile.get(field, {})) - known:
            raise ValueError(f"Unknown Sessions glyphs in {field}")
    # A brand keeps the supplied outline at every weight and optical size,
    # including its animation components and COLR paints.
    brands = set(profile.get("fixedBrands", []))
    for name, components in (layers or {}).items():
        if name in brands:
            brands.update(component["glyph"] for component in components)
    regular = design_stroke_width(profile, BASE_SIZE)
    offsets = {name: 0 if name in brands else regular / 10 for name, _, _ in sources}

    prepared = out / "sources"
    prepared.mkdir(parents=True, exist_ok=True)
    glyphs, changes = [], {}
    for name, codepoint, path in sources:
        if name in brands:
            artwork, changes[name] = path.read_text(), {}
        else:
            artwork, changes[name] = prepare_svg(path, profile)
        (prepared / path.name).write_text(artwork)
        glyphs.append({"id": name, "unicode": f"{codepoint:04X}", "source": str((prepared / path.name).resolve())})

    alternates, mappings, native_only = {}, {}, []
    colors = set(color_glyphs)
    optical_sources = optical_sources or {}
    for key in optical_sources:
        if optical_sources[key] and key not in profile.get("opticalSizes", {}):
            raise ValueError(f"Missing Sessions optical size for {key}px artwork")
    for key, optical in profile.get("opticalSizes", {}).items():
        size = int(key)
        if size <= 0 or size == BASE_SIZE or key != str(size):
            raise ValueError(f"Invalid Sessions optical size: {key}")
        optical_scale = design_stroke_width(profile, size) / regular
        aliases = optical.get("aliases", {})
        centerlines = set(optical.get("centerlines", {}))
        fills = set(optical.get("filledPaths", {}))
        native = optical_sources.get(key, {})
        if optical.get("nativeOnly"):
            native_only.append(size)
        drawings = centerlines | fills | native.keys()
        selected = set(aliases) | set(aliases.values()) | drawings
        if (selected - known or selected & (set(color_glyphs) | brands) or centerlines & fills
                or native.keys() & (centerlines | fills) or drawings & (set(aliases) | set(profile.get("strokeWidths", {})))):
            raise ValueError(f"Invalid Sessions artwork for {size}px")
        directory = prepared / key
        directory.mkdir(exist_ok=True)
        mapping = {}
        for name, _, path in sources:
            if name in profile.get("strokeWidths", {}) or name in aliases:
                continue
            if name not in drawings and (size in native_only or not any(changes[name].values())):
                continue
            if name in native:
                artwork = native[name].read_text()
            else:
                artwork, _ = prepare_svg(path, profile, size)
            variant = f"{name}.size{size}"
            offsets[variant] = offsets[name] * optical_scale
            mapping[name] = variant
            alternates[variant] = directory / path.name
            alternates[variant].write_text(artwork)
            if name in color_glyphs:
                colors.add(variant)
        # rvrn substitutes once, so aliases must point directly at the
        # size-specific compact drawing, including its corrected stroke.
        mapping.update({name: mapping.get(target, target) for name, target in aliases.items()})
        mappings[size] = mapping

    generated = out / "manifest.json"
    generated.write_text(json.dumps({"family": "Ash UI Sessions", "glyphs": glyphs}, indent=2) + "\n")
    report = build_static(generated, out / "font", colors, alternates=alternates)
    report.update({"strokeWidth": profile["strokeWidth"], "changes": changes, "opticalSizes": mappings,
                   "weightOffsets": offsets, "nativeOnly": native_only})
    (out / "validation.json").write_text(json.dumps(report, indent=2) + "\n")
    return report


def contour_deltas(points, offset):
    # The SVG converter resolves nonzero winding with clockwise exteriors.
    # Moving left along each contour expands ink and contracts counters.
    count = len(points)
    xs, ys = zip(*points)
    # Protect small counters and tiny details from inversion.
    distance = min(offset, (max(xs) - min(xs)) / 4, (max(ys) - min(ys)) / 4)
    if distance < 0.5:
        return [(0, 0)] * count

    def normal(index, step):
        x, y = points[index]
        # Adjacent quadratic controls can round to the same font unit. Look
        # beyond the rounding noise without dropping or reordering points.
        for i in range(1, count):
            u, v = points[(index + step * i) % count]
            dx, dy = u - x, v - y
            length = math.hypot(dx, dy)
            if length >= distance:
                return -step * dy / length, step * dx / length
        return 0, 0

    deltas = []
    for index in range(count):
        ax, ay = normal(index, -1)
        bx, by = normal(index, 1)
        # Intersect the offset tangents, limiting the miter at sharp tips.
        factor = distance / max(0.5, 1 + ax * bx + ay * by)
        deltas.append((round((ax + bx) * factor), round((ay + by) * factor)))
    return deltas


def weight_variation(glyph, offset):
    deltas, start = [], 0
    for end in glyph.endPtsOfContours:
        deltas.extend(contour_deltas(glyph.coordinates[start:end + 1], offset))
        start = end + 1
    # Fixed phantom points preserve the icon cell and baseline at all weights.
    deltas.extend([(0, 0)] * 4)
    return TupleVariation({"wght": (0, 1, 1)}, deltas)


def merge_sessions(variable_path, static_path, codepoints, weight_offsets, optical_fonts=()):
    """Keep the dedicated centerline masters and vary every other painted outline."""
    with TTFont(variable_path) as variable, TTFont(static_path) as static:
        names = set(static.getBestCmap().values())
        # Decode the subset before adding glyphs: the serialized gvar count
        # belongs to the original glyph order.
        variations = variable["gvar"].variations
        order = list(variable.getGlyphOrder())
        for name in static.getGlyphOrder():
            if name not in order:
                variable["glyf"][name] = static["glyf"][name]
                variable["hmtx"].metrics[name] = static["hmtx"].metrics[name]
                variations[name] = []
                order.append(name)
        # The sidebar subset has an empty HVAR row per original glyph. Its
        # implicit indices cannot cover the merged font. Fixed advances are
        # already encoded by hmtx and the unchanged gvar phantom points.
        if "HVAR" in variable:
            del variable["HVAR"]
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
        # The COLR renderer uses .paintN outlines instead of the fallback
        # silhouette. Generate deltas for both, including optical alternates.
        scale = variable["head"].unitsPerEm / BASE_SIZE
        for name in order:
            if name == ".notdef" or variations[name]:
                continue
            offset = weight_offsets[name.partition(".paint")[0]]
            if offset:
                variations[name] = [weight_variation(variable["glyf"][name], offset * scale)]
        add_foreground_paints(variable, names | optical_glyphs)
        variable.recalcTimestamp = False
        variable["head"].created = variable["head"].modified = 3029529600
        variable.save(variable_path)
    with TTFont(variable_path) as font:
        if font.getBestCmap() != expected:
            raise ValueError("Sessions font lost a semantic glyph mapping")
        for name in font.getGlyphOrder():
            if name == ".notdef":
                continue
            varies = any("wght" in var.axes and any(delta and delta != (0, 0) for delta in var.coordinates[:-4])
                         for var in font["gvar"].variations[name])
            if varies != bool(weight_offsets[name.partition(".paint")[0]]):
                raise ValueError(f"{name}: unexpected weight behavior in Sessions font")
        return {"codepoints": len(expected), "glyphs": len(font.getGlyphOrder()) - 1,
                "variableGlyphs": sum(bool(weight_offsets[name]) for name in names),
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
    # Size selects the drawing first. Each drawing interpolates independently.
    axis = Axis()
    axis.axisTag = "opsz"
    sizes = sorted([BASE_SIZE, *(size for size, _, _ in optical_fonts)])
    bounds = (sizes[0], BASE_SIZE, sizes[-1])
    axis.minValue, axis.defaultValue, axis.maxValue = bounds
    axis.flags = 0
    axis.axisNameID = font["name"].addName("Optical Size")
    font["fvar"].axes.append(axis)
    buildStatTable(font, [{"tag": entry.axisTag, "name": entry.axisNameID} for entry in font["fvar"].axes])
    mappings = {}
    for size, mapping, variable_path in optical_fonts:
        mappings[size] = mapping
        if variable_path is None:
            continue
        with TTFont(variable_path) as variable:
            for name in variable.getBestCmap().values():
                variant = mapping[name]
                font["glyf"][variant] = variable["glyf"][name]
                font["hmtx"][variant] = variable["hmtx"][name]
                font["gvar"].variations[variant] = variable["gvar"].variations[name]

    # Choose the closest drawing per glyph so a sparse size does not change
    # any other icon. GSUB bounds are inclusive, in F2DOT14 units.
    ranges = {}
    for name in set().union(*mappings.values()):
        available = [size for size in sizes if size == BASE_SIZE or name in mappings[size]]
        edges = [round(normalizeValue((a + b) / 2, bounds) * 16384) for a, b in zip(available, available[1:])]
        for size, low, high in zip(available, [-16384, *edges], [*(edge - 1 for edge in edges), 16384]):
            if size != BASE_SIZE:
                ranges.setdefault((low, high), {})[name] = mappings[size][name]
    addFeatureVariations(font, [([{"opsz": (low / 16384, high / 16384)}], mapping)
                                for (low, high), mapping in sorted(ranges.items())])
    return mappings
