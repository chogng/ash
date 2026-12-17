# Plugin Materialization

`ash-plugin-materialization` turns a local package or verified Extensions download into
immutable files. [Plugin](../plugin/README.md) defines the manifest and identity contracts.
[Core Plugins](../core-plugins/README.md) decides which sources to trust, commits installation
records and owns activation and leases.

- Local discovery reads the manifest from the same scan that computes the package digest.
  Installation retries a changing source in fresh staging directories while its ID and version
  remain stable. Removal detaches the unreferenced object before deleting its files.
- The registry adapter verifies the signed ZIP through TUF. The bundle loader extracts into a
  private directory and checks the expanded digest, file count and byte count. The artifact
  store checks every provider's payload again before publication or reuse.
- Local and registry packages use the same file order and size limits when copying and
  hashing. Local packages require a root Agent Plugins 1.1.0 manifest and use the `ash-plugin-package-v1`
  digest domain. Registry packages use `marketplace-package-v1` across all package families.
