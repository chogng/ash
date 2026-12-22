"""Exercise package inputs without a network or real desktop downloads."""

import hashlib
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from build.lib import agent_tools


class AgentToolTests(unittest.TestCase):
    def test_only_pinned_ash_release_assets_are_used(self):
        catalog = json.loads(agent_tools.CATALOG.read_text(encoding="utf-8"))
        self.assertEqual(catalog["targets"].keys(), agent_tools.TARGETS.keys())
        for target in agent_tools.TARGETS:
            with self.subTest(target=target):
                archives = agent_tools._archives(catalog, target)
                self.assertEqual(len(archives), 1 if target.endswith("-musl") else 2)
                for archive in archives:
                    self.assertTrue(
                        archive.url.startswith(
                            "https://github.com/chogng/ash-agent-tools/releases/download/"
                            + catalog["tag"]
                            + "/ash-"
                        )
                    )
                    self.assertTrue(archive.url.endswith(f"-{target}.zip"))
        for tag in ("latest", "v1.2.3/../other", "https://example.org"):
            with self.assertRaises(ValueError):
                agent_tools._archives({**catalog, "tag": tag}, "aarch64-apple-darwin")

    def test_refresh_checks_all_github_digests_before_replacing_the_catalog(self):
        expected = agent_tools.CATALOG.read_bytes()
        catalog = json.loads(expected)
        published = {**catalog["targets"], "other-platform": {}}
        data = json.dumps({**catalog, "targets": published}).encode()
        tag = catalog["tag"]
        assets = [
            {
                "name": "tool-releases.json",
                "digest": "sha256:" + hashlib.sha256(data).hexdigest(),
                "size": len(data),
            }
        ]
        for target in catalog["targets"]:
            for archive in agent_tools._archives(catalog, target):
                assets.append(
                    {
                        "name": archive.url.rsplit("/", 1)[1],
                        "browser_download_url": archive.url,
                        "digest": f"sha256:{archive.sha256}",
                        "size": archive.size,
                    }
                )
        release = {"draft": False, "tag_name": tag, "assets": assets}
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "catalog"
            path.write_bytes(b"previous")
            with (
                patch.object(agent_tools, "CATALOG", path),
                patch.object(
                    agent_tools.subprocess,
                    "check_output",
                    side_effect=lambda cmd: json.dumps(release),
                ),
                patch.object(
                    agent_tools,
                    "download_and_verify",
                    side_effect=lambda a, p: p.write_bytes(data),
                ),
            ):
                assets[-1]["size"] += 1
                with self.assertRaisesRegex(ValueError, "Mismatched release asset"):
                    agent_tools._refresh(tag)
                self.assertEqual(path.read_bytes(), b"previous")
                assets[-1]["size"] -= 1
                agent_tools._refresh(tag)
                self.assertEqual(path.read_bytes(), expected)

    def test_cached_inputs_are_checked_and_the_output_is_independent(self):
        def archive(name):
            return {
                "version": "1.2.3",
                "size": len(name),
                "sha256": hashlib.sha256(name.encode()).hexdigest(),
            }

        def fetch(artifact, path, **kwargs):
            path.write_bytes(artifact.url.rsplit("/", 1)[-1].split("-")[1].encode())

        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            cache = root / "cache"
            catalog = root / "catalog.json"
            target = "aarch64-apple-darwin"
            tools = {name: archive(name) for name in ("node", "python")}
            catalog.write_text(
                json.dumps({"tag": "v1.0.0", "targets": {target: tools}})
            )
            with (
                patch.object(agent_tools, "CACHE", cache),
                patch.object(agent_tools, "CATALOG", catalog),
                patch.object(
                    agent_tools, "download_and_verify", side_effect=fetch
                ) as get,
            ):
                agent_tools.stage_agent_tools(root / "first", target)
                name = archive("python")["sha256"]
                (cache / name).write_bytes(b"broken")
                agent_tools.stage_agent_tools(root / "second", target)
                self.assertEqual(get.call_count, 3)
                for folder in ("first", "second"):
                    self.assertEqual(
                        (
                            root / folder / "ash-resources/agent-tools" / name
                        ).read_bytes(),
                        b"python",
                    )
                (cache / name).unlink()
                get.side_effect = lambda a, p, **kwargs: p.write_bytes(b"broken")
                with self.assertRaisesRegex(RuntimeError, "SHA-256"):
                    agent_tools.stage_agent_tools(root / "failed", target)
