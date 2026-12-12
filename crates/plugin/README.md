# Plugin

- Consumes shared Plugin identities from [`ash-utils-plugins`](../utils/plugins/README.md).
- Defines the `.ash-plugin` package format, contribution paths and permissions.
- Validates manifest bytes and defines package identities. Filesystem observations and storage belong to [Plugin Materialization](../plugin-materialization/README.md).
- Contains no installation, Extensions, activation, credential or runtime lifecycle.

JavaScript editor-extension manifests admit only the capabilities listed in
[manifest validation](src/manifest/validation.rs), including Terminal providers and DataChannel.
Task and Debug callbacks still use the Workbench owners and their process boundaries. Ash SDK V8 remains confined; `api: ash` Node
packages require the separate Node execution contract and have user-level IO after authorization.
The old `vscode` API and omitted API value decode only as retired metadata for management;
they cannot be installed, enabled, granted or executed.
Activation selectors must stay within the declared
capability ceiling. Other provider kinds remain excluded until their SDK/runtime chain
is implemented.
