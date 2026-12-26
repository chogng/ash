"""Report opening and syntax catch-up separately from frame timing."""

import json
import sys
from pathlib import Path


def measure(directory, label):
    sample = json.loads((directory / (label + ".json")).read_text())[-1]
    if sample["n"] != 201040 or not sample["state"]["accurate"]:
        raise ValueError("expected large file with recovered visible tokens")
    opening = sample["open"]
    relay = json.loads((directory / (label + "-relay.json")).read_text())
    last = max(i for i, row in enumerate(relay) if row[0] == "read")
    request = relay[last][1]
    # Other complete messages may arrive while readFile is pending. Find
    # the first contiguous message of the expected size, including its LF.
    target = opening["wire"]["bytes"] + 1
    start = last + 1
    size = count = 0
    for i in range(start, len(relay)):
        kind, timestamp, length = relay[i]
        if kind != "out":
            continue
        size += length
        count += 1
        while size > target:
            if relay[start][0] == "out":
                size -= relay[start][2]
                count -= 1
            start += 1
        if size == target:
            break
    if size != target or relay[start][0] != "in":
        raise ValueError("ambiguous relay activity")
    first = relay[start][1]
    syntax = sample["syntax"]
    update = syntax["updates"][-1]
    applied = next(
        r
        for r in syntax["applied"]
        if r["version"] == syntax["version"]
        and any(
            a["startLineNumber"] == 1 and a["endLineNumber"] >= 38 for a in r["ranges"]
        )
    )
    if (
        update["to"] != applied["version"]
        or not syntax["key"] <= update["start"] <= update["end"] <= applied["end"]
    ):
        raise ValueError("invalid recovery order")
    result = dict(
        label=label,
        bytes=size,
        chunks=count,
        relayFirst=first - request,
        relayTransfer=timestamp - first,
        rendererFirst=opening["wire"]["first"] - opening["read"],
        rendererRead=opening["readEnd"] - opening["read"],
        previous=update["from"],
        revision=update["to"],
        pending=update["start"] - syntax["key"],
        roundTrip=update["end"] - update["start"],
        afterAck=applied["end"] - update["end"],
        total=applied["end"] - syntax["key"],
    )
    path = directory / (label + "-rpc.json")
    if path.exists():
        trace = json.loads(path.read_text())
        if not trace["ready"] or any("type" in row for row in trace["records"]):
            raise ValueError("incomplete RPC trace")
        for method in ("fs/readFile", "syntax/update"):
            spans = [row for row in trace["records"] if row["rpc.method"] == method]
            if len(spans) != (1 if method == "fs/readFile" else len(syntax["updates"])):
                raise ValueError(f"{label}: unmatched {method} spans")
            # Updates are serialized per document. Use the last acknowledgement
            # and retain all server samples separately for queue distributions.
            timings = [
                {key: int(value) for key, value in span.items() if key.endswith("_ms")}
                for span in spans
            ]
            result[method] = timings[-1]
            if method == "syntax/update":
                result["updates"] = []
                revision = 1
                for change, timing in zip(syntax["updates"], timings):
                    if change["from"] != revision or change["to"] <= revision:
                        raise ValueError("broken update chain")
                    result["updates"].append(
                        dict(
                            previous=revision,
                            revision=change["to"],
                            roundTrip=change["end"] - change["start"],
                            **timing,
                        )
                    )
                    revision = change["to"]
    return result


if __name__ == "__main__":
    print(
        json.dumps(
            [measure(Path(sys.argv[1]), label) for label in sys.argv[2:]], indent=2
        )
    )
