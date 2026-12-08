#!/usr/bin/env python3
"""Compare two Desktop startup trace reports without hiding failed launches."""

from __future__ import annotations

import argparse
import json
import math
import re
from pathlib import Path
import statistics
import sys


COHORTS = ("fresh", "stopped", "reused", "ui-only")
CONDITIONS = (
    "platform",
    "architecture",
    "workbenchMode",
    "workspace",
    "credentialFixture",
    "readiness",
    "measurement",
    "cache",
    "profileState",
)
V2_CONDITIONS = ("osRelease", "cpuModel", "cpuCount", "milestoneClock")
V3_CONDITIONS = ("rendererClock",)
OPTIONAL_CONDITIONS = ("connectionClock", "cpuProfiles", "firstUse", "rustClock")
MAIN_STAGES = (
    ("acquire", "validated"),
    ("validated", "carrier-ready"),
    ("carrier-ready", "port-attached"),
    ("port-attached", "first-write"),
    ("first-write", "first-read"),
    ("first-read", "initialized"),
)
# Repeated instances of one phase are summed only within one process/connection.
# These scopes nest; rows must never be summed into a cross-process total.
RUST_STAGES = (
    ("carrier", "connection", "operation-lock"),
    ("carrier", "connection", "install-selection"),
    ("carrier", "connection", "executable-sha256"),
    ("carrier", "connection", "ensure-selected"),
    ("carrier", "connection", "daemon-probe"),
    ("carrier", "connection", "control-contract"),
    ("carrier", "connection", "connect-ready"),
    ("server", "probe", "directory-open"),
    ("server", "probe", "initialize"),
    ("server", "connection", "directory-open"),
    ("server", "connection", "initialize"),
    ("server", "connection", "managed-startup"),
)

STAGES = (
    ("launch-requested", "electron-launch-resolved"),
    ("electron-launch-resolved", "first-window"),
    ("first-window", "workbench-ready"),
)
RENDERER_STAGES = (
    ("response-end", "ash.desktop.open-start"),
    ("ash.desktop.contributions-start", "ash.desktop.contributions-ready"),
    ("ash.rendererApi.start", "ash.appServer.acquire-start"),
    ("ash.appServer.acquire-start", "ash.appServer.acquired"),
    ("ash.appServer.acquired", "ash.rendererApi.initialized"),
    ("ash.rendererApi.initialized", "ash.rendererApi.workspace-initialized"),
    ("ash.desktop.open-start", "ash.desktop.api-ready"),
    ("ash.desktop.api-ready", "ash.desktop.themes-ready"),
    ("ash.desktop.themes-ready", "ash.desktop.workspace-ready"),
    ("ash.desktop.workspace-ready", "ash.desktop.configuration-ready"),
    ("ash.workbench.constructor-start", "ash.workbench.services-ready"),
    ("ash.workbench.services-ready", "ash.workbench.shell-ready"),
    ("ash.workbench.shell-ready", "ash.workbench.views-restored"),
    ("ash.workbench.shell-ready", "ash.workbench.constructor-done"),
    ("ash.desktop.workbench-start", "ash.desktop.workbench-created"),
    ("ash.desktop.workbench-created", "ash.desktop.lifecycle-ready"),
)
REQUIRED_RENDERER_MARKS = (
    "ash.desktop.contributions-start",
    "ash.desktop.contributions-ready",
    "ash.desktop.open-start",
    "ash.rendererApi.start",
    "ash.appServer.acquire-start",
    "ash.appServer.acquired",
    "ash.desktop.api-ready",
    "ash.desktop.themes-ready",
    "ash.desktop.workspace-ready",
    "ash.desktop.configuration-ready",
    "ash.desktop.workbench-start",
    "ash.workbench.constructor-start",
    "ash.workbench.services-ready",
    "ash.workbench.shell-ready",
    "ash.workbench.views-restored",
    "ash.workbench.constructor-done",
    "ash.desktop.workbench-created",
    "ash.desktop.lifecycle-ready",
)
CONNECTED_RENDERER_MARKS = (
    "ash.rendererApi.initialized",
    "ash.rendererApi.workspace-initialized",
)


