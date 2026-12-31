# Share in Ash Desktop

A **link** is an address. It can point to the original resource or to a
separately managed copy. **Share** in the Agent Window lets a user create
and manage that copy. The recipient gets a reader link. The creator keeps
the authority to manage the share.

This developer guide covers the standalone IDE, the Agent Window and
ash-cloud. **Current** describes implemented paths. **Proposed** marks
changes to the product or its contracts.

## Link or Share

**Proposed command rule.** Choose the command by its target and side effects.
The same chat can have an original link and several independent snapshots.

```mermaid
flowchart TD
    Target{What should open?}
    Target -->|Original| Link[Copy Link]
    Target -->|New copy| Share[Share]
    Target -->|Existing copy| Reuse[Copy Share Link]
    Link --> Address[Resolve resource URI]
    Share --> Review[Review scope and access]
    Review --> Create[Confirm and create share]
    Reuse --> Read[Resolve saved share ID]
```

| Command             | Owner                          | Effect                                                                                                       |
| ------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| **Copy Link**       | Feature that owns the resource | Address the original under its existing access rules. A location can identify a line, message or cell range. |
| **Share…**          | Feature and snapshot provider  | Review the content and audience. Create a share only on confirmation, or manage an existing one.             |
| **Copy Share Link** | Share                          | Copy the reader URL for the chosen share ID. Keep the content, expiry and permissions unchanged.             |

Use **Copy Link** inside a dialog that already identifies the shared copy.
Use **Copy Share Link** if both targets appear in the same menu. If a target
is unavailable, explain why. Neither copy action may silently create a share
or switch to the other target.

### What a recipient opens

**Current.** [Copy Chat Link](../../src/ash/workbench/contrib/chat/browser/actions/chatCopyActions.ts)
encodes the connection, Session and Thread in a
[resource URI](../../src/ash/platform/agentHost/common/openSessionLink.ts).
The snapshot provider uses a share ID. Opening the snapshot leaves the
original Thread and its execution state untouched.

```mermaid
flowchart TD
    Original[Chat link] --> Host[Resolve connection]
    Host --> Access{Has access?}
    Access -->|Yes| Thread[Open Thread]
    Access -->|No| Deny[Access denied]
    Snapshot[Share link] --> Cloud[Look up share ID]
    Cloud --> Valid{Read allowed?}
    Valid -->|Yes| Copy[Read snapshot]
    Valid -->|No| Gone[Unavailable]
```

An [artifact location link](../../src/ash/sessions/contrib/artifact/browser/artifactLinkCommands.ts)
can focus a range in a workbook. Anyone opening it needs access to the
workbook. Limiting what a reader can see to those cells requires a separately
filtered snapshot. A location alone provides no such restriction.

## Ownership

The feature owns the selection, its business rules and the UI that explains
them. Share handles common interactions and the snapshot lifecycle. The
service that holds the target enforces access.

