import gzip
import hashlib
import io
import json
import os
import stat
import subprocess
import sys
import tarfile
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from build.builtin import copy_builtin_extensions
from build.builtin import write_builtin_extension_index
from build.lib.package_test_support import (
    prepare_builtin_fixture,
    copy_debug_runtime_fixture,
)
from build.lib.targets import TARGETS
from build.lib.package_binaries import INTERNAL_PROGRAMS
from build.code.package import build_code_package
from build.app_server import main as build_main
from build.app_server import parse_arguments as parse_build_arguments
from build.lib.bubblewrap import load_vendored_source, resolve_bubblewrap
from build.lib.package import (
    LAYOUT,
    build_package_directory,
    copy_builtin_skills,
    file_sha256,
    load_protocol_metadata,
    package_build_id,
    validate_product_services,
    record_system_signing,
    require_verified_system_signing,
    system_signing_artifacts,
    validate_package_directory,
)
from build.lib.node import (
    NodeResolution,
    artifact_for_target,
    load_node_lock,
    resolve_node,
)
from build.lib.ripgrep import load_lock, resolve_ripgrep
from build.lib.executable import ExecutableResolution
from build.lib import executable
from build.lib.version import read_workspace_version
from build.lib.package_test_support import (
    create_package_sources,
    create_runtime_package,
)

REPOSITORY_ROOT = Path(__file__).resolve().parents[2]


PRODUCTION_LOCK = REPOSITORY_ROOT / "third_party" / "ripgrep" / "runtime-lock.json"
PRODUCTION_NODE_LOCK = REPOSITORY_ROOT / "third_party" / "node" / "runtime-lock.json"
PRODUCTION_BUBBLEWRAP_SOURCE = REPOSITORY_ROOT / "crates" / "vendor" / "bubblewrap"


class PackageTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        temporary = tempfile.TemporaryDirectory(prefix="ash package sources ")
        cls.addClassCleanup(temporary.cleanup)
        cls.package_sources = create_package_sources(Path(temporary.name))

    def setUp(self) -> None:
        boundary = patch(
            "build.lib.js_debug.copy_runtime", side_effect=copy_debug_runtime_fixture
        )
        boundary.start()
        self.addCleanup(boundary.stop)
        boundary = patch("build.app_server.generate_protocol", return_value=False)
        boundary.start()
        self.addCleanup(boundary.stop)
        boundary = patch("build.app_server._prepare_builtin_extensions")
        boundary.start()
        self.addCleanup(boundary.stop)
        boundary = patch(
            "build.lib.package_binaries.cargo_command_packages", return_value=set()
        )
        boundary.start()
        self.addCleanup(boundary.stop)

    def test_bundled_github_workflow_matches_extensions_release(self) -> None:
        lock = json.loads(
            (REPOSITORY_ROOT / "crates/skills/github-workflow.lock.json").read_bytes()
        )
        with tempfile.TemporaryDirectory() as temporary:
            skills = Path(temporary) / "skills"
            copy_builtin_skills(REPOSITORY_ROOT, skills)
            workflow = skills / "github-workflow"
            self.assertEqual(
                {path.name: file_sha256(path) for path in workflow.iterdir()},
                lock["sha256"],
                f"Reimport {lock['package']}@{lock['version']} with "
                "build/builtin/sync_github_workflow.py",
            )

    def test_typescript_index_keeps_manifest_and_digest_without_resource_body(
        self,
    ) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            extensions = root / "extensions"
            package = extensions / "typescript-basics"
            package.mkdir(parents=True)
            manifest = b'{"name":"typescript","publisher":"vscode","ashLanguageServers":{"version":2}}'
            body = b"typescript runtime payload excluded from the index"
            (package / "package.json").write_bytes(manifest)
            (package / "server.mjs").write_bytes(body)
            index = root / "extensions.index"

            write_builtin_extension_index(extensions, index)

            contents = gzip.decompress(index.read_bytes())
            self.assertTrue(contents.startswith(b"ASH-EXTENSIONS\0\x02"))
            self.assertIn(manifest, contents)
            self.assertIn(hashlib.sha256(body).digest(), contents)
            self.assertNotIn(body, contents)

    def test_release_builder_reads_update_key_from_environment(self) -> None:
        with patch.dict(os.environ, {"ASH_UPDATE_PUBLIC_KEY": "a" * 64}):
            options = parse_build_arguments(["--package-dir", "package"])
            self.assertEqual(options.update_public_key, "a" * 64)
            override = parse_build_arguments(
                ["--package-dir", "package", "--update-public-key", "b" * 64]
            )
            self.assertEqual(override.update_public_key, "b" * 64)

    def test_reads_only_the_workspace_package_version(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            manifest = Path(temporary) / "Cargo.toml"
            manifest.write_text(
                "[package]\nversion = '9.9.9'\n"
                "[workspace.package]\nversion = '1.2.3' # release version\n",
                encoding="utf-8",
            )
            self.assertEqual(read_workspace_version(manifest), "1.2.3")

    def test_rejects_missing_or_invalid_workspace_versions(self) -> None:
        manifests = (
            "[workspace.package]\nlicense = 'MIT'\n[package]\nversion = '9.9.9'\n",
            "[package]\nversion = '9.9.9'\n",
            "workspace = 'invalid'\n",
            "[workspace.package]\nversion = 123\n",
            "[workspace.package]\nversion = ''\n",
        )
        with tempfile.TemporaryDirectory() as temporary:
            manifest = Path(temporary) / "Cargo.toml"
            for source in manifests:
                with self.subTest(source=source):
                    manifest.write_text(source, encoding="utf-8")
                    with self.assertRaisesRegex(RuntimeError, "workspace.package"):
                        read_workspace_version(manifest)

    def test_build_command_stages_all_cargo_reported_binaries(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            names = (
                "ash-app-server",
                "ash-pdf-worker",
                "ash-app-tools-verdict",
                "ash-connectors-catalog",
                "ash-dictation-policy",
                "ash-voice-policy",
                "ash-chatgpt-usage",
                "ash-glm-usage",
                "ash-kimi-usage",
                "ash-supergrok-usage",
                "ash-app-server-daemon",
                "ash-code-mode-host",
                "ash-git-extension",
                "ash-markdown-math",
                "ash-media-processing",
                "ash-markdown-language-features",
                "ash-github-authentication",
                "ash-github-extension",
                "ash-remote-ssh-extension",
                "ash-dev-container-provider",
                "ash-debug-lldb",
                "ash-debug-javascript",
                "ash-debug-server-ready",
                "ash-voice-host",
                "ash-livekit-client",
                "ash-realtime-voice",
                "ash-collab-server",
                "ash-remote",
                "ash-remote-host",
                "ash-remote-server",
                "ash-exec-server",
            )
            artifacts = [
                json.dumps(
                    {
                        "reason": "compiler-artifact",
                        "target": {"kind": ["bin"], "name": name},
                        "executable": str(executable_file(root / name, name.encode())),
                    }
                )
                for name in names
            ]
            rg = executable_file(root / "rg", b"ripgrep")
            tgrep = executable_file(root / "tgrep", b"tgrep")
            output = root / "package"

            def run_command(command, **kwargs):
                self.assertEqual("build", command[1])
                return subprocess.CompletedProcess(command, 0, "\n".join(artifacts))

            with (
                patch("build.app_server.REPOSITORY_ROOT", self.package_sources),
                patch(
                    "build.app_server.resolve_tgrep",
                    return_value=test_tgrep_resolution(root),
                ),
                patch(
                    "build.app_server.resolve_ffmpeg",
                    return_value=test_tgrep_resolution(root),
                ),
                patch(
                    "build.app_server.resolve_github_mcp",
                    return_value=test_tgrep_resolution(root),
                ),
                patch("build.lib.package_binaries.cargo_environment", return_value={}),
                patch(
                    "build.lib.media_package.resolve_livekit",
                    return_value=executable_file(root / "livekit", b"livekit"),
                ),
                patch(
                    "build.lib.package_binaries.subprocess.run",
                    side_effect=run_command,
                ) as run,
            ):
                self.assertEqual(
                    0,
                    build_main(
                        [
                            "--target",
                            "aarch64-apple-darwin",
                            "--package-dir",
                            str(output),
                            "--rg-bin",
                            str(rg),
                            "--tgrep-bin",
                            str(tgrep),
                            "--javascript-runtime",
                            "host-provided-node",
                        ]
                    ),
                )
            self.assertEqual(
                set(names),
                {
                    command[i + 1]
                    for call in run.call_args_list
                    for command in [call.args[0]]
                    for i, value in enumerate(command)
                    if value == "--bin"
                },
            )
            for name in names:
                package = (
                    output.with_name(output.name + "-media")
                    if name
                    in ("ash-livekit-client", "ash-realtime-voice", "ash-voice-host")
                    else output
                )
                self.assertEqual(name.encode(), (package / "bin" / name).read_bytes())
            self.assertFalse((output / "bin/ash-external-js-ext").exists())
            metadata = json.loads((output / "ash-package.json").read_text())
            self.assertNotIn("jsExtensionHost", metadata["components"])

    def test_default_packages_keep_node_resources_and_code_mode_without_v8_extension_host(
        self,
    ):
        for target in (
            "x86_64-pc-windows-msvc",
            "aarch64-apple-darwin",
            "x86_64-unknown-linux-gnu",
        ):
            with (
                self.subTest(target=target),
                tempfile.TemporaryDirectory() as temporary,
            ):
                output = create_runtime_package(Path(temporary), target)
                spec = TARGETS[target]
                metadata = json.loads((output / "ash-package.json").read_text())
                self.assertNotIn("jsExtensionHost", metadata["components"])
                self.assertNotIn(
                    "jsExtensionHost", system_signing_artifacts(output, spec)
                )
                self.assertFalse(
                    (output / "bin" / spec.js_extension_host_name).exists()
                )
                self.assertTrue((output / "bin" / spec.code_mode_host_name).is_file())
                self.assertEqual(
                    (output / "ash-resources/tgrep/managed-policy.json").read_bytes(),
                    (REPOSITORY_ROOT / "crates/tgrep/managed-policy.json").read_bytes(),
                )
                self.assertTrue(
                    system_signing_artifacts(output, spec)["pdfWorker"].is_file()
                )
                signed = system_signing_artifacts(output, spec)
                for name, component in INTERNAL_PROGRAMS.items():
                    self.assertEqual(
                        signed[component],
                        output / "bin" / (name + spec.executable_suffix),
                    )
                    self.assertTrue(signed[component].is_file())
                libraries = list((output / "ash-resources/pdfium").iterdir())
                self.assertEqual(len(libraries), 1)
                self.assertEqual(libraries[0].read_bytes(), b"PDFium fixture library")
                self.assertEqual(
                    (
                        output / "ash-resources/licenses/pdfium/PDFium-LICENSE"
                    ).read_bytes(),
                    b"PDFium fixture license",
                )
                for name in (
                    "node.mjs",
                    "development.mjs",
                    "ash.mjs",
                    "host.mjs",
                    "scm.js",
                ):
                    self.assertTrue(
                        (output / "ash-resources/extension-host" / name).is_file()
                    )

    def test_explicit_v8_host_packages_keep_their_component_integrity_and_signing(self):
        with tempfile.TemporaryDirectory() as temporary:
            output = create_runtime_package(
                Path(temporary), "x86_64-pc-windows-msvc", include_js_host=True
            )
            spec = TARGETS["x86_64-pc-windows-msvc"]
            self.assertIn("jsExtensionHost", system_signing_artifacts(output, spec))
            (output / "bin" / spec.js_extension_host_name).unlink()
            with self.assertRaisesRegex(RuntimeError, "Optional package executable"):
                validate_package_directory(output, spec)

    def test_package_requires_github_tool_catalog_even_with_consistent_manifest(self):
        with tempfile.TemporaryDirectory() as temporary:
            spec = TARGETS["aarch64-apple-darwin"]
            output = create_runtime_package(Path(temporary), spec.target)
            catalog = "ash-resources/extensions/github/agent/tools.yaml"
            (output / catalog).unlink()
            # Reproduce an incomplete build, not a file lost after publication.
            manifest = output / "ash-package.json"
            identity = json.loads(manifest.read_bytes())
            files = identity.pop("files")
            del files[catalog], identity["buildId"]
            metadata = {
                **identity,
                "files": files,
                "buildId": package_build_id(identity, files),
            }
            manifest.write_text(json.dumps(metadata), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "github/agent/tools.yaml"):
                validate_package_directory(output, spec)

    def test_component_digest_is_checked_against_package_bytes(self):
        with tempfile.TemporaryDirectory() as temporary:
            spec = TARGETS["x86_64-pc-windows-msvc"]
            output = create_runtime_package(Path(temporary), spec.target)
            metadata_path = output / "ash-package.json"
            metadata = json.loads(metadata_path.read_text(encoding="utf-8"))
            component = metadata["components"]["appServer"]
            self.assertEqual(
                component["binarySha256"], metadata["files"][metadata["entrypoint"]]
            )

            component["binarySha256"] = "0" * 64
            metadata_path.write_text(json.dumps(metadata), encoding="utf-8")
            with self.assertRaisesRegex(
                RuntimeError, "Package component digest does not match: appServer"
            ):
                validate_package_directory(output, spec)

    def test_product_services_requires_every_sources_regular_trust_root(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            official = {"name": "ash", "trustedRoot": "extensions-root.json"}
            vendor = {"name": "vendor", "trustedRoot": "vendor/root.json"}
            (root / "extensions-root.json").write_text("official root")
            (root / "vendor").mkdir()
            (root / "vendor/root.json").write_text("vendor root")
            config = root / "product-services.json"
            config.write_text(
                json.dumps({"schemaVersion": 3, "extensionSources": [official, vendor]})
            )
            validate_product_services(root)
            (root / "vendor/root.json").unlink()
            with self.assertRaises(FileNotFoundError):
                validate_product_services(root)
            (root / "empty.json").write_text("")
            for source in [
                official,
                {"name": "vendor\n", "trustedRoot": "extensions-root.json"},
                {"name": "vendor", "trustedRoot": "../root.json"},
                {"name": "vendor", "trustedRoot": "/root.json"},
                {"name": "vendor", "trustedRoot": "C:\\root.json"},
                {"name": "vendor", "trustedRoot": "empty.json"},
            ]:
                with self.subTest(source=source):
                    config.write_text(
                        json.dumps(
                            {"schemaVersion": 3, "extensionSources": [official, source]}
                        )
                    )
                    with self.assertRaises(RuntimeError):
                        validate_product_services(root)

    @unittest.skipIf(os.name == "nt", "symbolic links require Windows privileges")
    def test_product_services_rejects_a_symbolic_trust_root_directory(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            parent = Path(temporary)
            root = parent / "product"
            root.mkdir()
            (root / "extensions-root.json").write_text("official root")
            (parent / "root.json").write_text("outside root")
            (root / "linked").symlink_to(parent, target_is_directory=True)
            (root / "product-services.json").write_text(
                json.dumps(
                    {
                        "schemaVersion": 3,
                        "extensionSources": [
                            {"name": "ash", "trustedRoot": "extensions-root.json"},
                            {"name": "vendor", "trustedRoot": "linked/root.json"},
                        ],
                    }
                )
            )
            with self.assertRaises(RuntimeError):
                validate_product_services(root)

    BUILT_IN_EXTENSIONS = [
        "bat",
        "bazel",
        "clojure",
        "coffeescript",
        "cpp",
        "csharp",
        "css",
        "dart",
        "debug-javascript",
        "debug-lldb",
        "debug-server-ready",
        "dev-containers",
        "diff",
        "docker",
        "dotenv",
        "extension-development",
        "git",
        "git-base",
        "github",
        "github-authentication",
        "go",
        "groovy",
        "html",
        "ini",
        "java",
        "javascript",
        "json",
        "json-language-features",
        "julia",
        "keymap-sublime",
        "log",
        "lua",
        "make",
        "markdown-basics",
        "markdown-language-features",
        "markdown-math",
        "media-preview",
        "media-processing",
        "office",
        "perl",
        "php",
        "powershell",
        "python",
        "r",
        "remote-ssh",
        "remote-workspace",
        "ruby",
        "rust",
        "shellscript",
        "snow",
        "sql",
        "swift",
        "theme-defaults",
        "theme-examples",
        "theme-seti",
        "toml",
        "typescript-basics",
        "xml",
        "yaml",
    ]
    BUILT_IN_EXTENSIONS.extend(
        manifest.parent.name
        for manifest in (REPOSITORY_ROOT / "extensions").glob("*/package.json")
        if "ashBuiltinEditor" in json.loads(manifest.read_text(encoding="utf-8"))
    )
    BUILT_IN_EXTENSIONS.sort()

    def test_product_protocol_metadata_comes_from_prepared_metadata(self) -> None:
        metadata = {"major": 7, "schemaHash": "sha256:" + "a" * 64}
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            path = root / ".build/protocol/metadata.json"
            path.parent.mkdir(parents=True)
            path.write_text(json.dumps(metadata), encoding="utf-8")
            with patch(
                "subprocess.run",
                side_effect=AssertionError("metadata must not run Cargo"),
            ):
                self.assertEqual(metadata, load_protocol_metadata(root))

    def test_rejects_invalid_protocol_metadata(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            path = root / ".build/protocol/metadata.json"
            path.parent.mkdir(parents=True)
            for value in (
                [],
                {},
                {"major": True, "schemaHash": "sha256:" + "a" * 64},
                {"major": 7, "schemaHash": "invalid"},
            ):
                with self.subTest(metadata=value):
                    path.write_text(json.dumps(value), encoding="utf-8")
                    with self.assertRaisesRegex(RuntimeError, "protocol metadata"):
                        load_protocol_metadata(root)

    def test_production_lock_covers_every_package_target(self) -> None:
        lock = load_lock(PRODUCTION_LOCK)

        self.assertEqual(set(TARGETS), set(lock["packageTargets"]))
        for artifact_key in lock["packageTargets"].values():
            artifact = lock["artifacts"][artifact_key]
            self.assertEqual(64, len(artifact["sha256"]))
            self.assertIn(artifact["format"], ("tar.gz", "zip"))

        media_lock = executable.load_lock(
            REPOSITORY_ROOT / "third_party/ffmpeg/runtime-lock.json", "ffmpeg"
        )
        self.assertEqual(set(TARGETS), set(media_lock["packageTargets"]))
        for target, spec in TARGETS.items():
            media = executable.artifact_for_target(media_lock, target)
            self.assertTrue(
                media.executable_member.startswith("imageio_ffmpeg/binaries/ffmpeg-")
            )
            self.assertEqual(spec.is_windows, media.executable_member.endswith(".exe"))

        github_lock = executable.load_lock(
            REPOSITORY_ROOT / "third_party/github-mcp-server/runtime-lock.json",
            "github-mcp-server",
        )
        self.assertEqual(set(TARGETS), set(github_lock["packageTargets"]))
        for target, spec in TARGETS.items():
            artifact = executable.artifact_for_target(github_lock, target)
            self.assertEqual(
                "github-mcp-server" + spec.executable_suffix, artifact.executable_member
            )

        node_lock = load_node_lock(PRODUCTION_NODE_LOCK)
        self.assertEqual(
            set(TARGETS),
            set(node_lock["packageTargets"]) | set(node_lock["licenseTargets"]),
        )
        for artifact in node_lock["artifacts"].values():
            self.assertEqual(64, len(artifact["sha256"]))
            self.assertIn(artifact["format"], ("tar.xz", "zip"))

        bubblewrap_source = load_vendored_source(PRODUCTION_BUBBLEWRAP_SOURCE)
        self.assertEqual("0.13.0", bubblewrap_source.version)
        self.assertEqual(64, len(bubblewrap_source.archive_sha256))

    def test_node_lock_requires_an_explicit_musl_binary(self) -> None:
        lock = load_node_lock(PRODUCTION_NODE_LOCK)

        with self.assertRaisesRegex(RuntimeError, "pass --node-bin"):
            artifact_for_target(lock, "x86_64-unknown-linux-musl")
        license_artifact = artifact_for_target(
            lock,
            "x86_64-unknown-linux-musl",
            license_only=True,
        )
        self.assertEqual("linux-x64", license_artifact.key)

    def test_code_package_composes_a_canonical_runtime(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            server_binary = executable_file(root / "ash-source", b"ash-app-server")
            daemon_binary = executable_file(
                root / "daemon-source", b"ash-app-server-daemon"
            )
            code_mode_host_binary = executable_file(
                root / "code-mode-host-source", b"ash-code-mode-host"
            )
            cli_binary = executable_file(root / "cli-source", b"ash-cli")
            rg_binary = executable_file(root / "rg-source", b"ripgrep")
            runtime_output = root / "runtime"
            output = root / "package"
            spec = TARGETS["aarch64-apple-darwin"]
            ripgrep = resolve_ripgrep(
                spec,
                PRODUCTION_LOCK,
                root / "cache",
                explicit_binary=rg_binary,
            )
            node = test_node_resolution(root, spec)

            build_package_directory(
                runtime_output,
                self.package_sources,
                read_workspace_version(REPOSITORY_ROOT / "Cargo.toml"),
                spec,
                server_binary,
                executable_file(root / "remote-source", b"remote"),
                executable_file(root / "remote-server-source", b"remote-server"),
                executable_file(root / "exec-server-source", b"exec-server"),
                daemon_binary,
                code_mode_host_binary,
                executable_file(
                    root / "external-js-ext-source", b"ash-external-js-ext"
                ),
                ripgrep,
                test_tgrep_resolution(root),
                node,
                pdf_worker_binary=executable_file(
                    root / "pdf-worker-source", b"pdf-worker"
                ),
                internal_programs={
                    name: executable_file(root / name, name.encode())
                    for name in INTERNAL_PROGRAMS
                },
                media_processing_binary=executable_file(
                    root / "media-processing", b"media-extension"
                ),
                markdown_math_binary=executable_file(
                    root / "math-extension", b"math-extension"
                ),
                markdown_extension_binary=executable_file(
                    root / "markdown-language-features", b"markdown-extension"
                ),
                lldb_extension_binary=executable_file(
                    root / "lldb-extension", b"lldb-extension"
                ),
                git_extension_binary=executable_file(
                    root / "git-extension", b"git-extension"
                ),
                remote_ssh_extension_binary=executable_file(
                    root / "remote-ssh-extension", b"remote-ssh-extension"
                ),
                github_authentication_binary=executable_file(
                    root / "github-authentication", b"github-authentication"
                ),
                ffmpeg_binary=executable_file(root / "ffmpeg", b"ffmpeg"),
                github_mcp_binary=executable_file(
                    root / "github-mcp-server", b"github-mcp"
                ),
                github_extension_binary=executable_file(
                    root / "github-extension", b"github-extension"
                ),
                remote_host_binary=executable_file(
                    root / "remote-host", b"remote-host"
                ),
                voice_host_binary=executable_file(root / "voice", b"voice"),
                collaboration_server_binary=executable_file(
                    root / "collaboration", b"collaboration"
                ),
                livekit={
                    "executable": str(executable_file(root / "livekit", b"livekit")),
                },
                update_public_key="11" * 32,
            )
            self.assertEqual(
                "11" * 32,
                json.loads((runtime_output / "ash-package.json").read_text())[
                    "components"
                ]["appServer"]["updatePublicKey"],
            )
            self.assertNotIn(
                "cli",
                json.loads((runtime_output / "ash-package.json").read_text())[
                    "components"
                ],
            )
            build_code_package(runtime_output, output, cli_binary, "11" * 32)
            self.assertTrue(
                {
                    "voiceHost",
                    "collaborationServer",
                    "livekit",
                    "mediaProcessing",
                    "ffmpeg",
                }
                <= set(system_signing_artifacts(output, spec))
            )

            self.assertEqual(
                b"ash-app-server", (output / "bin" / "ash-app-server").read_bytes()
            )
            self.assertEqual(
                b"ash-app-server-daemon",
                (output / "bin" / "ash-app-server-daemon").read_bytes(),
            )
            self.assertEqual(
                b"ash-code-mode-host",
                (output / "bin" / "ash-code-mode-host").read_bytes(),
            )
            self.assertEqual(b"ffmpeg", (output / "bin" / "ffmpeg").read_bytes())
            self.assertEqual(b"ash-cli", (output / "bin" / "ash").read_bytes())
            self.assertEqual(b"ripgrep", (output / "ash-path" / "rg").read_bytes())
            for item in LAYOUT["licenses"]:
                with self.subTest(license=item["source"]):
                    self.assertEqual(
                        (REPOSITORY_ROOT / item["source"]).read_bytes(),
                        (output / item["destination"]).read_bytes(),
                    )
            self.assertEqual(
                b"node",
                (output / "ash-resources" / "node" / "bin" / "node").read_bytes(),
            )
            self.assertTrue(os.access(str(output / "bin" / "ash-app-server"), os.X_OK))
            self.assertTrue(os.access(str(output / "ash-path" / "rg"), os.X_OK))
            self.assertTrue(
                (
                    output / "ash-resources" / "licenses" / "ripgrep" / "LICENSE-MIT"
                ).is_file()
            )
            self.assertEqual(
                (REPOSITORY_ROOT / "third_party" / "vscode" / "LICENSE.txt").read_text(
                    encoding="utf-8"
                ),
                (
                    output / "ash-resources" / "licenses" / "vscode" / "LICENSE.txt"
                ).read_text(encoding="utf-8"),
            )
            self.assertEqual(
                (
                    REPOSITORY_ROOT
                    / "crates"
                    / "skills"
                    / "assets"
                    / "skill-creator"
                    / "SKILL.md"
                ).read_text(encoding="utf-8"),
                (
                    output / "ash-resources" / "skills" / "skill-creator" / "SKILL.md"
                ).read_text(encoding="utf-8"),
            )
            self.assertTrue((output / "ash-resources" / "extensions").is_dir())
            authentication = (
                output / "ash-resources" / "extensions" / "github-authentication"
            )
            self.assertEqual(
                "rust",
                json.loads((authentication / "package.json").read_text())["ashRuntime"][
                    "kind"
                ],
            )
            self.assertFalse((authentication / "Cargo.toml").exists())
            self.assertFalse((authentication / "src").exists())
            self.assertEqual(
                b"github-authentication",
                (output / "bin" / "ash-github-authentication").read_bytes(),
            )
            self.assertEqual(
                b"github-mcp", (output / "bin/github-mcp-server").read_bytes()
            )
            self.assertTrue(
                (output / "ash-resources/licenses/github-mcp-server/LICENSE").is_file()
            )
            github_extension = output / "ash-resources" / "extensions" / "github"
            github_manifest = json.loads(
                (github_extension / "package.json").read_text()
            )
            self.assertEqual("rust", github_manifest["ashRuntime"]["kind"])
            self.assertEqual(
                "ash-github-extension", github_manifest["ashRuntime"]["entrypoint"]
            )
            self.assertEqual(
                ["github.api.v2", "github.api.v3", "github.api.v4"],
                github_manifest["ashRuntime"]["capabilities"],
            )
            self.assertEqual(
                (github_extension / "agent/tools.yaml").read_bytes(),
                (REPOSITORY_ROOT / "extensions/github/agent/tools.yaml").read_bytes(),
            )
            self.assertFalse((github_extension / "src").exists())
            self.assertFalse((github_extension / "Cargo.toml").exists())
            self.assertEqual(
                b"github-extension",
                (output / "bin" / "ash-github-extension").read_bytes(),
            )
            self.assertEqual(
                json.loads(
                    (
                        REPOSITORY_ROOT / "extensions/github/package.nls.zh-CN.json"
                    ).read_text(encoding="utf-8")
                )["description"],
                json.loads(
                    (github_extension / "package.nls.zh-CN.json").read_text(
                        encoding="utf-8"
                    )
                )["description"],
            )
            git_extension = output / "ash-resources" / "extensions" / "git"
            git_manifest = json.loads((git_extension / "package.json").read_text())
            self.assertEqual("rust", git_manifest["ashRuntime"]["kind"])
            self.assertEqual(
                "ash-git-extension", git_manifest["ashRuntime"]["entrypoint"]
            )
            self.assertNotIn("browser", git_manifest)
            self.assertFalse((git_extension / "src").exists())
            self.assertFalse((git_extension / "browser").exists())
            self.assertFalse((git_extension / "Cargo.toml").exists())
            self.assertEqual(
                b"git-extension", (output / "bin" / "ash-git-extension").read_bytes()
            )
            index = output / "ash-resources/extensions.index"
            with gzip.open(index, "rb") as packed:
                self.assertEqual(packed.read(16), b"ASH-EXTENSIONS\0\x02")
            metadata = json.loads((output / "ash-package.json").read_text())
            self.assertIn("ash-resources/extensions.index", metadata["files"])
            self.assertEqual(
                b"markdown-extension",
                (output / "bin" / "ash-markdown-language-features").read_bytes(),
            )
            self.assertEqual(
                b"math-extension", (output / "bin" / "ash-markdown-math").read_bytes()
            )
            self.assertEqual(
                b"lldb-extension", (output / "bin" / "ash-debug-lldb").read_bytes()
            )
            self.assertIn("lldbExtension", system_signing_artifacts(output, spec))
            lldb = output / "ash-resources/extensions/debug-lldb"
            self.assertEqual(
                "ash-debug-lldb",
                json.loads((lldb / "package.json").read_text())["ashRuntime"][
                    "entrypoint"
                ],
            )
            self.assertFalse((lldb / "src").exists())
            self.assertEqual(
                "1.12.3", json.loads((lldb / "runtime.json").read_text())["version"]
            )
            self.assertIn(
                "command.install",
                json.loads(
                    (lldb / "package.nls.zh-CN.json").read_text(encoding="utf-8")
                ),
            )
            media = output / "ash-resources/extensions/media-processing"
            self.assertEqual(
                "ash-media-processing",
                json.loads((media / "package.json").read_text())["ashRuntime"][
                    "entrypoint"
                ],
            )
            self.assertFalse((media / "src").exists())
            self.assertEqual(
                b"media-extension",
                (output / "bin" / "ash-media-processing").read_bytes(),
            )
            math = output / "ash-resources/extensions/markdown-math"
            self.assertEqual(
                "ash-markdown-math",
                json.loads((math / "package.json").read_text())["ashRuntime"][
                    "entrypoint"
                ],
            )
            self.assertFalse((math / "src").exists())
            markdown = output / "ash-resources/extensions/markdown-language-features"
            self.assertEqual(
                "rust",
                json.loads((markdown / "package.json").read_text())["ashRuntime"][
                    "kind"
                ],
            )
            self.assertFalse((markdown / "src").exists())
            self.assertIn(
                "仓库",
                json.loads(
                    (git_extension / "package.nls.zh-CN.json").read_text(
                        encoding="utf-8"
                    )
                )["description"],
            )
            product_services = json.loads(
                (
                    output
                    / "ash-resources"
                    / "product-services"
                    / "product-services.json"
                ).read_text(encoding="utf-8")
            )
            self.assertEqual(
                "extensions-root.json",
                next(
                    source
                    for source in product_services["extensionSources"]
                    if source["name"] == "ash"
                )["trustedRoot"],
            )
            self.assertEqual(
                (
                    REPOSITORY_ROOT
                    / "resources"
                    / "product-services"
                    / "extensions-root.json"
                ).read_bytes(),
                (
                    output
                    / "ash-resources"
                    / "product-services"
                    / "extensions-root.json"
                ).read_bytes(),
            )
            self.assertEqual(
                [
                    path.name
                    for path in sorted(
                        (output / "ash-resources" / "extensions").iterdir(),
                        key=lambda path: path.name,
                    )
                ],
                self.BUILT_IN_EXTENSIONS,
            )
            self.assertIn(
                '"name": "json"',
                (
                    output / "ash-resources" / "extensions" / "json" / "package.json"
                ).read_text(encoding="utf-8"),
            )

            self.assert_extension_resources(output / "ash-resources" / "extensions")
            office = output / "ash-resources" / "extensions" / "office"
            for directory in ("browser", "common", "test"):
                self.assertFalse((office / directory).exists())
            metadata = json.loads(
                (output / "ash-package.json").read_text(encoding="utf-8")
            )
            self.assertEqual(2, metadata["layoutVersion"])
            self.assertEqual("release", metadata["buildProfile"])
            self.assertEqual(
                hashlib.sha256(b"ash-app-server").hexdigest(),
                metadata["files"]["bin/ash-app-server"],
            )
            self.assertEqual({"kind": "packagedNode"}, metadata["javascriptRuntime"])
            self.assertEqual("aarch64-apple-darwin", metadata["target"])
            self.assertEqual(
                "local-override", metadata["components"]["ripgrep"]["source"]
            )
            self.assertEqual("local-override", metadata["components"]["node"]["source"])
            self.assertRegex(metadata["buildId"], r"^sha256:[a-f0-9]{64}$")
            self.assertEqual(
                load_protocol_metadata(self.package_sources),
                metadata["protocol"],
            )
            self.assertEqual(
                hashlib.sha256(b"ash-app-server").hexdigest(),
                metadata["components"]["appServer"]["binarySha256"],
            )
            self.assertEqual(
                hashlib.sha256(b"ash-app-server-daemon").hexdigest(),
                metadata["components"]["appServerDaemon"]["binarySha256"],
            )
            self.assertEqual(
                hashlib.sha256(b"ash-cli").hexdigest(),
                metadata["components"]["cli"]["binarySha256"],
            )
            self.assertEqual(
                "11" * 32,
                metadata["components"]["cli"]["updatePublicKey"],
            )
            self.assertEqual(
                hashlib.sha256(b"ripgrep").hexdigest(),
                metadata["components"]["ripgrep"]["binarySha256"],
            )
            self.assertEqual(
                hashlib.sha256(b"node").hexdigest(),
                metadata["components"]["node"]["binarySha256"],
            )

            with self.assertRaisesRegex(RuntimeError, "update public key"):
                build_code_package(
                    runtime_output, root / "missing-update-key", cli_binary, "bad"
                )

            with self.assertRaisesRegex(RuntimeError, "Refusing to replace"):
                build_code_package(runtime_output, output, cli_binary, "11" * 32)

    def test_host_provided_runtime_package_omits_standalone_node(self) -> None:
        def stage_tools(package: Path, target: str) -> None:
            self.assertEqual(target, "aarch64-apple-darwin")
            tools = package / "ash-resources/agent-tools"
            tools.mkdir()
            (tools / "fixture").write_bytes(b"managed runtime")

        self.enterContext(
            patch("build.lib.agent_tools.stage_agent_tools", side_effect=stage_tools)
        )
        generated_protocol = load_protocol_metadata(self.package_sources)
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            spec = TARGETS["aarch64-apple-darwin"]
            output = root / "package"
            build_package_directory(
                output,
                self.package_sources,
                read_workspace_version(REPOSITORY_ROOT / "Cargo.toml"),
                spec,
                executable_file(root / "ash-source", b"ash-app-server"),
                executable_file(root / "remote-source", b"remote"),
                executable_file(root / "remote-server-source", b"remote-server"),
                executable_file(root / "exec-server-source", b"exec-server"),
                executable_file(root / "daemon-source", b"ash-app-server-daemon"),
                executable_file(root / "code-mode-host-source", b"ash-code-mode-host"),
                executable_file(
                    root / "external-js-ext-source", b"ash-external-js-ext"
                ),
                resolve_ripgrep(
                    spec,
                    PRODUCTION_LOCK,
                    root / "cache",
                    explicit_binary=executable_file(root / "rg-source", b"ripgrep"),
                ),
                test_tgrep_resolution(root),
                None,
                protocol_metadata=generated_protocol,
                pdf_worker_binary=executable_file(
                    root / "pdf-worker-source", b"pdf-worker"
                ),
                internal_programs={
                    name: executable_file(root / name, name.encode())
                    for name in INTERNAL_PROGRAMS
                },
                media_processing_binary=executable_file(
                    root / "media-processing", b"media-extension"
                ),
                markdown_math_binary=executable_file(
                    root / "math-extension", b"math-extension"
                ),
                markdown_extension_binary=executable_file(
                    root / "markdown-language-features", b"markdown-extension"
                ),
                git_extension_binary=executable_file(
                    root / "git-extension", b"git-extension"
                ),
                remote_ssh_extension_binary=executable_file(
                    root / "remote-ssh-extension", b"remote-ssh-extension"
                ),
                github_authentication_binary=executable_file(
                    root / "github-authentication", b"github-authentication"
                ),
                ffmpeg_binary=executable_file(root / "ffmpeg", b"ffmpeg"),
                github_mcp_binary=executable_file(
                    root / "github-mcp-server", b"github-mcp"
                ),
                github_extension_binary=executable_file(
                    root / "github-extension", b"github-extension"
                ),
                remote_host_binary=executable_file(
                    root / "remote-host", b"remote-host"
                ),
                voice_host_binary=executable_file(root / "voice", b"voice"),
                collaboration_server_binary=executable_file(
                    root / "collaboration", b"collaboration"
                ),
                livekit={
                    "executable": str(executable_file(root / "livekit", b"livekit")),
                },
                remote_runtime_release={
                    "url": "https://example.com/catalog.json",
                    "sha256": "f" * 64,
                },
                bundle_agent_tools=True,
            )

            metadata = json.loads(
                (output / "ash-package.json").read_text(encoding="utf-8")
            )
            self.assertEqual(
                {"kind": "hostProvidedNode"}, metadata["javascriptRuntime"]
            )
            self.assertIn("ash-resources/agent-tools/fixture", metadata["files"])
            self.assertEqual(generated_protocol, metadata["protocol"])
            self.assertEqual(
                generated_protocol,
                json.loads(
                    (output / "ash-resources/protocol/metadata.json").read_text()
                ),
            )
            for script in (
                "node.mjs",
                "development.mjs",
                "ash.mjs",
                "host.mjs",
                "scm.js",
            ):
                resource = f"ash-resources/extension-host/{script}"
                self.assertIn(resource, metadata["files"])
                self.assertTrue((output / resource).is_file())
            self.assertIn("ash-resources/protocol-sources.json", metadata["files"])
            self.assertIn(
                "ash-resources/protocol/typescript/AppServerProtocolDecoder.ts",
                metadata["files"],
            )
            self.assertEqual(
                {
                    "url": "https://example.com/catalog.json",
                    "sha256": "f" * 64,
                    "trustBinding": "signedProductPackage",
                },
                metadata["remoteRuntimeCatalog"],
            )
            self.assertEqual(
                b"ash-external-js-ext",
                (output / "bin" / spec.js_extension_host_name).read_bytes(),
            )
            self.assertEqual(
                file_sha256(output / "bin" / spec.js_extension_host_name),
                metadata["components"]["jsExtensionHost"]["binarySha256"],
            )
            self.assertIn("jsExtensionHost", system_signing_artifacts(output, spec))
            self.assertNotIn("node", metadata["components"])
            self.assertEqual(
                metadata["files"]["ash-resources/extensions/github/agent/tools.yaml"],
                file_sha256(REPOSITORY_ROOT / "extensions/github/agent/tools.yaml"),
            )
            self.assertFalse((output / "ash-resources" / "node").exists())
            self.assertFalse((output / "ash-resources" / "licenses" / "node").exists())

            signed = {}
            for name, path in system_signing_artifacts(output, spec).items():
                unsigned_digest = file_sha256(path)
                path.write_bytes(path.read_bytes() + b"-signed")
                signed[name] = {
                    "unsignedSha256": unsigned_digest,
                    "signedSha256": file_sha256(path),
                }
            record_system_signing(output, spec, signed)
            require_verified_system_signing(output, spec)
            signed_metadata = json.loads(
                (output / "ash-package.json").read_text(encoding="utf-8")
            )
            self.assertEqual("verified", signed_metadata["systemSigning"]["status"])
            self.assertEqual(generated_protocol, signed_metadata["protocol"])
            self.assertEqual(
                file_sha256(output / "bin" / spec.server_name),
                signed_metadata["components"]["appServer"]["binarySha256"],
            )

    def assert_extension_resources(self, extensions: Path) -> None:
        self.assertEqual(
            self.BUILT_IN_EXTENSIONS,
            sorted(
                path.name
                for path in extensions.iterdir()
                if path.is_dir()
                and (path / "package.json").is_file()
                and not json.loads((path / "package.json").read_text(encoding="utf-8"))
                .get("ashRuntime", {})
                .get("client")
            ),
        )
        seen_ids = set()
        file_templates = []
        for package_name in self.BUILT_IN_EXTENSIONS:
            package = extensions / package_name
            manifest = json.loads(
                (package / "package.json").read_text(encoding="utf-8")
            )
            extension_id = "{}.{}".format(manifest["publisher"], manifest["name"])
            self.assertNotIn(extension_id, seen_ids)
            seen_ids.add(extension_id)
            self.assertTrue(manifest["version"])
            contributes = manifest.get("contributes", {})
            for language in contributes.get("languages", []):
                if "configuration" in language:
                    self.assert_extension_resource(package, language["configuration"])
            for contribution_name in ("grammars", "snippets", "themes"):
                for contribution in contributes.get(contribution_name, []):
                    self.assert_extension_resource(package, contribution["path"])
                    if contribution_name == "snippets":
                        snippet_path = package.joinpath(
                            *contribution["path"][2:].split("/")
                        )
                        snippet_document = json.loads(
                            snippet_path.read_text(encoding="utf-8")
                        )
                        languages = contribution["language"]
                        if isinstance(languages, str):
                            languages = [languages]
                        for snippet_name, snippet in snippet_document.items():
                            if snippet.get("isFileTemplate") is True:
                                file_templates.extend(
                                    (extension_id, language, snippet_name)
                                    for language in languages
                                )
        self.assertEqual(
            [
                ("vscode.html", "html", "html doc"),
                ("vscode.javascript", "javascript", "Class Definition"),
                ("vscode.javascript", "javascriptreact", "Class Definition"),
                ("vscode.typescript", "typescript", "Class Definition"),
                ("vscode.typescript", "typescriptreact", "Class Definition"),
            ],
            sorted(file_templates),
        )

    def assert_extension_resource(self, package: Path, relative_path: str) -> None:
        self.assertTrue(relative_path.startswith("./"))
        normalized = relative_path[2:]
        self.assertNotIn("\\", normalized)
        self.assertNotIn("..", Path(normalized).parts)
        resource = package.joinpath(*normalized.split("/"))
        self.assertTrue(
            resource.is_file(), "missing extension resource: {}".format(resource)
        )

    def test_repository_builtin_extension_contract(self) -> None:
        self.assert_extension_resources(REPOSITORY_ROOT / "extensions")

    def test_builtin_extension_packaging_excludes_build_dependencies(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            package = root / "extensions" / "markdown"
            package.mkdir(parents=True)
            (package / "package.json").write_text(
                '{"name":"markdown"}', encoding="utf-8"
            )
            (package / "extension.js").write_text(
                "export function activate() {}", encoding="utf-8"
            )
            dependencies = package / "node_modules"
            dependencies.mkdir()
            # A dependency directory covers exclusion on Windows without
            # symlink privileges; linked-asset rejection is checked separately.
            (dependencies / "markdown-library").mkdir()
            (dependencies / "markdown-library/index.js").write_text("dependency")
            output = root / "packaged-extensions"
            prepared = prepare_builtin_fixture(root)["markdown"]
            copy_builtin_extensions(root, output)

            self.assertEqual(
                ["extension.js", "package.json"],
                sorted(path.name for path in (output / "markdown").iterdir()),
            )
            # Hard links also violate the regular-unlinked file contract and
            # work without enabling Windows developer mode for the test host.
            (prepared / "linked.js").hardlink_to(prepared / "extension.js")
            with self.assertRaisesRegex(RuntimeError, "not a regular unlinked file"):
                copy_builtin_extensions(root, root / "rejected-extensions")

    def test_builtin_extensions_exclude_language_packs(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            package = root / "extensions/language-pack-zh-cn"
            package.mkdir(parents=True)
            (package / "package.json").write_text(
                json.dumps(
                    {
                        "publisher": "ash",
                        "name": "language-pack-zh-cn",
                        "version": "1.0.0",
                        "contributes": {"localizations": [{"languageId": "zh-CN"}]},
                    }
                ),
                encoding="utf-8",
            )
            editor = root / "extensions/example"
            editor.mkdir()
            (editor / "package.json").write_text(
                '{"publisher":"ash","name":"example","version":"1.0.0"}',
                encoding="utf-8",
            )
            prepare_builtin_fixture(root)
            copy_builtin_extensions(root, root / "output")
            self.assertTrue((root / "output/example/package.json").is_file())
            self.assertFalse((root / "output/language-pack-zh-cn").exists())

    def test_builtin_rust_package_keeps_resources_and_excludes_browser_sources(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            package = root / "extensions/git"
            (package / "browser").mkdir(parents=True)
            (package / "src").mkdir()
            (package / "package.json").write_text(
                '{"name":"git","browser":"./browser/extension.ts",'
                '"ashRuntime":{"kind":"rust"}}',
                encoding="utf-8",
            )
            (package / "browser/extension.ts").write_text(
                "export function activate() {}"
            )
            (package / "src/main.rs").write_text("fn main() {}")
            (package / "Cargo.toml").write_text("[package]")
            (package / "package.nls.json").write_text('{"name":"Git"}')
            prepare_builtin_fixture(root)
            copy_builtin_extensions(root, root / "output")
            self.assertEqual(
                ["browser", "package.json", "package.nls.json"],
                sorted(path.name for path in (root / "output/git").iterdir()),
            )

    @unittest.skipIf(os.name == "nt", "symbolic links require Windows privileges")
    def test_builtin_extension_packaging_excludes_symlinks_inside_dependencies(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            package = root / "extensions/markdown"
            dependencies = package / "node_modules"
            dependencies.mkdir(parents=True)
            (package / "package.json").write_text('{"name":"markdown"}')
            (dependencies / "cycle").symlink_to(package, target_is_directory=True)
            prepared = prepare_builtin_fixture(root)["markdown"]
            copy_builtin_extensions(root, root / "output")
            self.assertFalse((root / "output/markdown/node_modules").exists())
            (prepared / "linked.js").symlink_to(prepared / "package.json")
            with self.assertRaisesRegex(RuntimeError, "not a regular unlinked file"):
                copy_builtin_extensions(root, root / "rejected")

    def test_linux_package_contains_built_sandbox_resource_contract(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            server_binary = executable_file(root / "ash-source", b"ash-app-server")
            daemon_binary = executable_file(
                root / "daemon-source", b"ash-app-server-daemon"
            )
            code_mode_host_binary = executable_file(
                root / "code-mode-host-source", b"ash-code-mode-host"
            )
            rg_binary = executable_file(root / "rg-source", b"ripgrep")
            bwrap_binary = executable_file(root / "bwrap-source", b"bubblewrap")
            spec = TARGETS["x86_64-unknown-linux-musl"]
            ripgrep = resolve_ripgrep(
                spec,
                PRODUCTION_LOCK,
                root / "rg-cache",
                explicit_binary=rg_binary,
            )
            node = test_node_resolution(root, spec)
            bubblewrap = resolve_bubblewrap(
                REPOSITORY_ROOT,
                spec,
                explicit_binary=bwrap_binary,
                cargo="cargo",
                cargo_profile="release",
            )
            self.assertIsNotNone(bubblewrap)
            output = root / "package"

            build_package_directory(
                output,
                self.package_sources,
                "0.1.0",
                spec,
                server_binary,
                executable_file(root / "remote-source", b"remote"),
                executable_file(root / "remote-server-source", b"remote-server"),
                executable_file(root / "exec-server-source", b"exec-server"),
                daemon_binary,
                code_mode_host_binary,
                executable_file(
                    root / "external-js-ext-source", b"ash-external-js-ext"
                ),
                ripgrep,
                test_tgrep_resolution(root),
                node,
                bubblewrap,
                pdf_worker_binary=executable_file(
                    root / "pdf-worker-source", b"pdf-worker"
                ),
                internal_programs={
                    name: executable_file(root / name, name.encode())
                    for name in INTERNAL_PROGRAMS
                },
                media_processing_binary=executable_file(
                    root / "media-processing", b"media-extension"
                ),
                markdown_math_binary=executable_file(
                    root / "math-extension", b"math-extension"
                ),
                markdown_extension_binary=executable_file(
                    root / "markdown-language-features", b"markdown-extension"
                ),
                git_extension_binary=executable_file(
                    root / "git-extension", b"git-extension"
                ),
                remote_ssh_extension_binary=executable_file(
                    root / "remote-ssh-extension", b"remote-ssh-extension"
                ),
                github_authentication_binary=executable_file(
                    root / "github-authentication", b"github-authentication"
                ),
                ffmpeg_binary=executable_file(root / "ffmpeg", b"ffmpeg"),
                github_mcp_binary=executable_file(
                    root / "github-mcp-server", b"github-mcp"
                ),
                github_extension_binary=executable_file(
                    root / "github-extension", b"github-extension"
                ),
                remote_host_binary=executable_file(
                    root / "remote-host", b"remote-host"
                ),
                voice_host_binary=executable_file(root / "voice", b"voice"),
                collaboration_server_binary=executable_file(
                    root / "collaboration", b"collaboration"
                ),
                livekit={
                    "executable": str(executable_file(root / "livekit", b"livekit")),
                },
            )

            self.assertEqual(
                b"bubblewrap",
                (output / "ash-resources" / "bwrap").read_bytes(),
            )
            for name in ("COPYING", "COPYING.LIB"):
                self.assertTrue(
                    (
                        output / "ash-resources" / "licenses" / "bubblewrap" / name
                    ).is_file()
                )
            metadata = json.loads(
                (output / "ash-package.json").read_text(encoding="utf-8")
            )
            self.assertEqual(
                "0.13.0",
                metadata["components"]["bubblewrap"]["version"],
            )
            self.assertEqual(
                "local-override",
                metadata["components"]["bubblewrap"]["source"],
            )

    def test_windows_package_contains_service_and_excludes_retired_worker(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            server_binary = root / "ash-app-server.exe"
            server_binary.write_bytes(b"ash-app-server")
            daemon_binary = root / "ash-app-server-daemon.exe"
            daemon_binary.write_bytes(b"ash-app-server-daemon")
            code_mode_host_binary = root / "ash-code-mode-host.exe"
            code_mode_host_binary.write_bytes(b"ash-code-mode-host")
            rg_binary = root / "rg.exe"
            rg_binary.write_bytes(b"ripgrep")
            spec = TARGETS["x86_64-pc-windows-msvc"]
            ripgrep = resolve_ripgrep(
                spec,
                PRODUCTION_LOCK,
                root / "rg-cache",
                explicit_binary=rg_binary,
            )
            node = test_node_resolution(root, spec)
            output = root / "package"

            build_package_directory(
                output,
                self.package_sources,
                "0.1.0",
                spec,
                server_binary,
                executable_file(root / "remote-source", b"remote"),
                executable_file(root / "remote-server-source", b"remote-server"),
                executable_file(root / "exec-server-source", b"exec-server"),
                daemon_binary,
                code_mode_host_binary,
                executable_file(
                    root / "external-js-ext-source", b"ash-external-js-ext"
                ),
                ripgrep,
                test_tgrep_resolution(root),
                node,
                windows_sandbox_binary=executable_file(
                    root / "sandbox-source.exe", b"sandbox"
                ),
                windows_sandbox_service_binary=executable_file(
                    root / "sandbox-service-source.exe", b"sandbox-service"
                ),
                pdf_worker_binary=executable_file(
                    root / "pdf-worker-source", b"pdf-worker"
                ),
                internal_programs={
                    name: executable_file(root / name, name.encode())
                    for name in INTERNAL_PROGRAMS
                },
                media_processing_binary=executable_file(
                    root / "media-processing", b"media-extension"
                ),
                markdown_math_binary=executable_file(
                    root / "math-extension", b"math-extension"
                ),
                markdown_extension_binary=executable_file(
                    root / "markdown-language-features", b"markdown-extension"
                ),
                git_extension_binary=executable_file(
                    root / "git-extension", b"git-extension"
                ),
                remote_ssh_extension_binary=executable_file(
                    root / "remote-ssh-extension", b"remote-ssh-extension"
                ),
                github_authentication_binary=executable_file(
                    root / "github-authentication", b"github-authentication"
                ),
                ffmpeg_binary=executable_file(root / "ffmpeg", b"ffmpeg"),
                github_mcp_binary=executable_file(
                    root / "github-mcp-server", b"github-mcp"
                ),
                github_extension_binary=executable_file(
                    root / "github-extension", b"github-extension"
                ),
                remote_host_binary=executable_file(
                    root / "remote-host", b"remote-host"
                ),
                voice_host_binary=executable_file(root / "voice", b"voice"),
                collaboration_server_binary=executable_file(
                    root / "collaboration", b"collaboration"
                ),
                livekit={
                    "executable": str(executable_file(root / "livekit", b"livekit")),
                },
            )

            resources = output / "ash-resources"
            self.assertEqual(
                (REPOSITORY_ROOT / "third_party/mxc/LICENSE.md").read_bytes(),
                (resources / "licenses/mxc/LICENSE.md").read_bytes(),
            )
            self.assertEqual(
                b"sandbox-service",
                (output / "bin/ash-windows-sandbox-service.exe").read_bytes(),
            )
            for name in [
                "ash-command-runner.exe",
                "ash-windows-sandbox-service.exe",
                "ash-windows-sandbox-worker.exe",
            ]:
                self.assertFalse((resources / name).exists())
            artifacts = system_signing_artifacts(output, spec)
            self.assertNotIn("mxcUserRuntime", artifacts)
            self.assertFalse((output / "bin/mxc-user.exe").exists())
            self.assertEqual(
                {"windowsSandbox", "windowsSandboxService"},
                {name for name in artifacts if name.startswith("windows")},
            )
            signed = {}
            for name, artifact in artifacts.items():
                unsigned = file_sha256(artifact)
                artifact.write_bytes(artifact.read_bytes() + b"-signed")
                signed[name] = {
                    "unsignedSha256": unsigned,
                    "signedSha256": file_sha256(artifact),
                }
            record_system_signing(output, spec, signed)
            require_verified_system_signing(output, spec)

    def test_bubblewrap_metadata_rejects_invalid_source_digest(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = write_vendored_bubblewrap(root)
            metadata_path = source / "ash-source.json"
            metadata = json.loads(metadata_path.read_text(encoding="utf-8"))
            metadata["archive"]["sha256"] = "invalid"
            metadata_path.write_text(json.dumps(metadata), encoding="utf-8")
            bwrap_binary = executable_file(root / "bwrap-source", b"bubblewrap")

            with self.assertRaisesRegex(RuntimeError, "SHA-256"):
                resolve_bubblewrap(
                    root,
                    TARGETS["x86_64-unknown-linux-musl"],
                    explicit_binary=bwrap_binary,
                    cargo="cargo",
                    cargo_profile="release",
                )

    def test_bubblewrap_vendor_requires_complete_source(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = write_vendored_bubblewrap(root)
            (source / "bubblewrap.c").unlink()

            with self.assertRaisesRegex(RuntimeError, "bubblewrap.c"):
                load_vendored_source(source)

    def test_fetches_and_extracts_exact_tar_member(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            archive = root / "ripgrep-test.tar.gz"
            write_tar_archive(archive, "bundle/rg", b"tar-rg")
            lock_path = write_test_lock(
                root, archive, "tar.gz", "bundle/rg", "x86_64-unknown-linux-musl"
            )

            resolution = resolve_ripgrep(
                TARGETS["x86_64-unknown-linux-gnu"],
                lock_path,
                root / "cache",
            )

            self.assertEqual(b"tar-rg", resolution.executable.read_bytes())
            self.assertTrue(os.access(str(resolution.executable), os.X_OK))
            self.assertEqual("upstream-release", resolution.source)

    def test_fetches_and_extracts_exact_zip_member(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            archive = root / "ripgrep-test.zip"
            with zipfile.ZipFile(str(archive), "w") as output:
                output.writestr("bundle/rg.exe", b"zip-rg")
            lock_path = write_test_lock(
                root, archive, "zip", "bundle/rg.exe", "x86_64-pc-windows-msvc"
            )

            resolution = resolve_ripgrep(
                TARGETS["x86_64-pc-windows-msvc"],
                lock_path,
                root / "cache",
            )

            self.assertEqual(b"zip-rg", resolution.executable.read_bytes())
            self.assertEqual("rg.exe", resolution.executable.name)

    def test_node_fetches_and_extracts_exact_tar_members(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            archive = root / "node-test.tar.xz"
            write_node_tar_archive(archive, "bundle/bin/node", "bundle/LICENSE")
            lock_path = write_node_lock(
                root,
                archive,
                "tar.xz",
                "bundle/bin/node",
                "bundle/LICENSE",
                "x86_64-unknown-linux-gnu",
            )

            resolution = resolve_node(
                TARGETS["x86_64-unknown-linux-gnu"],
                lock_path,
                root / "cache",
            )

            self.assertEqual(b"node-runtime", resolution.executable.read_bytes())
            self.assertEqual(b"node-license", resolution.license_file.read_bytes())
            self.assertTrue(os.access(str(resolution.executable), os.X_OK))

    def test_node_fetches_and_extracts_exact_zip_members(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            archive = root / "node-test.zip"
            with zipfile.ZipFile(str(archive), "w") as output:
                output.writestr("bundle/node.exe", b"node-runtime")
                output.writestr("bundle/LICENSE", b"node-license")
            lock_path = write_node_lock(
                root,
                archive,
                "zip",
                "bundle/node.exe",
                "bundle/LICENSE",
                "x86_64-pc-windows-msvc",
            )

            resolution = resolve_node(
                TARGETS["x86_64-pc-windows-msvc"],
                lock_path,
                root / "cache",
            )

            self.assertEqual(b"node-runtime", resolution.executable.read_bytes())
            self.assertEqual(b"node-license", resolution.license_file.read_bytes())
            self.assertEqual("node.exe", resolution.executable.name)

    def test_digest_mismatch_aborts_and_removes_download(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            archive = root / "ripgrep-test.tar.gz"
            write_tar_archive(archive, "bundle/rg", b"tampered")
            lock_path = write_test_lock(
                root,
                archive,
                "tar.gz",
                "bundle/rg",
                "x86_64-unknown-linux-musl",
                digest="0" * 64,
            )
            cache = root / "cache"

            with self.assertRaisesRegex(RuntimeError, "SHA-256"):
                resolve_ripgrep(
                    TARGETS["x86_64-unknown-linux-musl"],
                    lock_path,
                    cache,
                )

            self.assertFalse(
                (cache / "test" / "x86_64-unknown-linux-musl" / archive.name).exists()
            )


def executable_file(path: Path, contents: bytes) -> Path:
    path.write_bytes(contents)
    path.chmod(path.stat().st_mode | stat.S_IXUSR)
    return path


def write_tar_archive(path: Path, member_name: str, contents: bytes) -> None:
    with tarfile.open(str(path), "w:gz") as archive:
        member = tarfile.TarInfo(member_name)
        member.size = len(contents)
        member.mode = 0o755
        archive.addfile(member, io.BytesIO(contents))


def write_node_tar_archive(
    path: Path, executable_member: str, license_member: str
) -> None:
    with tarfile.open(str(path), "w:xz") as archive:
        for member_name, contents, mode in (
            (executable_member, b"node-runtime", 0o755),
            (license_member, b"node-license", 0o644),
        ):
            member = tarfile.TarInfo(member_name)
            member.size = len(contents)
            member.mode = mode
            archive.addfile(member, io.BytesIO(contents))


def write_vendored_bubblewrap(root: Path) -> Path:
    source = root / "crates" / "vendor" / "bubblewrap"
    source.mkdir(parents=True)
    for name in (
        "COPYING",
        "COPYING.LIB",
        "bind-mount.c",
        "bind-mount.h",
        "bubblewrap.c",
        "chroot_realpath.c",
        "network.c",
        "network.h",
        "safe_openat.c",
        "utils.c",
        "utils.h",
    ):
        (source / name).write_bytes(b"source")
    metadata = {
        "schemaVersion": 1,
        "name": "bubblewrap",
        "version": "0.13.0-test",
        "repository": "https://example.invalid/bubblewrap",
        "release": "test",
        "archive": {
            "name": "bubblewrap-test.tar.xz",
            "sha256": "0" * 64,
        },
    }
    (source / "ash-source.json").write_text(json.dumps(metadata), encoding="utf-8")
    return source


def write_test_lock(
    root: Path,
    archive: Path,
    archive_format: str,
    executable_member: str,
    artifact_target: str,
    digest: str = "",
) -> Path:
    actual_digest = hashlib.sha256(archive.read_bytes()).hexdigest()
    lock = {
        "schemaVersion": 1,
        "runtime": "ripgrep",
        "version": "test",
        "source": {
            "repository": "https://example.invalid/ripgrep",
            "release": "test",
        },
        "packageTargets": {
            "x86_64-unknown-linux-gnu": artifact_target,
            "x86_64-unknown-linux-musl": artifact_target,
            "x86_64-pc-windows-msvc": artifact_target,
        },
        "artifacts": {
            artifact_target: {
                "archive": archive.name,
                "size": archive.stat().st_size,
                "sha256": digest or actual_digest,
                "format": archive_format,
                "executable": executable_member,
                "url": archive.as_uri(),
            }
        },
    }
    lock_path = root / "runtime-lock.json"
    lock_path.write_text(json.dumps(lock), encoding="utf-8")
    return lock_path


def write_node_lock(
    root: Path,
    archive: Path,
    archive_format: str,
    executable_member: str,
    license_member: str,
    target: str,
) -> Path:
    artifact_key = "test-artifact"
    lock = {
        "schemaVersion": 1,
        "runtime": "node",
        "version": "test",
        "source": {"baseUrl": root.as_uri()},
        "packageTargets": {target: artifact_key},
        "licenseTargets": {},
        "artifacts": {
            artifact_key: {
                "archive": archive.name,
                "size": archive.stat().st_size,
                "sha256": hashlib.sha256(archive.read_bytes()).hexdigest(),
                "format": archive_format,
                "executable": executable_member,
                "license": license_member,
            }
        },
    }
    lock_path = root / "node-lock.json"
    lock_path.write_text(json.dumps(lock), encoding="utf-8")
    return lock_path


def test_node_resolution(root: Path, spec) -> NodeResolution:
    executable = executable_file(root / spec.node_name, b"node")
    license_file = root / "node-license"
    license_file.write_bytes(b"node license")
    return NodeResolution(
        executable=executable,
        license_file=license_file,
        version="24.18.1-test",
        source="local-override",
        binary_sha256=hashlib.sha256(b"node").hexdigest(),
        archive="node-test.zip",
        archive_sha256="a" * 64,
    )


def test_tgrep_resolution(root):
    executable = executable_file(root / "tgrep-source", b"tgrep")
    return ExecutableResolution(
        executable,
        "1.0.12-ash.e9d55db.1",
        "local-override",
        hashlib.sha256(b"tgrep").hexdigest(),
    )


if __name__ == "__main__":
    unittest.main()
