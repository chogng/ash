# Native chat session example

Open a workspace containing this directory in Ash Desktop. Run **Install extension
from workspace** and enter the path to this directory relative to the workspace.
In **Manage local extensions**, review and grant the local extension permissions,
then enable **Local chat example**.

In the Agent Window, open the context menu on **New Chat** and choose **New Chat
with Local Echo**. The sidebar also has **Example project** with a preloaded
conversation. Try switching from Echo to Uppercase or stopping a long reply
before it finishes. Disabling the extension discards its in-memory conversations.

The example uses the [Ash SDK](../../../sdk/typescript/README.md#native-session-providers)
provided by the extension host. It uses no network, storage or model credentials.
