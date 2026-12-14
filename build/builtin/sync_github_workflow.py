"""Import a reviewed GitHub workflow from the Extensions source repository."""

import argparse
import hashlib
import json
import re
import stat
from pathlib import Path

SKILLS = Path(__file__).resolve().parents[2] / "crates/skills"
PACKAGE = "ash/github"
SKILL = {"kind": "skill", "id": "github-workflow", "path": "skills/github-workflow"}


def read_source(root: Path, relative: str) -> bytes:
    path = root / relative
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or path.resolve() != path:
        raise ValueError(f"Expected an unlinked file in Extensions: {relative}")
    return path.read_bytes()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("extensions", type=Path)
    parser.add_argument("version")
    parser.add_argument("--check", action="store_true", help="Compare without writing")
    args = parser.parse_args()
    root = args.extensions.resolve()
    version = args.version
    if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version):
        parser.error("Specify an exact release version")

    revoked = json.loads(read_source(root, "revocations/revocations.json"))["revoked"]
    if any(item["id"] == PACKAGE and item["version"] == version for item in revoked):
        parser.error(f"{PACKAGE}@{version} has been revoked")
    package = f"src/plugins/github/{version}"
    if (root / package / "plugin.json").exists():
        manifest = json.loads(read_source(root, f"{package}/plugin.json"))
        listing = manifest["extensions"]["io.github.chogng.extensions"]
        if (
            manifest["$schema"]
            != "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json"
        ):
            parser.error("Expected Agent Plugins 1.0")
        identity = f"{listing['publisher']}/{manifest['name']}"
    else:
        manifest = listing = json.loads(
            read_source(root, f"catalog/plugins/github/{version}.json")
        )
        identity = manifest["id"]
        if SKILL not in listing["capabilities"]:
            parser.error("Archived release lacks github-workflow")
    if (
        identity != PACKAGE
        or manifest["version"] != version
        or listing["packageType"] != "plugin"
        or listing["source"] != "official"
    ):
        parser.error(f"Expected {PACKAGE}@{version} with github-workflow")
    workflow = f"{package}/{SKILL['path']}"
    files = {
        "SKILL.md": read_source(root, f"{workflow}/SKILL.md"),
        "LICENSE": read_source(root, f"{package}/LICENSE"),
    }
    if {entry.name for entry in (root / workflow).iterdir()} != {"SKILL.md"}:
        parser.error("Review additional Skill resources before bundling this version")
    lock = {
        "package": PACKAGE,
        "version": version,
        "sha256": {
            name: hashlib.sha256(data).hexdigest() for name, data in files.items()
        },
    }
    destination = SKILLS / "assets/github-workflow"
    outputs = {destination / name: data for name, data in files.items()}
    outputs[SKILLS / "github-workflow.lock.json"] = (
        json.dumps(lock, indent=2) + "\n"
    ).encode()
    for path, data in outputs.items():
        if path.resolve() != path or (path.exists() and path.stat().st_nlink != 1):
            parser.error(f"Cannot import into a linked path: {path}")
        if path.is_file() and path.read_bytes() == data:
            continue
        if args.check:
            parser.error(f"{path} differs from {PACKAGE}@{version}")
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)


if __name__ == "__main__":
    main()
