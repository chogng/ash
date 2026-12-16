"""Offline analysis and verification. This file also ships with each report."""

import base64
import csv
import hashlib
import io
import json
import math
import statistics
import sys
from html import escape
from pathlib import Path

MAX_BYTES = 16 * 1024 * 1024
MAX_POINTS = 2000


def dataset(path, expected=None):
    suffix = path.suffix.lower()
    if (not path.is_absolute() or suffix not in (".csv", ".tsv")
            or path.is_symlink() or not path.is_file()):
        raise ValueError("Choose an absolute path to a regular CSV or TSV file.")
    with path.open("rb") as stream:
        data = stream.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES:
        raise ValueError("Choose a dataset up to 16 MiB.")
    digest = hashlib.sha256(data).hexdigest()
    if expected is not None and digest != expected:
        raise ValueError("Input changed. Inspect the dataset again before analyzing it.")
    try:
        reader = csv.reader(io.StringIO(data.decode("utf-8-sig"), newline=""),
                            delimiter="," if suffix == ".csv" else "\t", strict=True)
        header = [field.strip() for field in next(reader, [])]
        if (not 1 <= len(header) <= 80 or len(set(header)) != len(header)
                or any(not h or len(h) > 100 or not h.isprintable() for h in header)):
            raise ValueError("Use 1–80 unique nonempty column names up to 100 characters.")
        rows = []
        for row in reader:
            if not row:
                continue
            if len(row) != len(header):
                raise ValueError(f"Unexpected column count at line {reader.line_num}.")
            if len(rows) >= 200000 or (len(rows) + 1) * len(header) > 1000000:
                raise ValueError("Limit exceeded. Use up to 200,000 rows and 1 million cells.")
            rows.append([cell.strip() for cell in row])
        if not rows:
            raise ValueError("The dataset needs at least one data row.")
        return {"sha256": digest, "rows": len(rows), "format": suffix[1:]}, header, rows
    except (UnicodeError, csv.Error) as exc:
        raise ValueError("Expected well-formed UTF-8 CSV or TSV.") from exc


def number(cell):
    if not cell or "_" in cell:
        return None
    try:
        value = float(cell)
    except ValueError:
        return None
    if not math.isfinite(value):
        return None
    if abs(value) > 1e100 or (value != 0 and abs(value) < 1e-100) or (
            value == 0 and any(c in "123456789" for c in cell.lower().split("e")[0])):
        raise ValueError("Rescale measurements before analysis. A value is outside the supported range.")
    return value


def inspect(data):
    info, header, rows = data
    columns = []
    for index, name in enumerate(header):
        blanks = numeric = 0
        for row in rows:
            cell = row[index]
            blanks += not cell
            numeric += number(cell) is not None
        columns.append({"name": name, "numeric": numeric, "blank": blanks,
                        "other": len(rows) - numeric - blanks})
    return {**info, "columns": columns}


def summary(values):
    return {"n": len(values), "mean": statistics.fmean(values),
            "median": statistics.median(values), "min": min(values), "max": max(values),
            "sample_sd": statistics.stdev(values) if len(values) > 1 else None}


def centered(values):
    # Translate before averaging to preserve small spreads around a large offset.
    origin = values[0]
    offsets = [v - origin for v in values]
    mean = statistics.fmean(offsets)
    return [v - mean for v in offsets]


def analyze(data, y, x=None, group=None, language="en"):
    if language not in ("en", "zh-CN"):
        raise ValueError("Choose en or zh-CN.")
    info, header, rows = data
    if x and group:
        raise ValueError("Select either x or group for one figure.")
    if y not in header or (x or group) and (x or group) not in header:
        raise ValueError("Use exact column names from inspect_dataset.")
    if y == (x or group):
        raise ValueError("Select different columns.")
    yi = header.index(y)
    xi = header.index(x or group) if x or group else None
    values, xs, groups = [], [], {}
    excluded = {"blank": 0, "non_numeric_or_non_finite": 0}
    for row in rows:
        if not row[yi] or (xi is not None and not row[xi]):
            excluded["blank"] += 1
            continue
        value = number(row[yi])
        independent = number(row[xi]) if x else None
        if value is None or (x and independent is None):
            excluded["non_numeric_or_non_finite"] += 1
            continue
        values.append(value)
        if x:
            xs.append(independent)
        if group:
            label = row[xi]
            if len(label) > 64 or not label.isprintable():
                raise ValueError("Group labels must be printable and at most 64 characters.")
            groups.setdefault(label, []).append(value)
            if len(groups) > 24:
                raise ValueError("Choose a column with up to 24 distinct groups.")
    if not values:
        raise ValueError("No complete numeric observations in the selected columns.")
    result = {"source": info, "parameters": {"y": y, "x": x, "group": group, "language": language},
              "excluded": excluded, "y": summary(values)}
    if x:
        result["x"] = summary(xs)
        result["pearson_r"] = None
        if min(xs) != max(xs) and min(values) != max(values):
            dx, dy = centered(xs), centered(values)
            sx, sy = math.hypot(*dx), math.hypot(*dy)
            r = math.fsum((a / sx) * (b / sy) for a, b in zip(dx, dy))
            result["pearson_r"] = max(-1.0, min(1.0, r))
        result["plotted"] = min(MAX_POINTS, len(xs))
    elif group:
        result["groups"] = {key: summary(group_values) for key, group_values in sorted(groups.items())}
    else:
        low, high = min(values), max(values)
        bins = min(20, math.ceil(math.sqrt(len(values)))) if high > low else 1
        counts = [0] * bins
        for v in values:
            index = int((v - low) / (high - low) * bins) if high > low else 0
            counts[min(bins - 1, index)] += 1
        result["histogram"] = counts
    return result, figure(result, xs, values)


