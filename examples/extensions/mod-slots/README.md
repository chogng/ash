# Local Mod example

Use an Ash Desktop development or test profile with this repository open. Run **Install extension from workspace** with `examples/extensions/mod-slots`. In **Manage local extensions**, review the package and its Node execution permission, then grant and enable it. Only grant Node access to code you trust. This example uses in-memory state and the Ash SDK. It has no build step.

Open the Agent Window and run `/slot-demo`. Click **Add one**. The counter updates in place above the prompt. Click **Close** or press Esc to dismiss it. Disabling the plugin removes the command and its UI. To build a different tool, choose an appropriate registered slot in its source.

Type a space after `/slot-demo` to see start values. Compare `/slot-demo 5 --step ` (1, 2, 5) with `/slot-demo 10 --step ` (1, 5, 10). The first parameter has a fixed list. The second uses `choices.search(query, { start })` to match numbers and their English or Chinese names. Type `/slot-demo 5 --step tw` and accept `2`, or type `五` for `5`. Submitting `/slot-demo 5 --step 2` and clicking **Add 2** brings the counter to 7. The command callback receives `params.start` and `params.step` as strings.

The manifest, backend-bound runtime ID and digest must belong to the same enabled plugin. Editing the source directory after installation does not modify the installed copy. Reinstall changes and review the new version.
