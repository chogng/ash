# Connected Echo

This local Ash Desktop plugin runs an offline MCP server with Node.js. It has one
in-memory project and conversation and echoes submitted text. Use **demo** for
the account ID, account name and token. Never use real credentials. Ash can
retain the demo connection when disabled. The example server ignores the token.

1. Open the parent workspace in Ash Desktop. Run **Install extension from workspace**
   with the relative path to this folder, such as `examples/extensions/connected-chat`.
2. Open **Manage local extensions**, review the permissions and enable
   **Connected Echo**. The package runs `mcp/server.cjs` as a child process.
3. In the Agent Window's Chat mode, open the **New Chat** context menu and choose
   **New Chat with Connected Echo**. Cancel to check that no history appears.
4. Repeat and choose **Connect with API token**. Enter **demo** in all three fields.
   Open **Connected project** and **Connected conversation**, then send a message.
5. In **Customize** → **Connections**, turn off **Demo account**. The project and
   previous chat disappear. Starting another Connected Echo chat requires confirmation.

The [manifest](.ash-plugin/plugin.json) binds one connector to the `chat-session`
server. Ash invokes its [private MCP tool](mcp/server.cjs) directly through the
[native chat interface](../../../sdk/typescript/README.md#connector-backed-sessions).
The example stores no transcript on disk.
