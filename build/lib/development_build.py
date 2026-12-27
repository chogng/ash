"""Reuse development build discovery while Cargo remains the artifact authority."""

import hashlib
import json
import os
from pathlib import Path
import shutil
import time
import tomllib
import uuid

from build.lib.cargo import build_script_inputs, dep_info_inputs
from build.protocol.artifacts import SOURCE_MANIFEST


def _stamp(path: Path) -> list[int] | None:
    try:
        stat = path.stat()
        return [stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns, stat.st_ino]
    except FileNotFoundError:
        return None


def _artifact_digest(path: Path, stamp: list[int] | None) -> str | None:
    if stamp is None:
        return None
    with path.open("rb") as artifact:
        digest = hashlib.file_digest(artifact, "sha256").hexdigest()
    return digest if _stamp(path) == stamp else None


def _sources(
    roots: list[str],
    tracked: list[str],
    checked: dict | None = None,
    *,
    script_roots: list[str],
    cutoff: int | None = None,
) -> dict:
    inputs = {Path(name) for name in tracked}
    files = inputs.copy()
    directories = {Path(name) for name in script_roots}
    for name in roots:
        for directory, children, names in os.walk(name):
            if any(
                (Path(directory) / child).is_symlink()
                or getattr((Path(directory) / child).lstat(), "st_file_attributes", 0)
                & 0x400
                for child in children
            ):
                raise OSError("source directory symlinks require Cargo discovery")
            children[:] = [
                child
                for child in children
                if child
                not in {".git", ".build", "target", "node_modules", "__pycache__"}
            ]
            files.update(Path(directory) / name for name in names)
    result = {}
    for path in sorted(files):
        before = _stamp(path)
        if before is None:
            result[str(path)] = None
            continue
        # [] records membership only. Additions and removals still invalidate
        # the plan, and a new production reference always wins over the name.
        if (
            path not in inputs
            and path.suffix == ".rs"
            and (
                path.name == "tests.rs"
                or path.name.endswith(("_test.rs", "_tests.rs"))
                or "tests" in path.parts
            )
            and directories.isdisjoint(path.parents)
            and not path.is_symlink()
            and (cutoff is None or max(before[1:3]) <= cutoff)
        ):
            result[str(path)] = []
            continue
        cached = checked.get(str(path)) if checked is not None else None
        if cached and cached[:4] == before:
            result[str(path)] = cached
            continue
        with path.open("rb") as source:
            digest = hashlib.file_digest(source, "sha256").hexdigest()
        if before != _stamp(path):
            raise OSError("source changed while collecting build inputs")
        result[str(path)] = [*before, digest]
        if checked is not None:
            checked[str(path)] = result[str(path)]
    return result


def test_only_sources(
    root: Path, directory: Path, binaries: dict[str, None]
) -> list[str]:
    """Expose exclusions only from a complete plan for the published Desktop host."""
    try:
        plan = json.loads((directory / "build-plan.json").read_bytes())
        if plan["version"] != 1 or plan["discoveries"]:
            return []
        # A file may be unused by one group but read by another, including
        # the separate protocol exporter with its own feature selection.
        protocol = json.loads((root / ".build" / SOURCE_MANIFEST).read_bytes())
        required = {root / name for name in protocol["files"]}
        unused = set()
        covered = set()
        for entry in plan["groups"].values():
            if entry.get("scriptRoots") is None:
                return []
            covered.update(entry["outputs"])
            for name, stamp in entry["sources"].items():
                (unused if stamp == [] else required).add(Path(name))
        if not covered.issuperset(binaries):
            return []
        return sorted(
            path.relative_to(root).as_posix()
            for path in unused - required
            if path.is_relative_to(root)
        )
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return []


