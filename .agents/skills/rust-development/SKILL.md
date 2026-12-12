---
name: rust-development
description: Design, implement, refactor, and validate Ash Rust modules in crates and cli, including alignment with upstream contracts. Also covers Cargo manifests, lockfiles, .cargo settings, and Rust build tools. Excludes TypeScript-only work and ordinary documentation edits.
---

# Rust development

## Module design

1. Trace production callers to the code that owns the state, enforces its invariants, and releases its resources. Look for an existing owner before introducing a module or crate.
2. Test the boundary against a likely future change. Keep code that must change together under one owner. Separate policies, platform details, or resource lifetimes that evolve independently when a small contract keeps each change local.
3. Name each module for the responsibility a maintainer would look for. Reuse an accurate upstream filename when the roles match. Keep an Ash-specific name when the local scope differs.
4. Check dependency direction. Pass only the domain inputs the callee needs, keep mutable state private, and narrow visibility to the callers. Reconsider a split that requires callbacks in both directions or exposes internal fields.

In `execpolicy-rules`, a new argument matching mode belongs in `rule.rs`. Changing how multiple matches determine the final decision belongs in `policy.rs`. Host executable matching takes path declarations and a rule, keeping it independent of the rest of the policy.

## Code

- Use enums for closed states, errors, and modes, with data on the matching variant. Avoid ambiguous boolean or `Option` parameters. Match closed enums without wildcard arms.
- Add doc comments to new traits. For static async dispatch, prefer methods returning `impl Future` with explicit bounds, including `Send` when needed. Do not silence `async_fn_in_trait`.
- Use one import per line. Package names may keep product prefixes. Avoid repeating them in code.
- Put test-only code in sibling test files when possible. Do not add production methods for tests. Match helpers' `cfg` to their callers.

## Contracts

For model or provider fields, follow [model-provider-fields](../model-provider-fields/SKILL.md). Model JSON uses `snake_case` and frontend adapters use `camelCase`. Preserve external provider parameter names.

Rename JSON fields together with callers, validation, serialization tests, generated types, docs, and affected protocol or storage versions. Generate schemas, fixtures, and bindings from their source definitions. Do not hand-edit generated files or duplicate protocol values.

## Dependencies

- Root-workspace crates inherit third-party dependencies from `[workspace.dependencies]`. Internal paths may stay explicit. Leave upstream workspaces and copied third-party manifests alone.
- Enable features where used. Shared defaults must serve every consumer. Use `dev-dependencies` for tests and `build-dependencies` for build scripts. Pin Git dependencies with `rev`.
- Declare intentional SDK version differences through root aliases. Do not silently upgrade them.
- Review added and removed versions in `.cargo/dependencies.toml`. Do not regenerate it just to pass CI. `cargo tree -d` only reports duplicates.
- Do not import a whole product for one helper. Before removing a dependency, check cross-crate `#[path]` test support because `cargo-shear` can miss it. Compile affected test targets. Document false positives with their real uses in the owning package.

## Validation

Validate the changed package with `just verify <crate>`. For targeted runs, use `just check`, `just test`, and `just rust-warnings` with a package name. Use these wrappers rather than direct Cargo checks or tests. Do not hide warnings with `allow`.

Keep the same profile, features, and incremental settings. `--plan` does not count as validation.

| Change | Additional validation |
| --- | --- |
| Module ownership or names | Check module declarations, re-exports, `#[path]` tests, feature gates, and build inputs. Test the affected consumers through their existing entry points. |
| Dependencies, features, or lockfile | Run `just dependencies` and check features and affected build/runtime manifests. |
| App Server protocol | Run `just generate-protocol`, protocol tests, `./node_modules/.bin/bun check -p tsconfig.protocol.json --all`, and affected client builds or typechecks. |
| Tests | Run the warning check for production and test targets. |
| Platform conditions | Compile affected test targets on every affected platform. |
| Dependency or build-measurement tools | Run `just test-python scripts` and the changed command against the real workspace. |

For TUI tests, use [test-tui](../test-tui/SKILL.md). For CLI processes and terminal boundaries, use [test-tui-pty](../test-tui-pty/SKILL.md).

## Learnings

- For upstream alignment, identify the requested contracts, observable behavior, and failure cases. Use those requirements and Ash production callers to design an independent implementation and tests. An alignment request does not authorize copying, translating, or lightly rewriting upstream code or tests.
- Review source provenance separately from naming. Matching filenames or public symbols alone do not justify adding a third-party notice. Before removing an existing notice, verify that no covered code, tests, fixtures, or other materials remain in its scope. Preserve the notice when provenance is uncertain.
