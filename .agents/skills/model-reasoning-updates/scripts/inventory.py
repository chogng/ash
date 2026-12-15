"""Print the ordered Ash reasoning catalog, including models without fixed levels."""

import argparse
import json
from pathlib import Path


def main() -> None:
    root = Path(__file__).resolve().parents[4]
    files = {p.stem: p for p in sorted((root / "crates/model-provider-info/models").glob("*.json"))}
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("providers", nargs="*", metavar="PROVIDER")
    args = parser.parse_args()
    unknown = set(args.providers) - files.keys()
    if unknown:
        parser.error(f"Unknown providers: {', '.join(sorted(unknown))}")
    print("provider\tmodel\tdefault\tmulti_agent\tlevels")
    for provider in args.providers or files:
        catalog = json.loads(files[provider].read_text(encoding="utf-8"))
        for row in catalog["models"]:
            levels = [level["effort"] for level in row.get("supported_reasoning_levels", [])]
            print(provider, row["model_id"], row.get("default_reasoning_level") or "-",
                  row.get("multi_agent_reasoning_effort") or "-", ",".join(levels) or "-", sep="\t")


if __name__ == "__main__":
    main()