def _configuration(
    root: Path, command: list[str], native_manifest: Path | None = None
) -> str:
    # Include the complete workspace manifest set, including new glob members and
    # path dependencies. This discovery never substitutes its own feature resolver.
    files = {
        root / "Cargo.toml",
        root / "Cargo.lock",
        Path(__file__),
        Path(__file__).with_name("package_binaries.py"),
        Path(__file__).with_name("cargo.py"),
    }
    if native_manifest is not None:
        files.add(native_manifest)
    pending = [root / "Cargo.toml"]
    visited = set()
    while pending:
        manifest = pending.pop().resolve()
        if manifest in visited:
            continue
        visited.add(manifest)
        files.add(manifest)
        if not manifest.is_file():
            continue
        document = tomllib.loads(manifest.read_text(encoding="utf-8"))
        for pattern in document.get("workspace", {}).get("members", []):
            pending.extend(
                path / "Cargo.toml" for path in manifest.parent.glob(pattern)
            )

        def paths(table):
            if isinstance(table, dict):
                for value in table.values():
                    if isinstance(value, dict) and isinstance(value.get("path"), str):
                        pending.append(manifest.parent / value["path"] / "Cargo.toml")
                    paths(value)

        paths(document)
    cargo_home = Path(os.environ.get("CARGO_HOME", Path.home() / ".cargo"))
    rustup_home = Path(os.environ.get("RUSTUP_HOME", Path.home() / ".rustup"))
    files.add(rustup_home / "settings.toml")
    for directory in [root, *root.parents, cargo_home.parent]:
        for name in [
            ".cargo/config",
            ".cargo/config.toml",
            "rust-toolchain",
            "rust-toolchain.toml",
        ]:
            files.add(directory / name)
    files.update([cargo_home / "config", cargo_home / "config.toml"])
    digest = hashlib.sha256(
        json.dumps([command, dict(os.environ)], sort_keys=True).encode()
    )
    for path in sorted(files):
        digest.update(str(path).encode())
        digest.update(path.read_bytes() if path.is_file() else b"<missing>")
    # Rustup shims keep the same identity across toolchain updates.
    tools = list((rustup_home / "toolchains").glob("*/bin/rustc*"))
    tools += [
        Path(path) for name in [command[0], "rustc"] if (path := shutil.which(name))
    ]
    digest.update(
        json.dumps({str(path): _stamp(path) for path in tools}, sort_keys=True).encode()
    )
    return digest.hexdigest()


