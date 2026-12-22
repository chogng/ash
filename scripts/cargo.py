"""Run Cargo with Ash's checksum-verified external build inputs."""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
from pathlib import Path


REPOSITORY_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPOSITORY_ROOT))

from build.lib.cargo_selection import cargo_command_packages  # noqa: E402
from build.lib.cargo import (  # noqa: E402
    cargo_artifact_executable,
    cargo_rendered_diagnostic,
    parse_cargo_message,
)
from build.lib.cargo_cache import leased_cache, profile_from_arguments  # noqa: E402
from build.protocol.generate import generate_protocol  # noqa: E402
from build.lib.cargo_inputs import cargo_environment  # noqa: E402
from build.lib.targets import TARGETS, default_target  # noqa: E402
from build.lib.v8 import (  # noqa: E402
    DEFAULT_CACHE,
    DEFAULT_LOCK,
)


def cargo_target(arguments: list[str]) -> str | None:
    for index, argument in enumerate(arguments):
        if argument == "--target" and index + 1 < len(arguments):
            return arguments[index + 1]
        if argument.startswith("--target="):
            return argument.split("=", 1)[1]
    return None


def prepare_test_executable(
    cargo: str,
    arguments: list[str],
    environment: dict[str, str],
    package: str,
    *,
    target_name: str | None = None,
    target_kind: str = "bin",
) -> str:
    # Cargo does not build a dependency's executable for library tests. Match the
    # test compilation settings and use its reported artifact, not a guessed path.
    name = target_name or package
    selection: list[str] = []
    value_options = {
        "--target",
        "--target-dir",
        "--profile",
        "--config",
        "--jobs",
        "-j",
        "-Z",
    }
    flag_options = {"--release", "--locked", "--frozen", "--offline"}
    iterator = iter(arguments[1:])
    for argument in iterator:
        if argument == "--":
            break
        if argument in value_options:
            selection.extend((argument, next(iterator)))
        elif (
            argument in flag_options
            or any(argument.startswith(option + "=") for option in value_options)
            or any(
                argument.startswith(option) and argument != option
                for option in ("-j", "-Z")
            )
        ):
            selection.append(argument)
    if "--release" not in selection and not any(
        argument == "--profile" or argument.startswith("--profile=")
        for argument in selection
    ):
        selection.extend(("--profile", "test"))
    result = subprocess.run(
        [
            cargo,
            "build",
            "-p",
            package,
            f"--{target_kind}",
            name,
            "--message-format=json",
            *selection,
        ],
        cwd=REPOSITORY_ROOT,
        env=environment,
        check=False,
        stdout=subprocess.PIPE,
        text=True,
    )
    executable = None
    for line in result.stdout.splitlines():
        message = parse_cargo_message(line)
        if diagnostic := cargo_rendered_diagnostic(message):
            sys.stderr.write(diagnostic)
        if artifact := cargo_artifact_executable(
            message, name, target_kind=target_kind
        ):
            executable = artifact
    result.check_returncode()
    if executable is None:
        raise RuntimeError(f"Cargo did not report the {name} executable")
    return executable


