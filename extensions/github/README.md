# GitHub

Ash Desktop includes the GitHub plugin. Open **Customize → Plugins → GitHub** to enable it or turn it off. Turning it off removes its tools and stops its API process. Your accounts stay connected and local Git operations keep working.

Run **GitHub Pull Requests and Issues** (`workbench.action.github.open`) to select a repository and account. The editor supports issue management, pull requests, review threads, commit checks, notifications and forks. Reviews are tied to the commit you inspected. Changing accounts clears private results and drafts. If a write has an unknown outcome, check GitHub before submitting again.

## Ownership

| Component                                                             | Responsibility                                                                                                                                |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| [GitHub API extension](src/provider.rs)                               | GitHub REST and GraphQL, pagination, rate limits, repository identity checks, review and merge semantics, tool results and PR observations    |
| [GitHub authentication extension](../github-authentication/README.md) | Account login, grants and the GitHub OAuth protocols used by connectors                                                                       |
| [Consumer contract](../../crates/github/src/lib.rs)                   | Typed messages, capability clients, grant references and validation shared with callers                                                       |
| [App Server](../../crates/app-server/src/github_extension/runtime.rs) | Process lifetime, capability selection, trusted catalog and argument checks, caller permissions, HTTP access, cancellation and write receipts |
| [Workbench](../../src/ash/workbench/contrib/github/browser)           | Account selection, editors, drafts, accessible views and user actions                                                                         |

The desktop launcher selects the packaged Rust executables. Each profile shares one supervisor per extension across directories and windows. Calls activate providers on demand. An unavailable capability fails before dispatch. The default TUI does not select these providers.

## API and automation

The [typed contract](../../crates/github/src/provider.rs) runs over the Rust SDK data channels. A request binds the host, account and grant. Anonymous reads are limited to explicitly supported public resources. HTTP uses the host's network policy. Revocation discards late reads. A confirmed write remains confirmed, and an uncertain write is never replayed.

| Channel         | Operations                                                                                                                                                                                                  |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `github.api.v2` | Repository, issue, PR, review, check, notification, synchronization and other API requests                                                                                                                  |
| `github.api.v3` | Reviewed PR writes. The [extension](src/pull_requests.rs) rechecks the head and applicable base, branch and fork before submission. The host requires this capability for reviewed writes.                  |
| `github.api.v4` | [Agent tools](src/agent_tools.rs), [issue scans](src/issue_sync.rs), query validation, checked issue edits, [PR observations](src/follow_up.rs), automatic review requests and sandbox preview capabilities |

Ash owns session references, the issue cache, workflow scheduling, leases, approval and the decision to start a repair or merge. The extension validates issue queries before cache access, supplies scan continuations and reports which edits GitHub applied. Symphony commits sync progress only after a successful batch. A merge recommendation does not authorize a write. Local checkout, fetch and push use the Git extension and Git credentials.

## Agent tools

The [tool catalog](agent/tools.yaml) declares names, schemas, descriptions and groups. Discovery, permissions and offline export use the same catalog without starting the API process. The host binds the selected operation to its read or write grant. The extension validates the operation, builds the API request and returns only the bounded fields intended for the model.

- `core.github` exposes available GitHub tools through tool search. The Issue role uses the narrower `core.github.issues` set.
- Initial reads can use the primary GitHub.com account. Writes and CI calls require the `account_id` from a previous read. CI calls pin the full head SHA.
- Native tools do not require the GitHub CLI or MCP. The built-in MCP route follows the product account when available. A separately authorized connector keeps its own credentials. Signing out never switches the account route to another credential.

See the [tool reference](../../docs/tools/tool-catalog.md#github) and [build instructions](../../docs/build.md#独立更新-github-工具目录).