def fmt(value):
    return "—" if value is None else f"{value:.6g}"


def figure(result, xs, values):
    params = result["parameters"]
    y, x, group = params["y"], params["x"], params["group"]
    groups = result.get("groups", {})
    height = max(340, len(groups) * 32 + 108)
    left, right, top, bottom = 195 if group else 92, 756, 48, height - 64
    width = right - left
    title = f"{y} vs {x}" if x else f"Mean {y} by {group}" if group else f"Distribution of {y}"
    zh = params["language"] == "zh-CN"
    if zh:
        title = f"{y} 与 {x}" if x else f"按 {group} 分组的 {y} 均值" if group else f"{y} 的分布"
    out = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 {height}" role="img">',
           f'<title>{escape(title)}</title><rect width="100%" height="100%" fill="#fff"/>',
           '<g font-family="system-ui,sans-serif" font-size="13" fill="#425463">']

    def label(a, b, text, anchor="middle", limit=22):
        short = text if len(text) <= limit else text[:limit - 1] + "…"
        out.append(f'<text x="{a}" y="{b}" text-anchor="{anchor}">{escape(short)}'
                   f'<title>{escape(text)}</title></text>')

    def line(a, b, c, d, color="#e3e8e9"):
        out.append(f'<path d="M{a} {b} L{c} {d}" stroke="{color}" stroke-width="1.5"/>')

    def scale(v, lo, hi):
        return (v - lo) / (hi - lo) if hi > lo else 0.5

    def ticks(lo, hi):
        for i in (2,) if lo == hi else range(5):
            yield i / 4, fmt(lo + (hi - lo) * i / 4)

    lo, hi = (min(xs), max(xs)) if x else (min(values), max(values))
    label((left + right) / 2, height - 13, x or y, limit=65)
    for fraction, text in ticks(lo, hi):
        a = left + width * fraction
        line(a, top, a, bottom)
        label(a, bottom + 23, text)
    if group:
        label(12, 24, group, "start", 18)
        for i, (name, stats) in enumerate(groups.items()):
            b = top + (i + 0.5) * (bottom - top) / len(groups)
            label(left - 16, b + 4, name, "end", 18)
            start, mean, end = [left + width * scale(stats[k], lo, hi) for k in ("min", "mean", "max")]
            line(start, b, end, b, "#549992")
            out.append(f'<circle cx="{mean}" cy="{b}" r="5" fill="#08665e"/>')
    else:
        counts = result.get("histogram")
        low, high = (min(values), max(values)) if x else (0, max(counts))
        label(left, 24, y if x else ("数量" if zh else "Count"), "start", 65)
        for fraction, text in ticks(low, high):
            b = bottom - (bottom - top) * fraction
            line(left, b, right, b)
            label(left - 10, b + 4, text, "end")
        if x:
            for i in range(result["plotted"]):
                j = i * (len(xs) - 1) // max(1, result["plotted"] - 1)
                a = left + width * scale(xs[j], lo, hi)
                b = bottom - (bottom - top) * scale(values[j], low, high)
                out.append(f'<circle cx="{a:.3f}" cy="{b:.3f}" r="3.5" fill="#087a70" opacity=".65"/>')
        else:
            step = width / len(counts)
            for i, count in enumerate(counts):
                size = (bottom - top) * count / high
                out.append(f'<rect x="{left + step * i + 2}" y="{bottom - size}" '
                           f'width="{step - 4}" height="{size}" fill="#187d73"><title>{count}</title></rect>')
    return "".join(out) + "</g></svg>"


