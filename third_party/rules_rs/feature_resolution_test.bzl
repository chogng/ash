load("@bazel_skylib//lib:unittest.bzl", "asserts", "unittest")
load(
    "@rules_rs//rs/private:cargo_workspace_graph.bzl",
    "cargo_toml_dependencies",
    "resolve_cargo_workspace_members",
    "resolve_package_facts",
)

_LINUX = "x86_64-unknown-linux-gnu"
_MACOS = "aarch64-apple-darwin"

def _ignore_progress(_message):
    pass

def _resolve_workspace(facts, dependencies, *, features = {}, annotations = {}):
    platforms = [_LINUX, _MACOS]
    packages = [{"name": name, "version": "1.0.0"} for name in facts]
    graph = resolve_package_facts(
        packages,
        {name + "-1.0.0": fact for name, fact in facts.items()},
        platforms,
    )
    app = {"name": "app", "version": "1.0.0"}
    locked = sorted(set([dep["name"] for dep in dependencies]))
    resolve_cargo_workspace_members(
        struct(report_progress = _ignore_progress),
        cargo_metadata = {"packages": [dict(app, dependencies = dependencies, features = features)]},
        packages = packages,
        workspace_members = [dict(app, dependencies = locked)],
        versions_by_name = graph.versions_by_name,
        feature_resolutions_by_fq_crate = graph.feature_resolutions_by_fq_crate,
        annotations = annotations,
        platform_triples = platforms,
        materialize_workspace_members = False,
    )
    return {pkg["name"]: pkg["feature_resolutions"] for pkg in packages}

def _nested_platform_features_impl(ctx):
    env = unittest.begin(ctx)
    graph = _resolve_workspace({
        "runtime": {"features": {
            "broadcast": ["event"],
            "lock": ["event"],
            "event": [],
            "runtime": [],
        }},
        "bus": {
            "dependencies": [
                {"name": "runtime", "optional": True, "default_features": False},
            ],
            "features": {
                "default-rt": ["comms", "runtime/runtime"],
                "comms": ["dep:runtime", "runtime/broadcast", "runtime/lock"],
            },
        },
    }, [
        {"name": "bus", "uses_default_features": False},
        {"name": "bus", "target": 'cfg(target_os = "linux")', "features": ["default-rt"]},
    ])
    runtime = graph["runtime"]
    bus = graph["bus"]
    asserts.equals(env, ["broadcast", "event", "lock", "runtime"], sorted(runtime.features_enabled[_LINUX]))
    asserts.equals(env, [], sorted(runtime.features_enabled[_MACOS]))
    asserts.equals(env, ["//:runtime-1.0.0"], sorted(bus.deps[_LINUX]))
    asserts.equals(env, [], sorted(bus.deps[_MACOS]))
    return unittest.end(env)

nested_platform_features_test = unittest.make(_nested_platform_features_impl)

def _optional_dependency_features_impl(ctx):
    env = unittest.begin(ctx)

    # The SQLx macros are locked even when only the runtime driver is used.
    # A weak feature request must wait until the macros are actually enabled.
    graph = _resolve_workspace({
        "core": {},
        "macros-core": {"dependencies": [
            {"name": "core", "features": ["offline"]},
        ]},
        "macros": {"dependencies": [
            {"name": "macros-core", "default_features": False},
        ]},
        "driver": {
            "dependencies": [
                {"name": "core", "features": ["runtime"]},
                {"name": "macros", "optional": True, "default_features": False},
            ],
            "features": {
                "default": ["macros?/sqlite"],
                "derive": ["dep:macros"],
            },
        },
    }, [
        {"name": "driver", "uses_default_features": True},
        {"name": "driver", "target": 'cfg(target_os = "linux")', "features": ["derive"]},
        {"name": "macros", "optional": True, "features": ["unused"]},
    ])
    core = graph["core"]
    macros = graph["macros"]
    asserts.equals(env, ["default", "runtime"], sorted(core.features_enabled[_MACOS]))
    asserts.equals(env, ["default", "offline", "runtime"], sorted(core.features_enabled[_LINUX]))
    asserts.equals(env, [], sorted(macros.features_enabled[_MACOS]))
    asserts.equals(env, ["sqlite"], sorted(macros.features_enabled[_LINUX]))
    asserts.equals(env, [], sorted(macros.deps[_MACOS]))
    asserts.equals(env, ["//:macros-core-1.0.0"], sorted(macros.deps[_LINUX]))
    return unittest.end(env)

