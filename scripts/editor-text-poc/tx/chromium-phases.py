"""Join Ash revision or VS Code stroke marks with Chromium's animation and compositor frame identities."""

import argparse
from bisect import bisect_left, bisect_right
import gzip
from math import ceil
import json
import sys
from pathlib import Path
from statistics import median


def one(items):
    values = list(items)
    if len(values) != 1:
        raise ValueError(f"expected one event, found {len(values)}")
    return values[0]


def spans(events, name):
    active = {}
    for event in events:
        if event["name"] != name or event["ph"] not in ("b", "e"):
            continue
        track = event["id2"]["local"]
        if event["ph"] == "b":
            active[track] = event
        elif event["ph"] == "e" and track in active:
            yield active.pop(track), event["ts"]


def analyze(events, version, pixel, display, elapsed):
    submit = one(e for e in events if e["name"] == f"ash-submit-{version}")
    ts = submit["ts"]
    done = one(e for e in events if e["name"] == f"ash-done-{version}")
    animation, _ = one(
        (a, end) for a, end in spans(events, "AnimationFrame") if a["ts"] <= ts <= end
    )
    frame = animation["args"]["animation_frame_timing_info"]["begin_frame_id"]
    feedback = one(
        e
        for e in events
        if e["name"] == "AnimationFrame::Presentation"
        and e["args"]["id"] == animation["args"]["id"]
    )
    present = feedback["ts"]

    def matches(event):
        info = event["args"]["frame_reporter"]
        return (
            info["frame_sequence"] == frame["sequence_number"]
            and info["frame_source"] == frame["source_id"]
        )

    # A compositor-only fork may share the frame ID and feedback timestamp.
    # Only the track with the main-thread Commit can carry this editor edit.
    candidates = [
        a
        for a, end in spans(events, "PipelineReporter")
        if end == present and matches(a)
    ]
    reporter = one(
        a
        for a in candidates
        if any(
            e["name"] == "Commit"
            and e["ph"] == "b"
            and e.get("id2") == a["id2"]
            and ts <= e["ts"] <= present
            for e in events
        )
    )
    track = reporter["id2"]
    stages = [
        e
        for e in events
        if e.get("id2") == track and reporter["ts"] <= e["ts"] <= present
    ]

    def point(name, phase="b"):
        return one(e["ts"] for e in stages if e["name"] == name and e["ph"] == phase)

    commit = point("Commit")
    activation = point("Activation")
    compositor = point("SubmitCompositorFrameToPresentationCompositorFrame")
    received = point("SubmitToReceiveCompositorFrame", "e")
    swap_end = point("SwapEndToPresentationCompositorFrame")
    if not ts <= commit <= activation <= compositor <= received <= swap_end <= present:
        raise ValueError("invalid stage order")
    main = [e for e in events if e["tid"] == submit["tid"] and ts <= e["ts"] < commit]
    style = sum(
        e["dur"]
        for e in main
        if e["name"] in ("Layout", "UpdateLayoutTree") and e["ph"] == "X"
    )
    handlers = [
        e
        for e in events
        if e["name"] == "WebFrameWidgetImpl::HandleInputEvent"
        and e["tid"] == submit["tid"]
        and e["ts"] <= ts <= e["ts"] + e["dur"]
    ]
    tail = max((e["ts"] + e["dur"] - ts for e in handlers), default=0)
    ca = [
        e
        for e in display
        if e["name"] == "CommitPresentedFrameToCA"
        and received <= e["ts"] <= swap_end
        and "now_to_display" in e["args"]
    ]
    forecast = {}
    if len(ca) == 1:
        predicted = ca[0]["ts"] + ca[0]["args"]["now_to_display"]
        forecast = dict(
            predictedWait=(predicted - swap_end) / 1000,
            feedbackError=(present - predicted) / 1000,
        )
    raf = any(
        e["name"] == "FireAnimationFrame" and e["ts"] <= ts <= e["ts"] + e.get("dur", 0)
        for e in events
        if e["tid"] == submit["tid"]
    )
    input_ts = ts - elapsed * 1000
    waits = [
        e["ts"]
        for e in events
        if min(input_ts, reporter["ts"]) <= e["ts"] < compositor
        if e["name"] == "Graphics.Pipeline"
        and e["ph"] == "X"
        and e["args"]["chrome_graphics_pipeline"].get("frame_skipped_reason")
        == "SKIPPED_REASON_WAITING_ON_MAIN"
    ]
    waiting = [t for t in waits if t >= reporter["ts"]]
    # A MISSED argument may just replay the last tick after idle. Keep it
    # separate from skipped compositor work and from crossing a deadline.
    starts = [
        e
        for e in events
        if e["name"] == "Scheduler::BeginFrame"
        and e["args"]["args"]["sequence_number"] == frame["sequence_number"]
    ]
    cycle = {}
    if len(starts) == 1 and starts[0]["args"]["args"]["interval_us"] > 0:
        args = starts[0]["args"]["args"]
        base, period = args["frame_time_us"], args["interval_us"]
        callbacks = [
            e["ts"]
            for e in events
            if e["name"] == "FireAnimationFrame"
            and e["tid"] == submit["tid"]
            and input_ts <= e["ts"] <= commit
        ]
        # Offsets are relative to the assigned frame, not estimates of
        # sequence IDs. Idle periods can have no dispatched BeginFrame.
        cycle = dict(
            beginUs=base,
            intervalUs=period,
            replay=args["subtype"] == "MISSED",
            dispatchPhase=(starts[0]["ts"] - base) / 1000,
            inputPhase=(input_ts - base) / 1000,
            submitPhase=(ts - base) / 1000,
            inputSlot=int((input_ts - base) // period),
            submitSlot=(ts - base) // period,
            compositorSlot=(compositor - base) // period,
            deadlineSlack=(args["deadline_us"] - ts) / 1000,
            compositorSlack=(args["deadline_us"] - compositor) / 1000,
            pastDeadline=ts > args["deadline_us"],
            feedbackPeriods=(present - input_ts) / period,
            **({"firstRaf": (min(callbacks) - input_ts) / 1000} if callbacks else {}),
        )
    return dict(
        **cycle,
        inputWaiting=sum(t >= input_ts for t in waits),
        inputToSubmit=elapsed,
        version=version,
        sequence=frame["sequence_number"],
        feedbackSequence=feedback["args"]["begin_frame_id"]["sequence_number"],
        callback=(done["ts"] - ts) / 1000,
        styleLayout=style / 1000,
        commit=(commit - ts) / 1000,
        activation=(activation - ts) / 1000,
        compositor=(compositor - ts) / 1000,
        received=(received - ts) / 1000,
        swapEnd=(swap_end - ts) / 1000,
        feedback=(present - ts) / 1000,
        handlerTail=tail / 1000,
        inputToFeedback=elapsed + (present - ts) / 1000,
        inRaf=raf,
        **forecast,
        waitingOnMain=len(waiting),
        waitingAfterSubmit=sum(t >= ts for t in waiting),
        swapToFeedback=(present - swap_end) / 1000,
        **(
            {"match": pixel["ms"] - pixel["submit"], "inputToMatch": pixel["ms"]}
            if pixel
            else {}
        ),
    )


def report(path, label, file, no_capture, count):
    prefix = path / f"{label}-{file['n']}"
    pixels = (
        None
        if no_capture
        else json.loads(path.joinpath(prefix.name + "-pixels.json").read_text())
    )
    if len(file["edits"]) != count:
        raise ValueError("invalid sample count")
    if not label.startswith("vs") and (
        not file["state"]["accurate"]
        or file["state"]["rust"] != label.startswith("rust")
    ):
        raise ValueError("invalid Desktop sample")
    versions = [edit["version"] for edit in file["edits"]]
    if versions != list(range(versions[0], versions[0] + count)):
        raise ValueError("nonconsecutive document revisions")
    if pixels is not None and (pixels["missing"] or len(pixels["rows"]) != count):
        raise ValueError("incomplete pixel matches")
    with gzip.open(prefix.with_suffix(".json.gz")) as stream:
        events = json.load(stream)["traceEvents"]
    display = [e for e in events if e["name"] == "CommitPresentedFrameToCA"]
    # Display link callbacks can be absent during idle. Use only consecutive
    # ticks on the same GPU thread, without the callback dispatch delay.
    ticks = {}
    for event in events:
        if event["name"] == "OnVSyncPresentation" and event["args"].get(
            "callback_timebase_to_display"
        ):
            args = event["args"]
            ticks.setdefault((event["pid"], event["tid"]), []).append(
                event["ts"]
                - args["callback_delay"]
                + args["callback_timebase_to_display"]
            )
    intervals = []
    for times in ticks.values():
        times.sort()
        intervals.extend(b - a for a, b in zip(times, times[1:]) if b > a)
    pid = one({e["pid"] for e in events if e["name"].startswith("ash-submit-")})
    names = {
        "AnimationFrame",
        "AnimationFrame::Presentation",
        "PipelineReporter",
        "Commit",
        "Activation",
        "Scheduler::BeginFrame",
        "SubmitCompositorFrameToPresentationCompositorFrame",
        "SubmitToReceiveCompositorFrame",
        "SwapEndToPresentationCompositorFrame",
        "Layout",
        "UpdateLayoutTree",
        "FireAnimationFrame",
        "Graphics.Pipeline",
        "WebFrameWidgetImpl::HandleInputEvent",
    }
    events = sorted(
        (
            e
            for e in events
            if e["pid"] == pid
            and (
                e["name"] in names or e["name"].startswith(("ash-submit-", "ash-done-"))
            )
        ),
        key=lambda e: e["ts"],
    )
    timestamps = [event["ts"] for event in events]
    marks = {}
    for event in events:
        if event["name"].startswith("ash-submit-"):
            if event["name"] in marks:
                raise ValueError("duplicate submit mark")
            marks[event["name"]] = event["ts"]
    rows, missing = [], []
    for index, edit in enumerate(file["edits"]):
        pixel = (
            one(p for p in pixels["rows"] if p["i"] == index + 2) if pixels else None
        )
        if pixel and pixel["submit"] != edit["submit"]:
            raise ValueError("stroke mismatch")
        try:
            # Restrict the usual join to nearby events. Retry on the entire
            # trace so a long stall never gets truncated by the search window.
            ts = marks[f"ash-submit-{edit['version']}"]
            nearby = events[
                bisect_left(timestamps, ts - 100000) : bisect_right(
                    timestamps, ts + 100000
                )
            ]
            try:
                row = analyze(nearby, edit["version"], pixel, display, edit["submit"])
            except ValueError:
                row = analyze(events, edit["version"], pixel, display, edit["submit"])
            rows.append(row)
        except ValueError as error:
            missing.append([edit["version"], str(error)])
    fields = sorted(
        {k for row in rows for k in row}
        - {"version", "sequence", "feedbackSequence", "beginUs"}
    )

    def percentiles(field):
        latency = sorted(row[field] for row in rows if field in row)
        if len(latency) != count:
            return None
        return dict(
            p50=median(latency),
            p95=latency[ceil(0.95 * count) - 1],
            p99=latency[ceil(0.99 * count) - 1],
        )

    return dict(
        inputToFeedbackMs=percentiles("inputToFeedback"),
        inputToMatchMs=percentiles("inputToMatch"),
        cycles=sum("beginUs" in r for r in rows),
        waitingKeys=sum(r["inputWaiting"] > 0 for r in rows),
        rafKeys=sum(r["inRaf"] for r in rows),
        displayPeriodMs=median(intervals) / 1000 if intervals else None,
        forecastMatches=sum("feedbackError" in row for row in rows),
        label=label,
        lines=file["n"],
        missing=missing,
        rows=rows,
        medians={
            field: median(row[field] for row in rows if field in row)
            for field in fields
        },
    )


parser = argparse.ArgumentParser()
parser.add_argument("directory", type=Path)
parser.add_argument("number", type=int)
parser.add_argument("--no-capture", action="store_true")
parser.add_argument("--vscode", action="store_true")
parser.add_argument("--require-cycles", action="store_true")
parser.add_argument("--count", type=int, default=14)
options = parser.parse_args()
if options.count < 1:
    parser.error("count must be positive")
directory, number = options.directory, options.number
reports = []
backends = ["vs"] if options.vscode else ["typescript", "rust"]
for backend in backends:
    label = backend + str(number)
    files = json.loads((directory / (label + ".json")).read_text())
    if backend == "vs":
        if files["errors"] or not files["product"]:
            raise ValueError("invalid VS Code run")
        files = files["samples"]
    if [file["n"] for file in files] != [6343, 201040]:
        raise ValueError("unexpected workload")
    for file in files:
        reports.append(
            report(directory, label, file, options.no_capture, options.count)
        )
print(json.dumps(reports, indent=2))
if len(reports) != 2 * len(backends) or any(report["missing"] for report in reports):
    sys.exit("incomplete trace, see missing revisions")
if options.require_cycles and any(r["cycles"] != options.count for r in reports):
    sys.exit("incomplete BeginFrame joins")
