"""Regression coverage for read-only native build inputs."""

import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from build.download.artifacts import sha256
from build.lib.prebuilt import prebuilt


class PrebuiltTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        env = patch.dict(os.environ, ASH_PREBUILT_ROOT=str(self.root))
        env.start()
        self.addCleanup(env.stop)
        self.lock = self.root / "runtime-lock.json"
        self.lock.write_text("release")
        self.folder = self.root / "pdfium" / "host" / sha256(self.lock)
        self.data = self.folder / "data"
        self.data.mkdir(parents=True)
        self.library = self.data / "lib"
        self.library.write_bytes(b"library")
        (self.folder.parent / "current").write_text(self.folder.name)
        (self.folder / "files.json").write_text(
            json.dumps({"lib": sha256(self.library)})
        )

    def test_only_current_target_and_exact_lock_match(self):
        self.assertEqual(prebuilt("pdfium", "host", self.lock), self.data)
        self.assertIsNone(prebuilt("pdfium", "other", self.lock))
        self.assertIsNone(prebuilt("pdfium", "../host", self.lock))
        self.lock.write_text("next")
        self.assertIsNone(prebuilt("pdfium", "host", self.lock))
        self.lock.write_text("release")
        (self.folder.parent / "current").write_text("other")
        self.assertIsNone(prebuilt("pdfium", "host", self.lock))

    def test_corrupt_incomplete_or_extra_files_are_not_used_or_repaired(self):
        extra = self.data / "extra"
        extra.touch()
        self.assertIsNone(prebuilt("pdfium", "host", self.lock))
        extra.unlink()
        self.library.write_bytes(b"corrupt")
        self.assertIsNone(prebuilt("pdfium", "host", self.lock))
        self.assertEqual(self.library.read_bytes(), b"corrupt")
        self.library.unlink()
        self.assertIsNone(prebuilt("pdfium", "host", self.lock))
        self.assertFalse(self.library.exists())