optional_dependency_features_test = unittest.make(_optional_dependency_features_impl)

def _annotated_workspace_features_impl(ctx):
    env = unittest.begin(ctx)

    # A Bazel binary can select a non-default workspace feature, as the audio
    # host does. Its optional dependencies still need their own dependency graph.
    annotation = struct(
        crate_features = [],
        crate_features_select = {_MACOS: ["host"]},
    )
    graph = _resolve_workspace(
        facts = {
            "device": {"dependencies": [{"name": "backend"}]},
            "backend": {},
        },
        dependencies = [
            {"name": "device", "optional": True, "uses_default_features": False, "features": ["input"]},
        ],
        features = {"host": ["dep:device"]},
        annotations = {"app": {"*": annotation}},
    )
    device = graph["device"]
    asserts.equals(env, ["input"], sorted(device.features_enabled[_MACOS]))
    asserts.equals(env, ["//:backend-1.0.0"], sorted(device.deps[_MACOS]))
    asserts.equals(env, [], sorted(device.features_enabled[_LINUX]))
    asserts.equals(env, [], sorted(device.deps[_LINUX]))
    return unittest.end(env)

annotated_workspace_features_test = unittest.make(_annotated_workspace_features_impl)

def _featureless_dev_dependency_impl(ctx):
    env = unittest.begin(ctx)
    graph = _resolve_workspace({
        "helper": {"dependencies": [
            {"name": "compiler", "kind": "build", "features": ["generate"]},
        ]},
        "compiler": {},
    }, [
        {"name": "helper", "kind": "dev", "uses_default_features": False, "target": 'cfg(target_os = "macos")'},
    ])
    compiler = graph["compiler"]
    asserts.equals(env, ["default", "generate"], sorted(compiler.features_enabled[_MACOS]))
    asserts.equals(env, [], sorted(compiler.features_enabled[_LINUX]))
    return unittest.end(env)

featureless_dev_dependency_test = unittest.make(_featureless_dev_dependency_impl)

def _target_build_dependencies_impl(ctx):
    env = unittest.begin(ctx)
    target = "cfg(windows)"
    dependencies = cargo_toml_dependencies({
        "package": {"name": "fixture"},
        "dependencies": {"runtime": "1"},
        "target": {target: {
            "dependencies": {"platform-runtime": "1"},
            "build-dependencies": {
                "cc": "1",
                "windows": {"workspace": True, "features": ["Win32_Security"]},
            },
        }},
    }, {"workspace": {"dependencies": {
        "windows": {"version": "0.62", "features": ["Win32_Foundation"]},
    }}})
    build = {dep["name"]: dep for dep in dependencies if dep.get("kind") == "build"}
    asserts.equals(env, ["cc", "windows"], sorted(build.keys()))
    asserts.equals(env, target, build["cc"]["target"])
    asserts.equals(env, target, build["windows"]["target"])
    asserts.equals(env, "0.62", build["windows"]["req"])
    asserts.equals(env, ["Win32_Foundation", "Win32_Security"], build["windows"]["features"])
    runtime = {dep["name"]: dep for dep in dependencies if dep.get("kind") != "build"}
    asserts.equals(env, ["platform-runtime", "runtime"], sorted(runtime.keys()))
    asserts.equals(env, None, runtime["runtime"].get("target"))
    asserts.equals(env, target, runtime["platform-runtime"]["target"])
    return unittest.end(env)

target_build_dependencies_test = unittest.make(_target_build_dependencies_impl)