def validate(report: dict, label: str) -> dict[str, list[dict]]:
    if report.get("schemaVersion") not in (1, 2, 3):
        raise ValueError(f"{label}: unsupported schemaVersion")
    metadata = report.get("metadata")
    required = (
        CONDITIONS
        + (V2_CONDITIONS if report["schemaVersion"] >= 2 else ())
        + (V3_CONDITIONS if report["schemaVersion"] == 3 else ())
    )
    if not isinstance(metadata, dict) or any(key not in metadata for key in required):
        raise ValueError(f"{label}: missing measurement conditions")
    samples = report.get("samples")
    if not isinstance(samples, list):
        raise ValueError(f"{label}: missing samples")
    grouped: dict[str, list[dict]] = {cohort: [] for cohort in COHORTS}
    for sample in samples:
        if not isinstance(sample, dict) or sample.get("cohort") not in grouped:
            raise ValueError(f"{label}: invalid sample cohort")
        cohort = sample["cohort"]
        index = sample.get("index")
        ready = sample.get("readyMs")
        if (
            not isinstance(index, int)
            or isinstance(index, bool)
            or index < 0
            or (
                ready is not None
                and (
                    not isinstance(ready, (int, float))
                    or isinstance(ready, bool)
                    or ready < 0
                )
            )
        ):
            raise ValueError(f"{label}: invalid sample index or duration in {cohort}")
        if report["schemaVersion"] >= 2:
            milestones = sample.get("milestones")
            if not isinstance(milestones, list) or not milestones:
                raise ValueError(f"{label}: missing milestones in {cohort}[{index}]")
            previous = -1
            phases = set()
            for milestone in milestones:
                if not isinstance(milestone, dict):
                    raise ValueError(f"{label}: invalid milestone in {cohort}[{index}]")
                phase, elapsed = milestone.get("phase"), milestone.get("elapsedMs")
                if (
                    not isinstance(phase, str)
                    or phase in phases
                    or not isinstance(elapsed, (int, float))
                    or isinstance(elapsed, bool)
                    or elapsed < previous
                ):
                    raise ValueError(
                        f"{label}: invalid milestone order in {cohort}[{index}]"
                    )
                phases.add(phase)
                previous = elapsed
            if milestones[0] != {"phase": "launch-requested", "elapsedMs": 0}:
                raise ValueError(f"{label}: invalid launch origin in {cohort}[{index}]")
        if report["schemaVersion"] == 3 and not sample.get("error"):
            renderer = sample.get("renderer")
            if not isinstance(renderer, dict):
                raise ValueError(
                    f"{label}: missing renderer timings in {cohort}[{index}]"
                )
            response_end, marks = renderer.get("responseEndMs"), renderer.get("marks")
            if (
                not isinstance(response_end, (int, float))
                or isinstance(response_end, bool)
                or response_end < 0
                or not isinstance(marks, list)
            ):
                raise ValueError(
                    f"{label}: invalid renderer timings in {cohort}[{index}]"
                )
            names = set()
            for mark in marks:
                if (
                    not isinstance(mark, dict)
                    or not isinstance(mark.get("name"), str)
                    or mark["name"] in names
                    or not isinstance(mark.get("startTimeMs"), (int, float))
                    or isinstance(mark["startTimeMs"], bool)
                    or mark["startTimeMs"] < 0
                ):
                    raise ValueError(
                        f"{label}: invalid renderer mark in {cohort}[{index}]"
                    )
                names.add(mark["name"])
            required_marks = REQUIRED_RENDERER_MARKS + (
                CONNECTED_RENDERER_MARKS if cohort != "ui-only" else ()
            )
            if any(name not in names for name in required_marks):
                raise ValueError(f"{label}: missing renderer mark in {cohort}[{index}]")
        if not sample.get("error") and metadata.get("connectionClock"):
            main = sample.get("main")
            if not isinstance(main, list) or any(
                not isinstance(mark, dict)
                or not isinstance(mark.get("name"), str)
                or not isinstance(mark.get("startTimeMs"), (int, float))
                or isinstance(mark.get("startTimeMs"), bool)
                or mark["startTimeMs"] < 0
                or not isinstance(mark.get("detail"), dict)
                or not isinstance(mark["detail"].get("nonce"), str)
                for mark in main
            ):
                raise ValueError(f"{label}: invalid Main timings in {cohort}[{index}]")
        if not sample.get("error") and metadata.get("firstUse"):
            first_use = sample.get("firstUse")
            features = ("quickAccessMs",) + (
                ("editorMs",) if cohort != "ui-only" else ()
            )
            if not isinstance(first_use, dict) or any(
                not isinstance(first_use.get(feature), (int, float))
                or isinstance(first_use.get(feature), bool)
                or first_use[feature] < 0
                for feature in features
            ):
                raise ValueError(f"{label}: invalid first use in {cohort}[{index}]")
        grouped[cohort].append(sample)
    for cohort, cohort_samples in grouped.items():
        indexes = [sample["index"] for sample in cohort_samples]
        if not indexes or sorted(indexes) != list(range(len(indexes))):
            raise ValueError(
                f"{label}: missing or duplicate sample indexes in {cohort}"
            )
        cohort_samples.sort(key=lambda sample: sample["index"])
    return grouped


