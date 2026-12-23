#!/usr/bin/env python3
"""Generate Ash's 7 native Artifact 30 FPS WebP dot animations.

Requires cwebp, dwebp and the Cairo graphics library (libcairo).
Each artifact kind is emitted as an independent vertical strip (`48 x 48*N` px,
black RGB + anti-aliased alpha, lossless `WEBPVP8L`) under:
  src/ash/workbench/contrib/chat/browser/widget/media/chatArtifactDots/<kind>.webp

Each strip uses the first frame of `chatWorkingDots/working.webp` for its
first and last frames so all activities meet at the exact same center dot.
"""

from __future__ import annotations

import argparse
from collections.abc import Iterator
from concurrent.futures import ProcessPoolExecutor
from contextlib import contextmanager
from ctypes import CDLL, c_double, c_int, c_void_p, create_string_buffer
from ctypes.util import find_library
from dataclasses import dataclass
from functools import cache
from itertools import combinations
import math
import os
from pathlib import Path
import struct
import subprocess
import tempfile
import zlib

FRAME = 48
CENTER = FRAME / 2.0
BASE_DOT_RADIUS = 3.25
SAMPLES = 10

ROOT = Path(__file__).resolve().parents[1]
MEDIA_DIR = ROOT / "src/ash/workbench/contrib/chat/browser/widget/media"
WORKING_STRIP = MEDIA_DIR / "chatWorkingDots/working.webp"
OUTPUT_DIR = MEDIA_DIR / "chatArtifactDots"


@dataclass(frozen=True)
class ArtifactDotSpec:
    kind: str
    enter: int
    loop: int
    exit: int
    rest: int
    seams: tuple[int, ...] = ()

    @property
    def total_frames(self) -> int:
        return self.enter + self.loop + self.exit


ARTIFACT_SPECS: tuple[ArtifactDotSpec, ...] = (
    ArtifactDotSpec("docs", enter=16, loop=62, exit=12, rest=24, seams=()),
    ArtifactDotSpec("sheet", enter=16, loop=54, exit=14, rest=30, seams=()),
    ArtifactDotSpec("data", enter=16, loop=54, exit=14, rest=18, seams=()),
    ArtifactDotSpec("slides", enter=16, loop=56, exit=14, rest=8, seams=(28,)),
    ArtifactDotSpec("design", enter=16, loop=60, exit=14, rest=30, seams=(30,)),
    ArtifactDotSpec("whiteboard", enter=16, loop=58, exit=14, rest=34, seams=()),
    ArtifactDotSpec("motion", enter=16, loop=56, exit=14, rest=24, seams=(28,)),
)


# ---------------------------------------------------------------------------
# Easing & curve helpers
# ---------------------------------------------------------------------------


def clamp(v: float, lo: float = 0.0, hi: float = 1.0) -> float:
    return lo if v < lo else (hi if v > hi else v)


def lerp(a: float, b: float, t: float) -> float:
    return a + (b - a) * t


def smoothstep(t: float) -> float:
    t = clamp(t)
    return t * t * (3.0 - 2.0 * t)


def smootherstep(t: float) -> float:
    t = clamp(t)
    return t * t * t * (t * (t * 6.0 - 15.0) + 10.0)


def pulse_window(t: float, center: float, width: float) -> float:
    d = abs(t - center)
    if d >= width:
        return 0.0
    return 0.5 * (1.0 + math.cos(math.pi * d / width))


def quad_bezier(
    p0: tuple[float, float],
    p1: tuple[float, float],
    p2: tuple[float, float],
    t: float,
) -> tuple[float, float]:
    u = 1.0 - t
    return (
        u * u * p0[0] + 2.0 * u * t * p1[0] + t * t * p2[0],
        u * u * p0[1] + 2.0 * u * t * p1[1] + t * t * p2[1],
    )


# ---------------------------------------------------------------------------
# Shared Cairo paths and 10x supersampled alpha mask
# ---------------------------------------------------------------------------


@cache
def load_cairo() -> CDLL:
    """Bind the Cairo path operations used to rasterize each sprite's alpha mask."""
    library = find_library("cairo")
    if not library:
        raise RuntimeError(
            "Generating artifact sprites requires the Cairo graphics library (libcairo)."
        )
    cairo = CDLL(library)
    cairo.cairo_image_surface_create_for_data.argtypes = [
        c_void_p,
        c_int,
        c_int,
        c_int,
        c_int,
    ]
    cairo.cairo_image_surface_create_for_data.restype = c_void_p
    cairo.cairo_create.argtypes = [c_void_p]
    cairo.cairo_create.restype = c_void_p
    cairo.cairo_status.argtypes = [c_void_p]
    cairo.cairo_status.restype = c_int
    for name, count in (
        ("scale", 2),
        ("translate", 2),
        ("rotate", 1),
        ("set_line_width", 1),
        ("set_tolerance", 1),
        ("move_to", 2),
        ("curve_to", 6),
        ("line_to", 2),
        ("arc", 5),
        ("close_path", 0),
        ("fill", 0),
        ("stroke", 0),
        ("rectangle", 4),
        ("clip", 0),
        ("save", 0),
        ("restore", 0),
        ("surface_flush", 0),
        ("destroy", 0),
        ("surface_destroy", 0),
    ):
        fn = getattr(cairo, "cairo_" + name)
        fn.restype = None
        fn.argtypes = [c_void_p] + [c_double] * count
    for fn in (cairo.cairo_set_line_cap, cairo.cairo_set_line_join):
        fn.restype = None
        fn.argtypes = [c_void_p, c_int]
    return cairo


