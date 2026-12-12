# Core Plugins

- Owns Plugin discovery, durable installation and activation state, and invocation leases.
- Uses [Plugin Materialization](../plugin-materialization/README.md) to verify and store package contents.
- Registers named Plugin providers, routes exact source IDs, and installs their verified packages.
- Implements the HTTPS/TUF Extensions provider with independent trust and cache configuration for each source.
- Checks optional [detached archive signatures](../plugin-archive-verification/src/archive_verification.rs)
  on the selected TUF target before extracting or caching its ZIP. The source keeps its
  [signing key cache](../plugin-archive-verification/src/archive_signing_keys.rs) across catalog
  refreshes. Public registries receive no account credentials.
- Supplies resolved Skill, MCP, Connector, Hook and Extension contributions to their runtime owners.

Extensions JavaScript execution consent belongs to `EditorExtensionPolicy`. Enablement and grant are
separate profile-persisted decisions bound to the exact package, capability and host authority version.
Mutations require the observed revision; stale writes fail. A changed host authority version invalidates
old consent. The runtime subscribes to committed changes and retires revoked callbacks before the
policy RPC returns. `Manager::acquire_local_source` pins verified package storage only; it grants no
execution permission and cannot replace the independent runtime admission check.

Retired source gallery downloads and VSIX editor-package parsing have been removed. Historical
installation markers retain the original identity for listing, disablement and uninstall;
retired packages cannot obtain source leases, runtime admission or new execution grants.
Registry `EditorExtensionPolicy` execution contract 6 invalidates previous contract 5 grants,
while preserving installation and enablement records. Local Plugin Node consent remains contract 2.
