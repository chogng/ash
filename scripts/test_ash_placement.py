"""Exercise the preinstalled Ash runner probe without live runner services."""

from pathlib import Path
import os
import runpy
from tempfile import TemporaryDirectory
import unittest


select = runpy.run_path(
    str(Path(__file__).resolve().parents[1] / ".github/scripts/ash-placement.py")
)["select"]


class PlacementTests(unittest.TestCase):
    def test_idle_busy_offline_and_expired_reservations(self):
        for windows in (True, False):
            with self.subTest(windows=windows), TemporaryDirectory() as directory:
                base = Path(directory)
                runner = base / ("runner" if windows else "actions-runner")
                log = runner / "_diag/Runner_today.log"
                log.parent.mkdir(parents=True)
                suffix = ".exe" if windows else ""
                paths = set()

                def probe():
                    return select("app-server", windows, "other", paths, base, base)

                self.assertEqual(probe(), "")
                paths.add(runner / "bin" / ("Runner.Listener" + suffix))
                self.assertEqual(probe(), "")
                log.write_bytes(b"INFO Terminal] Listening for Jobs\nERR  Broker")
                self.assertEqual(probe(), "")
                log.write_bytes(
                    b"INFO Terminal] Job build completed with result: Succeeded"
                )
                worker = runner / "bin" / ("Runner.Worker" + suffix)
                paths.add(worker)
                self.assertEqual(probe(), "")
                platform = b"windows" if windows else b"linux"
                log.write_bytes(
                    b"INFO Terminal] Running job: rust-warnings / placement / "
                    + platform
                )
                os.utime(log, (0, 0))
                self.assertEqual(probe(), "")
                log.touch()
                self.assertEqual(probe(), "1")
                next(base.glob("ash-*-1")).unlink()
                log.write_bytes(
                    b"INFO Terminal] Running job: app-server / Backend tests"
                )
                self.assertEqual(probe(), "")
                log.write_bytes(b"INFO Terminal] Listening for Jobs")
                paths.remove(worker)
                self.assertEqual(probe(), "1")
                self.assertEqual(probe(), "")
                log.write_bytes(
                    b"ERR  BrokerServer\nINFO BrokerMessageListener] Get messages has been cancelled using local token source"
                )
                os.utime(next(base.glob("ash-*-1")), (0, 0))
                self.assertEqual(probe(), "1")

    def test_probing_runner_can_take_followup_work(self):
        with TemporaryDirectory() as directory:
            base = Path(directory)
            self.assertEqual(
                select("app-server", False, "ash-linux-2", set(), base, base), "2"
            )
            self.assertEqual(
                select("media", True, "ash-windows-2", set(), base, base), "2"
            )
            self.assertEqual(
                select("rust-warnings", True, "ash-windows-3", set(), base, base), "3"
            )
            self.assertEqual(
                select("mcp-isolation", True, "ash-windows-2", set(), base, base), ""
            )
