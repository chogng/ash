"""One local SSD target per build graph on the dedicated Ash guests."""

from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time
import uuid

from build.lib.cargo_cache import trim_artifact_cache
from build.lib.file_lock import exclusive_lock

TASKS = (
    "backend",
    "cli",
    "media",
    "mcp",
    "tui",
    "warnings",
    "smoke",
    "capture",
    "clipboard",
    "protocol",
    "trace",
    "v8",
)
WORKERS = ("1", "2", "3", "4")
GIB = 1024**3
DAY = 86400


def active(root, target):
    owner = target / ".owner"
    if not owner.exists():
        return False
    worker, token = owner.read_text().split()
    if worker not in WORKERS or not re.fullmatch("[a-f0-9]{32}", token):
        raise ValueError("Invalid Ash cache owner")
    # The runner removes job temp files at completion and before accepting a
    # new job, including after cancellation. Never expire a running build by age.
    return (root / worker / "_temp" / token).is_file()


def checked(root, name):
    target = root / "tasks" / name
    if target.resolve() != target or target.is_symlink():
        raise ValueError("Unexpected task target")
    return target


def prune_tgrep(root):
    # Every hit refreshes the manifest under this lock. Keep lock files in
    # place so a resolver waiting on the same inode cannot race another build.
    base = root / "tgrep"
    if not base.is_dir() or base.resolve() != base:
        return
    for manifest in base.glob("*/*/build.json"):
        directory = manifest.parent
        if (
            not re.fullmatch("[a-f0-9]{64}", directory.name)
            or manifest.resolve() != manifest
        ):
            continue
        with exclusive_lock(
            directory / ".build.lock", create=True, blocking=False
        ) as acquired:
            if (
                acquired
                and manifest.is_file()
                and time.time() - manifest.stat().st_mtime > 7 * DAY
            ):
                for name in ("tgrep", "tgrep.exe", "build.json"):
                    (directory / name).unlink(missing_ok=True)


def prune(root, *, keep=None, available=shutil.disk_usage, reserve=12):
    """Called with the allocation lock held. Retire whole profiles, oldest first."""
    prune_tgrep(root)
    candidates = []
    for name in [*TASKS, *(f"spill-{worker}" for worker in WORKERS)]:
        target = checked(root, name)
        if target == keep or not target.is_dir() or active(root, target):
            continue
        owner = target / ".owner"
        if not owner.exists():
            owner = target / ".migrated"
        if not owner.exists():
            # Preserve a migrated target's age even when a failed cleanup
            # creates maintenance lock files directly below it.
            age = target.stat().st_mtime_ns
            owner.touch()
            os.utime(owner, ns=(age, age))
        stamp = owner.stat().st_mtime
        # Discard overflow copies before evicting a reusable task graph.
        candidates.append((not name.startswith("spill-"), stamp, target))
    pressure = available(root).free < reserve * GIB
    for _, stamp, target in sorted(candidates):
        age = time.time() - stamp
        expired = age >= (3600 if target.name.startswith("spill-") else 7 * DAY)
        if expired or (pressure and available(root).free < (reserve + 4) * GIB):
            size = trim_artifact_cache(target, 0, idle_seconds=0)
            if size:
                print(f"Reclaimed {size // 2**20} MiB from {target.name}", flush=True)


def claim(root, worker, task):
    """Wait outside the allocator lock so other tasks can run and prune."""
    started = time.monotonic()
    target = try_claim(root, worker, task)
    if target is None:
        print(f"Waiting for the {task} Cargo target", flush=True)
        while target is None:
            time.sleep(5)
            target = try_claim(root, worker, task)
        print(f"Acquired {task} after {time.monotonic() - started:.1f}s", flush=True)
    return target