def valid(sample: dict, schema_version: int) -> bool:
    if sample.get("error") or sample.get("readyMs") is None:
        return False
    if schema_version >= 2:
        return any(mark["phase"] == "workbench-ready" for mark in sample["milestones"])
    return True


def median(values: list[float]) -> str:
    return f"{statistics.median(values):.1f}" if values else "—"


def stage_duration(sample: dict, start: str, end: str) -> float | None:
    marks = {mark["phase"]: mark["elapsedMs"] for mark in sample.get("milestones", [])}
    if start in marks and end in marks:
        return marks[end] - marks[start]
    return None


def renderer_stage_duration(sample: dict, start: str, end: str) -> float | None:
    renderer = sample.get("renderer")
    if not isinstance(renderer, dict):
        return None
    marks = {mark["name"]: mark["startTimeMs"] for mark in renderer["marks"]}
    marks["response-end"] = renderer["responseEndMs"]
    if start in marks and end in marks:
        return marks[end] - marks[start]
    return None


def rust_stage_applies(sample: dict, owner: str, scope: str, phase: str) -> bool:
    if sample.get("error") or sample.get("readyMs") is None:
        return True
    health = sample.get("connectionHealthCheck", "initialize")
    if health not in ("initialize", "control"):
        raise ValueError("invalid connection health check mode")
    return not (
        (scope == "probe" and health == "control")
        or (phase == "control-contract" and health == "initialize")
    )


def rust_stage_duration(
    sample: dict, owner: str, scope: str, phase: str
) -> float | None:
    """Validate lineage before accepting any local duration, including matching PID reuse."""
    port = next(
        (
            mark
            for mark in (sample.get("renderer") or {}).get("marks", [])
            if mark["name"] == "ash.appServer.port-acquire-start"
        ),
        {},
    )
    nonce = (port.get("detail") or {}).get("nonce")
    ready = [
        mark
        for mark in sample.get("main", [])
        if mark.get("name") == "ash.appServer.main.carrier-ready"
        and nonce
        and (mark.get("detail") or {}).get("nonce") == nonce
    ]
    if len(ready) != 1:
        return None
    carrier_pid = ready[0]["detail"].get("carrierPid")
    if (
        not isinstance(carrier_pid, int)
        or isinstance(carrier_pid, bool)
        or carrier_pid <= 0
    ):
        return None
    records = sample.get("rust")
    if not isinstance(records, list):
        return None
    for record in records:
        if (
            not isinstance(record, dict)
            or not isinstance(record.get("traceId"), str)
            or not re.fullmatch(
                r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}", record["traceId"]
            )
            or any(
                not isinstance(record.get(key), int)
                or isinstance(record[key], bool)
                or record[key] <= 0
                for key in ("carrierPid", "pid")
            )
            or record.get("scope") not in ("connection", "probe")
            or not isinstance(record.get("phase"), str)
            or not isinstance(record.get("durationMs"), (int, float))
            or isinstance(record["durationMs"], bool)
            or not math.isfinite(record["durationMs"])
            or record["durationMs"] < 0
        ):
            raise ValueError("invalid Rust startup duration or identity")
    if sample.get("connectionHealthCheck") == "control" and any(
        record["scope"] == "probe" for record in records
    ):
        raise ValueError("control handshake unexpectedly opened a probe runtime")
    if (
        not records
        or any(record["carrierPid"] != carrier_pid for record in records)
        or len({record["traceId"] for record in records}) != 1
        or len({record["pid"] for record in records if record["pid"] != carrier_pid})
        != 1
    ):
        return None
    # The carrier's own record binds its trace ID to the PID observed by Main.
    if not any(record["pid"] == carrier_pid for record in records):
        return None
    values = [
        record["durationMs"]
        for record in records
        if (record["pid"] == carrier_pid) == (owner == "carrier")
        and record["scope"] == scope
        and record["phase"] == phase
    ]
    return sum(values) if values else None


