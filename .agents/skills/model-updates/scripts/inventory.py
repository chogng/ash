"""List Ash's static models in file order, including models without reasoning levels."""

import argparse
import csv
import json
import sys
from pathlib import Path


def main() -> None:
    root = Path(__file__).resolve().parents[4]
    directory = root / "crates/model-provider-info/models"
    files = {path.stem: path for path in sorted(directory.glob("*.json"))}
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("providers", nargs="*", metavar="PROVIDER")
    args = parser.parse_args()
    unknown = set(args.providers) - files.keys()
    if unknown:
        parser.error(f"Unknown providers: {', '.join(sorted(unknown))}")

    output = csv.writer(sys.stdout, delimiter="\t", lineterminator="\n")
    output.writerow([
        "provider", "model", "display_name", "context_window", "max_context_window",
        "prompt", "default", "multi_agent", "levels", "service_tiers", "acceleration",
    ])
    for provider in args.providers or files:
        catalog = json.loads(files[provider].read_text(encoding="utf-8"))
        for row in catalog["models"]:
            settings = row.get("settings", {})
            levels = [level["effort"] for level in row.get("supported_reasoning_levels", [])]
            tiers = [tier["id"] for tier in settings.get("service_tiers", [])]
            prompt = row.get("prompt", row.get("model_messages"))
            output.writerow([
                provider, row["model_id"], row["display_name"], row.get("context_window"),
                row.get("max_context_window"), prompt if isinstance(prompt, str) else None,
                row.get("default_reasoning_level"),
                row.get("multi_agent_reasoning_effort"), ",".join(levels), ",".join(tiers),
                settings.get("acceleration", {}).get("type"),
            ])


if __name__ == "__main__":
    main()