class CairoFrame:
    def __init__(self, ctx: int, spec: ArtifactDotSpec) -> None:
        self.ctx = ctx
        self.spec = spec
        self.cairo = load_cairo()
        self.reveal = 1.0
        self.hold = 0.0
        self.cairo.cairo_scale(ctx, SAMPLES, SAMPLES)
        self.cairo.cairo_set_line_cap(ctx, 1)  # CAIRO_LINE_CAP_ROUND
        self.cairo.cairo_set_line_join(ctx, 1)  # CAIRO_LINE_JOIN_ROUND
        self.cairo.cairo_set_tolerance(ctx, 0.025)

    @contextmanager
    def clip(self, x: float, y: float, width: float, height: float) -> Iterator[None]:
        self.cairo.cairo_save(self.ctx)
        try:
            self.cairo.cairo_rectangle(self.ctx, x, y, width, height)
            self.cairo.cairo_clip(self.ctx)
            yield
        finally:
            self.cairo.cairo_restore(self.ctx)

    def stroke(self, width: float) -> None:
        self.cairo.cairo_set_line_width(self.ctx, width)
        self.cairo.cairo_stroke(self.ctx)

    def circle(self, cx: float, cy: float, r: float) -> None:
        if r > 0.1:
            self.cairo.cairo_arc(self.ctx, cx, cy, r, 0, math.tau)
            self.cairo.cairo_fill(self.ctx)

    def capsule(self, ax: float, ay: float, bx: float, by: float, r: float) -> None:
        self.cairo.cairo_move_to(self.ctx, ax, ay)
        self.cairo.cairo_line_to(self.ctx, bx, by)
        self.stroke(2 * r)

    def join_dots(
        self, points: list[tuple[float, float]], r: float, blend: float
    ) -> None:
        # The overlap chord of two expanded circles shrinks as they separate.
        # Limit the end caps so only coincident dots get the full expansion.
        reach = r + blend / 4
        for (ax, ay), (bx, by) in combinations(points, 2):
            half_gap = math.hypot(bx - ax, by - ay) / 2
            if half_gap < reach:
                half_chord = math.sqrt(reach * reach - half_gap * half_gap)
                cap = r + max(0.0, blend - 2 * half_gap) / 4
                self.capsule(ax, ay, bx, by, min(half_chord, cap))

    def round_box(
        self, cx: float, cy: float, hx: float, hy: float, r: float, *, stroke: float = 0
    ) -> None:
        if hx <= 0.1 or hy <= 0.1:
            return
        r = min(r, hx, hy)
        dx, dy = hx - r, hy - r
        for i, (x, y) in enumerate(((dx, -dy), (dx, dy), (-dx, dy), (-dx, -dy))):
            self.cairo.cairo_arc(
                self.ctx, cx + x, cy + y, r, (i - 1) * math.pi / 2, i * math.pi / 2
            )
        self.cairo.cairo_close_path(self.ctx)
        if stroke:
            self.stroke(stroke)
        else:
            self.cairo.cairo_fill(self.ctx)

    def diamond(
        self, cx: float, cy: float, radius: float, progress: float = 1.0
    ) -> None:
        # As the dot separates, shrink the corner radius of a rotated square.
        self.cairo.cairo_save(self.ctx)
        self.cairo.cairo_translate(self.ctx, cx, cy)
        self.cairo.cairo_rotate(self.ctx, math.pi / 4)
        half = lerp(radius, radius / math.sqrt(2), progress)
        self.round_box(0, 0, half, half, lerp(radius, 0.7, progress))
        self.cairo.cairo_restore(self.ctx)

    def rgba_rows(self, pixels: bytes, dot: bytes) -> list[bytes]:
        size = FRAME * SAMPLES
        rows = []
        for y in range(FRAME):
            row = bytearray(FRAME * 4)
            for x in range(FRAME):
                start = (y * size + x) * SAMPLES
                total = sum(
                    sum(pixels[j : j + SAMPLES])
                    for j in range(start, start + SAMPLES * size, size)
                )
                ink = total / (255 * SAMPLES * SAMPLES) * self.reveal
                center = dot[y * FRAME + x] / 255 * self.hold
                # Composite over the shared dot, rounding half-coverage up.
                row[x * 4 + 3] = math.floor(255 * (ink + center - ink * center) + 0.5)
            rows.append(bytes(row))
        return rows


