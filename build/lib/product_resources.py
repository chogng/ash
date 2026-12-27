"""Small product catalogs distributed alongside the host, never from user settings."""

import json
import os
from pathlib import Path

from build.lib.cargo import read_source_layout

PRODUCT_RESOURCES = read_source_layout()["productResources"]


def read_product_resource(resources: Path, name: str) -> bytes:
    relative = Path(PRODUCT_RESOURCES[name])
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
    limit = 1024 * 1024
    with path.open("rb") as stream:
        opened = os.fstat(stream.fileno())
        if not os.path.samestat(original, opened) or opened.st_nlink != 1:
            raise ValueError(f"Invalid product resource: {name}")
        data = stream.read(limit + 1)
    if len(data) > limit:
        raise ValueError(f"Oversized product resource: {name}")
    # Domain validation and activation remain with the consuming host.
    value = json.loads(data.decode("utf-8"))
    if not isinstance(value, list if name == "offline-plugins" else dict):
        raise ValueError(f"Invalid product resource: {name}")
    return data
