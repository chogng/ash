"""Check the shared task allocator with real file locks and temporary SSD layouts."""

from concurrent.futures import ThreadPoolExecutor
import os
from pathlib import Path
import shutil
import time
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from build.lib.ci_targets import (
    active,
    claim,
    prune,
    prune_tgrep,
    retire_compiler,
    stage_checkout,
    stage_windows_git,
    stamp_protocol,
    stamp_sources,
    try_claim,
)
from build.lib.file_lock import exclusive_lock, shared_lock


class TaskTargets(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        for worker in "1234":
            (self.root / worker / "_temp").mkdir(parents=True)

    def release(self, worker):
        path = self.root / worker / "_temp"
        shutil.rmtree(path)
        path.mkdir()

    def test_portable_git_is_installed_inside_the_job_root(self):
        portable = self.root / "PortableGit"
        (portable / "cmd").mkdir(parents=True)
        (portable / "cmd/git.exe").write_bytes(b"git")
        with patch("build.lib.ci_targets.subprocess.run") as run:
            programs = stage_windows_git(portable, self.root / "1/_temp")
        git = programs / "Git/cmd/git.exe"
        self.assertEqual(git.read_bytes(), b"git")
        self.assertTrue(git.resolve().is_relative_to(self.root / "1/_temp"))
        run.assert_called_once_with([git, "--version"], check=True)

    @unittest.skipIf(os.name == "nt", "Linux checkout staging")
    def test_staged_checkout_moves_between_workers_without_stale_inputs(self):
        for worker in ("1", "2"):
            source = self.root / worker / "ash"
            source.mkdir()
            (source / "lib.rs").write_text("same bytes")
        first = self.root / "1/ash"
        (first / "old.rs").touch()
        target = claim(self.root, "1", "cli")
        stamp_sources(first, target)
        checkout = stage_checkout(first, target)
        stamp = (checkout / "lib.rs").stat().st_mtime_ns
        self.release("1")
        second = self.root / "2/ash"
        target = claim(self.root, "2", "cli")
        stamp_sources(second, target)
        self.assertEqual(stage_checkout(second, target), checkout)
        self.assertEqual((checkout / "lib.rs").stat().st_mtime_ns, stamp)
        self.assertFalse((checkout / "old.rs").exists())
        shutil.rmtree(checkout)
        checkout.symlink_to(first)
        with self.assertRaises(ValueError):
            stage_checkout(second, target)
        self.assertTrue((first / "old.rs").exists())

    def test_same_task_moves_between_workers_but_not_during_a_job(self):
        first = claim(self.root, "1", "backend")
        self.assertIsNone(try_claim(self.root, "2", "backend"))
        os.utime(first / ".owner", (1, 1))
        self.assertTrue(active(self.root, first))

        def release_after_wait(_):
            self.assertTrue(active(self.root, first))
            with exclusive_lock(self.root / ".task-lock", blocking=False) as locked:
                self.assertTrue(locked)
            self.release("1")

        with patch("build.lib.ci_targets.time.sleep", side_effect=release_after_wait):
            self.assertEqual(claim(self.root, "3", "backend"), first)
        self.assertFalse((self.root / "tasks/spill-2").exists())
        self.assertNotEqual(claim(self.root, "1", "cli"), first)
        with self.assertRaises(ValueError):
            claim(self.root, "2", "../backend")

    def test_concurrent_claims_and_temporary_target_retirement(self):
        with ThreadPoolExecutor(max_workers=4) as pool:
            targets = list(
                pool.map(lambda worker: claim(self.root, worker, "smoke"), "1234")
            )
        self.assertEqual(len(set(targets)), 4)
        self.assertEqual(sum(path.name == "smoke" for path in targets), 1)
        for worker, target in zip("1234", targets, strict=True):
            self.profile(target.name)
            self.release(worker)
            old = time.time() - 4000
            os.utime(target / ".owner", (old, old))
        prune(self.root, available=lambda _: SimpleNamespace(free=50 * 1024**3))
        for target in targets:
            self.assertEqual(
                (target / "ci-test/lib.rlib").exists(), target.name == "smoke"
            )

    def test_disk_pressure_reclaims_overflow_before_older_task(self):
        primary = self.profile("backend")
        overflow = self.profile("spill-2")
        for age, path in [(300, primary), (60, overflow)]:
            stamp = time.time() - age
            os.utime(path.parents[1], (stamp, stamp))

        def available(_):
            return SimpleNamespace(free=1 if overflow.exists() else 50 * 1024**3)

        prune(self.root, available=available)
        self.assertTrue(primary.exists())
        self.assertFalse(overflow.exists())

    def profile(self, task):
        target = self.root / "tasks" / task
        profile = target / "ci-test"
        profile.mkdir(parents=True, exist_ok=True)
        (profile / ".cargo-lock").touch()
        data = profile / "lib.rlib"
        data.write_bytes(b"test")
        return data

    def test_age_pressure_and_cargo_lock(self):
        target = claim(self.root, "1", "cli")
        used = self.profile("cli")
        stale = self.profile("mcp")
        fresh = self.profile("backend")
        os.utime(stale.parents[1], (1, 1))

        def high(_):
            return SimpleNamespace(free=50 * 1024**3)

        with shared_lock(stale.parent / ".cache-lease", create=True):
            prune(self.root, available=high)
            self.assertTrue(stale.exists())
        prune(self.root, available=high)
        self.assertFalse(stale.exists())
        self.assertTrue(fresh.exists())
        os.utime(target / ".owner", (1, 1))
        prune(self.root, available=lambda _: SimpleNamespace(free=1))
        self.assertTrue(used.exists())
        self.assertFalse(fresh.exists())

    def test_only_a_compiler_change_retires_the_profile(self):
        data = self.profile("cli")
        target = data.parents[1]
        retire_compiler(target, "toolchain A")
        retire_compiler(target, "toolchain A")
        self.assertTrue(data.exists())
        retire_compiler(target, "toolchain B")
        self.assertFalse(data.exists())

    def test_retire_unused_tgrep_only_after_release(self):
        cache = self.root / "tgrep" / "locked" / ("f" * 64)
        cache.mkdir(parents=True)
        exe = cache / "tgrep.exe"
        exe.touch()
        index = cache / "build.json"
        index.touch()
        prune_tgrep(self.root)
        self.assertTrue(exe.exists())
        os.utime(index, (1, 1))
        with exclusive_lock(cache / ".build.lock", create=True):
            prune_tgrep(self.root)
            self.assertTrue(exe.exists())
        prune_tgrep(self.root)
        self.assertFalse(exe.exists())
        self.assertFalse(index.exists())

    def test_identical_extractions_and_rollbacks(self):
        src = self.root / "src"
        src.mkdir()
        metadata = src / ".build/protocol/metadata.json"
        metadata.parent.mkdir(parents=True)
        embedded = src / "third_party/tgrep/runtime-lock.json"
        embedded.parent.mkdir(parents=True)
        file = src / "input.rs"
        target = claim(self.root, "1", "backend")
        for stamp, content, expected in [
            (20, "A", 20),
            (30, "A", 20),
            (40, "B", 40),
            (50, "A", 50),
        ]:
            file.write_text(content)
            embedded.write_text(content)
            metadata.write_text(content)
            os.utime(metadata, (1, 1))
            os.utime(file, (1, 1))
            with patch("build.lib.ci_targets.time.time_ns", return_value=stamp * 10**9):
                stamp_sources(src, target)
                stamp_protocol(src, target)
            self.assertEqual(file.stat().st_mtime, expected)
            self.assertEqual(embedded.stat().st_mtime, expected)
            self.assertEqual(metadata.stat().st_mtime, expected)