def compare_reports(baseline: dict, candidate: dict) -> tuple[str, int]:
    if any(
        report.get("kind") == "desktop-startup-readiness"
        for report in (baseline, candidate)
    ):
        return compare_readiness_reports(baseline, candidate)
    before = validate(baseline, "baseline")
    after = validate(candidate, "candidate")
    if baseline["schemaVersion"] != candidate["schemaVersion"]:
        raise ValueError(
            "schema versions differ; use the same instrumentation for both runs"
        )
    conditions = (
        CONDITIONS
        + (V2_CONDITIONS if baseline["schemaVersion"] >= 2 else ())
        + (V3_CONDITIONS if baseline["schemaVersion"] == 3 else ())
    )
    differences = [
        key
        for key in conditions + OPTIONAL_CONDITIONS
        if baseline["metadata"].get(key) != candidate["metadata"].get(key)
    ]
    if differences:
        raise ValueError(f"measurement conditions differ: {', '.join(differences)}")
    lines = [
        f"Baseline backend build: {baseline['metadata'].get('buildId')}",
        f"Candidate backend build: {candidate['metadata'].get('buildId')}",
        f"Baseline renderer build: {baseline['metadata'].get('rendererBuildId')}",
        f"Candidate renderer build: {candidate['metadata'].get('rendererBuildId')}",
        "End-to-end: Playwright launch request → usable Workbench (ms)",
        "cohort | baseline samples | candidate samples | baseline median | candidate median | delta | errors (B/C)",
    ]
    incomplete = bool(
        baseline["metadata"].get("failure")
        or candidate["metadata"].get("failure")
        or baseline["metadata"].get("reusedDaemonSameProcess") is False
        or candidate["metadata"].get("reusedDaemonSameProcess") is False
    )
    for cohort in COHORTS:
        old, new = before[cohort], after[cohort]
        if len(old) != len(new) or len(old) < 5:
            incomplete = True
        old_valid = [
            sample["readyMs"]
            for sample in old
            if valid(sample, baseline["schemaVersion"])
        ]
        new_valid = [
            sample["readyMs"]
            for sample in new
            if valid(sample, candidate["schemaVersion"])
        ]
        old_errors, new_errors = len(old) - len(old_valid), len(new) - len(new_valid)
        if old_errors or new_errors:
            incomplete = True
        old_median, new_median = median(old_valid), median(new_valid)
        delta = (
            f"{statistics.median(new_valid) - statistics.median(old_valid):+.1f}"
            if old_valid and new_valid
            else "—"
        )

        def display(samples, version):
            return ",".join(
                str(sample["readyMs"]) if valid(sample, version) else "ERROR"
                for sample in samples
            )

        lines.append(
            f"{cohort} | {display(old, baseline['schemaVersion'])} | {display(new, candidate['schemaVersion'])} "
            f"| {old_median} | {new_median} | {delta} | {old_errors}/{new_errors}"
        )
    if baseline["schemaVersion"] >= 2:
        lines.extend(
            (
                "",
                "Observer stages, same Playwright worker clock (ms)",
                "cohort | stage | baseline samples | candidate samples | baseline median | candidate median | delta",
            )
        )
        for cohort in COHORTS:
            for start, end in STAGES:
                old_durations = [
                    stage_duration(sample, start, end) if valid(sample, 2) else None
                    for sample in before[cohort]
                ]
                new_durations = [
                    stage_duration(sample, start, end) if valid(sample, 2) else None
                    for sample in after[cohort]
                ]
                old_values = [value for value in old_durations if value is not None]
                new_values = [value for value in new_durations if value is not None]
                if len(old_values) != len(before[cohort]) or len(new_values) != len(
                    after[cohort]
                ):
                    incomplete = True
                delta = (
                    f"{statistics.median(new_values) - statistics.median(old_values):+.1f}"
                    if old_values and new_values
                    else "—"
                )

                def display(durations):
                    return ",".join(
                        str(value) if value is not None else "ERROR"
                        for value in durations
                    )

                lines.append(
                    f"{cohort} | {start} → {end} | {display(old_durations)} | {display(new_durations)} "
                    f"| {median(old_values)} | {median(new_values)} | {delta}"
                )
    if baseline["schemaVersion"] == 3:
        lines.extend(
            (
                "",
                "Renderer stages, one window performance clock (ms)",
                "cohort | stage | baseline samples | candidate samples | baseline median | candidate median | delta",
            )
        )
        for cohort in COHORTS:
            for start, end in RENDERER_STAGES:
                if cohort == "ui-only" and (
                    start in CONNECTED_RENDERER_MARKS or end in CONNECTED_RENDERER_MARKS
                ):
                    continue
                old_durations = [
                    renderer_stage_duration(sample, start, end)
                    if valid(sample, 3)
                    else None
                    for sample in before[cohort]
                ]
                new_durations = [
                    renderer_stage_duration(sample, start, end)
                    if valid(sample, 3)
                    else None
                    for sample in after[cohort]
                ]
                old_values = [value for value in old_durations if value is not None]
                new_values = [value for value in new_durations if value is not None]
                if len(old_values) != len(before[cohort]) or len(new_values) != len(
                    after[cohort]
                ):
                    incomplete = True
                delta = (
                    f"{statistics.median(new_values) - statistics.median(old_values):+.1f}"
                    if old_values and new_values
                    else "—"
                )

                def display(durations):
                    return ",".join(
                        f"{value:.1f}" if value is not None else "ERROR"
                        for value in durations
                    )

                lines.append(
                    f"{cohort} | {start} → {end} | {display(old_durations)} | {display(new_durations)} "
                    f"| {median(old_values)} | {median(new_values)} | {delta}"
                )
    if baseline["metadata"].get("connectionClock"):
        lines.extend(
            (
                "",
                "Main stages for the Renderer port nonce, one Main clock (ms)",
                "cohort | stage | baseline median | candidate median | delta",
            )
        )
        for cohort in COHORTS:
            if cohort == "ui-only":
                continue
            for start, end in MAIN_STAGES:
                values = []
                for groups in (before, after):
                    durations = []
                    for sample in groups[cohort]:
                        port = next(
                            (
                                mark
                                for mark in (sample.get("renderer") or {}).get(
                                    "marks", []
                                )
                                if mark["name"] == "ash.appServer.port-acquire-start"
                            ),
                            {},
                        )
                        nonce = (port.get("detail") or {}).get("nonce")
                        marks = {
                            mark["name"].removeprefix("ash.appServer.main."): mark[
                                "startTimeMs"
                            ]
                            for mark in sample.get("main", [])
                            if nonce
                            and (mark.get("detail") or {}).get("nonce") == nonce
                        }
                        if valid(sample, 3) and start in marks and end in marks:
                            durations.append(marks[end] - marks[start])
                    if len(durations) != len(groups[cohort]):
                        incomplete = True
                    values.append(durations)
                delta = (
                    f"{statistics.median(values[1]) - statistics.median(values[0]):+.1f}"
                    if all(values)
                    else "—"
                )
                lines.append(
                    f"{cohort} | {start} → {end} | {median(values[0])} | {median(values[1])} | {delta}"
                )
    if baseline["metadata"].get("rustClock"):
        lines.extend(
            (
                "",
                "Rust local Instant scopes, paired by port nonce / carrier PID / trace ID (ms; nested, not additive)",
                "cohort | owner/scope/phase | baseline samples | candidate samples | baseline median | candidate median",
            )
        )
        for cohort in COHORTS:
            if cohort == "ui-only":
                continue
            for owner, scope, phase in RUST_STAGES:
                if cohort == "reused" and phase == "managed-startup":
                    continue
                values = [
                    [
                        rust_stage_duration(sample, owner, scope, phase)
                        if valid(sample, 3)
                        else None
                        for sample in groups[cohort]
                    ]
                    for groups in (before, after)
                ]
                applicable = [
                    [
                        rust_stage_applies(sample, owner, scope, phase)
                        for sample in groups[cohort]
                    ]
                    for groups in (before, after)
                ]
                if any(
                    value is None and applies
                    for durations, flags in zip(values, applicable)
                    for value, applies in zip(durations, flags)
                ):
                    incomplete = True

                def display_rust(durations, flags):
                    return ",".join(
                        f"{value:.3f}"
                        if value is not None
                        else "ERROR"
                        if applies
                        else "not-run"
                        for value, applies in zip(durations, flags)
                    )

                numbers = [
                    [value for value in durations if value is not None]
                    for durations in values
                ]
                lines.append(
                    f"{cohort} | {owner}/{scope}/{phase} | {display_rust(values[0], applicable[0])} | {display_rust(values[1], applicable[1])} | {median(numbers[0])} | {median(numbers[1])}"
                )
    if baseline["metadata"].get("firstUse"):
        lines.extend(
            (
                "",
                "First feature use after readiness, Playwright observer clock (ms)",
                "cohort | feature | baseline median | candidate median | delta",
            )
        )
        for cohort in COHORTS:
            for feature in ("editorMs", "quickAccessMs"):
                if cohort == "ui-only" and feature == "editorMs":
                    continue
                values = [
                    [
                        sample["firstUse"][feature]
                        for sample in groups[cohort]
                        if valid(sample, 3)
                        and sample.get("firstUse")
                        and sample["firstUse"].get(feature) is not None
                    ]
                    for groups in (before, after)
                ]
                if any(len(value) != len(before[cohort]) for value in values):
                    incomplete = True
                delta = (
                    f"{statistics.median(values[1]) - statistics.median(values[0]):+.1f}"
                    if all(values)
                    else "—"
                )
                lines.append(
                    f"{cohort} | {feature} | {median(values[0])} | {median(values[1])} | {delta}"
                )
    for label, groups in (("baseline", before), ("candidate", after)):
        for cohort in COHORTS:
            for sample in groups[cohort]:
                if sample.get("error"):
                    lines.append(
                        f"{label} {cohort}[{sample['index']}] error: {sample['error']}"
                    )
    for label, report in (("baseline", baseline), ("candidate", candidate)):
        if failure := report["metadata"].get("failure"):
            lines.append(f"{label} setup error: {failure}")
        if report["metadata"].get("reusedDaemonSameProcess") is False:
            lines.append(f"{label} reused-daemon PID changed")
    lines.append(
        "Result: incomplete comparison; inspect failed or missing samples."
        if incomplete
        else "Result: complete comparison; deltas are descriptive, not a latency threshold."
    )
    return "\n".join(lines), 2 if incomplete else 0


