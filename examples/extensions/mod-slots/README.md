# Local Mod example

The [Mod walkthrough](https://chogng.github.io/ash-docs/docs/extensions/first-mod.html) covers installation,
changing the slot and testing dismissal. The example runs directly from
[extension.js](extension.js) and keeps its counter in memory.

[plugin.json](plugin.json) declares startup activation and `dataChannel`.
[package.json](package.json) declares the `counter` Mod and `slot-demo` command.
The installed manifest, runtime ID and digest must match the enabled package.
Reinstall after editing. Check that disabling the plugin withdraws its command
and panel.
