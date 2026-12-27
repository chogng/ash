"""Small product catalogs distributed alongside the host, never from user settings."""

import json
import os
from pathlib import Path

from build.lib.cargo import read_source_layout

PRODUCT_RESOURCES = read_source_layout()["productResources"]
GITHUB_TOOL_CATALOG = "extensions/github/agent/tools.yaml"


def _read_resource(resources: Path, relative: str, name: str, limit: int) -> bytes:
    path = resources
    if path.is_symlink() or path.is_junction():
        raise ValueError(f"Linked product resource directory: {name}")
    for part in Path(relative).parts:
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


def read_github_tool_catalog(root: Path) -> bytes:
    # Match the native loader's byte limit. The App Server validates the tool schemas.
    data = _read_resource(root, GITHUB_TOOL_CATALOG, "GitHub tool catalog", 256 * 1024)
    if not data.strip():
        raise ValueError("Empty GitHub tool catalog")
    return data


def read_product_resource(resources: Path, name: str) -> bytes:
    data = _read_resource(resources, PRODUCT_RESOURCES[name], name, 1024 * 1024)
    # Domain validation and activation remain with the consuming host.
    value = json.loads(data.decode("utf-8"))
    if not isinstance(value, list if name == "offline-plugins" else dict):
        raise ValueError(f"Invalid product resource: {name}")
    return data
