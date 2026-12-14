#!/usr/bin/env python3
"""Sample a macOS process tree or run the three-owner file watcher idle probe."""

from __future__ import annotations

import argparse
import ctypes
import json
from pathlib import Path
import select
import subprocess
import sys
import time

ROOT = Path(__file__).resolve().parents[1]


def descendants(root: int) -> set[int]:
    table = subprocess.check_output(["ps", "-axo", "pid=,ppid="], text=True)
    children: dict[int, list[int]] = {}
    for line in table.splitlines():
        pid, parent = map(int, line.split())
        children.setdefault(parent, []).append(pid)
    found = {root}
    pending = [root]
    while pending:
        for child in children.get(pending.pop(), []):
            if child not in found:
                found.add(child)
                pending.append(child)
    return found


def snapshot(pid: int) -> dict:
    # Darwin sys/resource.h, rusage_info_v2. The first 16 bytes are the UUID.
    lib = ctypes.CDLL("/usr/lib/libproc.dylib")
    rows = {}
    for child in descendants(pid):
        info = (ctypes.c_uint64 * 20)()
        if lib.proc_pid_rusage(child, 2, ctypes.byref(info)) == 0:
            rows[child] = dict(
                start=info[10],
                cpu=info[2] + info[3],
                package=info[4],
                interrupts=info[5],
                rss=info[8],
                footprint=info[9],
            )
    if pid not in rows:
        raise RuntimeError("Root process unavailable")
    return rows


def measure(pid: int, seconds: float, interval: float) -> None:
    # ri_user_time and ri_system_time are Mach absolute ticks.
    scale = (ctypes.c_uint32 * 2)()
    if ctypes.CDLL(None).mach_timebase_info(ctypes.byref(scale)):
        raise RuntimeError("Mach timebase unavailable")
    previous = snapshot(pid)
    start = last = time.monotonic()
    while last - start < seconds:
        time.sleep(min(interval, seconds - (last - start)))
        current = snapshot(pid)
        if current[pid]["start"] != previous[pid]["start"]:
            raise RuntimeError("Root PID reused")
        now = time.monotonic()
        elapsed = now - last
        common = [
            p
            for p, row in current.items()
            if p in previous and previous[p]["start"] == row["start"]
        ]

        def delta(field: str) -> int:
            return sum(current[p][field] - previous[p][field] for p in common)

        print(
            json.dumps(
                dict(
                    seconds=round(now - start, 3),
                    interval=round(elapsed, 3),
                    processes=len(current),
                    matched=len(common),
                    cpu_percent=round(
                        delta("cpu") * scale[0] / scale[1] / 1e7 / elapsed, 3
                    ),
                    rss_mib=round(
                        sum(row["rss"] for row in current.values()) / (1 << 20), 2
                    ),
                    footprint_mib=round(
                        sum(row["footprint"] for row in current.values()) / (1 << 20), 2
                    ),
                    package_wakeups=delta("package"),
                    interrupt_wakeups=delta("interrupts"),
                )
            ),
            flush=True,
        )
        last, previous = now, current


def probe(root: Path, seconds: float, interval: float) -> None:
    binary = ROOT / ".build/cargo/ci-test/examples/watch_probe"
    if not binary.exists():
        raise SystemExit("Build the helper with just verify ash-file-watcher --lib")
    with subprocess.Popen(
        [str(binary), "poll-idle", str(root.resolve(strict=True))],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
    ) as child:
        try:

            def expect(marker: str, timeout: int) -> None:
                if (
                    not select.select([child.stdout], [], [], timeout)[0]
                    or child.stdout.readline().strip() != marker
                ):
                    raise RuntimeError(f"Probe failed waiting for {marker}")

            start = time.monotonic()
            expect("ready", 90)
            print(
                json.dumps(
                    dict(baseline_ms=round(1000 * (time.monotonic() - start), 2))
                ),
                flush=True,
            )
            if len(descendants(child.pid)) != 2:
                raise RuntimeError(
                    "Expected exactly one shared helper for three owners"
                )
            measure(child.pid, seconds, interval)
            start = time.monotonic()
            child.stdin.write("wake\n")
            child.stdin.flush()
            expect("observed_write", 15)
            print(
                json.dumps(dict(wake_ms=round(1000 * (time.monotonic() - start), 2))),
                flush=True,
            )
            if child.wait(timeout=5):
                raise RuntimeError("Probe failed during shutdown")
        finally:
            if child.poll() is None:
                child.kill()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    targets = parser.add_mutually_exclusive_group(required=True)
    targets.add_argument("--pid", type=int)
    targets.add_argument("--probe", type=Path)
    parser.add_argument("--seconds", type=int, default=3600)
    parser.add_argument("--interval", type=int, default=30)
    args = parser.parse_args()
    if sys.platform != "darwin" or min(args.seconds, args.interval) <= 0:
        parser.error("Requires macOS and positive sample durations")
    if args.probe:
        if not args.probe.is_dir():
            parser.error("Expected a directory")
        probe(args.probe, args.seconds, args.interval)
    else:
        measure(args.pid, args.seconds, args.interval)


if __name__ == "__main__":
    main()