def try_claim(root, worker, task):
    if task not in TASKS or worker not in WORKERS:
        raise ValueError("Unknown task or worker")
    with exclusive_lock(root / ".task-lock", create=True):
        target = checked(root, task)
        if active(root, target):
            # A second full graph can fill the guest even after idle eviction.
            # Smoke probes intentionally exercise every worker concurrently.
            if task != "smoke":
                return None
            target = checked(root, "spill-" + worker)
            if active(root, target):
                raise RuntimeError("Worker already has an active overflow target")
        target.mkdir(parents=True, exist_ok=True)
        token = uuid.uuid4().hex
        (root / worker / "_temp" / token).touch(exist_ok=False)
        tmp = target / ".claim"
        tmp.write_text(f"{worker} {token}")
        tmp.replace(target / ".owner")
        # Leave headroom for simultaneous cold graphs on each 100 GiB disk.
        prune(
            root,
            keep=target,
            reserve=12 if (target / "ci-test/.cargo-lock").exists() else 20,
        )
        return target


def retire_compiler(target, version):
    # A changed rustc build invalidates all of its units. Dependency and source
    # edits still rely on Cargo fingerprints and do not flush a hot profile.
    marker = target / ".compiler"
    if marker.is_file() and marker.read_text() != version:
        size = trim_artifact_cache(target, 0, idle_seconds=0)
        print(f"Retired previous compiler outputs: {size // 2**20} MiB")
    marker.write_text(version)
    reports = target / "cargo-timings"
    if reports.is_dir() and reports.resolve() == reports:
        for report in reports.glob("cargo-timing-*.html"):
            if time.time() - report.stat().st_mtime > 7 * DAY:
                report.unlink()


def stamp_input(path, source, old):
    info = path.lstat()
    if path.is_symlink() or info.st_nlink != 1:
        return None
    key = path.relative_to(source).as_posix()
    with path.open("rb") as stream:
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
    previous = old.get(key)
    if previous and previous[0] == digest:
        stamp = previous[1]
    else:
        # A rollback can carry an archive timestamp older than the output.
        stamp = time.time_ns()
    if info.st_mtime_ns != stamp:
        os.utime(path, ns=(info.st_atime_ns, stamp))
    return key, [digest, stamp]


def stamp_protocol(source, target):
    # The exporter may create metadata for the first time on a new worker.
    # Compare the actual generated bytes, never a previous checkout's export.
    path = source / ".build/protocol/metadata.json"
    marker = target / ".protocol-stamp.json"
    with exclusive_lock(target / ".protocol-stamp.lock", create=True):
        try:
            old = json.loads(marker.read_text()) if marker.exists() else {}
        except ValueError:
            old = {}
        record = stamp_input(path, source, old)
        if record is not None:
            key, stamp = record
            marker.write_text(json.dumps({key: stamp}))


def stamp_sources(source, target):
    """Keep unchanged Rust input times across GitHub archives with new commit dates."""
    index = target / ".rust-inputs.json"
    try:
        old = json.loads(index.read_text()) if index.is_file() else {}
    except ValueError:
        old = {}

    def inputs():
        for directory, dirs, files in os.walk(source):
            dirs[:] = [
                d
                for d in dirs
                if d not in (".git", ".build", ".cache", "node_modules", "target")
            ]
            # Include assets used by include_str! and include_bytes!.
            parts = Path(directory).relative_to(source).parts
            in_crate = parts and parts[0] in ("crates", "cli", "extensions")
            # Build scripts and include_str! also read files outside the crates.
            embedded = parts[:2] in (
                ("examples", "extensions"),
                ("resources", "product-services"),
            )
            for name in files:
                if (
                    in_crate
                    or embedded
                    or (
                        parts == ("resources",)
                        and name == "extension-recommendations.json"
                    )
                    or (
                        parts == ("build", "desktop") and name == "native-grammars.json"
                    )
                    or (parts[:1] == ("third_party",) and name == "runtime-lock.json")
                    or name.endswith(".rs")
                    or name in ("Cargo.lock", "Cargo.toml")
                ):
                    yield Path(directory, name)

    with ThreadPoolExecutor(max_workers=8 if os.name == "nt" else 4) as pool:
        current = dict(
            item
            for item in pool.map(lambda path: stamp_input(path, source, old), inputs())
            if item
        )
    reused = sum(old.get(key) == record for key, record in current.items())
    tmp = index.with_suffix(".tmp")
    tmp.write_text(json.dumps(current))
    tmp.replace(index)
    print(f"Unchanged Rust inputs: {reused}/{len(current)}")