def cli_artifacts(arguments, environment, artifacts):
    """Reuse only the two locked CLI targets prepared in this job's private temp."""
    if (
        os.name == "nt"
        or environment.get("ASH_REUSE_CLI_TESTS") != "1"
        or not environment.get("RUNNER_TEMP")
    ):
        return None
    prefix = ["test", "-p", "ash-cli", "--test"]
    suffix = ["--profile", "ci-test", "--locked"]
    if arguments[:4] != prefix or arguments[-3:] != suffix:
        return None
    selection = arguments[4:-3]
    plan = Path(environment["RUNNER_TEMP"]) / "ash-cli-tests.json"
    identity = [
        environment.get(key)
        for key in (
            "GITHUB_RUN_ID",
            "GITHUB_RUN_ATTEMPT",
            "GITHUB_JOB",
            "GITHUB_SHA",
            "CARGO_TARGET_DIR",
            "RUSTFLAGS",
            "CARGO_BUILD_WARNINGS",
        )
    ]

    helpers = {
        "ASH_FILE_WATCHER_TEST_HOST",
        "ASH_MARKDOWN_MATH_BIN",
        "ASH_DEBUG_LLDB_BIN",
        "ASH_CODE_MODE_HOST_BIN",
        "ASH_MANAGED_LIFECYCLE_TEST_HOST",
        "ASH_APP_SERVER_PATH",
    }

    # This is a freshness check within one Unix job and Cargo lease, never
    # authentication of downloads. Reading each multi-GiB set costs more than Cargo.
    def fingerprint(path):
        stat = Path(path).stat()
        return [
            stat.st_dev,
            stat.st_ino,
            stat.st_size,
            stat.st_mtime_ns,
            stat.st_ctime_ns,
        ]

    try:
        if selection == ["stdio", "--test", "commands"]:
            if artifacts is None:
                plan.unlink(missing_ok=True)
            else:
                plan.write_text(
                    json.dumps(
                        [
                            identity,
                            artifacts,
                            [fingerprint(a["executable"]) for a in artifacts],
                            {
                                key: [environment[key], fingerprint(environment[key])]
                                for key in helpers
                                if key in environment
                            },
                        ]
                    ),
                    encoding="utf-8",
                )
        elif artifacts is None and selection in (["stdio"], ["commands", "daemon"]):
            previous, records, fingerprints, hosts = json.loads(
                plan.read_text(encoding="utf-8")
            )
            if previous != identity or len(records) != len(fingerprints):
                return None
            if not isinstance(hosts, dict) or not hosts.keys() <= helpers:
                return None
            for key, (path, expected) in hosts.items():
                if environment.get(key, path) != path or fingerprint(path) != expected:
                    return None
            selected = []
            for record, expected in zip(records, fingerprints, strict=True):
                if (
                    record["profile"]["test"]
                    and record["target"]["name"] != selection[0]
                ):
                    continue
                if fingerprint(record["executable"]) != expected:
                    return None
                selected.append(record)
            if sum(a["profile"]["test"] for a in selected) == 1:
                environment.update({key: value[0] for key, value in hosts.items()})
                print("Reusing prepared CLI test:", selection[0], flush=True)
                return "\n".join(map(json.dumps, selected))
    except (OSError, ValueError, TypeError, KeyError):
        pass
    return None


def run_process_tests(
    cargo: str,
    arguments: list[str],
    environment: dict[str, str],
    *,
    prepared: str | None = None,
) -> int:
    """Compile selected integration tests, then run them independently of Cargo's Job."""
    separator = arguments.index("--") if "--" in arguments else len(arguments)
    compile_arguments = arguments[:separator]
    test_arguments = arguments[separator + 1 :]
    value_options = {
        "-p",
        "--package",
        "--test",
        "--target",
        "--target-dir",
        "--profile",
        "--config",
        "--jobs",
        "-j",
        "-Z",
        "--features",
        "-F",
        "--exclude",
        "--manifest-path",
        "--color",
    }
    output = prepared
    if output is None:
        result = subprocess.run(
            [cargo, *compile_arguments, "--no-run", "--message-format=json"],
            cwd=REPOSITORY_ROOT,
            env=environment,
            stdout=subprocess.PIPE,
            text=True,
            check=False,
        )
        output = result.stdout
        returncode = result.returncode
    else:
        returncode = 0
    artifacts = []
    tests = []
    binaries: dict[str, dict[str, str]] = {}
    for line in output.splitlines():
        message = parse_cargo_message(line)
        if diagnostic := cargo_rendered_diagnostic(message):
            sys.stderr.write(diagnostic)
        if message is None:
            print(line)
        elif message.get("reason") == "compiler-artifact" and message.get("executable"):
            artifacts.append(message)
            if message["profile"]["test"] and "test" in message["target"]["kind"]:
                tests.append(message)
            elif "bin" in message["target"]["kind"]:
                binaries.setdefault(message["package_id"], {})[
                    "CARGO_BIN_EXE_" + message["target"]["name"]
                ] = message["executable"]
    if returncode:
        return returncode
    cli_artifacts(compile_arguments, environment, artifacts)
    iterator = iter(compile_arguments[1:])
    for argument in iterator:
        if argument in value_options:
            next(iterator)
        elif not argument.startswith("-"):
            test_arguments.insert(0, argument)
    if not tests:
        raise RuntimeError(
            "Cargo did not report any selected integration test executables"
        )
    exit_code = 0
    for artifact in tests:
        executable = Path(artifact["executable"])
        manifest = Path(artifact["manifest_path"])
        test_environment = environment.copy()
        test_environment.update(binaries.get(artifact["package_id"], {}))
        test_environment["CARGO_MANIFEST_DIR"] = str(manifest.parent)
        test_environment["CARGO_MANIFEST_PATH"] = str(manifest)
        test_environment["PATH"] = os.pathsep.join(
            [
                str(executable.parent),
                str(executable.parent.parent),
                environment.get("PATH", ""),
            ]
        )
        print(f"Running {artifact['target']['name']} ({executable})", flush=True)
        completed = subprocess.run(
            [str(executable), *test_arguments],
            cwd=manifest.parent,
            env=test_environment,
            check=False,
        )
        if completed.returncode:
            exit_code = completed.returncode
            if "--no-fail-fast" not in compile_arguments:
                break
    return exit_code