class DevelopmentBuildPlan:
    """Cache successful Desktop feature groups under the builder's OS lock.

    A hit requires the same Cargo configuration, source contents and artifact
    identities. Registry/git package sources remain Cargo's versioned inputs;
    local packages and build-script declarations are checked on every request.
    """

    def __init__(
        self,
        root: Path,
        command: list[str],
        directory: Path,
        native_manifest: Path | None = None,
    ):
        self.root = root
        self.command = command
        self.native_manifest = native_manifest
        self.path = directory / "build-plan.json"
        self.key = _configuration(root, command, native_manifest)
        self.started = time.time_ns()
        self.groups = {}
        self.discoveries = {}
        self.before = {}
        # Shared dependencies occur in several isolated feature groups. Content
        # checks may be shared within one invocation, never across requests or
        # across a compiler run that may execute build scripts.
        self.checked = {}
        self.packages = None
        try:
            saved = json.loads(self.path.read_text(encoding="utf-8"))
            if saved["version"] == 1 and saved["key"] == self.key:
                if not isinstance(saved["packages"], list) or not all(
                    isinstance(name, str) for name in saved["packages"]
                ):
                    raise ValueError("invalid cached package names")
                self.packages = set(saved["packages"])
                if not isinstance(saved["groups"], dict):
                    raise ValueError("invalid cached groups")
                for entry in saved["groups"].values():
                    if (
                        not isinstance(entry, dict)
                        or not all(
                            isinstance(entry.get(name), dict)
                            for name in ["outputs", "sources", "artifacts"]
                        )
                        or not isinstance(entry.get("scriptDigests", {}), dict)
                        or not all(
                            isinstance(entry.get(name), list)
                            and all(isinstance(path, str) for path in entry[name])
                            for name in ["roots", "tracked", "scriptRoots"]
                        )
                    ):
                        raise ValueError("invalid cached group inputs")
                self.groups = saved["groups"]
                discoveries = saved.get("discoveries", {})
                if isinstance(discoveries, dict):
                    self.discoveries = {
                        key: entry
                        for key, entry in discoveries.items()
                        if isinstance(entry, dict)
                        and isinstance(entry.get("depInfo"), dict)
                        and isinstance(entry.get("tracked"), list)
                        and all(isinstance(name, str) for name in entry["tracked"])
                    }
        except (OSError, ValueError, KeyError, TypeError):
            self.packages = None
            self.groups = {}
            self.discoveries = {}
        # A failed or interrupted build cannot leave a reusable plan behind.
        self.path.unlink(missing_ok=True)

    def reuse(self, group: list[str]) -> dict[str, Path] | None:
        entry = self.groups.get(json.dumps(group))
        if not entry:
            return None
        try:
            outputs = entry["outputs"]
            if set(outputs) != set(group) or not all(
                isinstance(path, str) for path in outputs.values()
            ):
                return None
            if not all(
                isinstance(name, str) for name in entry["roots"] + entry["tracked"]
            ):
                return None
            sources = _sources(
                entry["roots"],
                entry["tracked"],
                self.checked,
                script_roots=entry["scriptRoots"],
            )
            self.before[json.dumps(group)] = sources
            if sources != entry["sources"]:
                return None
            script_digests = entry.get("scriptDigests", {})
            for name, expected in entry["artifacts"].items():
                path = Path(name)
                stamp = _stamp(path)
                if stamp == expected:
                    continue
                # Cargo relinks its build-script aliases while visiting a different
                # feature group. Accept the replacement only with identical bytes.
                digest = script_digests.get(name)
                if not digest or _artifact_digest(path, stamp) != digest:
                    return None
            return {name: Path(path) for name, path in outputs.items()}
        except (OSError, KeyError, TypeError):
            return None

    def record(
        self, group: list[str], outputs: dict[str, Path], messages: list[dict]
    ) -> None:
        self.checked.clear()
        key = json.dumps(group)
        previous = self.groups.get(key, {})
        roots = set(previous.get("roots", []))
        script_roots = set(previous.get("scriptRoots", []))
        discovery = self.discoveries.pop(key, {})
        tracked = set(previous.get("tracked", []))
        tracked.update(discovery.get("tracked", []))
        known_dep_info = discovery.get("depInfo", {})
        dep_info = {}
        artifacts = set()
        binary_deps = {path.with_suffix(".d") for path in outputs.values()}
        script_aliases = set()
        script_outputs = []
        resolved = {}
        dependency_files = set()
        package_roots = {
            message["package_id"]: Path(message["manifest_path"]).parent
            for message in messages
            if message.get("manifest_path") and message.get("package_id")
        }

        def resolve(name):
            if name not in resolved:
                resolved[name] = Path(name).resolve()
            return resolved[name]

        cargo_home = Path(
            os.environ.get("CARGO_HOME", Path.home() / ".cargo")
        ).resolve()
        registry = cargo_home / "registry"
        git = cargo_home / "git"
        local_dependencies = {}

        def local_dependency(name):
            if name not in local_dependencies:
                source = resolve(str(self.root / name))
                local_dependencies[name] = (
                    None if source.is_relative_to(cargo_home) else str(source)
                )
            return local_dependencies[name]

        for message in messages:
            if message.get("reason") == "compiler-artifact":
                manifest = resolve(message["manifest_path"])
                if not manifest.is_relative_to(
                    registry
                ) and not manifest.is_relative_to(git):
                    roots.add(str(manifest.parent))
                for name in message["filenames"]:
                    artifact = Path(name)
                    artifacts.add(str(artifact))
                    if "custom-build" in message.get("target", {}).get(
                        "kind", []
                    ) and artifact.name.startswith("build-script-"):
                        script_aliases.add(str(artifact))
                    dep = artifact.with_name(
                        artifact.name.removeprefix("lib")
                    ).with_suffix(".d")
                    # Always capture the final transitive rules before excluding
                    # tests. Fresh intermediate units can reuse prior discovery.
                    if (
                        not previous or not message.get("fresh") or dep in binary_deps
                    ) and dep not in dependency_files:
                        dependency_files.add(dep)
                        stamp = _stamp(dep)
                        if stamp is None:
                            continue
                        name = str(dep)
                        if (
                            not message.get("fresh")
                            or known_dep_info.get(name) != stamp
                        ):
                            for item in dep_info_inputs(dep):
                                source = local_dependency(item)
                                if source is not None:
                                    tracked.add(source)
                            if _stamp(dep) != stamp:
                                self.groups.pop(key, None)
                                return
                        dep_info[name] = stamp
            elif message.get("reason") == "build-script-executed":
                output = Path(message["out_dir"]).parent / "output"
                previous_output = previous.get("sources", {}).get(str(output))
                if (
                    previous_output
                    and previous_output == self.before.get(key, {}).get(str(output))
                    and previous_output[:4] == _stamp(output)
                ):
                    # The declaration text was content-checked before Cargo and
                    # is unchanged. Retain its already collected external reads.
                    continue
                # build.rs may track inputs outside its package and the Cargo graph.
                # Relative paths need its package root, supplied by the artifact.
                base = package_roots.get(message["package_id"])
                if base is None or not output.is_file():
                    self.groups.pop(key, None)
                    return
                tracked.add(str(output))
                script_outputs.append(output)
                paths, variables = build_script_inputs(output)
                if not paths and not variables:
                    # Without a rerun directive Cargo watches the entire package.
                    script_roots.add(str(base))
                for name in paths:
                    path = resolve(str(base / name))
                    if path.is_dir():
                        roots.add(str(path))
                        script_roots.add(str(path))
                    else:
                        tracked.add(str(path))
        if not roots or not artifacts:
            return
        before = self.before.get(key)
        cutoff = self.started - 1_000_000_000
        # Each executable's transitive dep-info must be available before
        # absence from the compiler inputs can be used as evidence.
        if not binary_deps or any(str(dep) not in dep_info for dep in binary_deps):
            self.groups.pop(key, None)
            return
        # First builds often have fresh build-script output. Those inputs already
        # rule out a reusable group, so save discovery without hashing the graph.
        sources = None
        try:
            if before is not None or not any(
                stamp is not None and max(stamp[1:3]) > cutoff
                for stamp in map(_stamp, script_outputs)
            ):
                sources = _sources(
                    sorted(roots),
                    sorted(tracked),
                    self.checked,
                    script_roots=sorted(script_roots),
                    cutoff=cutoff if before is None else None,
                )
        except OSError:
            self.groups.pop(key, None)
            return
        # A save during compilation belongs to the next build. Never bless a
        # post-save snapshot as the inputs of an earlier compiler invocation.
        if (
            sources is None
            or (before is not None and before != sources)
            or (
                before is None
                and any(
                    stamp and max(stamp[1:3]) > cutoff for stamp in sources.values()
                )
            )
        ):
            self.groups.pop(key, None)
            # Discovery can help the next Cargo run even when this build cannot
            # certify reusable outputs. It never supplies an output cache hit.
            self.discoveries[key] = {"tracked": sorted(tracked), "depInfo": dep_info}
            return
        if discovery:
            # Only a complete capture can certify output reuse. The hint was
            # consumed on entry, so this re-reads even fresh dependency files.
            self.record(group, outputs, messages)
            return
        stamps = {name: _stamp(Path(name)) for name in sorted(artifacts)}
        previous_digests = previous.get("scriptDigests", {})
        previous_stamps = previous.get("artifacts", {})
        try:
            script_digests = {
                name: previous_digests[name]
                if name in previous_digests
                and stamps[name] == previous_stamps.get(name)
                else _artifact_digest(Path(name), stamps[name])
                for name in sorted(script_aliases)
            }
        except OSError:
            self.groups.pop(key, None)
            return
        self.groups[key] = {
            "outputs": {name: str(path) for name, path in outputs.items()},
            "roots": sorted(roots),
            "scriptRoots": sorted(script_roots),
            "tracked": sorted(tracked),
            "sources": sources,
            "artifacts": stamps,
            "scriptDigests": script_digests,
        }

    def save(self) -> None:
        if self.key != _configuration(self.root, self.command, self.native_manifest):
            return
        self.path.parent.mkdir(parents=True, exist_ok=True)
        temporary = self.path.with_name(f".{uuid.uuid4()}.tmp")
        try:
            temporary.write_text(
                json.dumps(
                    {
                        "version": 1,
                        "key": self.key,
                        "packages": sorted(self.packages),
                        "groups": self.groups,
                        "discoveries": self.discoveries,
                    }
                ),
                encoding="utf-8",
            )
            temporary.replace(self.path)
        finally:
            temporary.unlink(missing_ok=True)