def render_frame(
    spec: ArtifactDotSpec, dot: bytes, phase: str, t: float
) -> list[bytes]:
    cairo = load_cairo()
    size = FRAME * SAMPLES
    data = create_string_buffer(size * size)
    surface = cairo.cairo_image_surface_create_for_data(
        data, 2, size, size, size
    )  # CAIRO_FORMAT_A8
    ctx = cairo.cairo_create(surface)
    try:
        frame = CairoFrame(ctx, spec)
        RENDERERS[spec.kind](frame, phase, t)
        if status := cairo.cairo_status(ctx):
            raise RuntimeError(
                f"Cannot rasterize {spec.kind} {phase} at {t}: Cairo status {status}"
            )
        cairo.cairo_surface_flush(surface)
        return frame.rgba_rows(data.raw, dot)
    finally:
        cairo.cairo_destroy(ctx)
        cairo.cairo_surface_destroy(surface)


# ---------------------------------------------------------------------------
# 1. Docs: rounded quill, drawn in the Agent Window's 20px icon grid.
# ---------------------------------------------------------------------------


def _quill_path(period: int) -> list[tuple[float, float, float]]:
    # (frame, x, y) of the pen gesture in the 48px strip. The last arc lifts
    # the nib back to its starting point before the next line.
    keys = [
        (0, 6.2, 39.15),
        (5, 5, 41.82),
        (7, 5.35, 42.06),
        (14, 8.35, 39.04),
        (18, 7.82, 41.52),
        (24, 10.43, 39.68),
        (27.9, 10.09, 41.68),
        (35, 12.66, 39.87),
        (38, 12.43, 40.89),
        (44, 13.69, 39.74),
        (51, 10.43, 37.07),
        (57, 7.19, 37.54),
    ]
    # Extend both ends so the cubic tangents agree across the loop seam.
    knots = [(keys[-1][0] - period, *keys[-1][1:]), *keys]
    knots.extend((t + period, x, y) for t, x, y in keys[:2])

    def sample(t: int, axis: int) -> float:
        i = next(i for i in range(1, len(keys) + 1) if knots[i + 1][0] > t)
        p, a, b, q = knots[i - 1 : i + 3]
        width = b[0] - a[0]
        u = (t - a[0]) / width
        m = (b[axis] - p[axis]) * width / (b[0] - p[0])
        n = (q[axis] - a[axis]) * width / (q[0] - a[0])
        return lerp(a[axis], b[axis], smoothstep(u)) + u * (1 - u) * (
            (1 - u) * m - u * n
        )

    def smooth_axis(axis: int) -> list[float]:
        values = [sample(i, axis) for i in range(period)]
        return [
            sum(w * values[(i + j - 2) % period] for j, w in enumerate((1, 4, 6, 4, 1)))
            / 16
            for i in range(period)
        ]

    xs, ys = smooth_axis(1), smooth_axis(2)
    poses = []
    for i, (x, y) in enumerate(zip(xs, ys)):
        # The plume trails the pen by a few frames. Only the pose changes,
        # keeping the 1.25px stroke and the gap at the root steady.
        dx = 0.281 * (x - 9.21) + 0.028 * (xs[i - 3] - 9.21)
        dy = 0.333 * (y - 39.71) + 0.034 * (ys[i - 3] - 39.71)
        angle = -0.006 * (x - 9.21) - 0.002 * (y - 39.71)
        angle += 0.005 * (xs[i - 3] - x) + 0.002 * (xs[i - 5] - xs[i - 3])
        poses.append((dx, dy, angle))
    return poses


@cache
def quill_poses(period: int) -> list[tuple[float, float, float]]:
    # Map playback frames to positions along the pen path. Repeated positions
    # pause at the end of the line and again with the nib lifted.
    path = _quill_path(period)
    timing = [
        (0, 0),
        (6, 6.2),
        (12, 14),
        (16, 18.4),
        (21, 24.3),
        (25, 28.2),
        (31, 35.1),
        (34, 38.6),
        (38, 44),
        (40, 44),
        (48, 52),
        (52, 52),
        (period, period),
    ]
    poses = []
    for (start, p), (end, q) in zip(timing, timing[1:]):
        for frame in range(start, end):
            u = (frame - start) / (end - start)
            progress = lerp(u, smoothstep(u), 0.42 if start < 38 else 0.88)
            target = lerp(p, q, progress)
            left = int(target)
            x, y, angle = (
                lerp(a, b, target - left)
                for a, b in zip(path[left], path[(left + 1) % period])
            )
            lift = smoothstep((frame - 40) / 8) * (1 - smoothstep((frame - 52) / 10))
            pressure = (
                pulse_window(frame, 6, 4)
                + pulse_window(frame, 16, 3.5)
                + pulse_window(frame, 25, 3.5)
            )
            poses.append(
                (
                    x,
                    y - 0.24 * lift + 0.105 * pressure,
                    angle + 0.022 * lift - 0.006 * pressure,
                )
            )
    return poses