def stage_checkout(source, target):
    """Give Cargo and compiled env! paths a real directory owned by this lease."""
    checkout = target / "checkout"
    if checkout.is_symlink():
        raise ValueError("Unexpected checkout link")
    if checkout.exists():
        shutil.rmtree(checkout)
    # Preserve stamped mtimes and executable bits. Never overlay a previous SHA.
    subprocess.run(["cp", "-a", source, checkout], check=True)
    return checkout


def stage_windows_git(portable, temp):
    """Expose the runner's portable Git through a job-local installation root."""
    programs = temp / "ash-programs"
    programs.mkdir()
    # The product deliberately ignores PATH and rejects links outside the
    # installation root. Keep the real Git distribution together for helpers.
    shutil.copytree(portable, programs / "Git")
    subprocess.run([programs / "Git/cmd/git.exe", "--version"], check=True)
    return programs


def main(task):
    win = os.name == "nt"
    root = Path("S:/Ash" if win else "/mnt/ash")
    if not (root / "ash-ssd.id").is_file() or root.resolve() != root:
        raise RuntimeError("Missing Ash SSD")
    if task == "--prune":
        with exclusive_lock(root / ".task-lock", create=True):
            prune(root)
        return
    worker = os.environ["RUNNER_NAME"].split("-")[-1]
    if (
        os.environ["GITHUB_REPOSITORY"] != "chogng/ash"
        or Path(os.environ["RUNNER_TEMP"]).resolve() != root / worker / "_temp"
        or Path.cwd().resolve() != root / worker / "ash/ash"
    ):
        raise RuntimeError("Unexpected runner workspace")
    target = claim(root, worker, task)
    # Cargo coordinates registry and git updates with its own package locks.
    # Keep one canonical path per VM so dep-info survives a change of worker.
    home = Path("C:/ci/cargo") if win else Path.home() / ".cargo"
    if not home.is_dir():
        raise RuntimeError(f"Missing Cargo home: {home}")
    compiler = subprocess.check_output(["rustc", "-vV"], text=True)
    compact = not win and task in ("backend", "cli", "tui")
    # Retire the old DWARF graph once instead of keeping both profiles on disk.
    retire_compiler(target, compiler + ("ci-test debug=0" if compact else ""))
    print(
        f"SSD free before {task}: {shutil.disk_usage(root).free // 2**20} MiB",
        flush=True,
    )
    stamp_sources(Path.cwd(), target)
    env = {
        "CARGO_HOME": home,
        "CARGO_TARGET_DIR": target,
        "SCCACHE_BASEDIRS": os.pathsep.join(map(str, [root / worker, target, home])),
        "ASH_TGREP_CACHE_ROOT": root / "tgrep",
        "ASH_CI_TASK_TARGET": target,
        "CARGO_BUILD_JOBS": 10 if win else 12,
    }
    if task in ("backend", "cli"):
        # Bound simultaneous process trees on the shared guests.
        env["RUST_TEST_THREADS"] = 2 if task == "backend" else 4
    if win and task in ("backend", "warnings"):
        env["ProgramFiles(x86)"] = stage_windows_git(
            Path("C:/ci/PortableGit"), root / worker / "_temp"
        )
    if compact:
        env["CARGO_PROFILE_CI_TEST_DEBUG"] = 0
    if not win and task in ("backend", "cli"):
        env["ASH_CI_SOURCE"] = stage_checkout(Path.cwd(), target)
    print(f"Task {task} on {os.environ['RUNNER_NAME']} using {target}, registry {home}")
    with open(os.environ["GITHUB_ENV"], "a", encoding="utf-8") as output:
        for key, value in env.items():
            print(f"{key}={value}", file=output)


if __name__ == "__main__":
    main(sys.argv[1])
