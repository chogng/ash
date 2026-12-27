"""Regressions for skipping complete Cargo feature groups."""

import json
import os
import subprocess
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import patch

from build.lib.aws_lc import ARTIFACT_ROOT, MANIFEST
from build.lib.development_build import DevelopmentBuildPlan, test_only_sources
from build.lib import package_binaries
from build.lib.targets import TARGETS


class DevelopmentBuildTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.enterContext(
            patch.dict(
                os.environ,
                {
                    "CARGO_HOME": str(self.root / "cargo-home"),
                    "RUSTUP_HOME": str(self.root / "rustup-home"),
                },
            )
        )
        (self.root / "Cargo.toml").write_text('[workspace]\nmembers = ["crates/*"]\n')
        (self.root / "Cargo.lock").write_text("lock")
        self.directory = self.root / "plan"
        self.command = [
            "cargo",
            "build",
            "--target",
            "test-target",
            "--profile",
            "dev-small",
        ]
        self.messages = {}
        self.outputs = {}
        for name in ["first", "second"]:
            crate = self.root / "crates" / name
            (crate / "src").mkdir(parents=True)
            (crate / "src/lib.rs").write_text("pub fn value() -> u32 { 1 }\n")
            manifest = crate / "Cargo.toml"
            manifest.write_text(f'[package]\nname = "{name}"\nversion = "0.1.0"\n')
            output = self.root / "target" / (name + ".exe")
            output.parent.mkdir(exist_ok=True)
            output.write_bytes(b"artifact")
            output.with_suffix(".d").write_text(f"{output}: crates/{name}/src/lib.rs\n")
            self.outputs[name] = {name: output}
            self.messages[name] = [
                {
                    "reason": "compiler-artifact",
                    "manifest_path": str(manifest),
                    "package_id": name,
                    "filenames": [str(output)],
                    "fresh": True,
                }
            ]

    def plan(self):
        return DevelopmentBuildPlan(self.root, self.command, self.directory)

    def seed(self):
        # These fixtures represent inputs settled before a completed Cargo build.
        with patch(
            "build.lib.development_build.time.time_ns",
            return_value=time.time_ns() + 2_000_000_000,
        ):
            plan = self.plan()
        plan.packages = {"first", "second"}
        for name in self.outputs:
            plan.record([name], self.outputs[name], self.messages[name])
        plan.save()

    def test_no_change_reuses_graph_and_both_groups(self):
        self.seed()
        plan = self.plan()
        self.assertEqual({"first", "second"}, plan.packages)
        for name in self.outputs:
            self.assertEqual(self.outputs[name], plan.reuse([name]))

    def test_binary_builder_reuses_discovery_and_skips_unchanged_feature_groups(self):
        names = {"ash-app-server": "first", "ash-voice-host": "second"}
        calls = []
        manifest = self.root / "native" / MANIFEST
        manifest.parent.mkdir()
        manifest.write_text('{"artifact":"first"}')

        def run(command, **kwargs):
            calls.append(command)
            messages = []
            for name, fixture in names.items():
                if name not in command:
                    continue
                artifact = self.messages[fixture][0].copy()
                artifact.update(
                    target={"name": name, "kind": ["bin"]},
                    executable=str(self.outputs[fixture][fixture]),
                )
                messages.append(json.dumps(artifact))
            return subprocess.CompletedProcess(command, 0, "\n".join(messages))

        def build(preload=None):
            return package_binaries.build_binaries(
                self.root,
                TARGETS["x86_64-pc-windows-msvc"],
                dict.fromkeys(names),
                cargo="cargo",
                cargo_profile="dev-small",
                host_build=True,
                on_rebuilt_binary=preload,
                plan_directory=self.directory,
            )

        with (
            patch.dict(os.environ, {ARTIFACT_ROOT: str(manifest.parent)}),
            patch(
                "build.lib.development_build.time.time_ns",
                return_value=time.time_ns() + 2_000_000_000,
            ),
            patch.object(
                package_binaries, "cargo_command_packages", return_value=set(names)
            ) as query,
            patch.object(package_binaries, "cargo_environment", return_value={}),
            patch.object(package_binaries, "leased_cache"),
            patch.object(package_binaries.subprocess, "run", side_effect=run),
        ):
            expected = build()
            self.assertEqual(2, len(calls))
            self.assertEqual(expected, build(lambda *_: self.fail("fresh binary")))
            self.assertEqual(2, len(calls))
            query.assert_called_once()
            (self.root / "crates/first/src/lib.rs").write_text(
                "pub fn value() -> u32 { 2 }\n"
            )
            self.assertEqual(expected, build())
            self.assertEqual(3, len(calls))
            self.assertIn("ash-app-server", calls[-1])
            self.assertNotIn("ash-audio-host", calls[-1])
            manifest.write_text('{"artifact":"second"}')
            self.assertEqual(expected, build())
            self.assertEqual(5, len(calls))
            self.assertEqual(2, query.call_count)
            (self.root / "crates/first/src/lib.rs").write_text("broken source")
            with patch.object(
                package_binaries.subprocess,
                "run",
                return_value=subprocess.CompletedProcess([], 101, ""),
            ):
                with self.assertRaises(subprocess.CalledProcessError):
                    build()
            self.assertFalse((self.directory / "build-plan.json").exists())

    def test_remote_server_shares_the_development_build_group(self):
        builds = []
        inputs = dict.fromkeys(["ash-app-server", "ash-remote-server"])

        def build(_root, _target, group, *_args, **_kwargs):
            builds.append(group)
            return {name: self.root / name for name in group}

        with (
            patch.object(
                package_binaries, "cargo_command_packages", return_value=set(inputs)
            ),
            patch.object(package_binaries, "cargo_environment", return_value={}),
            patch.object(package_binaries, "_build_group", side_effect=build),
            patch.object(DevelopmentBuildPlan, "record"),
        ):
            package_binaries.build_binaries(
                self.root,
                TARGETS["aarch64-apple-darwin"],
                inputs,
                cargo="cargo",
                cargo_profile="dev-small",
                protocol_prepared=True,
                plan_directory=self.directory,
            )
        self.assertEqual([["ash-app-server", "ash-remote-server"]], builds)

    def test_content_edit_with_preserved_timestamp_rebuilds_only_owner_group(self):
        self.seed()
        source = self.root / "crates/first/src/lib.rs"
        original = source.stat()
        source.write_text("pub fn value() -> u32 { 2 }\n")
        os.utime(source, ns=(original.st_atime_ns, original.st_mtime_ns))
        plan = self.plan()
        self.assertIsNone(plan.reuse(["first"]))
        self.assertEqual(self.outputs["second"], plan.reuse(["second"]))

    def test_only_existing_tests_outside_production_inputs_skip_content_checks(self):
        source = self.root / "crates/first/src/selector_tests.rs"
        source.write_text("test v1")
        self.seed()
        source.write_text("test v2")
        plan = self.plan()
        self.assertEqual(self.outputs["first"], plan.reuse(["first"]))
        plan.save()
        source.unlink()
        plan = self.plan()
        self.assertIsNone(plan.reuse(["first"]))
        self.seed()
        source.write_text("new file")
        self.assertIsNone(self.plan().reuse(["first"]))

    def test_production_dep_info_wins_over_test_file_names(self):
        source = self.root / "crates/first/src/selector_tests.rs"
        source.write_text("included")
        output = self.outputs["first"]["first"]
        output.with_suffix(".d").write_text(
            f"{output}: crates/first/src/lib.rs crates/first/src/selector_tests.rs\n"
        )
        self.seed()
        source.write_text("changed")
        self.assertIsNone(self.plan().reuse(["first"]))

    def test_missing_dep_info_keeps_test_named_sources(self):
        source = self.root / "crates/first/src/tests.rs"
        source.write_text("included")
        self.outputs["first"]["first"].with_suffix(".d").unlink()
        self.seed()
        source.write_text("changed")
        self.assertIsNone(self.plan().reuse(["first"]))

    def test_watcher_exclusions_require_all_groups_and_the_protocol_exporter(self):
        files = [
            "crates/first/src/" + name
            for name in ("unit_tests.rs", "shared_tests.rs", "export_tests.rs")
        ]
        for file in files:
            (self.root / file).write_text("source")
        output = self.outputs["second"]["second"]
        output.with_suffix(".d").write_text(f"{output}: {files[1]}\n")
        self.seed()
        binaries = dict.fromkeys(self.outputs)
        self.assertEqual([], test_only_sources(self.root, self.directory, binaries))
        protocol = self.root / ".build/protocol-sources.json"
        protocol.parent.mkdir()
        protocol.write_text(json.dumps({"files": {files[2]: "hash"}}))
        self.assertEqual(
            [files[0]], test_only_sources(self.root, self.directory, binaries)
        )
        self.assertEqual(
            [],
            test_only_sources(self.root, self.directory, {**binaries, "third": None}),
        )

    def test_new_production_reference_retires_test_exclusion(self):
        file = "crates/first/src/tests.rs"
        source = self.root / file
        source.write_text("test")
        self.seed()
        plan = self.plan()
        (source.parent / "lib.rs").write_text("mod tests;")
        self.assertIsNone(plan.reuse(["first"]))
        output = self.outputs["first"]["first"]
        output.with_suffix(".d").write_text(
            f"{output}: crates/first/src/lib.rs {file}\n"
        )
        plan.record(["first"], self.outputs["first"], self.messages["first"])
        plan.save()
        source.write_text("production")
        self.assertIsNone(self.plan().reuse(["first"]))

    def test_new_and_deleted_source_members_invalidate_the_group(self):
        for deleted in [False, True]:
            with self.subTest(deleted=deleted):
                source = self.root / "crates/first/src/new.rs"
                source.write_text("mod new {}")
                if not deleted:
                    source.unlink()
                self.seed()
                if deleted:
                    source.unlink()
                else:
                    source.write_text("mod new {}")
                self.assertIsNone(self.plan().reuse(["first"]))

    def test_shared_extra_read_invalidates_both_groups(self):
        shared = self.root / "shared input.rs"
        shared.write_text("1")
        for name in self.outputs:
            output = self.outputs[name][name]
            output.with_suffix(".d").write_text(f"{output}: shared\\ input.rs\n")
        self.seed()
        shared.write_text("2")
        plan = self.plan()
        for name in self.outputs:
            self.assertIsNone(plan.reuse([name]))

    def test_relinked_build_script_requires_identical_bytes(self):
        alias = self.root / "target/build-script-build"
        alias.write_bytes(b"script-a")
        self.messages["first"].append(
            {
                **self.messages["first"][0],
                "target": {"kind": ["custom-build"]},
                "filenames": [str(alias)],
            }
        )
        self.seed()
        original = alias.stat()
        replacement = alias.with_suffix(".replacement")
        replacement.write_bytes(b"script-a")
        os.utime(replacement, ns=(original.st_atime_ns, original.st_mtime_ns))
        replacement.replace(alias)
        plan = self.plan()
        self.assertEqual(self.outputs["first"], plan.reuse(["first"]))
        alias.write_bytes(b"script-b")
        os.utime(alias, ns=(original.st_atime_ns, original.st_mtime_ns))
        self.assertIsNone(plan.reuse(["first"]))

    def test_configuration_changes_discard_cached_dependency_selection(self):
        build_policy = self.root / "package_binaries.py"
        build_policy.write_text("# original grouping\n")
        self.enterContext(
            patch(
                "build.lib.development_build.__file__",
                str(self.root / "development_build.py"),
            )
        )
        for kind in [
            "lock",
            "config",
            "manifest",
            "target",
            "environment",
            "member",
            "build-policy",
        ]:
            with self.subTest(kind=kind):
                self.seed()
                command = self.command.copy()
                if kind == "lock":
                    (self.root / "Cargo.lock").write_text("new lock")
                elif kind == "config":
                    (self.root / ".cargo").mkdir(exist_ok=True)
                    (self.root / ".cargo/config.toml").write_text("[build]\njobs = 4\n")
                elif kind == "manifest":
                    with (self.root / "crates/first/Cargo.toml").open("a") as stream:
                        stream.write("# changed\n")
                elif kind == "target":
                    command[command.index("test-target")] = "other-target"
                elif kind == "environment":
                    self.enterContext(
                        patch.dict(os.environ, {"RUSTFLAGS": "-Copt-level=1"})
                    )
                elif kind == "build-policy":
                    build_policy.write_text("# changed grouping\n")
                else:
                    member = self.root / "crates/new"
                    member.mkdir()
                    (member / "Cargo.toml").write_text('[package]\nname = "new"\n')
                self.assertIsNone(
                    DevelopmentBuildPlan(self.root, command, self.directory).packages
                )

    def test_discovery_survives_an_uncacheable_build_without_reusing_outputs(self):
        name = "first"
        source = self.root / "crates/first/src/lib.rs"
        dep_info = self.outputs[name][name].with_suffix(".d")
        plan = self.plan()
        plan.packages = {name}
        source.write_text("first edit")
        plan.record([name], self.outputs[name], self.messages[name])
        plan.save()

        plan = self.plan()
        self.assertIsNone(plan.reuse([name]))
        source.write_text("second edit")
        open_path = Path.open

        def reject_dep_info_read(path, *args, **kwargs):
            self.assertNotEqual(path, dep_info, "fresh dep-info should reuse discovery")
            return open_path(path, *args, **kwargs)

        with patch.object(Path, "open", reject_dep_info_read):
            plan.record([name], self.outputs[name], self.messages[name])
        plan.save()

        extra = self.root / "extra.rs"
        extra.write_text("extra dependency")
        dep_info.write_text(f"{self.outputs[name][name]}: extra.rs\n")
        plan = self.plan()
        plan.record([name], self.outputs[name], self.messages[name])
        plan.save()
        saved = json.loads((self.directory / "build-plan.json").read_text())
        discovery = saved["discoveries"][json.dumps([name])]
        self.assertIn(str(extra), discovery["tracked"])

    def test_missing_artifact_and_unsaved_failed_build_require_cargo(self):
        self.seed()
        plan = self.plan()
        self.outputs["first"]["first"].unlink()
        self.assertIsNone(plan.reuse(["first"]))
        self.assertIsNone(self.plan().packages)

    def test_new_build_script_output_records_discovery_without_hashing_sources(self):
        name = "first"
        plan = self.plan()
        plan.packages = {name}
        extra = self.root / "external.rs"
        extra.write_text("build input")
        output = self.root / "target/build/first/output"
        output.parent.mkdir(parents=True)
        output.write_text(f"cargo:rerun-if-changed={extra}\n")
        self.messages[name].append(
            {
                "reason": "build-script-executed",
                "package_id": name,
                "out_dir": str(output.parent / "out"),
            }
        )

        with patch("build.lib.development_build._sources") as capture:
            plan.record([name], self.outputs[name], self.messages[name])
            capture.assert_not_called()
        plan.save()

        discovery = self.plan()
        self.assertIsNone(discovery.reuse([name]))
        self.assertIn(str(extra), discovery.discoveries[json.dumps([name])]["tracked"])

    def test_build_script_directory_inputs_are_not_lost(self):
        extra = self.root / "extra"
        extra.mkdir()
        (extra / "input.rs").write_text("1")
        assets = self.root / "crates/first/src/assets"
        assets.mkdir()
        (assets / "input_tests.rs").write_text("1")
        output = self.root / "target/build/first/output"
        output.parent.mkdir(parents=True)
        output.write_text(
            "cargo:rerun-if-changed=../../extra\ncargo:rerun-if-changed=src/assets\n"
        )
        self.messages["first"].append(
            {
                "reason": "build-script-executed",
                "package_id": "first",
                "out_dir": str(output.parent / "out"),
            }
        )
        self.seed()
        (extra / "input.rs").write_text("2")
        self.assertIsNone(self.plan().reuse(["first"]))
        self.seed()
        (assets / "input_tests.rs").write_text("2")
        self.assertIsNone(self.plan().reuse(["first"]))

    def test_corrupt_cache_is_a_miss(self):
        self.seed()
        path = self.directory / "build-plan.json"
        path.write_text("{unfinished")
        self.assertIsNone(self.plan().packages)

    def test_save_during_compilation_does_not_cache_post_save_inputs(self):
        plan = self.plan()
        plan.packages = {"first"}
        (self.root / "crates/first/src/lib.rs").write_text("new edit")
        plan.record(["first"], self.outputs["first"], self.messages["first"])
        plan.save()
        self.assertEqual(
            {}, json.loads((self.directory / "build-plan.json").read_text())["groups"]
        )