def render_docs(f: CairoFrame, phase: str, t: float) -> None:
    poses = quill_poses(f.spec.loop)
    x, y, angle = poses[round(t * f.spec.loop)] if phase == "loop" else poses[0]
    progress = 1.0 if phase == "loop" else (t if phase == "enter" else 1.0 - t)
    f.reveal = smoothstep((progress - 0.03) / 0.55)
    f.hold = 1 - smoothstep((progress - 0.15) / 0.47)
    k = smoothstep(progress)
    cairo, ctx = f.cairo, f.ctx
    cairo.cairo_scale(ctx, FRAME / 20, FRAME / 20)
    cairo.cairo_translate(ctx, 10 + k * x, 10 + k * y)
    cairo.cairo_rotate(ctx, angle * k + (1 - k) * 0.135)
    scale = 0.05 + 0.95 * k
    cairo.cairo_scale(ctx, scale, scale)
    cairo.cairo_translate(ctx, -10, -10)
    cairo.cairo_move_to(ctx, 3, 17.08)
    cairo.cairo_curve_to(ctx, 5.51, 13.35, 8.22, 10.47, 11.16, 8.13)
    cairo.cairo_move_to(ctx, 5.12, 10.9)
    cairo.cairo_curve_to(ctx, 5.25, 8.71, 6.46, 6.87, 8.31, 5.59)
    cairo.cairo_curve_to(ctx, 10.92, 3.79, 13.38, 3.63, 15.18, 3.076)
    cairo.cairo_curve_to(ctx, 15.472, 2.986, 15.75, 2.94, 15.99, 2.94)
    cairo.cairo_curve_to(ctx, 16.498, 2.94, 16.91, 3.352, 16.91, 3.86)
    cairo.cairo_curve_to(ctx, 16.91, 6.12, 14.636, 7.45, 13.462, 8.194)
    cairo.cairo_curve_to(ctx, 13.212, 8.353, 13.06, 8.629, 13.06, 8.925)
    cairo.cairo_curve_to(ctx, 13.06, 9.459, 13.539, 9.866, 14.066, 9.778)
    cairo.cairo_line_to(ctx, 14.271, 9.744)
    cairo.cairo_curve_to(ctx, 14.763, 9.663, 15.21, 10.042, 15.21, 10.541)
    cairo.cairo_curve_to(ctx, 15.21, 10.731, 15.143, 10.915, 15.02, 11.061)
    cairo.cairo_curve_to(ctx, 13.423, 12.957, 9.5, 13.57, 5.39, 13.89)
    f.stroke(1.25)


# ---------------------------------------------------------------------------
# 2. Sheet: 圆点排列成 3x3 网格，逐格填充 (16 + 54 + 14 = 84 frames)
# ---------------------------------------------------------------------------


def render_sheet(f: CairoFrame, phase: str, t: float) -> None:
    coords = (11.0, 24.0, 37.0)
    cells = [(cx, cy) for cy in coords for cx in coords]
    seed_r = 2.05
    full_h = 4.35
    full_r = 1.75

    if phase in ("enter", "exit"):
        e = smootherstep(t if phase == "enter" else 1.0 - t)
        r = lerp(BASE_DOT_RADIUS, seed_r, e)
        points = [(lerp(CENTER, cx, e), lerp(CENTER, cy, e)) for cx, cy in cells]
        f.join_dots(points, r, 3.8 * math.sin(math.pi * e))
        for cx, cy in points:
            f.circle(cx, cy, r)
        return

    # Fill one row every nine frames. Only the last cell rebounds, then the
    # full grid holds for frames 32–37 before clearing along the diagonals.
    frame = t * f.spec.loop
    for index, (cx, cy) in enumerate(cells):
        row, col = divmod(index, len(coords))
        start = 9 * row + 1.5 * col
        fill = smootherstep((frame - start) / 5.5)
        clear = smoothstep((frame - 37 - 2.15 * (row + col)) / 6.5)
        filled = fill * (1 - clear)
        pop = 1.0
        if index == len(cells) - 1:
            pop += 0.155 * pulse_window(frame, 27, 3) - 0.041 * pulse_window(
                frame, 30, 2
            )
        half = lerp(seed_r, full_h, filled) * pop
        f.round_box(cx, cy, half, half, lerp(seed_r, full_r, filled) * pop)


# ---------------------------------------------------------------------------
# 3. Data: 圆点升降形成 3 根圆角粗柱状图 (16 + 54 + 14 = 84 frames)
# ---------------------------------------------------------------------------


