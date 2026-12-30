# @ash/sdk

Use `ModContribution` for each entry in `contributes.mods`. Scene packs supply `scenes` and an optional `gallery` without a script. Interactive Mods declare `commands`, may include `scenes` and cannot declare a `gallery`. Built-in browser extensions and approved Node plugins call `mods.register` at startup. See the [local plugin](../../examples/extensions/mod-slots) for the `dataChannel` capability, manifests and installation steps.

Bind handlers synchronously in `mods.register(id, setup)`, including an `activate` handler. The handlers themselves may be asynchronous. Each receives a context `$` with `$.cancellationToken` and `$.ui.slots`, followed by a frozen event. Use context methods only until the handler finishes.

| `event.type`               | Context                 | Available operations                                                          |
| -------------------------- | ----------------------- | ----------------------------------------------------------------------------- |
| `activate`                 | `ModActivationContext`  | Call `$.command.register` for declared commands with a `command.run` handler. |
| `command.run`, `ui.action` | `ModInteractionContext` | Call `$.ui.place` or `$.ui.close` at most once per interaction.               |
| `ui.dismiss`               | `ModContext`            | Clean up local state.                                                         |

Disposing the registration withdraws the Mod's commands, cancels pending calls and removes its view. The host displays one view per Mod at a time. When an action refreshes a band in the same slot, reuse the view ID and action IDs to preserve keyboard focus.

The native `/theme` picker above the composer includes declarative scenes from [theme-examples](../../extensions/theme-examples/package.json), other installed packs and generated themes. The picker, `abovePrompt` and `pane` share one foreground position. Opening a new foreground view discards older pending foreground requests.

Other tools may target a fixed slot from `$.ui.slots`. Rows in `statusLine`, `belowPrompt`, `transcript` and `sidebar` can coexist across Mods. Other named slots fit one view each. For example, a toast can appear while a different Mod's status row and the theme picker remain visible. The `underlay` slot accepts text only. See the [interactive example](../../examples/extensions/mod-slots) and the [Mod guide](../../docs/design/agent-mods.md).

For argument completion, set `parameters` when calling `$.command.register`. See the [counter example](../../examples/extensions/mod-slots/extension.js). Positionals follow declaration order. Each `kind: 'option'` consumes a named value such as `--step 2`. Only the final positional can use `rest`. Mark mandatory values with `required`. Validate free-form input in `command.run`. Its event includes parsed strings by name in `params` for declared parameters and always includes the trimmed text in `args`.

Parameter values are read-only. Omitted arguments have no entry, and completion sees only earlier arguments. Use a nonempty string array for fixed `choices`. For dependent suggestions, supply a function that returns a list or a promise. For example, these two parameters suggest different cities after the user picks a country.

```ts
parameters: [
  { name: 'country', required: true, choices: ['Japan', 'Canada'] },
  { name: 'city', choices: ({ country }) => country === 'Japan' ? ['Tokyo', 'Kyoto'] : country === 'Canada' ? ['Ottawa', 'Quebec City'] : [] }
]
```

The host filters array and `choices(params, token)` results locally. Use `choices.search` when the lookup needs the current keyword. For example, a city search can match an abbreviation as well as the displayed value.

```ts
import type { ModCommandParameter } from '@ash/sdk';

const city: ModCommandParameter = {
  name: 'city',
  choices: {
    search(query, { country }) {
      if (country !== 'Japan') return [];
      const cities = [['Tokyo', '東京 tyo'], ['Kyoto', '京都 kyo']];
      return cities.filter(([name, aliases]) => name.toLowerCase().includes(query.toLowerCase()) || aliases.includes(query.toLowerCase()))
        .map(([name]) => name);
    }
  }
};
```

Both kinds of provider may run **before submission**. Only `search(query, params, token)` receives the current value up to the cursor, with quotes decoded and case preserved. `params` holds earlier argument values. Ash asks immediately for an empty query and waits 200 ms after nonempty input. Filter and rank search results in the provider. Ash preserves their order, quotes spaces on insertion and omits text after the cursor from the request.

Keep providers read-only. Check `token.isCancellationRequested` after awaiting work. Return up to 128 unique plain strings of 1–128 characters each or `[]` for no suggestions. Cancelled, invalid or late results are discarded. The host allows up to two seconds per query.

Ash's public TypeScript extension API. This package contains self-contained types and
a host-only module entry; no Ash checkout, Rust toolchain or `@types/ash` is needed to
compile a TypeScript extension. The admitted Ash host supplies the runtime implementation
for this exact extension. Importing the package in an ordinary Node process does not grant
access to Ash services.

