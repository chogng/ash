# GitHub MCP Server

Ash packages the [official GitHub MCP Server](https://github.com/github/github-mcp-server/releases/tag/v2.3.0) under `bin/` with its [MIT license](LICENSE). Development and release builds use the same [archive lock](runtime-lock.json). The build verifies the size and SHA-256 of each archive before extraction. Downloaded files stay in `third_party/.cache/github-mcp-server/`.

When upgrading, verify the release, license, archive members and digests for every target. Review the [tool selection](../../crates/app-server/src/github_extension/account_mcp.rs) for overlap with native GitHub operations. Changes to the release lock reset the permission binding for local MCP tools.

On Unix, run the catalog test against a prepared binary with a synthetic account. It checks discovery and permission changes without requesting repository operations.

```sh
ASH_TEST_GITHUB_MCP_BINARY=/absolute/path/to/bin/github-mcp-server just test ash-app-server-runtime --lib github_extension::account_mcp
```