def scatter_3d(data, x, y, z, language="en"):
    info, header, rows = data
    names = [x, y, z]
    if language not in ("en", "zh-CN") or len(set(names)) != 3 or any(k not in header for k in names):
        raise ValueError("Choose three different columns and a supported language.")
    indices = [header.index(k) for k in names]
    points = []
    excluded = {"blank": 0, "non_numeric_or_non_finite": 0}
    for row in rows:
        cells = [row[i] for i in indices]
        if not all(cells):
            excluded["blank"] += 1
            continue
        values = [number(cell) for cell in cells]
        if None in values:
            excluded["non_numeric_or_non_finite"] += 1
            continue
        points.append(values)
    if not points:
        raise ValueError("No complete numeric observations in the selected columns.")
    n = len(points)
    ranges = [[min(col), max(col)] for col in zip(*points)]
    if n > MAX_POINTS:
        points = [points[i * (n - 1) // (MAX_POINTS - 1)] for i in range(MAX_POINTS)]
    result = {"source": info, "parameters": {"x": x, "y": y, "z": z, "language": language},
              "excluded": excluded, "n": n, "plotted": len(points), "ranges": ranges}
    return result, viewer(result, names, points)


def viewer(result, names, points):
    # Keep dataset strings out of executable code and never load remote assets.
    script = """
const canvas = document.querySelector('canvas'), ctx = canvas.getContext('2d');
const {ranges, points} = JSON.parse(document.getElementById('data').textContent);
const cloud = points.map(p => p.map((v, i) => {
    const [lo, hi] = ranges[i];
    return hi === lo ? 0 : 2 * (v - lo) / (hi - lo) - 1;
}));
let yaw, pitch, zoom, drag;
const colors = ['#d46a45', '#198373', '#5565ca'];
function draw() {
    const w = canvas.clientWidth, h = canvas.clientHeight, d = devicePixelRatio;
    canvas.width = Math.round(w*d);
    canvas.height = Math.round(h*d);
    ctx.scale(d, d);
    const scale = Math.min(w, h) * .24 * zoom;
    const c = Math.cos(yaw), s = Math.sin(yaw), u = Math.cos(pitch), v = Math.sin(pitch);
    function project([x, y, z]) {
        const side = c*x + s*y, back = -s*x + c*y;
        return [w/2 + scale*side, h/2 - scale*(u*z + v*back), u*back - v*z];
    }
    const origin = [-1,-1,-1];
    ctx.font = 'bold 14px system-ui';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let i = 0; i < 3; i++) {
        for (const a of [-1,1]) for (const b of [-1,1]) {
            const start = [...origin];
            start[(i+1)%3] = a;
            start[(i+2)%3] = b;
            const end = [...start];
            end[i] = 1;
            const axis = a === -1 && b === -1;
            ctx.strokeStyle = axis ? colors[i] : '#d2dcd9';
            ctx.lineWidth = axis ? 2 : 1;
            ctx.beginPath();
            const [x,y] = project(start), [ex,ey] = project(end);
            ctx.moveTo(x,y);
            ctx.lineTo(ex,ey);
            ctx.stroke();
        }
    }
    const dots = cloud.map(project).sort((a,b) => b[2]-a[2]);
    for (const [x,y,depth] of dots) {
        ctx.fillStyle = 'hsl(' + (188+depth*21) + ' 68% ' + (37+depth*10) + '% / 82%)';
        ctx.beginPath();
        ctx.arc(x,y,(cloud.length > 500 ? 3 : 4.5) - depth*.6,0,2*Math.PI);
        ctx.fill();
    }
    for (let i = 0; i < 3; i++) {
        const end = [...origin];
        end[i] = 1.23;
        const [x,y] = project(end);
        ctx.fillStyle = colors[i];
        ctx.fillText('XYZ'[i],x,y);
    }
}
function reset() { yaw = -.68; pitch = .42; zoom = 1; draw(); }
function resize(factor) { zoom = Math.min(4, Math.max(.4,zoom*factor)); draw(); }
canvas.onpointerdown = e => { canvas.setPointerCapture(e.pointerId); drag = e; };
canvas.onlostpointercapture = () => { drag = null; };
canvas.onpointermove = e => {
    if (!drag || e.pointerId !== drag.pointerId) return;
    yaw += (drag.clientX-e.clientX)*.009;
    pitch += (e.clientY-drag.clientY)*.009;
    drag = e;
    draw();
};
canvas.addEventListener('wheel', e => { e.preventDefault(); resize(Math.exp(-e.deltaY*.001)); }, {passive:false});
canvas.onkeydown = e => {
    switch (e.key) {
        case 'ArrowLeft': yaw += .1; break;
        case 'ArrowRight': yaw -= .1; break;
        case 'ArrowUp': pitch -= .1; break;
        case 'ArrowDown': pitch += .1; break;
        case '+': case '=': resize(1.15); break;
        case '-': resize(1/1.15); break;
        case 'Home': reset(); break;
        default: return;
    }
    e.preventDefault(); draw();
};
document.getElementById('reset').onclick = reset;
document.getElementById('in').onclick = () => resize(1.15);
document.getElementById('out').onclick = () => resize(1/1.15);
window.addEventListener('resize', draw);
reset();
"""
    digest = base64.b64encode(hashlib.sha256(script.encode()).digest()).decode()
    payload = json.dumps({"ranges": result["ranges"], "points": points}, allow_nan=False)
    language = result["parameters"]["language"]
    zh = language == "zh-CN"
    title = "三维散点图" if zh else "3D scatter plot"
    hint = ("拖动或按方向键旋转，滚轮或加减键缩放。各轴按自身范围缩放。" if zh else
            "Drag or use arrow keys to rotate. Scroll or press + / − to zoom. Each axis is scaled independently.")
    count, total = result["plotted"], result["n"]
    omitted = result["source"]["rows"] - total
    details = (f"显示 {count} / {total} 个有效观测值，排除 {omitted} 行" if zh else
               f"Showing {count} of {total} complete observations · {omitted} rows excluded")
    axes = "".join(f"<div><b>{axis}</b> {escape(name)}<br>{lo:g} … {hi:g}</div>"
                   for axis, name, (lo, hi) in zip("XYZ", names, result["ranges"]))
    return f"""<!doctype html><html lang="{language}"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-{digest}'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>{title}</title>
<style>
body{{max-width:920px;margin:auto;padding:4vh 5vw;color:#173630;background:#fafbf8;font:15px/1.5 system-ui}}
h1{{font:normal clamp(24px,4vw,36px) Georgia,serif;margin:0}}
p{{color:#4b6662;margin:8px 0 16px}}
canvas{{width:100%;height:clamp(270px,58vh,680px);display:block;touch-action:none;cursor:grab;background:white;border-radius:12px}}
canvas:active{{cursor:grabbing}}
header,section{{display:flex;gap:10px;flex-wrap:wrap;align-items:center}}
section{{border-top:1px solid #d1dad7;padding-top:16px}}
section div{{flex:1 1 160px;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}}
h1{{margin-right:auto}} b{{color:#d46a45;margin-right:6px}} div:nth-child(2) b{{color:#198373}} div:nth-child(3) b{{color:#5565ca}}
button{{background:white;border:1px solid #b7c7c4;border-radius:8px;color:inherit;padding:7px 14px;cursor:pointer;font:inherit}}
</style><header><h1>{title}</h1>
<button id="out" aria-label="{'缩小' if zh else 'Zoom out'}">−</button>
<button id="in" aria-label="{'放大' if zh else 'Zoom in'}">+</button>
<button id="reset">{'重置视角' if zh else 'Reset view'}</button></header><p>{details}</p>
<canvas tabindex="0" aria-label="{title}" aria-describedby="help axes"></canvas>
<p id="help">{hint}</p><section id="axes">{axes}</section>
<script type="application/json" id="data">{payload}</script><script>{script}</script></html>"""


def saved_file(path, limit):
    if path.is_symlink() or not path.is_file():
        raise ValueError("Missing or invalid run file.")
    with path.open("rb") as stream:
        data = stream.read(limit + 1)
    if len(data) > limit:
        raise ValueError("Run file too large.")
    return data


def verify(path, folder):
    if not folder.is_absolute() or folder.is_symlink() or not folder.is_dir():
        raise ValueError("Select a report directory by its absolute path.")
    try:
        manifest = json.loads(saved_file(folder / "run.json", 128 * 1024))
        expected = manifest["result"]
        plot = "z" in expected["parameters"]
        fields = {"x", "y", "z" if plot else "group", "language"}
        if (manifest["version"] != 1 or not isinstance(expected["source"]["sha256"], str)
                or set(expected["parameters"]) != fields
                or any(v is not None and not isinstance(v, str) for v in expected["parameters"].values())):
            raise ValueError("Invalid run record.")
    except (KeyError, TypeError, AttributeError, RecursionError, json.JSONDecodeError) as exc:
        raise ValueError("Invalid run record.") from exc
    data = dataset(path.resolve(), expected["source"]["sha256"])
    if plot:
        result, rendered = scatter_3d(data, **expected["parameters"])
        filename = "report.html"
    else:
        result, rendered = analyze(data, **expected["parameters"])
        filename = "figure.svg"
    if (json.dumps(result, sort_keys=True) != json.dumps(expected, sort_keys=True)
            or rendered.encode() != saved_file(folder / filename, 1024 * 1024)):
        raise ValueError("Results or figure differ. Check the recorded Python version and input.")
    return {"verified": True, "source": result["source"], "parameters": result["parameters"]}


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("Usage: python3 -I analysis.py DATASET")
    try:
        verify(Path(sys.argv[1]), Path(__file__).resolve().parent)
        print("Verified input, statistics and figure.")
    except (ValueError, OSError, ArithmeticError, KeyError, TypeError) as error:
        sys.exit(str(error))
