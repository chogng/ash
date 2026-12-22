"""Stage the same immutable inputs that App Server uses for online tool repairs."""

import argparse
import json
import re
import shutil
import subprocess
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path

from build.download.artifacts import (
    archive_is_valid,
    download_and_verify,
    temporary_file,
    verify_archive,
)
from build.lib.file_lock import exclusive_lock
from build.lib.targets import TARGETS

ROOT = Path(__file__).resolve().parents[2]
CATALOG = ROOT / "crates/package-store/src/tool-releases.json"
CACHE = ROOT / ".build/agent-tools/inputs"


REPO = "chogng/ash-agent-tools"
RELEASES = f"https://github.com/{REPO}/releases/download"
TAG = re.compile(r"v[0-9]+\.[0-9]+\.[0-9]+")


@dataclass(frozen=True)
class _Archive:
    version: str
    url: str
    sha256: str
    size: int


def _archives(catalog: dict, target: str) -> list[_Archive]:
    tag = catalog["tag"]
    if target not in TARGETS or not TAG.fullmatch(tag):
        raise ValueError("Invalid agent tools tag or platform")
    releases = catalog["targets"][target]
    expected = {"python"} if target.endswith("-musl") else {"node", "python"}
    if releases.keys() != expected:
        raise ValueError(f"Incomplete agent tool release for {target}")
    archives = []
    for runtime, release in releases.items():
        archive = _Archive(
            url=f"{RELEASES}/{tag}/ash-{runtime}-{target}.zip", **release
        )
        if (
            not re.fullmatch(r"[0-9a-f]{64}", archive.sha256)
            or not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", archive.version)
            or type(archive.size) is not int
            or not 0 < archive.size <= 256 * 1024 * 1024
        ):
            raise ValueError(f"Invalid agent tool archive for {target}")
        archives.append(archive)
    return archives


def _refresh(tag: str) -> None:
    """Maintainer operation only. No release discovery during builds or repair."""
    if not TAG.fullmatch(tag):
        raise ValueError("Expected vMAJOR.MINOR.PATCH")
    release = json.loads(
        subprocess.check_output(["gh", "api", f"repos/{REPO}/releases/tags/{tag}"])
    )
    if release["draft"] or release["tag_name"] != tag:
        raise ValueError("Expected a published agent tools release")
    assets = {a["name"]: a for a in release["assets"]}
    meta = assets["tool-releases.json"]
    if not 0 < meta["size"] <= 64 * 1024 or not re.fullmatch(
        r"sha256:[0-9a-f]{64}", meta["digest"]
    ):
        raise ValueError("Invalid release catalog metadata")
    manifest = _Archive(
        tag, f"{RELEASES}/{tag}/tool-releases.json", meta["digest"][7:], meta["size"]
    )
    with temporary_file(CATALOG) as path:
        download_and_verify(manifest, path)
        catalog = json.loads(path.read_text(encoding="utf-8"))
        if (
            catalog.keys() != {"targets", "tag"}
            or catalog["tag"] != tag
            or not TARGETS.keys() <= catalog["targets"].keys()
        ):
            raise ValueError("Mismatched agent tools catalog")
        for target in TARGETS:
            for archive in _archives(catalog, target):
                asset = assets[archive.url.rsplit("/", 1)[1]]
                if (
                    asset["digest"] != f"sha256:{archive.sha256}"
                    or asset["size"] != archive.size
                    or asset["browser_download_url"] != archive.url
                ):
                    raise ValueError(f"Mismatched release asset for {target}")
        # A producer may publish additional platforms. Pin only the verified Ash inputs.
        if catalog["targets"].keys() != TARGETS.keys():
            catalog["targets"] = {
                k: v for k, v in catalog["targets"].items() if k in TARGETS
            }
            path.write_text(
                json.dumps(catalog, indent=2) + "\n", encoding="utf-8", newline="\n"
            )
        path.chmod(0o644)
        path.replace(CATALOG)


def stage_agent_tools(output: Path, target: str) -> None:
    archives = _archives(json.loads(CATALOG.read_text(encoding="utf-8")), target)
    if len(archives) != 2:
        raise ValueError("Desktop packaging requires both agent tools")
    destination = output / "ash-resources/agent-tools"
    destination.mkdir(parents=True)
    CACHE.mkdir(parents=True, exist_ok=True)

    def stage(archive: _Archive) -> None:
        source = CACHE / archive.sha256
        with exclusive_lock(source.with_suffix(".lock"), create=True):
            if not archive_is_valid(source, archive):
                download_and_verify(archive, source, timeout=300)
            staged = destination / archive.sha256
            shutil.copyfile(source, staged)
            verify_archive(staged, archive)

    with ThreadPoolExecutor(max_workers=2) as pool:
        list(pool.map(stage, archives))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(
        description="Pin a published Ash agent tools release."
    )
    parser.add_argument("tag")
    _refresh(parser.parse_args().tag)
