"""Check the PR checkout and measurement contract of the Electron job."""

import unittest

from workflow_retest import report


class WorkflowRetestTests(unittest.TestCase):
    def setUp(self):
        self.base = "a" * 40
        self.head = "b" * 40
        self.merge = "c" * 40
        self.pr = {"number": 7, "head": {"sha": self.head}, "base": {"sha": self.base}}
        self.samples = [19.1, 3000, *range(1, 19)]

    def test_nearest_rank_and_run_identity(self):
        data = report(
            self.pr, self.merge, [self.base, self.head], self.samples, "101", 2
        )
        self.assertEqual(
            data,
            {
                "version": 2,
                "metric": "workflow/list",
                "headSha": self.head,
                "baseSha": self.base,
                "mergeSha": self.merge,
                "pullRequest": 7,
                "runId": "101",
                "runAttempt": 2,
                "samplesMs": [20, 3000, *range(1, 19)],
                "p95Ms": 20,
            },
        )

    def test_wrong_checkout(self):
        for parents in (
            [self.head],
            [self.head, self.base],
            ["d" * 40, self.head],
            [self.base, "d" * 40],
        ):
            with self.subTest(parents=parents), self.assertRaises(ValueError):
                report(self.pr, self.merge, parents, self.samples, "101", 2)
        with self.assertRaises(ValueError):
            report(self.pr, self.head, [self.base, self.head], self.samples, "101", 2)

    def test_incomplete_or_invalid_measurements(self):
        for extra in (
            [],
            [1, 2],
            [None],
            [False],
            [0],
            [-1],
            ["2"],
            [float("nan")],
            [2**32],
        ):
            with self.subTest(extra=extra), self.assertRaises(ValueError):
                report(
                    self.pr,
                    self.merge,
                    [self.base, self.head],
                    self.samples[1:] + extra,
                    "101",
                    2,
                )
