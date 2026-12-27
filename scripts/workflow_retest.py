"""Attach Ash's Electron workflow/list samples to the tested PR merge commit."""

import json
import math
import os
import re
import subprocess
from pathlib import Path


def report(pr, tested, parents, samples, run_id, attempt):
    head = pr["head"]["sha"]
    base = pr["base"]["sha"]
    if (
        parents != [base, head]
        or len({base, head, tested}) != 3
        or any(not re.fullmatch("[0-9a-f]{40}", sha) for sha in (base, head, tested))
    ):
        raise ValueError("Unexpected PR checkout or merge parents")
    if not re.fullmatch("[1-9][0-9]*", run_id) or attempt < 1 or pr["number"] < 1:
        raise ValueError("Invalid run or PR identity")
    if (
        not isinstance(samples, list)
        or len(samples) != 20
        or any(
            type(value) not in (int, float) or not 0 < value <= 2**32 - 1
            for value in samples
        )
    ):
        raise ValueError("Expected 20 successful workflow/list measurements")
    millis = [math.ceil(v) for v in samples]
    return {
        "version": 2,
        "metric": "workflow/list",
        "headSha": head,
        "baseSha": base,
        "mergeSha": tested,
        "pullRequest": pr["number"],
        "runId": run_id,
        "runAttempt": attempt,
        "samplesMs": millis,
        "p95Ms": sorted(millis)[18],
    }


def main():
    env = os.environ
    pr = json.loads(Path(env["GITHUB_EVENT_PATH"]).read_text())["pull_request"]
    if env["GITHUB_EVENT_NAME"] != "pull_request" or any(
        pr[side]["repo"]["full_name"] != env["GITHUB_REPOSITORY"]
        for side in ("head", "base")
    ):
        raise ValueError("Expected a same-repository pull request")
    tested = subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip()
    if tested != env["GITHUB_SHA"]:
        raise ValueError("The smoke test checked out a different commit")
    # cat-file exposes the actual parents even on a depth-one Actions checkout.
    commit = subprocess.check_output(["git", "cat-file", "commit", tested])
    parents = [
        line[7:].decode("ascii")
        for line in commit.partition(b"\n\n")[0].splitlines()
        if line.startswith(b"parent ")
    ]
    data = report(
        pr,
        tested,
        parents,
        json.loads(Path(env["ASH_WORKFLOW_SAMPLES"]).read_text()),
        env["GITHUB_RUN_ID"],
        int(env["GITHUB_RUN_ATTEMPT"]),
    )
    (Path(env["RUNNER_TEMP"]) / "retest.json").write_text(json.dumps(data))


if __name__ == "__main__":
    main()
