---
name: upstream-file-convergence
description: Refactor, consolidate, or retire Ash TypeScript and Rust files by tracing ownership and migrating callers. Use only when the current user request explicitly invokes $upstream-file-convergence.
---

# Upstream File Convergence

## Scope and references

Resolve the target from the requested path or the active file when the user refers to it. For a directory, include its descendants in the investigation. Ask if the target remains ambiguous. Keep edits within the requested scope and protect unrelated changes.

Use Ash evidence by default. Invoking this skill alone does not authorize opening or searching an upstream checkout. Only inspect a repository the user explicitly asks to examine in the current request. For mixed changes, apply the mapping separately to each file.

| Target | Reference when requested | Typical root |
| --- | --- | --- |
| TypeScript (`.ts`, `.tsx`) | VS Code | `../vscode` |
| Rust (`.rs`) | Codex | `../codex` |

For other file types, establish the mapping from repository evidence or user direction. Treat upstream as read-only unless the user explicitly requests a cross-repository edit. If working from Ash alone, proceed with local evidence and report only what was verified.

## Find the owner

1. Trace the production entry point through callers and exports to the state owner. Identify who creates and releases resources, enforces invariants, and reports failures. Check tests and adjacent modules for existing owners.
2. When comparing upstream, map each responsibility by its contract, lifecycle, side effects, and callers. Use paths such as `src/vs/...` and `src/ash/...` to locate candidates. For Rust, compare crate responsibilities and apply the [Rust module design guidance](../rust-development/SKILL.md#module-design).
3. Identify a plausible future change and the modules it would touch. Prefer the design that keeps that change local while preserving dependency direction and Ash-specific behavior. If ownership remains ambiguous or a requested comparison has no safe local counterpart, pause that move and explain the evidence.

## Choose the change by responsibility

| Finding | Action |
| --- | --- |
| The owner and name already fit | Keep the file and limit changes to the requested contract or behavior. |
| The owner fits but the name obscures its role | Rename in place. Use the upstream name when it accurately describes the local role. |
| A file mixes independent responsibilities | Move each part to its existing owner. Introduce a module only for a distinct responsibility with a real caller. |
| Multiple files implement the same responsibility | Consolidate state and behavior in one owner and migrate callers together. |
| The user requests retirement | Migrate each surviving responsibility and verify that no required references remain before deleting the file. |

## Migrate and verify

- Implement the agreed behavior and tests independently in Ash. Preserve existing public contracts unless the task changes them. Keep a compatibility path only for a verified external requirement.
- Update imports, exports, tests, build inputs, and documentation that describes the old owner. Regenerate affected outputs from their source definitions. Search the repository for stale references and duplicate registrations.
- Run focused checks through affected consumers. Review the diff and status, including untracked files. Report the resulting ownership, verified behavior, any pre-existing failures, and remaining gaps.

## Learnings

- A feature test can still describe a stable public contract after its original implementation file is retired. Keep that coverage with the feature unless moving it makes the tested boundary clearer.