def compare_readiness_reports(baseline: dict, candidate: dict) -> tuple[str, int]:
    shared_metrics = ("usableMs", "shellReadyMs", "restoredMs")
    metrics = {
        "code-git": shared_metrics,
        "agents-history": (*shared_metrics, "historyOpenMs"),
    }
    conditions = (
        "platform",
        "arch",
        "osRelease",
        "cpu",
        "cpuCount",
        "electron",
        "sampleCount",
        "fixtures",
        "cache",
        "windowMode",
        "profiling",
    )
    errors: list[str] = []
    valid_runs: list[dict[str, list[dict]]] = []
    for label, report in (("baseline", baseline), ("candidate", candidate)):
        if (
            report.get("kind") != "desktop-startup-readiness"
            or report.get("schemaVersion") != 1
        ):
            raise ValueError("use two startup readiness reports with schema version 1")
        if report.get("setupError"):
            errors.append(f"{label} setup error: {report['setupError']}")
        inputs = report.get("inputs")
        if not isinstance(inputs, dict) or any(
            not inputs.get(key) for key in conditions
        ):
            if errors:
                return "\n".join(errors), 2
            raise ValueError(f"{label}: missing readiness conditions")
        count = inputs["sampleCount"]
        if type(count) is not int or count < 1 or inputs["profiling"] != "disabled":
            raise ValueError(f"{label}: invalid sample count or profiling mode")
        samples = report.get("samples")
        if not isinstance(samples, list):
            raise ValueError(f"{label}: invalid readiness samples")
        rows: dict[str, list[dict]] = {scenario: [] for scenario in metrics}
        seen: set[tuple[str, int]] = set()
        for sample in samples:
            if not isinstance(sample, dict):
                raise ValueError(f"{label}: invalid readiness sample")
            scenario, index = sample.get("scenario"), sample.get("index")
            if (
                not isinstance(scenario, str)
                or scenario not in metrics
                or type(index) is not int
                or not 0 <= index < count
            ):
                raise ValueError(f"{label}: invalid scenario or sample index")
            if (scenario, index) in seen:
                raise ValueError(
                    f"{label}: duplicate readiness sample {scenario}[{index}]"
                )
            seen.add((scenario, index))
            if sample.get("error"):
                errors.append(f"{label} {scenario}[{index}]: {sample['error']}")
                continue
            if (
                any(
                    type(sample.get(metric)) not in (int, float)
                    or not math.isfinite(sample[metric])
                    or sample[metric] <= 0
                    for metric in metrics[scenario]
                )
                or sample["restoredMs"] < sample["shellReadyMs"]
            ):
                raise ValueError(
                    f"{label}: invalid readiness timing in {scenario}[{index}]"
                )
            rows[scenario].append(sample)
        if len(seen) != len(metrics) * count:
            errors.append(f"{label}: missing readiness samples")
        valid_runs.append(rows)

    differences = [
        key for key in conditions if baseline["inputs"][key] != candidate["inputs"][key]
    ]
    if differences:
        raise ValueError(f"readiness conditions differ: {', '.join(differences)}")

    def summary(values: list[float]) -> str:
        return (
            f"{', '.join(f'{value:.1f}' for value in values) or '—'} → {median(values)}"
        )

    lines = [
        "Startup readiness (milliseconds)",
        "Scenario / metric | Baseline samples → median | Candidate samples → median",
    ]
    for scenario, scenario_metrics in metrics.items():
        for metric in scenario_metrics:
            before, after = (
                [
                    sample[metric]
                    for sample in sorted(run[scenario], key=lambda row: row["index"])
                ]
                for run in valid_runs
            )
            lines.append(
                f"{scenario} / {metric} | {summary(before)} | {summary(after)}"
            )
    return "\n".join(lines + errors), 2 if errors else 0


def main(arguments: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "baseline", type=Path, help="baseline desktop-startup-trace.json"
    )
    parser.add_argument(
        "candidate", type=Path, help="candidate desktop-startup-trace.json"
    )
    args = parser.parse_args(arguments)
    try:
        output, status = compare_reports(
            json.loads(args.baseline.read_text()),
            json.loads(args.candidate.read_text()),
        )
    except (OSError, ValueError, json.JSONDecodeError) as error:
        print(f"Desktop startup trace comparison: {error}", file=sys.stderr)
        return 2
    print(output)
    return status


if __name__ == "__main__":
    raise SystemExit(main())
