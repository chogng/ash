"""Small product catalogs distributed alongside the host, never from user settings."""

import json
import os
from pathlib import Path

from build.lib.cargo import read_source_layout

PRODUCT_RESOURCES = read_source_layout()["productResources"]
GITHUB_TOOL_CATALOG = "extensions/github/agent/tools.yaml"
GITHUB_TOOL_CATALOG_LIMIT = 256 * 1024


def read_product_resource(resources: Path, name: str) -> bytes:
    data = _read_resource(resources, Path(PRODUCT_RESOURCES[name]), 1024 * 1024)
    # Domain validation and activation remain with the consuming host.
    value = json.loads(data.decode("utf-8"))
    if not isinstance(value, list if name == "offline-plugins" else dict):
        raise ValueError(f"Invalid product resource: {name}")
    return data


def read_github_catalog(root: Path) -> bytes:
    data = _read_resource(root, Path(GITHUB_TOOL_CATALOG), GITHUB_TOOL_CATALOG_LIMIT)
    if not data.strip():
        raise ValueError(f"Empty product resource: {GITHUB_TOOL_CATALOG}")
    return data


def _read_resource(resources: Path, relative: Path, limit: int) -> bytes:
    name = relative.as_posix()
    path = resources
    if path.is_symlink() or path.is_junction():
        raise ValueError(f"Linked product resource directory: {name}")
    for part in relative.parts:
        path = path / part
        if path.is_symlink() or path.is_junction():
            raise ValueError(f"Linked product resource: {name}")
    if not path.is_file():
        raise ValueError(f"Invalid product resource: {name}")
    original = path.stat()
    with path.open("rb") as stream:
        opened = os.fstat(stream.fileno())
        if not os.path.samestat(original, opened) or opened.st_nlink != 1:
            raise ValueError(f"Invalid product resource: {name}")
        data = stream.read(limit + 1)
    if len(data) > limit:
        raise ValueError(f"Oversized product resource: {name}")
    return data