def render_data(f: CairoFrame, phase: str, t: float) -> None:
    xs = (11.5, 24.0, 36.5)
    base_y = 39.5
    bar_r = 3.85  # 7.7 px wide bold rounded bars, 4.8 px clean gutters
    heights = ((13.0, 22.5, 31.5), (29.0, 14.5, 21.0), (18.5, 32.0, 13.5))

    if phase in ("enter", "exit"):
        e = smootherstep(t if phase == "enter" else 1.0 - t)
        split = smootherstep(e / 0.6)
        grow = smootherstep((e - 0.32) / 0.68)
        bot = lerp(CENTER, base_y - bar_r, split)
        rr = lerp(BASE_DOT_RADIUS, bar_r, split)
        points = [(lerp(CENTER, bx, split), bot) for bx in xs]
        f.join_dots(points, rr, 6.2 * math.sin(math.pi * e))
        for (cx, _), target_h in zip(points, heights[0]):
            top = bot - (target_h - bar_r * 2.0) * grow
            f.capsule(cx, bot, cx, top, rr)
        return

    # Stagger the three bars and settle at the next height before each beat.
    beat, frame = divmod(round(t * f.spec.loop), f.spec.loop // len(heights))
    for i, bx in enumerate(xs):
        start = heights[beat][i]
        end = heights[(beat + 1) % len(heights)][i]
        local = frame - i * 1.75
        h = lerp(start, end, smoothstep(local / 9))
        h += (end - start) * (
            0.06 * pulse_window(local, 9, 3) - 0.012 * pulse_window(local, 11.5, 1.5)
        )
        f.capsule(bx, base_y - bar_r, bx, base_y - h + bar_r, bar_r)


# ---------------------------------------------------------------------------
# 4. Slides: 投影幕展开，标题页和图表页依次切换 (16 + 56 + 14 = 86 frames)
# ---------------------------------------------------------------------------


def _draw_slide_page(f: CairoFrame, t: float) -> None:
    # Each page crosses the screen in half a loop. Both seams leave it clear.
    page, frame = divmod(round(f.spec.loop * t), f.spec.loop // 2)

    def page_center(delay: int) -> float:
        incoming = (1 - clamp((frame - delay) / 7.5)) ** 2
        settle = 0.85 * pulse_window(frame, 7 + delay, 3)
        outgoing = clamp((frame - 20) / 7) ** 2
        return CENTER + 21 * (incoming - outgoing) - settle

    cx = page_center(0)
    if page == 0:
        f.capsule(cx - 7.5, 16.5, cx + 7.5, 16.5, 1.9)
        subtitle = page_center(1)
        f.capsule(subtitle - 7.5, 23.5, subtitle + 1.0, 23.5, 1.7)
    else:
        for i, height in enumerate((6.5, 10.0, 14.0)):
            local = frame - 2 * i
            h = height * smoothstep(local / 7) + 0.55 * pulse_window(local, 7, 2)
            f.round_box(cx + (i - 1) * 7.5, 27.0 - h / 2, 2.1, h / 2, 1.3)


def render_slides(f: CairoFrame, phase: str, t: float) -> None:
    if phase == "loop":
        # Keep a gap between moving content and the stationary screen frame.
        with f.clip(CENTER - 10.8, 0, 21.6, FRAME):
            _draw_slide_page(f, t)
        rail = drop = legs = 1.0
    else:
        u = t if phase == "enter" else 1.0 - t
        rail = smoothstep(u / 0.55)
        drop = smootherstep((u - 0.24) / 0.60)
        legs = smoothstep((u - 0.62) / 0.38)

    # The dot extends into the top rail, then the screen unfurls below it.
    top = lerp(CENTER, 8.0, rail)
    span = 19.0 * rail
    f.capsule(CENTER - span, top, CENTER + span, top, lerp(BASE_DOT_RADIUS, 1.9, rail))
    if drop > 0:
        height = 24.0 * drop
        with f.clip(0, top, FRAME, FRAME - top):
            f.round_box(CENTER, top, 15.5 * rail, height, 5.5, stroke=3.3)
        bottom = top + height
        for side in (-1, 1):
            f.capsule(
                CENTER, bottom, CENTER + side * 8.0 * legs, bottom + 9.0 * legs, 1.65
            )


# ---------------------------------------------------------------------------
# 5. Design: 调色盘轻摆，三颗颜料点依次起伏 (16 + 60 + 14 = 90 frames)
# ---------------------------------------------------------------------------


def render_design(f: CairoFrame, phase: str, t: float) -> None:
    # Both exit seams and the reduced-motion frame show the full, level palette.
    if phase == "loop":
        scale = 1.0
        half, frame = divmod(round(t * f.spec.loop), f.spec.loop // 2)
        direction = 1 if half == 0 else -1
        swing = smoothstep(frame / 12) * (1 - smoothstep((frame - 14) / 10))
        angle = direction * (0.215 * swing - 0.022 * pulse_window(frame, 25, 3))
    else:
        scale = smootherstep(t if phase == "enter" else 1.0 - t)
        angle = -0.4 * (1.0 - scale)
        half = frame = 0

    # Fill the center while the stroke is wider than the palette.
    if scale < 0.15:
        f.circle(CENTER, CENTER, BASE_DOT_RADIUS)
    if scale == 0:
        return
    cairo, ctx = f.cairo, f.ctx
    cairo.cairo_translate(ctx, CENTER, CENTER)
    cairo.cairo_rotate(ctx, angle)
    cairo.cairo_scale(ctx, scale, scale)

    # Widen the thumb recess of the design icon so it stays open at chat size.
    cairo.cairo_move_to(ctx, 0, 17)
    cairo.cairo_curve_to(ctx, -10.5, 17, -18, 10, -18, 0.5)
    cairo.cairo_curve_to(ctx, -18, -9.5, -9.5, -17, 0.5, -17)
    cairo.cairo_curve_to(ctx, 10, -17, 18, -11, 18, -4)
    cairo.cairo_curve_to(ctx, 18, 3.5, 6, 0, 7.5, 9)
    cairo.cairo_curve_to(ctx, 8.5, 14.5, 5.5, 17, 0, 17)
    cairo.cairo_close_path(ctx)
    f.stroke(2 * lerp(BASE_DOT_RADIUS, 1.7, scale) / scale)

    # Reverse the wave of paint dots with the swing of the palette.
    for i, (x, y) in enumerate(((-9.0, 1.5), (-3.5, -8.0), (7.5, -6.5))):
        local = frame - (i if half == 0 else 2 - i) * 7
        dip = pulse_window(local, 3, 3)
        lift = pulse_window(local, 7, 4)
        settle = pulse_window(local, 11, 2)
        reveal = smoothstep((scale - 0.38 - i * 0.10) / 0.40)
        radius = 3.1 - 1.55 * dip + 1.02 * lift - 0.19 * settle
        f.circle(
            x, y + 1.25 * dip - 0.83 * lift + 0.22 * settle, radius * reveal / scale
        )


# ---------------------------------------------------------------------------
# 6. Whiteboard: 圆点分散成节点，再相互连接 (16 + 58 + 14 = 88 frames)
# ---------------------------------------------------------------------------


def render_whiteboard(f: CairoFrame, phase: str, t: float) -> None:
    nodes = (
        (11.5, 14.5),  # A
        (36.5, 17.5),  # B
        (21.0, 36.5),  # C
    )
    node_r = 4.85

    if phase in ("enter", "exit"):
        e = smootherstep(t if phase == "enter" else 1.0 - t)
        rr = lerp(BASE_DOT_RADIUS, node_r, e)
        points = [(lerp(CENTER, nx, e), lerp(CENTER, ny, e)) for nx, ny in nodes]
        f.join_dots(points, rr, 6.5 * math.sin(math.pi * e))
        for nx, ny in points:
            f.circle(nx, ny, rr)
        return

    # Closing the third edge briefly expands the triangle about its centroid.
    frame = t * f.spec.loop
    scale = (
        1
        - 0.022 * pulse_window(frame, 27, 2.5)
        + 0.062 * pulse_window(frame, 30.5, 3.2)
        - 0.013 * pulse_window(frame, 34, 2)
    )
    cx, cy = 23.0, 22.8333
    points = [(lerp(cx, x, scale), lerp(cy, y, scale)) for x, y in nodes]
    for i, (ax, ay) in enumerate(points):
        bx, by = points[(i + 1) % len(points)]
        grow = smoothstep((frame - (1 + 10 * i)) / 9)
        retract = smoothstep((frame - (40 + 3.5 * i)) / 8.5)
        if grow > retract:
            f.capsule(
                lerp(ax, bx, retract),
                lerp(ay, by, retract),
                lerp(ax, bx, grow),
                lerp(ay, by, grow),
                1.85,
            )

    for (x, y), arrival in zip(points, (30, 10, 20)):
        pop = (0.19 if arrival == 30 else 0.115) * pulse_window(frame, arrival, 3.5)
        pop -= 0.028 * pulse_window(frame, arrival + 4, 2)
        f.circle(x, y, node_r * (1 + pop))


# ---------------------------------------------------------------------------
# 7. Motion: 圆点沿轨迹运动，形成关键帧 (16 + 56 + 14 = 86 frames)
# ---------------------------------------------------------------------------


def _motion_upper(s: float) -> tuple[float, float]:
    return quad_bezier((9.5, 31.5), (24.0, 2.5), (38.5, 31.5), s)


def _motion_lower(s: float) -> tuple[float, float]:
    return quad_bezier((38.5, 31.5), (24.0, 44.0), (9.5, 31.5), s)


def _motion_pos(frame: float) -> tuple[float, float]:
    # Two 12-frame flights up and down the arc, then a longer return.
    # Each of the three landings holds for four frames.
    if frame < 12:
        u = smoothstep(frame / 12)
        return _motion_upper(0.5 * u * (0.75 + 0.25 * u))
    if frame < 16:
        return _motion_upper(0.5)
    if frame < 28:
        u = smoothstep((28 - frame) / 12)
        return _motion_upper(1 - 0.5 * u * (0.75 + 0.25 * u))
    if frame < 32:
        return _motion_upper(1)
    return _motion_lower(smootherstep((frame - 32) / 20))


def render_motion(f: CairoFrame, phase: str, t: float) -> None:
    keyframes = (
        _motion_upper(0.0),  # left ◆ (9.5, 31.5)
        _motion_upper(0.5),  # apex ◆ (24.0, 17.0)
        _motion_upper(1.0),  # right ◆ (38.5, 31.5)
    )

    if phase in ("enter", "exit"):
        e = smootherstep(t if phase == "enter" else 1.0 - t)
        rad = lerp(BASE_DOT_RADIUS, 3.9, e)
        points = [(lerp(CENTER, kx, e), lerp(CENTER, ky, e)) for kx, ky in keyframes]
        f.join_dots(points, rad, 4.2 * math.sin(math.pi * e))
        for kx, ky in points:
            f.diamond(kx, ky, rad, e)
        return

    # Give the diamond room to show through as the moving dot lands on it.
    period = f.spec.loop
    frame = t * period
    held = 0.0
    for (kx, ky), arrival in zip(keyframes, (52, 12, 28)):
        delta = (frame - arrival + period / 2) % period - period / 2
        contact = smoothstep((delta + 3.5) / 3.5) * (1 - smoothstep((delta - 4) / 3.5))
        held = max(held, contact)
        f.diamond(kx, ky, 3.6 + 1.65 * contact + 0.6 * pulse_window(delta, 0.5, 2.5))

    for lag, radius in ((3.15, 2.2), (1.58, 3.35)):
        f.circle(*_motion_pos((frame - lag) % period), radius)
    f.circle(*_motion_pos(frame), 4.75 - 0.95 * held)


RENDERERS = {
    "docs": render_docs,
    "sheet": render_sheet,
    "data": render_data,
    "slides": render_slides,
    "design": render_design,
    "whiteboard": render_whiteboard,
    "motion": render_motion,
}


# ---------------------------------------------------------------------------
# Lossless WebP strips
# ---------------------------------------------------------------------------


def decode_strip(path: Path) -> list[bytes]:
    """Read a single column of 48px frames as RGBA rows."""
    pam = subprocess.check_output(["dwebp", "-quiet", str(path), "-pam", "-o", "-"])
    header, _, pixels = pam.partition(b"ENDHDR\n")
    stride = FRAME * 4
    if (
        f"WIDTH {FRAME}".encode() not in header.splitlines()
        or b"DEPTH 4" not in header.splitlines()
        or not pixels
        or len(pixels) % (FRAME * stride)
    ):
        raise ValueError(f"Invalid RGBA sprite strip: {path}")
    return [pixels[i : i + stride] for i in range(0, len(pixels), stride)]


def encode_png(width: int, height: int, rgba_rows: list[bytes]) -> bytes:
    def chunk(tag: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(tag + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)

    raw = b"".join(b"\x00" + row for row in rgba_rows)
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", ihdr)
        + chunk(b"IDAT", zlib.compress(raw, level=6))
        + chunk(b"IEND", b"")
    )


def encode_webp_lossless(width: int, height: int, rgba_rows: list[bytes]) -> bytes:
    png_bytes = encode_png(width, height, rgba_rows)
    with tempfile.TemporaryDirectory(prefix="ash-artifact-dot-") as tmp:
        in_path = Path(tmp) / "strip.png"
        out_path = Path(tmp) / "strip.webp"
        in_path.write_bytes(png_bytes)
        subprocess.run(
            [
                "cwebp",
                "-quiet",
                "-lossless",
                "-z",
                "9",
                str(in_path),
                "-o",
                str(out_path),
            ],
            check=True,
        )
        return out_path.read_bytes()


def build_artifact_strip(job: tuple[ArtifactDotSpec, list[bytes]]) -> tuple[str, bytes]:
    spec, canonical_dot_rows = job
    dot = b"".join(canonical_dot_rows)[3::4]
    all_rows: list[bytes] = []

    # Enter: frame 0 is exact canonical center dot; last frame lands 1 frame before loop[0].
    for i in range(spec.enter):
        if i == 0:
            all_rows.extend(canonical_dot_rows)
        else:
            all_rows.extend(render_frame(spec, dot, "enter", i / spec.enter))

    # Loop: strictly periodic on [0, 1).
    for i in range(spec.loop):
        all_rows.extend(render_frame(spec, dot, "loop", i / spec.loop))

    # Exit: frame 0 is 1 step away from loop[0]; final frame is exact canonical center dot.
    for i in range(spec.exit):
        if i == spec.exit - 1:
            all_rows.extend(canonical_dot_rows)
        else:
            all_rows.extend(render_frame(spec, dot, "exit", (i + 1) / spec.exit))

    webp = encode_webp_lossless(FRAME, FRAME * spec.total_frames, all_rows)
    return f"{spec.kind}.webp", webp


def write_contact_sheet(sprite_dir: Path, out_png: Path) -> None:
    """Render an annotated 7-row contact sheet (48px + actual 18px) for visual inspection."""
    samples_per_row = 10
    cell_48 = 64
    cell_18 = 26
    pad = 8
    label_w = 12
    w = label_w + samples_per_row * (cell_48 + pad) + pad
    row_h = cell_48 + cell_18 + pad
    h = len(ARTIFACT_SPECS) * (row_h + pad) + pad
    canvas = bytearray([250, 249, 246, 255] * (w * h))

    def fill_rect(
        x0: int, y0: int, rw: int, rh: int, rgb: tuple[int, int, int]
    ) -> None:
        px = bytes([rgb[0], rgb[1], rgb[2], 255])
        for y in range(y0, y0 + rh):
            base = (y * w + x0) * 4
            canvas[base : base + rw * 4] = px * rw

    def blit_frame(
        src_rows: list[bytes],
        frame_idx: int,
        ox: int,
        oy: int,
        size: int,
        ink: tuple[int, int, int],
    ) -> None:
        for dy in range(size):
            sy0 = dy * FRAME / size
            sy1 = (dy + 1) * FRAME / size
            iy0 = int(math.floor(sy0))
            iy1 = min(FRAME - 1, int(math.floor(sy1)))
            for dx in range(size):
                sx0 = dx * FRAME / size
                sx1 = (dx + 1) * FRAME / size
                ix0 = int(math.floor(sx0))
                ix1 = min(FRAME - 1, int(math.floor(sx1)))
                total = 0.0
                weight = 0.0
                for iy in range(iy0, iy1 + 1):
                    wy = min(iy + 1, sy1) - max(iy, sy0)
                    if wy <= 0:
                        continue
                    row = src_rows[frame_idx * FRAME + iy]
                    for ix in range(ix0, ix1 + 1):
                        wx = min(ix + 1, sx1) - max(ix, sx0)
                        if wx <= 0:
                            continue
                        area = wx * wy
                        total += (row[ix * 4 + 3] / 255.0) * area
                        weight += area
                a = total / weight if weight > 0 else 0.0
                if a <= 0.0:
                    continue
                idx = ((oy + dy) * w + (ox + dx)) * 4
                for channel, value in enumerate(ink):
                    canvas[idx + channel] = round(
                        value * a + canvas[idx + channel] * (1.0 - a)
                    )

    # Default light-theme icon colors for the offline preview only. WebP strips are untinted.
    preview_inks = {
        "docs": (0, 95, 184),
        "sheet": (12, 117, 58),
        "data": (161, 38, 13),
        "slides": (166, 91, 0),
        "design": (101, 45, 144),
        "whiteboard": (137, 85, 3),
        "motion": (8, 110, 100),
    }
    for r_idx, spec in enumerate(ARTIFACT_SPECS):
        rows = decode_strip(sprite_dir / f"{spec.kind}.webp")
        ink = preview_inks[spec.kind]
        e, lp, ex = spec.enter, spec.loop, spec.exit
        picks = [
            0,
            e // 2,
            e,
            e + int(lp * 0.16),
            e + int(lp * 0.34),
            e + int(lp * 0.50),
            e + int(lp * 0.68),
            e + int(lp * 0.85),
            e + lp + ex // 2,
            e + lp + ex - 1,
        ]
        oy = pad + r_idx * (row_h + pad)
        for c_idx, f_idx in enumerate(picks):
            ox = label_w + pad + c_idx * (cell_48 + pad)
            fill_rect(ox, oy, cell_48, cell_48, (242, 239, 233))
            blit_frame(
                rows, f_idx, ox + (cell_48 - 48) // 2, oy + (cell_48 - 48) // 2, 48, ink
            )
            oy18 = oy + cell_48 + 4
            ox18 = ox + (cell_48 - cell_18) // 2
            fill_rect(ox18, oy18, cell_18, cell_18, (242, 239, 233))
            blit_frame(
                rows,
                f_idx,
                ox18 + (cell_18 - 18) // 2,
                oy18 + (cell_18 - 18) // 2,
                18,
                ink,
            )

    out_png.parent.mkdir(parents=True, exist_ok=True)
    out_png.write_bytes(
        encode_png(w, h, [bytes(canvas[y * w * 4 : (y + 1) * w * 4]) for y in range(h)])
    )


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Generate Ash's 7 native Artifact 30 FPS WebP dot strips."
    )
    parser.add_argument("--out", type=Path, default=OUTPUT_DIR)
    parser.add_argument(
        "--check",
        action="store_true",
        help="Verify committed .webp files match generated bytes",
    )
    parser.add_argument(
        "--sheet",
        type=Path,
        default=None,
        help="Write a visual 48px + 18px contact sheet PNG",
    )
    args = parser.parse_args()

    canonical_dot = decode_strip(WORKING_STRIP)[:FRAME]
    jobs = [(spec, canonical_dot) for spec in ARTIFACT_SPECS]
    workers = max(1, min(os.cpu_count() or 4, 7))
    with ProcessPoolExecutor(max_workers=workers) as pool:
        results = list(pool.map(build_artifact_strip, jobs))

    out_dir: Path = args.out
    if not args.check:
        out_dir.mkdir(parents=True, exist_ok=True)

    total = 0
    mismatches: list[str] = []
    for filename, webp in results:
        total += len(webp)
        target = out_dir / filename
        if args.check:
            if not target.exists() or target.read_bytes() != webp:
                mismatches.append(filename)
        else:
            target.write_bytes(webp)

    if args.check:
        if mismatches:
            print(f"Out-of-date artifact dot strips: {', '.join(mismatches)}")
            return 1
        print(
            f"Verified {len(results)} artifact dot WebP strips ({total:,} bytes total)."
        )
        return 0

    print(
        f"Generated {len(results)} artifact dot WebP strips into {out_dir} ({total:,} bytes total)."
    )
    if args.sheet:
        write_contact_sheet(out_dir, args.sheet)
        print(f"Wrote contact sheet to {args.sheet}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