def main(arguments: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Run Cargo with the locked sandbox-enabled rusty_v8 archive and binding."
    )
    parser.add_argument("--cargo", default="cargo")
    parser.add_argument("--v8-target", choices=sorted(TARGETS))
    parser.add_argument("--v8-lock", type=Path, default=DEFAULT_LOCK)
    parser.add_argument("--v8-cache-root", type=Path, default=DEFAULT_CACHE)
    parser.add_argument("--deny-warnings", action="store_true")
    parser.add_argument("--process-tests", action="store_true")
    parser.add_argument("cargo_arguments", nargs=argparse.REMAINDER)
    args = parser.parse_args(arguments)
    cargo_arguments = list(args.cargo_arguments)
    if cargo_arguments[:1] == ["--"]:
        cargo_arguments = cargo_arguments[1:]
    if not cargo_arguments:
        parser.error("a Cargo command is required")
    separator = (
        cargo_arguments.index("--") if "--" in cargo_arguments else len(cargo_arguments)
    )
    options = cargo_arguments[:separator]
    if cargo_arguments[0] in {"check", "test", "clippy"} and not any(
        option in {"--profile", "--release", "-r"} or option.startswith("--profile=")
        for option in options
    ):
        cargo_arguments[1:1] = ["--profile", "ci-test"]
    if args.process_tests:
        cargo_options = (
            cargo_arguments[: cargo_arguments.index("--")]
            if "--" in cargo_arguments
            else cargo_arguments
        )
        if (
            cargo_options[0] != "test"
            or not any(
                option == "--test" or option.startswith("--test=")
                for option in cargo_options
            )
            or any(
                option
                in {
                    "--lib",
                    "--bins",
                    "--bin",
                    "--examples",
                    "--example",
                    "--benches",
                    "--bench",
                    "--doc",
                    "--all-targets",
                    "--tests",
                    "--no-run",
                    "--message-format",
                }
                or option.startswith(
                    ("--bin=", "--example=", "--bench=", "--message-format=")
                )
                for option in cargo_options
            )
        ):
            parser.error(
                "--process-tests requires test with explicit --test targets only; Cargo JSON output is managed by the runner"
            )

    target = args.v8_target or cargo_target(cargo_arguments) or default_target()
    if target not in TARGETS and target != "wasm32-unknown-unknown":
        parser.error(f"unsupported Cargo target: {target}")
    environment = os.environ.copy()
    if (
        "apple-darwin" in target
        and profile_from_arguments(cargo_arguments) == "release"
    ):
        environment["CARGO_PROFILE_RELEASE_SPLIT_DEBUGINFO"] = "packed"
    packages = cargo_command_packages(args.cargo, cargo_arguments, REPOSITORY_ROOT)
    if target == "wasm32-unknown-unknown":
        # Browser libraries use Cargo's WASM target without a native artifact
        # target. Never resolve host V8/speech/grammar inputs for that graph.
        native_inputs = packages.intersection(
            {"v8", "sherpa-onnx-sys", "ash-grammars", "ash-cli", "ash-tgrep"}
        )
        if native_inputs:
            parser.error(
                "WASM target cannot prepare native build/runtime inputs: "
                + ", ".join(sorted(native_inputs))
            )
    # PTY scenarios launch the programs built by `just test-tui`; their embedded
    # issue server still needs the macOS watcher host prepared below.
    tui_process_tests = (
        cargo_arguments[0] == "test"
        and "ash-cli" in packages
        and options.count("--test") == 1
        and options.index("--test") + 1 < len(options)
        and options[options.index("--test") + 1] == "tui_real_scenarios"
        and not any(
            option
            in {
                "--lib",
                "--bins",
                "--tests",
                "--all-targets",
                "--workspace",
                "--all",
                "--doc",
            }
            or option.startswith(("--bin", "--example", "--bench", "--test="))
            for option in options
        )
    )
    if "ash-app-server-protocol" in packages:
        # Prepare outside Cargo's build lock; the exporter bootstraps without metadata.
        generate_protocol(root=REPOSITORY_ROOT, cargo=args.cargo)
        if target_root := environment.get("ASH_CI_TASK_TARGET"):
            from build.lib.ci_targets import stamp_protocol

            stamp_protocol(REPOSITORY_ROOT, Path(target_root))
    if args.deny_warnings:
        # Cargo replays cached diagnostics for this gate without changing rustc's
        # artifact identity, unlike appending -D warnings to RUSTFLAGS.
        environment["CARGO_BUILD_WARNINGS"] = "deny"
    needs_code_mode_host = (
        cargo_arguments[0] == "test"
        and not tui_process_tests
        and "--no-run" not in cargo_arguments
        and "ASH_CODE_MODE_HOST_BIN" not in environment
        and "ash-code-mode" in packages
    )
    if target in TARGETS:
        environment = cargo_environment(
            TARGETS[target],
            packages | {"v8"} if needs_code_mode_host else packages,
            environ=environment,
            v8_lock_path=args.v8_lock.expanduser().resolve(),
            v8_cache_root=args.v8_cache_root.expanduser().resolve(),
        )
    if (
        cargo_arguments[0] in {"test", "run"}
        and bool({"ash-cli", "ash-app-server-runtime"}.intersection(packages))
        and "ASH_RG_PATH" not in environment
    ):
        # Raw backend tests and CLI-launched backends have no package ash-path
        # resources. Supply the same pinned search tool as packaged runs.
        from build.lib.ripgrep import resolve_ripgrep

        executable = resolve_ripgrep(
            TARGETS[target],
            REPOSITORY_ROOT / "third_party/ripgrep/runtime-lock.json",
            REPOSITORY_ROOT / "third_party/.cache/ripgrep",
        )
        environment["ASH_RG_PATH"] = str(executable.executable)
    if (
        cargo_arguments[0] in {"test", "run"}
        and "ASH_TGREP_PATH" not in environment
        and (
            "ash-tgrep" in packages
            # The CLI starts a sibling App Server; its runtime inputs no longer appear in
            # the CLI's Cargo dependency graph.
            or "ash-cli" in packages
        )
    ):
        from build.lib.tgrep import resolve_tgrep

        executable = resolve_tgrep(
            TARGETS[target],
            REPOSITORY_ROOT / "third_party/tgrep/runtime-lock.json",
            environment.get(
                "ASH_TGREP_CACHE_ROOT", REPOSITORY_ROOT / "third_party/.cache/tgrep"
            ),
        )
        environment["ASH_TGREP_PATH"] = str(executable.executable)
    with leased_cache(
        REPOSITORY_ROOT,
        profile=profile_from_arguments(cargo_arguments),
        target_triple=cargo_target(cargo_arguments),
    ):
        if args.process_tests:
            prepared = cli_artifacts(cargo_options, environment, None)
            if prepared is not None:
                if "ash-app-server-runtime" in packages:
                    environment.setdefault("RUST_MIN_STACK", "8388608")
                return run_process_tests(
                    args.cargo, cargo_arguments, environment, prepared=prepared
                )
        if (
            cargo_arguments[0] == "test"
            and "apple-darwin" in target
            and "--no-run" not in cargo_arguments
            and "ash-file-watcher" in packages
            and "ASH_FILE_WATCHER_TEST_HOST" not in environment
        ):
            # Library test harnesses do not dispatch private product arg0 roles. Supply
            # a matching small host; never fall back to uncancellable in-process scans.
            environment["ASH_FILE_WATCHER_TEST_HOST"] = prepare_test_executable(
                args.cargo,
                cargo_arguments,
                environment,
                "ash-file-watcher",
                target_name="watch_probe",
                target_kind="example",
            )
        if (
            cargo_arguments[0] == "test"
            and not tui_process_tests
            and "--no-run" not in cargo_arguments
            and "ASH_MARKDOWN_MATH_BIN" not in environment
            and packages.intersection({"ash-app-server", "ash-app-server-runtime"})
        ):
            environment["ASH_MARKDOWN_MATH_BIN"] = prepare_test_executable(
                args.cargo, cargo_arguments, environment, "ash-markdown-math"
            )
        if (
            cargo_arguments[0] == "test"
            and not tui_process_tests
            and "--no-run" not in cargo_arguments
            and "ASH_DEBUG_LLDB_BIN" not in environment
            and packages.intersection({"ash-app-server", "ash-app-server-runtime"})
        ):
            environment["ASH_DEBUG_LLDB_BIN"] = prepare_test_executable(
                args.cargo, cargo_arguments, environment, "ash-debug-lldb"
            )
        if needs_code_mode_host:
            environment["ASH_CODE_MODE_HOST_BIN"] = prepare_test_executable(
                args.cargo, cargo_arguments, environment, "ash-code-mode-host"
            )
        if (
            cargo_arguments[0] == "test"
            and not tui_process_tests
            and "--no-run" not in cargo_arguments
            and "ash-app-server-runtime" in packages
        ):
            # MCP needs a packaged executable and managed lifecycle tests need a
            # host that dispatches terminal roles. Neither can use libtest itself.
            for variable, example in (
                ("ASH_CONNECTOR_TEST_SERVER", "connector_fixture"),
                ("ASH_MANAGED_LIFECYCLE_TEST_HOST", "managed_lifecycle"),
            ):
                if variable not in environment:
                    environment[variable] = prepare_test_executable(
                        args.cargo,
                        cargo_arguments,
                        environment,
                        "ash-app-server-runtime",
                        target_name=example,
                        target_kind="example",
                    )
        if (
            cargo_arguments[0] == "test"
            and not tui_process_tests
            and "--no-run" not in cargo_arguments
            and "ASH_APP_SERVER_PATH" not in environment
            and "ash-remote-server" in packages
        ):
            environment["ASH_APP_SERVER_PATH"] = prepare_test_executable(
                args.cargo, cargo_arguments, environment, "ash-app-server"
            )
        if cargo_arguments[0] == "test" and "ash-app-server-runtime" in packages:
            # In-process Git RPC tests run on libtest threads instead of the
            # server's 8 MiB request workers.
            environment.setdefault("RUST_MIN_STACK", "8388608")
        if args.process_tests:
            # Windows Cargo owns a Job that forbids CREATE_BREAKAWAY_FROM_JOB. A process
            # lifecycle test must exercise the daemon's independent lifetime unchanged.
            return run_process_tests(args.cargo, cargo_arguments, environment)
        if (
            cargo_arguments[0] == "build"
            and profile_from_arguments(cargo_arguments) == "release"
            and environment.get("ASH_SYMBOLS_DIR")
        ):
            from build.release.symbols import capture_cargo_build

            return capture_cargo_build(
                [args.cargo, *cargo_arguments], REPOSITORY_ROOT, environment, target
            )
        return subprocess.run(
            [args.cargo, *cargo_arguments], cwd=REPOSITORY_ROOT, env=environment
        ).returncode


if __name__ == "__main__":
    raise SystemExit(main())