New SDK capabilities follow the [capability opening principles](../../docs/editor-extensions.md#sdk-能力开放原则): start with a concrete need in an existing extension, reuse the owning host service, and expose only the operations needed for that scenario. Unsupported API lists and differences between language bindings are not implementation queues; validate additions through the consuming extension.

## Scene colors

Set `colors` on a scene alongside `coverage` and either `still` or `art`. Both
interface colors are opaque `#RRGGBB` values. The artwork palette only paints
the illustration. A PNG can use the same interface colors as a gradient.

```json
{
  "id": "lagoon",
  "label": "Lagoon",
  "coverage": "content",
  "colors": { "foreground": "#103443", "background": "#DEF6F9" },
  "still": "media/shoals.png",
  "motion": { "kind": "drift", "layer": "media/sunlight.png", "periodMs": 85000 }
}
```

Ash derives the sidebar tint, input surface, text and borders from the pair.
Hover and selection use translucent foreground overlays so the artwork stays visible.
Ash adjusts low-contrast text for readability. Omitting `colors` follows the
window theme with a tint sampled once from the still or gradient. Animation
never changes the interface colors. Explicit workbench color customizations
take priority. High contrast disables the scene. A content scene affects
only its pane. Window coverage includes the layout and navigation. Menus
and dialogs keep the window theme.

## Extension development

In a trusted local folder in Ash Desktop, run **Extensions: Create Ash Extension**
and choose **TypeScript IDE extension**. The generated project includes a copy
of the SDK declarations and uses Node's built-in type stripping. Set a breakpoint
on `console.log(message)` in `extension/main.ts` with F9, press F5 and review the
permissions in the development window. Run `local.<project-name>.hello` there.
Inspect the **Local** scope in the original IDE, step with F10 and resume with F5.
For compiled projects, keep the original source and the entry's adjacent
`.js.map` in the package. See the [desktop guide](../../docs/editor-extensions.md#当前开发入口).

Choose the package's execution host and verify its admitted capabilities before
implementing a feature. Public types describe the author contract; they do not
grant execution or imply that every host implements every operation. Ordinary
TS/JS packages, trusted Browser extensions and admitted Rust editor clients have
different entrypoints. The editor-client `ash:editor/*` modules are not an alternate
API for an ordinary `@ash/sdk` extension.

Keep optional feature logic, feature-specific views, styles, instructions and
translations in the extension package. A feature needing a native window, drag
operation or OS permission can still own its UI. The host owns the privileged
mechanism, trusted resource selection and authoritative permission check, exposed
through the smallest supported capability. Use public SDK types and declared
dependencies; do not import private Ash source or styles, including through
type-only imports or filesystem links.

For supported isolated views, pass explicit serializable data and semantic theme
values through their documented contract. The view does not inherit the extension
host's services or authority. Localize visible text and accessible names, provide
a keyboard alternative to pointer-only interactions, and distinguish an operation
request from its completed result. Opening settings, copying a path or starting a
drag does not mean access was granted. Dispose view resources when the interaction
ends and invalidate outstanding work when its Provider registration is retired.

Compile and package the view's assets with the extension. Verify the resources
actually loaded by the target host, not only the source files in the checkout.
Exercise the consuming extension through registration, invocation and disposal;
for new privileged operations also verify denial and cancellation. When testing
with substituted OS actions, report which native behavior remains untested.

## Declarative keymaps

A package can contribute `keybindings` without a JavaScript entry point. Each entry
declares `command`, `key`, optional `mac`/`linux`/`win` overrides, an optional `when`
expression and JSON `args`. An empty platform override disables that binding on
that platform. Bindings use the client keyboard platform, respect user overrides,
and are removed when the package is disabled, uninstalled or its host is disposed.
Non-built-in packages currently admit the eight selection and line-editing actions in
the optional keymap below, without arguments. General Workbench commands and
argument-bearing bindings are excluded from external declarative assets. Built-in
bindings retain their host-owned command contract. Context matching uses the
existing Workbench keybinding service. Removing another package's binding with a `-command` entry
is unsupported. See the optional [keymap package](../../extensions/keymap-sublime/package.json).

## Native Agent Window views

An installable plugin can contribute a Chat sidebar view through one of its skills.
Set `ash-view: '2'` in the skill's metadata and save the `View` JSON in
`assets/view.json` next to `SKILL.md`. Ash renders the
view with its catalog layout, buttons, search field, icons and current theme.
The plugin needs no TypeScript entry point or browser bundle for this feature.

```ts
import type { View } from '@ash/sdk';

const view = {
  version: 2,
  icon: 'book',
  tags: ['preview'],
  blocks: [
    { type: 'heading', text: 'Explore the archive' },
    { type: 'button', label: 'Start chat', action: 'chat.draft' }
  ]
} satisfies View;
```

See [view registration and limits](../../docs/plugins.md#111-agent-window-的插件视图)
for the skill metadata, asset path and supported actions.

## Agent Window chat providers

### Native session providers

A desktop extension can supply conversations directly to the Agent Window through
`chat.registerSessionProvider(id, provider)`. The [local example](../../examples/extensions/chat-sessions)
runs entirely in the Node extension host. It uses the existing `dataChannel`
capability. No MCP process, model API or built-in provider binding is required.

Declare a unique local ID, a display name and a product theme icon in `package.json`.

```json
{
  "activationEvents": ["*"],
  "contributes": {
    "chatSessions": [{ "id": "local", "displayName": "Local Echo", "icon": "$(file)" }]
  }
}
```

In the local plugin envelope declare a JavaScript editor extension with the Ash
API, startup activation and the `dataChannel` capability. Keep the returned
registration in `context.subscriptions`. Ash scopes IDs by package and withdraws
the menu, catalog and cached chat view when the registration retires.

| Callback                                      | Contract                                                                                                                                                                                                    |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `provideChatSessionItems(token)`              | Return a complete catalog of up to 4,096 sessions, 1,024 projects and 256 models. Use stable unique IDs within each collection. Each session's optional project must exist. The first model is the default. |
| `provideChatSessionContent(sessionId, token)` | Return up to 4,096 messages in chronological order with stable IDs, a user or assistant role, and text.                                                                                                     |
| `provideChatResponse(input, stream, token)`   | Receive the submitted text and applicable session, project and model IDs. Await each `stream.markdown(delta)` call. Return the new session ID on creation or the existing ID when continuing.               |
| `onDidChangeChatSessions`                     | Optional event to refresh the catalog. Ash refreshes it after each turn as well.                                                                                                                            |

Stop work when the cancellation token fires. Each delta may contain up to 65,536
UTF-16 code units, with a maximum of 1,048,576 per reply. The extension owns
history, persistence and service-specific behavior. The text contract excludes
attachments, implicit workspace context and credentials. Ash discards late
output and never retries a submission automatically. Use MCP separately for
tools that agents should be able to invoke.

### Connector-backed sessions

For a local MCP plugin, declare `uiTargets: ["agents"]`, a server with ID
`chat-session` and exactly one connector whose `mcpServer` names that server
in `plugin.json`. [Connected Echo](../../examples/extensions/connected-chat)
shows the complete manifest and an offline server. Once enabled and granted,
the package supplies native chat directly. Ash checks the connector declaration,
account and installed package before dispatch. A missing or ambiguous connector
leaves live chat unavailable even if the plugin also declares an archive.

For a custom editor callback, use a different MCP server ID and set `connector`
to the connector's local ID in the editor extension's `package.json`.

```json
{
  "contributes": {
    "chatSessions": [
      { "id": "demo", "displayName": "Connected Echo", "icon": "$(file)", "connector": "account" }
    ]
  }
}
```

Ash waits for an enabled, connected account before invoking the provider. Choosing
**New Chat with …** starts the connector's authorization flow if needed. Each
callback receives a final `connection` argument with the local `id`, an opaque
`scope` and a single-use `request()` method. Providers without a connector receive
`undefined`. The editor callback receives no account details or credentials through
this argument. The connector's MCP transport handles its declared authentication.

`connection.request()` takes no arguments. Ash dispatches the current operation to
the connector's MCP server, which must expose `chat_session` with
`_meta.ui.visibility` set to `["app"]`. The tool returns a single MCP text block
containing JSON. The following shapes are an Ash convention over MCP.

| Operation | Tool arguments                                                  | JSON result                                                |
| --------- | --------------------------------------------------------------- | ---------------------------------------------------------- |
| Catalog   | `{ action: "list" }`                                            | `{ sessions, projects?, models? }`                         |
| History   | `{ action: "read", sessionId }`                                 | Array of `{ id, role, text }` messages                     |
| Reply     | `{ action: "respond", text, sessionId?, projectId?, modelId? }` | `{ sessionId, text }` with the original ID when continuing |

The text and history in these operations are shared with the declared server.
The request envelope and response are each limited to 262,144 bytes. A response
callback can write the returned text to `stream.markdown` before returning the
session ID. Only service data available under the account's granted permissions
can be supplied.

Scope is local to a registration and its current account. Discard cached data
when it changes. Ash clears the conversation, drafts and catalog on disconnect
or account replacement. Cancellation discards late output. An operation already
accepted by a remote service can still complete there.

### Native chat from a signed marketplace plugin

Choose the capability by the data the package can supply.

| MCP capability                             | What the package supplies                                                         | What Ash provides                          |
| ------------------------------------------ | --------------------------------------------------------------------------------- | ------------------------------------------ |
| `chat-session`                             | Projects and conversations via `list`, messages via `read`, replies via `respond` | Native sidebar and composer                |
| [`chat-archive`](#read-only-chat-archives) | A local reader for user-selected exports and an HTTPS homepage                    | Read-only history and confirmed navigation |

The [desktop smoke tests](../../test/smoke/areas/sessions/mcp-chat.spec.ts)
exercise the same offline service through a local connector and a signed
standalone package. Both paths work with the shared native chat UI. For an
online service, verify that its authorization covers each operation.

An Agent Plugins 1.1.0 marketplace package can register a session provider directly through
MCP. The Agent Window watches installed packages. It checks the installation,
package digest, plugin type and explicit `agents` target before registering
**New Chat with …**. The release supplies its display name and optional
signed SVG artwork via the catalog's `icon` field. The marketplace manager saves
the verified summary with the installation, so discovery after a restart needs
no catalog lookup. No editor extension, SDK callback or bundled desktop view is required.

The root `plugin.json` contains an `extensions["io.github.chogng.extensions"]` listing
with `packageType` set to `plugin` and `uiTargets` including `agents`. The publisher
discovers `chat-session` in `mcp.json`. The command runs from the package and implements
the app-only `chat_session` tool and operations described [above](#connector-backed-sessions).

The [offline demo server](../../examples/extensions/connected-chat/mcp/server.cjs) needs
execute permission when used as a packaged command. A root `mcp.json` can declare it as follows.

```json
{
  "$schema": "https://agent-plugins.org/schemas/1.1.0/mcp.schema.json",
  "mcpServers": { "chat-session": { "type": "stdio", "command": "./mcp/server.cjs" } }
}
```

For a remote service, add a connector to the listing's `capabilities` array.
Use `{ "kind": "connector", "id": "chat-session", "path": "connectors/account.json" }`.
The connector references the server by its key in `mcp.json`.

Example `connectors/account.json` for a service using an API token

```json
{
  "schemaVersion": 1,
  "id": "chat-session",
  "displayName": "Example account",
  "description": "Read and continue conversations on the example service.",
  "mcpServer": "chat-session"
}
```

An HTTPS definition has the following shape. Replace the example URL with the service's endpoint.

```json
{
  "$schema": "https://agent-plugins.org/schemas/1.1.0/mcp.schema.json",
  "mcpServers": { "chat-session": { "type": "streamable-http", "url": "https://example.org/mcp" } }
}
```

An account-backed provider stays inactive until its matching connector is
authorized and enabled. The host never retries a submission as an anonymous call.
A package update, pending removal or uninstall retires its old actions and aborts
in-flight UI work. Services decide what they persist and which account data they
can serve. A signed package may offer both capabilities. Independent server
IDs, resources and storage keep imported copies separate from online chats.

#### Browser sync in a standalone chat session

A signed standalone stdio provider can return a declarative binding in its
app-only `chat_session` tool's `list` response. The browser provider only needs
to accept `{"action":"list"}`. A separate `chat-archive` tool can offer imports.

```json
{
  "sessions": [],
  "browser": {
    "version": 1,
    "origin": "https://chat.example.org",
    "project": "/projects/{project}",
    "sessions": ["/chat/{session}", "/projects/{project}/chat/{session}"],
    "selectors": {
      "identity": "#account", "signedOut": "#login",
      "navigation": "nav,aside", "collection": "main",
      "user": "main .question", "assistant": "main .answer",
      "userText": ".text", "assistantText": ".body", "editor": "#composer",
      "submit": "#send", "stop": "#stop", "busy": ".generating"
    }
  }
}
```

Use a single HTTPS origin without a path or port. Route segments are literals
or single-segment captures. A literal prefix on a capture stays part of the
ID. Ash follows matching same-origin links discovered in the navigation and
project collection. Selectors support simple tags, IDs, classes, exact data
markers, descendant selectors and comma-separated alternatives.

The user approves a new temporary Ash tab for this site. The host observes
rendered page changes in the top-level document and updates native chat
sessions locally. Ash rechecks the declaration before opening or sending.
Only an explicit user send can fill an empty composer and submit the text.
The live process receives no rendered messages, outgoing text or sign-in
data. The package cannot run page script or attach to another browser tab
through this contract. No account-backed provider can request this binding.

Closing the tab, stopping sync or removing the provider ends the binding,
cancels pending operations and clears live items. Each new connection needs
consent. Imported archives have a separate lifetime.

### Read-only chat archives

The [ChatGPT Web marketplace plugin](https://github.com/chogng/extensions/tree/main/src/plugins/chatgpt-web)
uses this contract for local exports. A reader can return a validated path for
each conversation so the user can reopen the original on its website.

An Agent Window plugin can supply a local reader and a website without
implementing a message sender. Declare an `agents` target and one standalone
stdio MCP capability named `chat-archive`. Supply signed SVG artwork in `icon` or a local
icon name in `metadata["ash/icon"]` for a development package.
Ash displays the plugin name, provides the file chooser, validates the results
and owns conversation storage and browser navigation. If a package also
declares `chat-session`, its live session provider takes precedence.

Set `uiTargets` to `["agents"]` in the registry listing and declare the reader in `mcp.json`.

```json
{
  "$schema": "https://agent-plugins.org/schemas/1.1.0/mcp.schema.json",
  "mcpServers": { "chat-archive": { "type": "stdio", "command": "./server/reader" } }
}
```

The package process exposes the app-only tool `chat_archive` with
`_meta.ui.visibility` set to `["app"]`. It returns one text content item containing JSON.
Each request has an `action` and the applicable fields below. Generate a new
transfer UUID per file. Number pages from zero, increasing by one on each
side of the conversion. Encode each page independently in canonical base64.

| Action     | Additional request fields              | Response                                                                                                   |
| ---------- | -------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `describe` | None                                   | `{"version":1,"homepage":"https://example.org/"}` with a canonical HTTPS origin and trailing slash         |
| `append`   | `transferId`, `index`, `data`, `final` | `{"next":1}` for intermediate pages, or `{"bytes":123}` with the exact output byte count for the last page |
| `read`     | `transferId`, `index`                  | `{"data":"..."}` with one output page                                                                      |
| `discard`  | `transferId`                           | `{}` after releasing this transfer                                                                         |

The host sends file contents only after confirmation. Pages are 128 KiB except
the final page, which can be shorter. Release temporary data after the final
read and expire abandoned transfers. The reader receives no paths or browser
credentials. A local executable still requires trust. Only grant access to a
reader trusted with the full contents of the selected files.

The output for each file is one UTF-8 JSON document. Use the native session
IDs, titles, UTC millisecond timestamps, project relationships and message
roles described [above](#native-session-providers). Include the messages in
each session and optionally a relative path made of slash-separated letters,
digits, underscores and hyphens. The path is used only for a confirmed visit
to the same website origin.

```json
{
  "projects": [{ "id": "p", "title": "Research" }],
  "sessions": [{
    "id": "c", "projectId": "p", "title": "Notes", "path": "/chat/c",
    "messages": [{ "id": "m", "role": "user", "text": "A saved question" }]
  }]
}
```

Ash accepts up to 64 nonempty files, 64 MiB total input and 64 MiB total
output, 4,096 distinct sessions and 1,024 projects. Each session needs 1 to
4,096 messages. On successful import Ash replaces the previous copy in one
transaction. Reading a saved message does not call the plugin. Disabling or
uninstalling removes the commands and hides the conversations. Run **Clear
imported … history** before uninstalling to delete the snapshot. Signed
and development installations have separate storage within each profile.

#### Test a standalone marketplace reader with F5

From an Ash checkout, stage a new local project from an MCP-only Agent Plugin.
Pass the package root, capability ID and
an unused output path with an existing parent. The optional last argument selects
a built-in glyph for the local project. Marketplace SVGs use the signed distribution path.

```sh
pnpm package:local-mcp /path/to/payload chat-archive /tmp/reader-project book
```

The [builder](../../build/builtin/localMcpPackage.ts) writes an Agent Plugins 1.1.0
manifest at `extension/plugin.json` and copies the self-contained `server/`
directory, `LICENSE` and `README.md`. The manifest's `license` field is optional.
For example, `ash/chatgpt-web` becomes `local/chatgpt-web` in the development
project. The local installation has its own permissions.

Select the server by ID from the source `plugin.json` or packaged `mcp.json`.
An inline service needs a matching process permission. Use a packaged stdio executable under
`server/` with its execute bit set. The builder preserves command arguments.
Definitions that require a managed `runtime` use the signed Marketplace installation.

Open the generated project folder in Ash IDE and press F5. In the temporary
Agent Window, review the folder and executable permissions. Right-click
**New Chat** in Chat mode to open the website or import history. Save a source
change in `extension/` to refresh the development snapshot. For a persistent
local installation, open the same project as a workspace, run
`ash.extensions.installLocal` with `extension`, then grant permissions and
enable the plugin under `ash.extensions.manageLocal`.

## Local document providers

A desktop Chat plugin can bind live operations to a thread. Declare a
`document-provider` connector with `authentication: "none"`. Set `mcpServer` to
the live stdio MCP capability in that package, for example `word-live`.
File servers such as `word-files` run independently.
The app calls `document_provider` with `_meta.ui.visibility: ["app"]` for the
connection lifecycle. Return one text item containing JSON up to 262,144 UTF-8 bytes.

| Action                 | Behavior                                                                                                       |
| ---------------------- | -------------------------------------------------------------------------------------------------------------- |
| `describe`             | Return `{kind:"provider", version:1, name, available}` without opening a document.                             |
| `connect`              | Single-document providers pin a document and return `{kind:"document", id, name}`. Reads require confirmation. |
| `bind` with `id`       | Confirm a pending handle once and return `{kind:"bound"}`. Ash binds it to the requesting session and thread.  |
| `disconnect` with `id` | Release the handle and its document workers. Return `{kind:"disconnected"}`.                                   |

A reviewed desktop provider adds `scope:"application"` to `describe`. The host
matches the installed connector, declared desktop target and native policy before
accepting a window grant for that application. Authorization and revocation are
host operations. The plugin never receives a grant ID or implements those operations.
Before submitting a turn, each ordinary local chat calls `connect` and binds an
opaque `{kind:"application", id}` once per authorized server. Neither step selects
a document. Several providers can bind to the same chat concurrently. Revoking
one application's access leaves the other providers bound.

Each live operation requires an explicit `document` name or path and each write
requires that document's revision.
The model can check the requested targets through `document_status`, including
closed files. Only send user-designated paths. File operations remain independent.

Expose each live operation separately with `_meta.ui.visibility: ["model"]`.
Declare typed fields directly in `inputSchema` and mark reads with
`annotations.readOnlyHint`. Require the opaque handle supplied by the host in
`params._meta["ash/document"]`. Reject missing, unconfirmed or expired handles.
Keep handles out of arguments, results and messages. Session and
thread identifiers stay in Ash. The active window cannot select a different document.

Start reads without a revision. Return content, revision and editing instructions.
For paginated text, return `next_offset` when more text remains. Continue with
`offset` and the same revision. Count offsets in UTF-16 units, preserve surrogate
pairs and keep the text snapshot within 512 KiB of UTF-8. Use 64 lowercase
hexadecimal characters for random handles and revision tokens. Recheck the
document's content and structure before applying a write and invalidate the
snapshot afterward. Return
`{kind:"applied", saved:false}` for unsaved edits. Set `isError` for failures
such as `conflict`, `tooLarge` or `unavailable`.

Keep file processing independent when it uses a different runtime. For example,
`word-files` can advertise `read_file` and `word-live` can advertise `read_document`.
When both tools set `_meta["ash/toolNamespace"]` to `word`, Ash exposes
`mcp_ash_word_read_file` alongside the live tool
`mcp_ash_word_read_document`. The full service identity still controls dispatch.

## Display language changes

Use `ash.l10n.t()` when rendering a label. For text kept in memory or already on
screen, render once at activation and subscribe to `ash.env.onDidChangeLanguage`.
The event passes the new language string after `ash.env.language`, `ash.l10n.t()`,
`ash.l10n.bundle` and `ash.l10n.uri` have switched together. It does not fire for
the initial language or when that language is selected again.

An extension with the status bar capability can update the same item in place.

```ts
import * as ash from '@ash/sdk';

export function activate(context: ash.ExtensionContext): void {
  const item = ash.window.createStatusBarItem('example.ready');
  const refresh = () => { item.text = ash.l10n.t('Ready'); };
  context.subscriptions.push(item, ash.env.onDidChangeLanguage(refresh));
  refresh();
  item.show();
}
```

If no bundle is available, `t()` returns the source message and both `bundle` and
`uri` are undefined. Clear any previously cached translations in that case.
For a library that keeps its own translations, see how the
[JSON extension](../../extensions/json-language-features/extension.ts) updates the
library and revalidates open documents. Disposing the subscription stops callbacks.

## Using the API

```ts
import * as ash from '@ash/sdk';

export function activate(context: ash.ExtensionContext): void {
  context.subscriptions.push(ash.commands.register('example.read', async path => {
    if (typeof path !== 'string') throw new TypeError('Expected a workspace path');
    return ash.files.readTextFile(path);
  }));
}
```

Declare the command in `package.json` and select `api: ash` in the current executable
extension declaration. Compile TypeScript to JavaScript and leave `@ash/sdk` external
when bundling. The product host resolves both ESM imports and CommonJS requires to its
bound implementation. See the [inspect example](../../examples/extensions/inspect/README.md).

The API includes `commands.register` and `commands.execute`, authorized UTF-8 file reads,
client-owned documents and configuration in `workspace`, UI and comparison operations in
`window`, language providers, tasks, debugging, terminal providers, speech and SCM providers.
Each group exposes implemented domain operations with self-contained TypeScript types.
Registration, execution and events retain their existing admission and disposal owners.

`languages.registerDocumentFormattingEditProvider` registers document formatting for
the selected language IDs. The provider receives an immutable document snapshot,
indentation options and a cancellation token, and returns `TextEdit[]`; the host
applies current-version edits through its existing undo and save owners. Disposing
the registration or disabling the extension withdraws the provider.

`languages.getJsonSchemaContributions()` reads detached JSON schemas and their file
patterns from the window's schema registry. `languages.onDidChangeJsonSchemas`
invalidates cached analysis when schemas or associations change. The consuming
[`json-language-features`](../../extensions/json-language-features/README.md) extension
owns JSON/JSONC editing enhancements; neither API grants schema mutation or network
access. Configuration parsing and comment-preserving file editing remain host-owned.

`context.storage.get(key)` reads a fresh JSON value from this extension's profile state;
`update(key, value)` stores one value, or removes it with `undefined`. Missing keys return
`undefined`; JSON `null` remains a stored value. SQLite applies each key update to the latest
saved data, so two windows writing different keys do not overwrite one another. Reads and
writes are asynchronous and uncached. Compound data can be stored as one JSON value.
Limits are 256 keys per namespace, 1024 UTF-8 bytes per key, 256 KiB total serialized data,
and 64 levels of JSON nesting. This is ordinary state; never put credentials here.

`context.secrets.get/store/delete` use the existing profile SecretStore through private
Host RPC. `get` returns a UTF-8 string or `undefined`; `store` accepts a string (including
empty); `delete` reports whether a value existed. Keys are non-secret identifiers up to
256 UTF-8 bytes without control characters, and values are limited to 64 KiB. The SDK
keeps no value cache. Persistence follows the existing profile mode: encrypted by default
or private-file storage explicitly selected by the user. Failures do not change modes or
request system authorization.

The host binds both namespaces to the admitted source and extension. Authors cannot
select another package, profile or product credential key. Cancellation, deadline and
retirement belong to the host; writes with uncertain results are never replayed. Revocation,
disable and uninstall retain saved data but retire access. A fresh exact grant admits a new
instance without reviving an old handle. No public snapshot/revision, CAS, polling, cursor
or reset contract is provided. Standalone trusted Worker storage is unavailable.

`files.readTextFile` runs in the existing Rust filesystem service, inherits the callback's authority,
cancellation and deadline, and fails after cancellation or extension retirement. The Rust
service enforces package permission, directory containment and a 256 KiB read budget.
The current read path requires a local Plugin with explicit package and directory-read
grants; signed registry JavaScript deployments currently deny workspace filesystem reads.
Unsaved editor text belongs to the client-owned document APIs in `workspace`; filesystem
reads return persisted bytes. `window.openComparison` accepts text, binary and multiple
comparison inputs without granting access to arbitrary editor transport operations.

This is API version 1 of the Ash author contract. It does not provide arbitrary backend
RPC, a service container, compatibility modules or
arbitrary third-party Renderer execution. The existing package and authorization managers
remain authoritative. `.ashx` packaging is separate migration work;
the current package declaration is still used by the local installer.

Browser extensions can declare `contributes.imageEditors` and register each entry
with `window.registerImageEditorProvider`. Its public provider supplies an
`ImageEditorView`: HTML, immutable package assets registered with `asWebviewUri`,
and JSON initialization state. This uses the existing versioned capability
registration/invocation path. A manifest entry alone cannot execute a view.
`window.showImageEditor` accepts screen or code-selection input for the calling
extension's own registered editor. Accepted views belong to that registration and
window, independently of the initiating command's RPC deadline.

The view runs in an opaque sandbox. It requests initialization with
`{ type: 'initialize' }`, receives `ImageEditorInput`, and posts `{ type: 'ready' }`
after rendering. Input contains screen pixels or an immutable `CodeImageSnapshot`,
semantic theme values and provider state. Feature verbosity preferences belong
to the extension's state. The view exposes no
service container, editor objects, internal CSS names or IPC. A view posts
`{ type: 'complete', result: ImageEditorCompletion }`; the host validates PNG output
before performing copy, save or attachment. `{ type: 'completed', accepted, error }`
reports completion or a cancelled save dialog to the same view. Registration
retirement cancels active interactions. Other execution hosts do not currently
grant the `imageEditor` capability.

On macOS, input can contain `permission: { applicationName, icon }` instead of
screen pixels. The extension renders its consent guide in a movable companion
window, using its normal theme, localization and verbosity settings. In this phase
only, `{ type: 'permission', action: ImageEditorPermissionAction }` requests opening
System Settings (`settings`), dragging the running application (`drag`), copying
its path (`copyPath`), checking consent and resuming capture (`retry`), or cancelling
(`cancel`). Start `drag` from the view's `dragstart` event after preventing the
browser's default drag. The host replies with `{ type: 'permissionResult', action,
accepted, error }`. Different actions can complete out of order; match replies by
`action` so opening Settings cannot delay a native drag. Extensions cannot supply
paths, grant access or run these actions from a normal image editor. `retry`
succeeds only when macOS reports permission granted.
Returning focus to the guide or its owning Ash window also resumes capture when
macOS reports permission granted; an explicit continue button is optional.
The host opens the screen-recording pane automatically before showing the guide
and keeps the companion near the System Settings window using window metadata.
When Ash already has Accessibility permission, the companion anchors directly
below the recording list's add/remove controls. The host never requests this
additional permission automatically.

`ImageEditorView.html` may contain standalone inline HTML, styles and scripts.
Optional Blob scripts and styles must be registered with `asWebviewUri`; any
number may appear in document order. No particular bundler or paired script/CSS
output is required. Disposing the returned Provider registration closes its
active views even while the extension remains enabled. Code-image interactions
use the destination Chat draft's cancellation and image-attachment checks.

The declared completion API supports simple replacement ranges, text/snippet insertion and
additional text edits. Resolve callbacks, command-bearing items, insert/replace ranges and
unsupported completion kinds are excluded. Configuration `update(key, value, target)`
persists through the existing client configuration owner. Select `'user'` or `'workspace'`
explicitly; `undefined` removes that layer's override, while `null` is a value.
Language-override and folder writes are not supported. Configuration objects retain
their original read snapshot; obtain a fresh object after `onDidChangeConfiguration`
to observe committed values. Failed or cancelled writes are not retried; cancellation
does not roll back an already committed change. Workspace file
operations provide read/stat/directory listing, with `ctime` currently reported as zero.

`WorkspaceEdit.renameFile` is supported in language-provider edit results.
`workspace.applyEdit` applies text edits through the client model owner and rejects file
operations. Registry Remote resolvers currently use workspace scope; profile-scoped local
Plugin resolvers remain a separate admitted deployment path.

Debug visualizers may declare `contributes.debugVisualizers` entries with `id`,
`title`, `command`, and optional exact variable `type`. Register that command through
`ash.commands.registerCommand`. Its argument contains `sessionId`, optional `threadId`
and `frameId`, and a variable snapshot (`name`, `value`, `type`, `variablesReference`).
Return `{ content: string, languageId?: string }` (at most 1 MiB). Debug's Visualize
Variable command presents the result in a read-only editor. The existing command
activation, execution authorization and extension lifetime apply; results from a
resumed session or replaced extension catalog are discarded. This contract renders
text; extension HTML and scripts are not executed in the editor.

Extensions admitted with the `treeView` capability can call
`views.registerTreeDataProvider(provider, { id, title, containerId? })`. Registration
contributes a view to the current window; omitting `containerId` selects its default
primary sidebar container. The provider owns elements and implements `getChildren`
and `getTreeItem`. Stable `TreeItem.id` values retain identity across refreshes;
otherwise identity follows the element object. Labels support highlight ranges. Nodes
support descriptions, string or Markdown tooltips, resource URIs, theme icons or light/dark
icon URIs, accessibility labels, collapse state and commands. `contextValue` supplies
the `viewItem` context for `view/item/context` menus; the `inline` group renders beside
the node. `view/title` menus use the `view` context. Set `checkboxState` with a
`setCheckboxState` callback to enable checkboxes, or `editable: true` with `rename`
to enable F2 editing. Enter commits the name and Escape cancels it.

Item menu commands receive `{ viewId, handle }`; assign stable `TreeItem.id` values
to map handles back to provider elements. Title menu commands receive `{ viewId }`.

Registration returns a disposable `TreeView<T>`. Its async `configure` method updates
title, description, message, badge, multiple selection and the collapse-all action.
`reveal` opens and locates a node; implement `getParent` to reveal unloaded descendants.
`expand`, `setSelection` and `collapseAll` control loaded nodes. Provider callbacks
report selection/focus, expansion, collapse and visibility. Moving a view retains
expansion, selection, logical focus and scroll position.

Configure `dragMimeTypes` and `dropMimeTypes` and implement `handleDrag`/`handleDrop`
to transfer MIME-to-text maps between trees or receive native text drops. Transfers
are bounded to 32 MIME types and 1 MiB of serialized text; binary file transfers are
not part of this contract. Providers can expose equivalent move commands through
item menus for keyboard users.

Fire `onDidChangeTreeData(element)` to refresh that node through its parent branch;
omit the element for a full refresh. Refreshes wait for active inline edits
to finish, preserving typed text and selection. The renderer uses the existing view,
selection, theme and accessibility owners; it keeps only a projection of provider data.
Disposing the registration or retiring the extension removes the view and cancels
in-flight requests. Nodes are bounded to 10,000 per provider, item text to 4,096
characters, IDs to 1,024 characters and rename input to 32,768 characters.

### Editor comments

An Ash desktop extension can use `comments.createCommentController` to publish
discussions in editors and the workspace Comments view. Declare `dataChannel` in
the plugin's editor extension capabilities. For menu actions, also declare
`command`, list the commands in `contributes.commands` and register the handlers
with `commands.register` from `@ash/sdk`. The host uses the Ash package manifest
and loader. A VS Code extension needs to adapt its imports and activation code.

Use `commentingRangeProvider` to return a list of ranges or an object with
`ranges` and `enableFileComments`. A file-level thread has no range. Set
`thread.canReply` to `false` to close replies or supply an author to identify the
person replying. Reassign `thread.comments` after changing a comment's body,
mode or reactions. Dispose the controller when the extension stops.

| Menu                             | Argument received by the owning extension           |
| -------------------------------- | --------------------------------------------------- |
| `comments/commentThread/context` | A `CommentReply` with the thread and submitted text |
| `comments/commentThread/title`   | The selected `CommentThread`                        |
| `comments/comment/title`         | The selected `Comment`                              |
| `comments/comment/context`       | The same `Comment` with its edited body             |

Use `commentController`, `commentThread` and `comment` in menu conditions.
`commentThreadIsEmpty` distinguishes a new discussion from an existing one.
The [review provider](../../test/smoke/areas/editor/fixtures/review.ts) and
[desktop test](../../test/smoke/areas/editor/comments.spec.ts) show the
provider, manifest and activation code together.

### Conversation Canvases

Desktop extensions admitted with the `dataChannel` capability can register interactive
HTTP/HTTPS pages with `window.registerCanvasProvider`. Declare each type in `package.json`:

```json
{
  "ashCapabilities": ["dataChannel"],
  "activationEvents": ["onDemand:dataChannel"],
  "contributes": {
    "canvases": [{ "id": "board", "displayName": "Board", "description": "Project board" }]
  }
}
```

JavaScript activation facts come from `package.json`. Local Plugins also declare the
`dataChannel` capability in `editorExtensions[]`; their outer activation declaration
uses `{ "type": "onDemand", "capability": "dataChannel" }`. Ash activates that owner
when a Canvas consumer first lists types.

```ts
import { window, type CanvasContext, type ExtensionContext } from '@ash/sdk';

export function activate(context: ExtensionContext) {
  context.subscriptions.push(window.registerCanvasProvider('board', {
    openCanvas(source: CanvasContext) {
      return { url: `http://localhost:9000/board/${encodeURIComponent(source.threadId)}`, title: 'Board' };
    }
  }));
}
```

Ash supplies `sessionId`, `threadId` and `instanceId` from the initiating conversation.
Make `openCanvas` idempotent for that identity. Optional `resolveCanvas` returns the
current source, `undefined` while it hydrates, or `null` when the instance has ended.
An omitted resolver leaves an existing source unchanged; reconnect requires a fresh
source confirmation. Fire `onDidChangeCanvases` when sources, titles, status or live
membership change. `closeCanvas` handles explicit end requests; rejecting it keeps the
page available for retry. Disposing a registration retires its pages. Callbacks receive
the invocation's cancellation token, and results from retired incarnations are discarded.

Set `requiresInput: true` on a declaration when its own extension workflow must supply
input; such types are omitted from direct-open menus. The generic model tools
`canvas_list` and `canvas_open` open types that need no input, using the current task's
network authority and HTTPS or loopback HTTP. A user's explicit menu action uses an
isolated user page. Source URLs never enter working-set persistence. Closing the editor
tab hides a live page; Close Canvas or `browser_close` ends it. Add context runs the
Canvas action without creating a message attachment. Native Canvas hosting is a Desktop
capability; a remote provider must supply its own Canvas capability to participate.

### Chat context providers

Extensions admitted with `dataChannel` can register context through `chat`:

- `registerChatWorkspaceContextProvider` supplies the latest committed workspace values at Send. Fire `onDidChangeWorkspaceChatContext` to refresh them.
- `registerChatExplicitContextProvider` adds a source to Add context. Declare its `id`, `displayName` and theme `icon` under `contributes.chatContext`, and use `onDemand:dataChannel` activation for lazy loading.
- `registerChatResourceContextProvider` matches an explicitly attached file or editor through `{ uri: ... }` or `{ viewType: ... }`. It does not automatically attach the active editor.

```json
{
  "ashCapabilities": ["dataChannel"],
  "activationEvents": ["onDemand:dataChannel"],
  "contributes": {
    "chatContext": [{ "id": "records", "displayName": "Records", "icon": "$(file)" }]
  }
}
```

```ts
import { chat, type ExtensionContext } from '@ash/sdk';

export function activate(context: ExtensionContext) {
  context.subscriptions.push(chat.registerChatExplicitContextProvider('records', {
    provideChatContext() {
      return [{ label: 'Current record', recordId: 'current' }];
    },
    async resolveChatContext(item, token) {
      return { ...item, value: await readRecord(item.recordId, token) };
    }
  }));
}
```

`readRecord` is extension-owned. A `value` supplied by `provideChatContext` is already resolved; otherwise the optional resolver supplies it when selected. Resource providers can alternatively return the full value when called with `withValue: true`. The accepted content becomes a draft snapshot, so later provider changes and extension disablement do not change it. `modelDescription` precedes that value in model context. Workspace values are captured separately from editable drafts and input history.

Items may supply a resource URI, a theme icon or light/dark URI icons, an untrusted Markdown tooltip, and a source command. Source commands receive the original item followed by their declared arguments. The extension needs its normal command authority for that action. Registrations and their in-flight calls retire on disposal, disablement or incarnation changes; retained content remains readable, while retired source actions cannot execute. Results are limited to 512 items per acquisition, 1 MiB of text per item, and 4,096 live source handles per registration.

### Product window metadata

Declare `ashUiTargets` in an editor extension's `package.json` as `["ide"]`, `["agents"]`, or `["ide", "agents"]`. Package builders preserve it as `uiTargets` in the `io.github.chogng.extensions` listing of `plugin.json`. Local projects use `io.github.chogng.ash` for explicit Ash window declarations. Marketplace, details and recommendations consume this declaration. Omission preserves an unknown audience for legacy packages and does not imply shared support. Recommendation rules and capability types cannot override it. This metadata is separate from OS/runtime compatibility and execution authorization.

## Mod animation surfaces

`ModAnimationSurface` provides two managed drawing paths. Use `surface.scene()` for ordered layers and optional tiles or `surface.animate()` for custom drawing. Both receive a `ModAnimationFrame` with local pointer events, time, scale and drawing budget. The base `ModAnimationLayout` describes the canvas size, pixel ratio, color scheme, reduced motion and visibility. By default the entire canvas is available. When a host supplies `frame.mask`, the renderer skips fully covered layers and clears the reserved rectangle after drawing.

The host selects the layout type when it connects a surface. `HomeEffectSurface` specializes `ModAnimationSurface<HomeEffectLayout>` with the composer bounds and uses those bounds as the mask. These types grant no access to a window or slot. The built-in home effect entry below is the supported way to receive a surface.

## Animated home effects

A standalone, built-in Agent Window extension can declare a single `homeEffect` as its only contribution. Its browser entry runs in a Worker and imports types from `@ash/sdk`. The TypeScript project needs the `WebWorker` or `DOM` library. Declarative scene packs continue to supply data only.

Use **Select New Chat Effect** to choose the provider for the active new chat. Ash remembers the selection in the profile. Switching providers disposes the old mount before transferring a canvas to the new one. Each window gives one effect the drawing budget. Inactive providers do not own drawing buffers or receive edit hints. The title bar toggle still works independently for each provider.

### Virtual scenes

`surface.scene()` lets Ash paint a list of layers in submission order. [Snow](../../extensions/snow/browser/extension.ts) batches falling flakes as dots and paints accumulated snow on its own canvases. A world larger than its viewport can also declare a grid. The following scene has a million possible tiles. It only creates state for visible tiles and a small margin.

```ts
import type { HomeEffectSurface } from '@ash/sdk';

export function createHomeEffect(surface: HomeEffectSurface) {
    let x = 0;
    return surface.scene({
        grid: {
            columns: 1000, rows: 1000, size: 64,
            create(column, row) {
                return { radius: 1 + (column + row) % 3 };
            },
        },
        origin({ delta, layout }) {
            if (!layout.reducedMotion) x += delta * 24;
            return { x, y: 0 };
        },
        update({ tiles }) {
            const points = tiles.flatMap(tile => [
                tile.x + 32, tile.y + 32, tile.state.radius, 0.8,
            ]);
            return { layers: [{ kind: 'dots', color: '#ffcf40', points }] };
        },
    });
}
```

`origin` moves the viewport through the world. `viewport` gives the clamped world rectangle. Tile origins, input, handles, layer points and optional culling bounds use local CSS pixels. Supply integer grid dimensions and tile size. Overscan defaults to one tile per edge and accepts 0–2.

Ash returns at most 2,048 tiles per frame. It reduces overscan first. If the visible tiles alone exceed the limit, Ash samples rows and columns across the viewport. Samples follow a repeating pattern anchored to world coordinates. Each returned tile keeps its original position and state key. Full detail and overscan return as space permits. Effects that need every cell should choose a tile size that keeps the largest supported viewport within the limit.

Ash keeps up to one additional viewport of recently used tile state. It calls `grid.dispose(state)` on eviction and unmount. Keep persistent edits separately by tile coordinates. An effect without a grid receives an empty tile list.

| Layer kind | Points                                                                                  |
| ---------- | --------------------------------------------------------------------------------------- |
| `dots`     | Repeated x, y, radius, opacity (0–1)                                                    |
| `triangle` | Three x, y pairs                                                                        |
| `area`     | Left baseline point, sampled x, y curve with at least two samples, right baseline point |

Use `#RRGGBB` colors and reuse arrays or `Float32Array` buffers between updates. Each frame supports up to 128 submitted layers and 65,536 numeric coordinates. Layer bounds allow Ash to skip offscreen and fully masked geometry. Report the logical `particleCount` when one particle contains multiple dots. The renderer normally counts dots, chooses WebGL2 at 512 and returns to Canvas 2D at 384. Reduced motion uses a static Canvas 2D frame.

Set `accelerateOnHighRefresh: true` to prefer WebGL2 at lower particle counts on fast displays. Snow opts in to keep a steady stream of compositor frames while editing. The Worker infers `frame.highRefresh` from the smoothed interval between active frame callbacks. It enters below 10 ms, exits at 12.5 ms or longer and ignores idle timers. A single edit does not trigger a backend swap. Particle density thresholds still apply independently. If acceleration fails, the effect continues on Canvas 2D.

### Built-in mounts

The Agent Window supplies an empty, pointer-transparent mount point. A built-in effect can provide a trusted [mount/index.ts](../../extensions/snow/mount/index.ts) alongside its Worker entry. Only in-tree Ash packages can contribute this module at build time. The renderer never loads mount code from the runtime catalog.

Export `mountHomeEffect` with the [HomeEffectMount](../builtin-mod/homeEffect.ts) signature. The Mod owns its DOM layers, styles, layout and cleanup. The shared `mountScene` helper connects a background canvas to the Worker and handles renderer switches. Worker-only effects use this helper by default. [Snow](../../extensions/snow/browser/snowPattern.ts) chooses terrain and grain seeds once per mount. Its Worker reuses the same grain tile for the composer and ground, keeping both stable across theme and size changes. The Mod creates the composer canvas on its first visible layout with motion enabled and adds the ground layer only after ten minutes of animation.

### Resource scheduling

The Worker measures draw time, including simulation and submission. Under sustained pressure it lowers resolution before reducing the particle allowance. It restores quality gradually with spare time. Limit simulation to `frame.budget.maxParticles`. Ash enforces `maxScale` and `maxPixels` on managed canvases. The initial limits are 4,096 particles, scale 2 and 8 million pixels. Hiding the page suspends scheduling and shrinks both backing stores. Read `renderer.stats` on demand inside the Worker to inspect the current backend, frame count, last draw time in milliseconds, scale and budget. GPU completion and presentation time are outside that measurement.

### Custom drawing

`surface.animate()` returns a renderer with a Worker-owned clock and drawing buffers. A simple effect needs two callbacks.

```ts
import type { HomeEffectRenderer, HomeEffectSurface } from '@ash/sdk';

export function createHomeEffect(surface: HomeEffectSurface): HomeEffectRenderer {
    let x = 0;
    return surface.animate({
        update({ delta, layout }) {
            x = (x + delta * 60) % layout.width;
            return { state: layout.reducedMotion ? 0 : x };
        },
        draw2D(ctx, x) {
            ctx.fillStyle = '#ffcf40';
            ctx.fillRect(x, 2, 4, 4);
        },
    });
}
```

The Worker calls `update` once per frame. The frame supplies the latest layout, elapsed seconds, pixel scale and queued background pointer events. The Worker calls `draw2D` with a cleared canvas context in CSS coordinates, the resulting state and the frame. It clears the composer area after drawing. A hidden effect pauses. With reduced motion the Worker draws a static frame on layout changes. Editing and background interaction wake display-rate drawing. After five seconds of inactivity the Worker targets 30 FPS. Returning `moving: true` keeps full refresh while motion settles.

An update can also return draggable `handles` and select `preferWebGL2` for that frame. The optional `createWebGL2(gl)` builds a renderer with `draw(state, frame)` and `dispose()`. Leave the default framebuffer bound, all color channels writable and the clear color transparent so the Worker can clear the composer area. The Worker requests a second canvas lazily and uses the 2D renderer while waiting. Failed initialization or context loss selects 2D for the rest of the mount. An optional animation `dispose()` releases theme resources at unmount.

Custom renderers can still manage `surface.canvas` directly. Calls to `surface.getAlternateCanvas?.()` share one request per mount. The original canvas remains available if the method is absent or a failed transfer or unmount resolves the request to `undefined`.