| Owner                           | Responsibility                                                                                               | Source                                                                                                                                                                                                                    |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Standalone IDE                  | Resolve the editor resource and selection, offer the generic Share command and copy a returned result.       | [IDE command](../../src/ash/workbench/contrib/share/browser/share.contribution.ts)                                                                                                                                        |
| Workbench Share in both hosts   | Match registered providers, check availability, ask the user to choose when needed and dispatch the request. | [Contract](../../src/ash/workbench/contrib/share/common/share.ts) and [service](../../src/ash/workbench/contrib/share/browser/shareService.ts)                                                                            |
| Feature in either host          | Own commands, menus, resource links, scope controls, content filtering and previews.                         | [GitHub](../../src/ash/workbench/contrib/github/browser/shareProviders.ts), [Chat](../../src/ash/sessions/contrib/chat/browser/nativeChatShare.ts), [Sheets](../../src/ash/sessions/contrib/sheets/browser/sheetDraft.ts) |
| Agent Window Share              | Host the common dialog, show the audience and expiry, and manage snapshot links across entry points.         | [Dialog](../../src/ash/sessions/contrib/share/browser/shareDialog.ts) and [link service](../../src/ash/sessions/contrib/share/browser/shareLinkService.ts)                                                                |
| Desktop platform and App Server | Handle device trust and credentials and resolve the original conversation on its connection.                 | [Cloud host](../../src/ash/platform/cloud/common/cloudHost.ts) and [conversation link](../../src/ash/platform/agentHost/common/openSessionLink.ts)                                                                        |
| ash-cloud                       | Validate and store snapshots, check reader and management access, enforce versions, expiry and revocation.   | [Server architecture](https://github.com/chogng/ash-cloud/blob/main/docs/architecture.md)                                                                                                                                 |

Keep feature-owned services in `contrib`. Other contributions consume their
public contracts. Move a contract into `workbench/services` only when a core
consumer needs it. The [Sessions layering rules](../../src/ash/sessions/LAYERS.md)
govern dependencies between the hosts.

### Operations owned by other contributions

**Proposed boundary.** A feature can place these commands beside Share in
its own menu. Each command calls its owning contribution directly.

| Operation | Owning contribution                                                                                             | Responsibility                                         |
| --------- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| Invite    | [Collab](../../src/ash/workbench/contrib/collab/browser/collabViewPane.ts) or the resource's collaboration UI   | Membership, roles and access to the original resource. |
| Publish   | [Cloud Sites](../../src/ash/sessions/contrib/cloud/browser/cloudActions.ts) and the feature supplying the build | Releases, site URLs, rollback and unpublishing.        |
| Export    | [Each feature](export.md)                                                                                       | Formats, conversion and local saving.                  |

**Current.** Artifact editors and cards invoke their own [export commands](export.md#artifact-commands).
The Share dialog handles snapshots and their links. The two paths can use
different content. Chat export can include tool inputs that a shared
transcript must exclude.

## Feature integration

**Proposed.** To add range sharing, Sheets supplies the range picker and
the preview. The common Share dialog hosts both. Sheets uses the same
frozen values for the preview and the `IShareSource.render()` payload.

```mermaid
flowchart TD
    Pick[Sheets range picker] --> Capture[Freeze values]
    Capture --> Dialog[Preview in Share dialog]
    Dialog -->|Reselect| Pick
    Dialog -->|Confirm| Render[Sheets renders Pages]
    Render --> Service[Link service sends Pages]
    Service --> Server[ash-cloud stores the copy]
```

Sheets owns cell identities, formulas, hidden rows and the choice of values
to disclose. The dialog owns expiry, busy state and clipboard feedback.
Closing it releases the preview. The link service retains the management
handle. Adding a second range-aware editor should require no cell-specific
branches in Share or changes to the Pages protocol.

## Provider dispatch

**Current.** Workbench `IShareService` dispatches requests in both hosts.
A provider may return a URI or text without creating an Ash share.
Feature-specific **Copy Link** commands can use their own navigation helpers
directly. The diagram follows two common provider requests.

```mermaid
flowchart TD
    IDE[IDE Share command] --> URI[Resource and selection]
    Feature[Agent Window action] --> Source[Bind a share source]
    URI --> Dispatch[Workbench Share service]
    Source --> Dispatch
    Dispatch --> Git[GitHub provider]
    Dispatch --> Ash[Snapshot provider]
    Git --> Result[Return a repository link]
    Ash --> Dialog[Open the Share dialog]
    Result --> Copy[Caller copies result]
    Dialog --> Manage[Dialog manages the link]
```

The [Agent Window action](../../src/ash/sessions/contrib/share/browser/shareActions.ts)
binds an `IShareSource` to one request for the duration of the call. The
registry receives an `IShareableItem` with a resource URI. Only the built-in
[snapshot provider](../../src/ash/sessions/contrib/share/browser/shareProvider.ts)
resolves the binding to the preview and content. The dialog owns copying,
so the provider returns no clipboard result. A cancelled
picker or a request with no eligible provider ends without a write.

## Snapshot lifecycle

### Create a chat snapshot

**Current.** A Session may have several Threads. Native Chat captures the
selected Thread, filters out transient entries and tool activity, and keeps
user messages and final replies. The preview and upload use the same capture.
This sequence follows a new link with a configured server.

```mermaid
sequenceDiagram
    participant Chat as Native Chat
    participant UI as Share dialog
    participant L as Link service
    participant Cloud as ash-cloud
    Chat->>L: Look up the Thread link
    L-->>Chat: No live link
    Chat->>UI: Show frozen preview
    UI->>L: Create after confirmation
    L->>L: Lock and recheck
    L->>L: Save ID and owner key
    L->>Cloud: PUT snapshot and expiry
    Cloud-->>L: Version and expiry
    L-->>UI: Reader link
    UI->>UI: Copy link
```

The [snapshot client](../../src/ash/sessions/contrib/share/browser/shareClient.ts)
keeps management credentials separate from reader links. A web link opens
on the configured server's reachable network. An Ash-only chat link carries
a reader credential and opens through the [read-only transcript handler](../../src/ash/workbench/contrib/chat/browser/chatShareLink.contribution.ts).
Anyone with that link, network access and Ash can read the snapshot.
Neither path resumes the original Thread.

### Reuse, change or revoke a link

**Current.** The [snapshot service](https://github.com/chogng/ash-cloud/blob/main/crates/share/src/service.rs)
checks the owner, version and lifetime. Copying an existing link leaves the
shared bytes unchanged.

| Representation | Use                                  | Change after creation                                                  |
| -------------- | ------------------------------------ | ---------------------------------------------------------------------- |
| Chat           | Frozen dialogue                      | Change expiry or revoke. A different transcript needs a new ID.        |
| Note           | Text snapshot supported by ash-cloud | Change expiry or revoke.                                               |
| Pages          | Read-only HTML from an artifact      | Explicitly replace the pages at the same URL, change expiry or revoke. |

**Current.** Once a link exists, the dialog offers only the actions supported
by its source. An update preserves the URL. Server-side expiry and revocation
stop future reads. Recipients can retain downloaded copies.

```mermaid
flowchart TD
    Active[Active snapshot] -->|Copy| Reader[Reuse reader URL]
    Active -->|Edit| Edit[Change expiry or Pages]
    Active -->|Revoke| Stop[Disable link]
    Edit --> Check{Version matches?}
    Check -->|Yes| Save[Save new version]
    Check -->|No| Refresh[Refresh and review]
```

If the creation response is lost, the link service checks the saved ID
before retrying within the creation window. For a page update or expiry
change, it sends the last version in `If-Match`. A conflict refreshes the
record and returns control to the user. Changing servers invalidates the
pending action.

A download link belongs to [Cloud Files](https://github.com/chogng/ash-cloud/blob/main/crates/server/src/http/files.rs).
It addresses uploaded bytes and has its own rotation rules. Keep file IDs
separate from snapshot IDs.

### Share a selection

**Proposed.** Start with one or more messages. Keep the existing chat payload
and use the source to choose the messages. The same approach works for a
sheet range rendered as Pages.

```mermaid
flowchart TD
    Pick[Identify the exact selection] --> Choice{User action?}
    Choice -->|Copy existing| Existing{Link active?}
    Choice -->|Create new| Review[Confirm filtered preview]
    Existing -->|Yes| Copy[Copy saved link]
    Existing -->|No| Stop[Show unavailable]
    Review --> Check{Still current?}
    Check -->|No| Retry[Refresh preview]
    Check -->|Yes| Fresh[Create and copy new link]
```

[ShareStorage](../../src/ash/sessions/contrib/share/browser/shareStorage.ts)
currently keeps one handle per server, resource URI and private origin.
Index handles by server, access mode and share ID. Keep a secondary lookup
from server, access mode, resource and scope to those handles. Record stable
message identities locally so a selection cannot resolve to the whole Thread.
Preserve previous IDs, keys and versions when migrating whole-resource links.

Distinguish **copy an existing link** from **create a new snapshot** even
when the scope matches. Retry the same creation with the same ID. Before
deleting a source, list the affected links and make revocation explicit.
The [artifact deletion flow](../../src/ash/sessions/contrib/artifact/browser/artifactTitleActions.ts)
currently checks a single link.

## Manage across devices

**Proposed.** The Agent Window lists snapshot links for the selected server.
It combines the current profile's saved handles with the public share records
visible to a content administrator. A local owner can manage a link without
pairing the device for server-wide content management.

```mermaid
flowchart TD
    Local[Local share handles] --> Own[Owned snapshots]
    Cloud[Authorized Cloud sync] --> Public[Public share records]
    Own --> Match[Match server and share ID]
    Public --> Match
    Match --> List[Show each snapshot once]
    List --> Actions[Offer authorized actions]
```

| Authority                      | Scope                                           | Allowed management                                                            |
| ------------------------------ | ----------------------------------------------- | ----------------------------------------------------------------------------- |
| Local owner handle             | This profile's link, including an Ash-only chat | Change expiry or revoke. Replace Pages when the source is available.          |
| Paired device or administrator | Public snapshots on this server                 | Inspect, change expiry or revoke. Replacing content requires owner authority. |
| Reader link                    | One snapshot                                    | Read only, until expiry or revocation.                                        |

**Current server contract.** [`GET /v1/sync`](https://github.com/chogng/ash-cloud/blob/main/crates/server/src/http/sync.rs)
includes public shares, files and sites. Private chats stay outside the
catalog. The Desktop [Cloud client](../../src/ash/sessions/contrib/cloud/browser/cloudClient.ts)
currently lists files and sites separately.

**Proposed client integration.** Cloud owns paging and recovery. Share consumes
only snapshot records and their deletions. Keep the local owner handle when
a public record also appears in the catalog. When sync reports a deletion,
invalidate the cached reader URL and recheck the share before offering Copy.

```mermaid
flowchart TD
    Open[Select server] --> Pull[Stage catalog pages]
    Pull --> Result{Sync result?}
    Result -->|Complete| Commit[Save catalog and cursor]
    Result -->|Expired cursor| Reset[Restart once without cursor]
    Reset --> Pull
```

Follow the returned cursor while `more` is true. Commit the complete catalog
and cursor atomically. Discard staged results if the server changes or
disconnects. A second expired cursor ends the refresh with a visible error.

The current [Pages parser](https://github.com/chogng/ash-cloud/blob/main/crates/share/src/snapshot.rs)
assigns the title `Ash artifact`. Prefer the local title for a matching owner
handle. A descriptive cross-device title requires an explicit metadata change
in ash-cloud. Keep local paths and conversation identifiers out of the catalog.

## Implementation and acceptance

**Proposed.** The following changes can use the existing server protocol.
Extend the [provider tests](../../src/ash/workbench/contrib/share/test/browser/shareService.test.ts),
[link and dialog tests](../../src/ash/sessions/contrib/share/test/browser/)
and [artifact checks](../../src/ash/sessions/test/browser/artifactShare.test.ts)
as each path changes.

| Step | Change                                                    | Acceptance check                                                                                                                                          |
| ---- | --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | Distinguish original and snapshot links in feature menus. | Copying the original performs no snapshot write. Copying a saved link preserves its ID, version and expiry. An unavailable link never triggers an upload. |
| 2    | Keep snapshots independent of local export.               | Features can export with Share disabled. The snapshot provider receives only the selected content. The IDE still copies provider results once.            |
| 3    | Migrate handles and add multiple snapshots per resource.  | Existing links still open and revoke. Two message selections have independent IDs. Revoking one leaves the other and the original intact.                 |
| 4    | Validate content and handle retries.                      | A changed selection requires a fresh preview. Cancellation before confirmation writes nothing. A lost creation response produces no duplicate.            |
| 5    | Connect the link list to Cloud sync.                      | A second device sees a public revocation. Private chats remain absent from sync. An expired cursor recovers once.                                         |
