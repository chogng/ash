"""Regression tests for the repository dependency gate."""

from __future__ import annotations

import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import dependencies


class DependencyTests(unittest.TestCase):
    def test_ripgrep_checks_the_release_and_only_the_linked_crate_versions(self):
        runtime = {
            "version": "16",
            "source": {"release": "16"},
            "rustCrates": {"16": {"grep-regex": "1", "ignore": "2"}},
        }
        edges = ["grep-regex", "ignore 2", "other"]
        lock = {
            "package": [
                {"name": "ash-search", "dependencies": edges},
                {"name": "grep-regex", "version": "1"},
                {"name": "ignore", "version": "1"},
                {"name": "ignore", "version": "2"},
            ]
        }
        self.assertEqual(dependencies.ripgrep_errors(runtime, lock), [])
        edges[1] = "ignore 1"
        self.assertTrue(dependencies.ripgrep_errors(runtime, lock))
        edges[1] = "ignore 2"
        runtime["version"] = runtime["source"]["release"] = "17"
        self.assertTrue(dependencies.ripgrep_errors(runtime, lock))

    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        (self.root / "Cargo.toml").write_text('[workspace.dependencies]\nserde = "1"\n')

    def package(self, name, directory, manifest="", deps=()):
        path = self.root / directory / "Cargo.toml"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(manifest)
        return {
            "id": name,
            "name": name,
            "manifest_path": str(path),
            "dependencies": list(deps),
        }

    def metadata(self, *packages):
        return {
            "workspace_members": [p["id"] for p in packages],
            "packages": list(packages),
        }

    def test_all_dependency_sections_require_inheritance(self):
        for section in (
            "dependencies",
            "build-dependencies",
            "dev-dependencies",
            "target.'cfg(windows)'.dependencies",
        ):
            with self.subTest(section=section):
                p = self.package("test", "crates/test", f'[{section}]\nserde = "1"\n')
                self.assertIn(
                    "must inherit",
                    dependencies.declaration_errors(self.root, self.metadata(p))[0],
                )

    def test_member_paths_are_allowed_but_vendored_sources_are_centralized(self):
        p = self.package(
            "a",
            "crates/a",
            '[dependencies]\nb = { path = "../b" }\nforeign = { path = "../vendor/foreign" }\n',
        )
        b = self.package("b", "crates/b")
        errors = dependencies.declaration_errors(self.root, self.metadata(p, b))
        self.assertEqual(len(errors), 1)
        self.assertIn("foreign", errors[0])

    def test_unmanaged_manifests_are_not_checked(self):
        p = self.package(
            "a",
            "crates/a",
            '[dependencies]\nserde = { workspace = true, features = ["derive"] }\n',
        )
        vendor = self.package(
            "foreign", "vendor/foreign", '[dependencies]\nserde = "1"\n'
        )
        metadata = self.metadata(p)
        metadata["packages"].append(vendor)
        self.assertEqual(dependencies.declaration_errors(self.root, metadata), [])

    def test_inherited_source_overrides_are_rejected(self):
        p = self.package(
            "a",
            "crates/a",
            '[dependencies]\nserde = { workspace = true, version = "2" }\n',
        )
        self.assertIn(
            "overrides", dependencies.declaration_errors(self.root, self.metadata(p))[0]
        )

    def test_workspace_wide_shear_suppression_is_rejected(self):
        (self.root / "Cargo.toml").write_text(
            '[workspace.metadata.cargo-shear]\nignored = ["serde"]\n'
        )
        errors = dependencies.declaration_errors(self.root, self.metadata())
        self.assertIn("owning package", errors[0])

    def test_git_revision_must_be_a_commit(self):
        (self.root / "Cargo.toml").write_text(
            '[workspace.dependencies]\nfoo = { git = "https://example.com/foo", rev = "main" }\n'
        )
        self.assertTrue(dependencies.declaration_errors(self.root, self.metadata()))

    def test_unused_third_party_path_is_not_a_workspace_catalog_entry(self):
        (self.root / "Cargo.toml").write_text(
            '[workspace.dependencies]\nfoo = { path = "vendor/foo" }\n'
        )
        report = {
            "findings": [
                {
                    "code": "shear/unused_workspace_dependency",
                    "file": "Cargo.toml",
                    "message": "unused workspace dependency `foo`",
                }
            ]
        }
        with (
            patch(
                "dependencies.subprocess.check_output",
                return_value=f"Version: {dependencies.SHEAR_VERSION}",
            ),
            patch(
                "dependencies.subprocess.run",
                return_value=subprocess.CompletedProcess([], 1, json.dumps(report), ""),
            ),
        ):
            self.assertTrue(dependencies.shear_errors("cargo-shear", self.root, set()))
            self.assertEqual(
                dependencies.shear_errors(
                    "cargo-shear", self.root, {(self.root / "vendor/foo").resolve()}
                ),
                [],
            )

    def test_indirect_boundary_includes_build_dependencies_and_aliases(self):
        app = self.package(
            "ash-app-server",
            "crates/app-server",
            deps=[{"name": "bridge", "kind": None, "rename": "helper"}],
        )
        bridge = self.package(
            "bridge", "crates/bridge", deps=[{"name": "ash-tui", "kind": "build"}]
        )
        tui = self.package("ash-tui", "crates/tui")
        errors = dependencies.boundary_errors(
            self.root, self.metadata(app, bridge, tui)
        )
        self.assertIn(
            "forbidden dependency path: ash-app-server -> bridge -> ash-tui", errors
        )

    def test_product_implementations_stay_in_the_host(self):
        for target in ("ash-build-identity", "ash-app-server-diff", "ash-sleep"):
            implementation = self.package(target, f"crates/{target}")
            adapter = self.package(
                "adapter",
                "crates/adapter",
                deps=[{"name": target, "kind": None}],
            )
            for name in ("ash-app-server-runtime", "ash-app-server"):
                with self.subTest(consumer=name, implementation=target):
                    consumer = self.package(
                        name,
                        f"crates/{name}",
                        deps=[{"name": "adapter", "kind": None}],
                    )
                    errors = dependencies.boundary_errors(
                        self.root, self.metadata(consumer, adapter, implementation)
                    )
                    self.assertEqual(
                        errors,
                        [f"forbidden dependency path: {name} -> adapter -> {target}"]
                        if name == "ash-app-server-runtime"
                        else [],
                    )

    def test_dev_edges_do_not_become_product_edges(self):
        app = self.package(
            "ash-app-server",
            "crates/app-server",
            deps=[{"name": "ash-tui", "kind": "dev"}],
        )
        tui = self.package("ash-tui", "crates/tui")
        self.assertEqual(
            dependencies.boundary_errors(self.root, self.metadata(app, tui)), []
        )

    def test_code_mode_clients_cannot_link_v8_through_a_shared_dependency(self):
        for name in (
            "ash-app-server",
            "ash-app-server-runtime",
            "ash-code-mode",
            "ash-code-mode-protocol",
        ):
            for engine in ("ash-code-mode-runtime", "v8"):
                with self.subTest(consumer=name, engine=engine):
                    consumer = self.package(
                        name,
                        f"crates/{name}",
                        deps=[{"name": "adapter", "kind": None}],
                    )
                    adapter = self.package(
                        "adapter",
                        "crates/adapter",
                        deps=[{"name": engine, "kind": None}],
                    )
                    self.assertIn(
                        f"forbidden dependency path: {name} -> adapter -> {engine}",
                        dependencies.boundary_errors(
                            self.root, self.metadata(consumer, adapter)
                        ),
                    )

    def test_core_contract_consumers_cannot_reach_execution_through_an_adapter(self):
        for name in ("ash-core-api", "ash-hooks"):
            for target in ("ash-core", "ash-app-server", "ash-app-server-runtime"):
                with self.subTest(consumer=name, target=target):
                    consumer = self.package(
                        name,
                        f"crates/{name.removeprefix('ash-')}",
                        deps=[{"name": "adapter", "kind": None, "rename": "host"}],
                    )
                    adapter = self.package(
                        "adapter",
                        "crates/adapter",
                        deps=[{"name": target, "kind": "build"}],
                    )
                    runtime = self.package(target, f"crates/{target}")
                    self.assertIn(
                        f"forbidden dependency path: {name} -> adapter -> {target}",
                        dependencies.boundary_errors(
                            self.root, self.metadata(consumer, adapter, runtime)
                        ),
                    )

    def test_execution_cannot_import_project_catalog_through_storage(self):
        agent = self.package(
            "ash-agent", "crates/ext/agent", deps=[{"name": "ash-state", "kind": None}]
        )
        state = self.package(
            "ash-state", "crates/state", deps=[{"name": "ash-projects", "kind": None}]
        )
        projects = self.package("ash-projects", "crates/projects")
        server = self.package(
            "ash-app-server-runtime",
            "crates/app-server",
            deps=[{"name": "ash-projects", "kind": None}],
        )
        self.assertCountEqual(
            dependencies.boundary_errors(
                self.root, self.metadata(agent, state, projects, server)
            ),
            [
                "forbidden dependency path: ash-state -> ash-projects",
                "forbidden dependency path: ash-agent -> ash-state -> ash-projects",
            ],
        )

    def test_search_cannot_pull_in_state_through_storage(self):
        state = self.package("ash-state", "crates/state")
        indexes = self.package(
            "ash-storage-adapter",
            "crates/storage-adapter",
            deps=[{"name": "ash-state", "kind": None}],
        )
        name = "ash-search"
        consumer = self.package(
            name,
            f"crates/{name.removeprefix('ash-')}",
            deps=[{"name": "ash-storage-adapter", "kind": None}],
        )
        self.assertIn(
            f"forbidden dependency path: {name} -> ash-storage-adapter -> ash-state",
            dependencies.boundary_errors(
                self.root, self.metadata(consumer, indexes, state)
            ),
        )

    def test_semantic_model_cannot_pull_in_search_or_provider_runtimes(self):
        name = "ash-semantic-model"
        for target in ("ash-search", "ash-model-provider"):
            with self.subTest(target=target):
                consumer = self.package(
                    name,
                    "crates/semantic-model",
                    deps=[{"name": "adapter", "kind": None}],
                )
                adapter = self.package(
                    "adapter",
                    "crates/adapter",
                    deps=[{"name": target, "kind": None}],
                )
                runtime = self.package(target, f"crates/{target}")
                self.assertIn(
                    f"forbidden dependency path: {name} -> adapter -> {target}",
                    dependencies.boundary_errors(
                        self.root, self.metadata(consumer, adapter, runtime)
                    ),
                )

    def test_core_and_hooks_share_contracts_without_reverse_execution_dependency(self):
        api = self.package("ash-core-api", "crates/core-api")
        core = self.package(
            "ash-core", "crates/core", deps=[{"name": "ash-core-api", "kind": None}]
        )
        hooks = self.package(
            "ash-hooks", "crates/hooks", deps=[{"name": "ash-core-api", "kind": None}]
        )
        self.assertEqual(
            dependencies.boundary_errors(self.root, self.metadata(api, core, hooks)), []
        )

    def test_daemon_cannot_reach_server_through_client(self):
        for target in ("ash-app-server", "ash-app-server-runtime"):
            with self.subTest(target=target):
                daemon = self.package(
                    "ash-app-server-daemon",
                    "crates/app-server-daemon",
                    deps=[{"name": "client", "kind": None}],
                )
                client = self.package(
                    "client", "crates/client", deps=[{"name": target, "kind": None}]
                )
                server = self.package(target, "crates/app-server")
                self.assertIn(
                    f"ash-app-server-daemon -> client -> {target}",
                    dependencies.boundary_errors(
                        self.root, self.metadata(daemon, client, server)
                    )[0],
                )

    def test_agent_handlers_use_contracts_and_allow_core_in_server_assembly(self):
        server = self.root / "crates/app-server/src/server"
        server.mkdir(parents=True)
        server.with_suffix(".rs").write_text("use ash_core::ThreadController;\n")
        for name in dependencies.AGENT_HANDLERS:
            path = server / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text("use core_api::AgentRuntime;\n")
        self.assertEqual(dependencies.agent_handler_errors(self.root), [])
        for name in dependencies.AGENT_HANDLERS:
            for source in (
                "use ash_core as runtime;",
                "fn agent_runtime(&self) -> ash_core::Runtime<'_>;",
                "self\n    .threads.read_thread(id)",
                "self.turn_backend.start(id)",
                "self.multi_agent.cancel_descendants(id)",
                "self.turn_executor_snapshot()",
            ):
                with self.subTest(handler=name, source=source):
                    path = server / name
                    path.write_text(source)
                    errors = dependencies.agent_handler_errors(self.root)
                    self.assertEqual(len(errors), 1)
                    self.assertIn(str(path.relative_to(self.root)), errors[0])
                    self.assertIn("must use core-api", errors[0])
                    path.write_text("use core_api::AgentRuntime;\n")

    def test_old_agent_handler_paths_do_not_replace_the_current_processors(self):
        server = self.root / "crates/app-server/src/server"
        server.mkdir(parents=True)
        for name in ("operations.rs", "session_operations.rs", "queue_operations.rs"):
            (server / name).write_text("use core_api::AgentRuntime;\n")
        errors = dependencies.agent_handler_errors(self.root)
        for name in ("agent", "sessions", "queue"):
            path = (
                Path("crates/app-server/src/server/request_processors") / f"{name}.rs"
            )
            self.assertTrue(
                any(f"{path}: missing Agent handler" in error for error in errors)
            )

    def test_missing_agent_handler_requires_updating_the_boundary_rule(self):
        errors = dependencies.agent_handler_errors(self.root)
        self.assertEqual(len(errors), len(dependencies.AGENT_HANDLERS))
        self.assertIn("missing Agent handler", errors[0])

    def test_version_policy_rejects_growth_changes_and_stale_entries(self):
        policy = {
            "multiple_versions": [
                {
                    "name": "foo",
                    "versions": ["1", "2"],
                    "reason": "different upstream APIs",
                }
            ]
        }
        self.assertEqual(dependencies.version_errors({"foo": {"1", "2"}}, policy), [])
        for actual in (
            {"foo": {"1", "2", "3"}},
            {"foo": {"1", "3"}},
            {},
            {"bar": {"1", "2"}},
        ):
            self.assertTrue(dependencies.version_errors(actual, policy))

    def test_duplicate_identity_includes_source(self):
        lock = {
            "package": [
                {"name": "foo", "version": "1", "source": source}
                for source in (
                    "git+https://example.com/a#1",
                    "git+https://example.com/a#2",
                )
            ]
        }
        self.assertEqual(len(dependencies.duplicate_versions(lock)["foo"]), 2)

    def test_policy_requires_reasons_and_unique_entries(self):
        self.assertTrue(
            dependencies.version_errors(
                {},
                {
                    "multiple_versions": [
                        {"name": "foo", "versions": ["1", "1"], "reason": ""}
                    ]
                },
            )
        )

    def test_shear_fails_on_dependency_warnings_but_reports_file_notes(self):
        report = {
            "findings": [
                {"code": "shear/unlinked_files", "message": "orphan.rs"},
                {
                    "code": "shear/unused_dependency",
                    "file": "crates/a/Cargo.toml",
                    "message": "unused optional dependency `serde`",
                },
            ]
        }
        result = subprocess.CompletedProcess([], 1, json.dumps(report), "")
        with (
            patch(
                "dependencies.subprocess.check_output",
                return_value=f"Version: {dependencies.SHEAR_VERSION}",
            ),
            patch("dependencies.subprocess.run", return_value=result),
        ):
            errors = dependencies.shear_errors("cargo-shear", self.root)
        self.assertEqual(
            errors, ["crates/a/Cargo.toml: unused optional dependency `serde`"]
        )

    def test_shear_tool_failure_is_not_a_pass(self):
        with (
            patch(
                "dependencies.subprocess.check_output",
                return_value=f"Version: {dependencies.SHEAR_VERSION}",
            ),
            patch(
                "dependencies.subprocess.run",
                return_value=subprocess.CompletedProcess([], 2, "", "metadata failed"),
            ),
        ):
            self.assertIn(
                "metadata failed",
                dependencies.shear_errors("cargo-shear", self.root)[0],
            )


if __name__ == "__main__":
    unittest.main()
