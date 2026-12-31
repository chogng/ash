# Ash Mobile

The Sessions Web build includes the [phone workbench](../../src/ash/sessions/LAYOUT.md#mobile-boundary),
conversation controls, touch pickers and full-screen code review.
[Device access](#access-from-another-device) is opt-in. Physical iOS and
Android validation remains part of the connected pilot.

## What to align with VS Code

Adopt the [Agents Window phone composition](https://github.com/microsoft/vscode/blob/2b340e82846db589c2575b1aee8aa9edb49c1479/src/vs/sessions/MOBILE.md).
Keep one primary surface, one owner of Back, touch presentations for shared
commands and a full-screen review. Ash already has a [layout boundary](../../src/ash/sessions/LAYOUT.md#layout-implementation-boundary)
for this work.

| Decision      | First Ash implementation                                                                                                                                                                                                                               |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Launch        | Use the existing Sessions web page and profile. Select the layout once at startup. Keep Electron, the standalone IDE and narrow desktop browsers on their existing paths.                                                                              |
| Conversations | Keep Ash's Chat and Code modes, provider scopes and per-mode selections. Switch modes in the drawer.                                                                                                                                                   |
| Review        | Follow the [unified diff interaction](https://github.com/microsoft/vscode/blob/2b340e82846db589c2575b1aee8aa9edb49c1479/src/vs/sessions/browser/parts/mobile/contributions/MOBILE_DIFF_EDITORS.md). Use Ash's captured revisions and editor lifecycle. |
| Distribution  | Defer a separate mobile bundle until the working flow provides dependency and startup measurements. The first build still contains desktop code.                                                                                                       |

## A session on a phone

The conversation is home. Open the requested thread first, then a restorable
conversation in the last mode. A fresh profile starts with New Chat. Keep an
unresolved link visible with retry and a way back to the list. Never silently
send a reply to a fallback conversation.

| Surface      | Interaction                                                                                                                                                                                                                                                                                                         |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Header       | Left opens the drawer. The center identifies the conversation. For several threads, show the session and active thread and let the title open the thread picker. The right holds New and, in Code with reviewable changes, a compact change count. Preserve the title by collapsing counts to a labeled icon first. |
| Drawer       | Cover the width under the header. Put Chat and Code above the current mode's searchable list. Keep existing projects, pins, recents and selection rules. Show an explicit More action on touch. A pending decision takes priority over running status. Select a row to return to its conversation.                  |
| New          | Chat offers its project and prompt. Code shows the resolved execution host and workspace above the prompt. Only offer targets that the current provider can actually select. A new thread in an existing session keeps its host.                                                                                    |
| Conversation | Keep the transcript mounted. Follow the last message only while at the end. Otherwise keep the reading anchor and show a jump to the latest message or pending request. Code blocks scroll horizontally inside their own bounds.                                                                                    |
| Composer     | Keep the draft and attachment strip above the keyboard. Give Send or Stop a stable target. Keep the current model visible. Place Code's permission control next to the prompt. Open model, permissions, workspace and attachment choices as bottom sheets.                                                          |
| Decision     | Show the action, target and scope together in the transcript. Preserve the provider's choices and consequences. Dismissing a sheet, leaving a conversation or pressing Back never answers a request. A failed submission keeps the request and its input available.                                                 |
| Review       | Tap a file to read its diff. Tap the header count for the same scope used to compute it. Open one file directly or show a continuous list with sticky, collapsible file headers. Back returns to the originating message with its draft and scroll position.                                                        |

Start with 16 px body and input text, 16 px side margins and 44 px touch
targets. Compact glyphs can have larger hit areas. Use the existing
[Agent Window palette](../design-tokens.md#agent-window-color-tokens) and
semantic radius tokens. Scale the phone root only. Allow labels to wrap at
larger text sizes. Preserve keyboard focus, high contrast and reduced motion.

## Where it fits

The [Web bootstrap](../../src/ash/sessions/browser/web.main.ts) connects
the existing host. The [factory](../../src/ash/sessions/browser/workbenchFactory.ts)
creates resources for the selected presentation. Both workbenches use
[Workbench](../../src/ash/sessions/browser/workbench.ts) for window assembly.

```text
Sessions Web page
  choose layout before splash paint
  initialize SessionsBrowserMain and connect the Web host
  createSessionsWorkbench
    DesktopWorkbench → DesktopWorkbenchLayout
    MobileWorkbench  → MobileWorkbenchLayout
  shared AgentWindowService, SessionsService and provider scopes
```

1. **Select once.** The generated page chooses the phone layout for iOS or
   Android below 640 CSS px. An initial width of 640 px or a wide landscape
   launch selects desktop. Rotation and keyboard changes retain the original
   choice. Embedders can supply the same choice to the Web factory.
2. **Register per window.** The Web build shares module registrations.
   [WindowContributions](../../src/ash/sessions/contrib/agentWindow/browser/windowContributions.ts)
   selects one working-set controller from the layout service. Phone windows
   skip the desktop side-pane and title bar contributions. The phone context
   key gates split actions.
3. **Retain Parts.** The [mobile layout](../../src/ash/sessions/browser/mobileWorkbench.ts)
   places one Part under its header. It uses the real SidebarPart and
   SessionsPart. The shared editor host covers the conversation
   for full-screen code review.
4. **Reuse controls.** The [title service](../../src/ash/sessions/browser/titleService.ts)
   instantiates the phone header. It shares the mode control and commands
   with desktop. Drawer rows keep the same session list, selection and
   project actions. The mobile presentation supplies a larger row height
   and closes the drawer after navigation.

### Selection and persistence

[AgentWindowService](../../src/ash/sessions/contrib/agentWindow/browser/agentWindowService.ts)
owns entries and mode changes. The drawer calls `open(mode)` and the existing
[conversation navigation](../../src/ash/sessions/contrib/sessions/browser/conversationNavigation.ts)
routes rows and deep links. Use `sessions.newSession` for New. Recheck the mode,
navigation revision and provider-scoped target after asynchronous selection.
Cancel stale results. Check command execution as well as menu visibility.

The [Web entry](../../src/ash/sessions/sessions.web.main.ts) registers an empty
list of Chat catalog adapters. Web still has both modes.
[SessionsService.setAgentWindowMode](../../src/ash/workbench/contrib/sessions/browser/sessionsService.ts)
switches their grid snapshots, and [NativeChatPaneFactory](../../src/ash/sessions/contrib/chat/browser/nativeChatPaneFactory.ts)
creates provider-scoped conversation widgets. Keep that path. Desktop-only
catalogs and extension sources stay out of the first phone flow.

| State                                     | Owner and phone rule                                                                                                                                                                                                                                                                                                                                                                                                       |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Session, thread, drafts and running turns | Keep existing service and widget lifetimes. Project the active pane in [SessionsGridContent](../../src/ash/workbench/contrib/sessions/browser/parts/sessionsGridContent.ts). Retain sibling views and slot IDs. Use [SessionGridLayout](../../src/ash/workbench/browser/parts/sessions/sessionGridLayout.ts) with layout persistence disabled for the single-pane projection. Closing a drawer must never close a session. |
| Visibility                                | Keep availability, requested visibility and actual visibility distinct. Opening a drawer changes actual visibility and focus. It leaves the conversation available and desktop docking preferences untouched. Automatic editor or change events cannot cover the conversation.                                                                                                                                             |
| Working sets                              | Register a phone controller for `ISessionEditorWorkingSetService`. Reuse [BaseLayoutController](../../src/ash/sessions/contrib/layout/browser/baseSessionLayoutController.ts) for lifecycle and cancellation. Separate its geometry and visibility writes before reuse. Skip unsupported editor restore without replacing saved tabs with an empty set.                                                                    |
| Temporary state                           | Keep overlays, keyboard height and focus origins local to the window. Persist any phone-only review position separately from desktop layout, keyed by conversation, change selection and file. Store no second current-session ID.                                                                                                                                                                                         |

### Back, focus and the keyboard

One window-owned `MobileNavigationStack` tracks dismissible layers. Each
registration supplies a close request and returns a disposable.
The owner of a layer decides whether it can close. The stack holds no session
history. A hardware Back delivered as browser navigation, Escape outside IME
composition, and an explicit Back button request the same topmost dismissal.

| Event                                             | Expected result                                                                                                                         |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Open a filter over the drawer, then go Back twice | Close the filter and return focus to its trigger. Close the drawer and return focus to the header.                                      |
| Open Changes from a message and go Back           | Dismiss review through its editor owner. Restore the message anchor and trigger, or the active conversation if the trigger disappeared. |
| Switch threads while a picker is loading          | Cancel its pending selection and remove obsolete layers without focusing the previous thread.                                           |
| Go Back at the root                               | Leave navigation to the browser. Keep ordinary deep links and the host's authentication history intact.                                 |

Use one same-document history guard while layers exist. Preserve existing
history state and URL. Rearm the guard after a pop only if layers remain.
UI dismissal must never rewind a replacement layer. Release listeners on
shutdown. If the OS consumes Back to hide a keyboard, keep the current layer.

Measure the owner window's visual viewport on resize and scroll, intersect
it with the container and apply safe-area insets once. The layout gives the
composer and open sheet the same usable bottom edge. Avoid subtracting the
keyboard twice when the browser already resized the container. Shrink the
welcome area first, then scroll long drafts and sheet lists independently.
Focus returns without reopening the keyboard unless editing resumes.

### Shared controls and review

The [phone presentation](../../src/ash/sessions/browser/parts/mobile/mobileOverlayPresentation.ts)
places existing Quick Input controls, menu ContextViews and browser dialogs at
the bottom of the visible window. Quick Input owns filtering and keyboard
selection. Menu actions retain provider resolution and validation. The drawer
opens the shared session search. When a session has several visible threads,
the title opens a Quick Pick scoped to that session.

The [shared composer](../../src/ash/workbench/contrib/sessions/browser/chat/sharedChatInputComposer.ts)
keeps draft and attachment storage. Code exposes its permission provider in the
footer through the Workbench picker. Selecting a mode still goes through the
session command, including any required confirmation. The [inline confirmation form](../../src/ash/workbench/contrib/chat/browser/widget/chatContentParts/chatConfirmationWidget.ts)
stays in the conversation and scrolls independently in a short viewport.
Device attachments supply selected content. Workspace references resolve on
the owning host.

In Code, the header counts changes on the active thread. It opens the whole
conversation even when another scope was selected previously. The composer
passes its checkpoint revision and, for a single file, its repository and path.
A turn card uses the [captured turn files](../../src/ash/workbench/contrib/sessions/browser/chat/sessionTurnChanges.ts)
and checks the capture revision after each file read. A missing file or a
changed capture displays an explanation in that file's place.

All three entry points use `ISessionChangesService`, `IEditorService` and the
[Changes editor](../../src/ash/workbench/contrib/sessionChanges/browser/sessionChangesEditor.ts).
The [phone presentation](../../src/ash/sessions/contrib/changes/browser/changes.contribution.ts)
uses the existing read-only inline preview. Sticky file headers collapse
individually or together. Go to File opens the shared Quick Pick. The editor
loads text on demand and virtualizes both file sections and source rows.
Long lines scroll within the file. Folding keeps the horizontal offset.
Back closes a picker first, then releases the comparison and restores the
conversation's reading position and draft.

## Access from another device

### Connect to an open desktop window

Run **Connect Phone…** in the desktop command palette. In the Agent Window
the same action appears in the account and title bar menus. Select a
connection method, check the address and workspace in the native confirmation,
then scan the QR code with a trusted phone. **Copy Link** works in browsers
that cannot scan a code.

- **Ash Cloud** connects through the [hosted phone service](#ash-cloud).
  Select it, confirm the service and scan. Both devices can be on different
  networks. The desktop needs only outbound HTTPS and WebSocket access.
- **Remote tunnel** uses a [trusted relay](#connect-over-the-internet) with
  a public HTTPS address. Only the desktop needs an SSH client. The phone
  can use a different network.
- **USB or SSH** binds to `127.0.0.1:5175` by default. On Android, run
  `adb reverse tcp:5175 tcp:5175` on the computer. Alternatively, use an SSH
  client on the phone to forward that local port to the computer's loopback
  port. Remove the Android mapping with `adb reverse --remove tcp:5175`
  when finished.
- **HTTPS on a trusted network** asks for a reachable desktop origin such
  as `https://ash.example.test:5175`. Select the matching PEM certificate
  chain and private key on the desktop. The phone must trust the certificate.
  Use a dedicated origin and store the private key outside served assets.
  The gateway binds to the given host and uses HTTPS and WSS on the same
  port. The three `ASH_MOBILE_*` variables below can also preconfigure
  desktop HTTPS at startup.

The [desktop command](../../src/ash/workbench/contrib/remoteTunnel/electron-browser/mobileAccess.contribution.ts)
uses the current Chat or Code selection. A local conversation opens by session
and thread ID. Otherwise the phone can browse the local catalog. The desktop
keeps its own selection and draft. Opening the link does not transfer approval
ownership.

The [main process](../../src/ash/platform/remoteTunnel/node/desktopMobileAccess.ts)
uses the window's managed App Server profile and renderer assets. The
`--web --attach` client can only borrow an existing generation. It exits if
that generation goes away. One local folder is supported. An empty window
uses a persistent `mobile-workspace` directory under the profile. Remote
workspaces and multi-root windows are unsupported.

**Done** dismisses the dialog. Run **Connect Phone…** again in the same
window and select **Stop Access** to disconnect the phone. Closing the
window, changing the workspace or losing the desktop backend ends access
as well. A new pairing requires a new link.

### Ash Cloud

**Connect Phone… → Ash Cloud** opens the selected conversation on a phone.
Check the phone site's address in the desktop confirmation. The lock in
the phone title bar indicates a verified encrypted connection. Tap it for
details. Recovery and revocation replace the lock with the connection state.

The [desktop connector](../../src/ash/platform/remoteTunnel/node/cloudMobileTunnel.ts)
and [phone](../../src/ash/platform/agentHost/browser/encryptedMobileSocket.ts)
use separate outbound WebSockets. A trusted Web origin serves the Sessions
client and publishes the relay address at `/ash/mobile/config`. The relay
origin cannot serve that client or choose its scripts. An operator who
controls the trusted Web deployment can access the browser's keys and data.
Keep its DNS, TLS and deployment credentials independent from the relay.

#### Encrypted channel

The [shared channel](../../src/ash/platform/remoteTunnel/common/encryptedMobileChannel.ts)
uses [HPKE](https://www.rfc-editor.org/rfc/rfc9180.html) in pre-shared key
mode via [hpke-js](https://github.com/dajiaji/hpke-js). Both endpoints use
DHKEM with P-256, HKDF-SHA256 and AES-256-GCM. The application protocol is
`ash-mobile-v2`. It rejects the previous hosted protocol without falling
back to a plaintext exchange.

1. The desktop registers an ownership secret and two SHA-256 routing
   digests. The random 256-bit invitation secret goes in the QR fragment
   along with the local thread destination. The browser removes the fragment
   before opening the channel. Neither secret is an HTTP credential.
2. A new desktop key pair starts each connection. The phone uses the
   invitation secret and desktop public key to encrypt its own fresh public
   key. The protocol version, two origins and claim or renewal action are
   bound to this context. The desktop verifies that record before exchanging
   its private loopback ticket with the attached App Server.
3. The desktop uses the phone's authenticated key and an [exported response
   secret](https://www.rfc-editor.org/rfc/rfc9180.html#section-9.8) for a
   separate return context. The first encrypted response contains the
   workspace and an independent 256-bit renewal secret. An encrypted attach
   and ready exchange precedes normal App Server traffic. Ordered records in
   each direction protect RPCs, including tool calls, results and approvals.
   Failed authentication closes the channel before delivery.
4. A reload or reconnect uses the renewal secret in tab storage and new
   cryptographic contexts. The browser checks workspace identity before
   resuming the existing connection controller. A fresh pairing resets
   the tab's workbench storage scopes. Settings files live in memory. The
   local App Server credential stays on the desktop.

The relay sees network addresses, routing IDs, connection events, traffic
sizes and timing. It can disrupt availability. Session metadata and content
remain encrypted across the relay. USB, direct HTTPS and the user-operated
SSH proxy retain their existing security models.

A dropped tunnel uses the same retry schedule as SSH. The relay holds the
route for up to a minute during a network interruption. Only the original
desktop can replace it. Explicit revocation removes the route immediately.
If the service loses route state, a new invitation may be required.

#### Distribution setup

1. Build the matching connected Web client with `pnpm run build:web:full`.
   Deploy `.build/desktop/web/ash` with `ash-cloud mobile-web` on a trusted
   origin. Deploy `ash-cloud mobile-relay` on an independent origin with
   only the two WebSocket routes. Follow `docs/mobile-relay.md` in Ash Cloud
   for TLS, configuration, limits and upgrade instructions.
2. Set `ASH_CLOUD_MOBILE_ORIGIN=https://phone.example.com` in the desktop
   packaging environment. Replace the example with the trusted Web site's exact
   HTTPS origin without a trailing slash. The [Main bundle](../../build/desktop/host.ts)
   embeds it during packaging. Development builds read it at startup.
   Without a configured origin the hosted choice stays hidden. Explicit
   `ASH_MOBILE_ORIGIN` HTTPS or `ASH_MOBILE_RELAY` settings retain the
   existing direct startup path.

### Connect over the internet

Use a dedicated hostname on a trusted, single-tenant relay. The HTTPS proxy
terminates TLS and can see credentials, conversations and tool traffic.
Keep request bodies, authorization headers and WebSocket subprotocols out of
logs. This option uses a user-operated relay and keeps the desktop listener
on loopback.

1. Configure a desktop OpenSSH alias such as `ash-relay` with the relay host
   key verified and noninteractive authentication working. Allow remote TCP
   forwarding on the relay. Keep `GatewayPorts no` and restrict the account
   to `PermitListen 127.0.0.1:5175` when dedicating it to phone access.
   See the [OpenSSH server options](https://man.openbsd.org/sshd_config#GatewayPorts).
2. Point the public hostname at the relay and configure a trusted HTTPS
   reverse proxy on that host. Forward the whole origin, including WebSocket
   upgrades, to the relay's loopback port. Preserve Host and Origin, set
   `X-Forwarded-Proto` to `https` and disable caching. The following
   [Caddy configuration](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy)
   uses the default port.

   ```caddyfile
   phone.example.com {
       reverse_proxy 127.0.0.1:5175
   }
   ```

3. In **Connect Phone… → Remote tunnel**, enter `ash-relay:5175` and
   `https://phone.example.com`. Check the relay and workspace in the
   desktop confirmation. Scan the QR code on the phone. Ash remembers
   the last successful alias and origin on this machine. For a preconfigured
   desktop, set `ASH_MOBILE_RELAY` and `ASH_MOBILE_ORIGIN` to these values
   before launch. The proxy owns the certificate in this mode.

The [tunnel coordinator](../../src/ash/platform/remoteTunnel/node/tunnelProcessCoordinator.ts)
starts [ash-remote-host](../../crates/remote-host/src/hosting.rs) with a
fixed relay port and a temporary desktop loopback port. This reuses the
existing mobile gateway and its desktop lease. The helper receives neither
the invitation nor the browser token. A credential-free HTTPS check must
reach the current gateway before the desktop displays a QR code. If the
check fails, verify that both devices can reach the public address, the
proxy forwards `HEAD /ash/mobile-ready` and the port is available to SSH.

A dropped SSH connection triggers up to three attempts to restore the same
route. Each attempt checks the HTTPS address again. The phone uses the
existing browser recovery path. If the route cannot be restored, access ends
and a fresh pairing is required. Stopping phone access leaves other desktop
tunnels and the App Server running.

### Start a standalone Web profile

The [development launcher](../../build/desktop/launch/web.ts) uses a separate
Web profile, configurable with `ASH_WEB_APP_SERVER_PROFILE`. Use the desktop
command above to work with existing desktop sessions. For a standalone
profile, build the Web entry and choose the workspace explicitly.

```sh
pnpm build:web:full
ASH_WORKSPACE_ROOT="$PWD" pnpm start:web:mobile
```

The default listener uses the same USB or SSH forwarding as the desktop.
For HTTPS, supply the origin and certificate paths.

```sh
ASH_WORKSPACE_ROOT="$PWD" \
ASH_MOBILE_ORIGIN="https://ash.example.test:5175" \
ASH_MOBILE_CERT="/path/to/fullchain.pem" \
ASH_MOBILE_KEY="/path/to/private-key.pem" \
pnpm start:web:mobile
```

Scan the terminal QR code or open the printed URL. Type `revoke` to disconnect
open sockets and reject further authentication. Ctrl+C stops the launcher.

### Authorization and recovery

All paths share the [session exchange](../../src/ash/platform/remoteTunnel/node/mobileWeb.ts)
and [loopback listener](../../crates/app-server-transport/src/browser.rs).
The attached App Server authorizes access to the current workspace.
The hosted relay only forwards binary records and connection control.
All phone gateways exclude Web workspace control endpoints. Ash Cloud shares and session
links alone grant no access.

**The first holder of a pairing link can read and change sessions across the
profile and use the host's enabled tools.** The workspace sets the initial
folder. It provides no sandbox. Keep links out of logs and messages. The
single-use ticket expires after five minutes. The page clears the fragment
and keeps the session token in tab storage. Access lasts at most eight hours.

The phone pauses the existing recovery controller on backgrounding, page
caching or network loss. When visible and online again it renews the session,
checks the workspace identity and reconnects through the existing renderer
API. The active provider rebinds the thread and its outstanding requests.
The composer keeps local drafts and blocks sends and decisions during this
interval. No send or approval is replayed. Exhausted retries expose Reconnect
in the phone title bar. Revocation or a workspace mismatch requires a new link.

## Delivery and acceptance

1. **Window and navigation.** Start the generated Web entry in mobile emulation.
   Test 320, 390, 639 and 640 px, a narrow desktop browser, rotation and a
   suspended tab. Verify a single layout registration, single visible pane,
   nested Back and unchanged desktop working sets after reopening.
2. **Conversations.** Exercise New, switch and resume in both modes. Type an
   unsent reply with an attachment, switch modes mid-stream and return.
   Open a picker with the keyboard up. Verify scroll position, IME input,
   keyboard focus, screen reader names and one response per request.
3. **Code review.** Inspect one file and a large multi-file turn. Change a
   file after capture. Check the revision, sticky headers, horizontal position,
   bounded mounted rows and return to the draft. Test slow reads, cancellation
   and missing files.
4. **Connected pilot.** Require real iOS Safari and Android Chrome runs
   through the selected device transport. Test reconnect, access revocation
   and a request already answered on desktop. Measure transferred bytes,
   time to an interactive composer and review memory before splitting builds.
5. **Desktop pairing.** The [Electron smoke test](../../test/smoke/areas/windows/mobile-access.spec.ts)
   scans a desktop invitation, creates a thread on a simulated phone, pairs
   again from that thread and verifies a live rename on desktop. On macOS the
   second connection also exercises the HTTPS certificate pickers.
6. **Remote tunnel.** The same suite runs OpenSSH and an HTTPS proxy on
   loopback with disposable keys. It rejects a mismatched route, opens a
   desktop thread, interrupts SSH, checks that edits resume in the same tab
   and stops forwarding. Check DNS, proxy upgrades and certificate trust
   from a physical phone on another network before deploying a relay.
7. **Hosted tunnel.** With the desktop, connected Web client and Cloud binary
   built, run the following on macOS. The test uses temporary certificates,
   two loopback HTTPS proxies, real Web and relay processes, Electron and
   a simulated Pixel phone.
   It checks forbidden routes and origins, single-use pairing, tab isolation,
   page reload, tunnel recovery, a live thread rename and revocation.
8. **End-to-end encryption.** The hosted test sends an invalid proof before
   pairing, opens the lock details and inspects unmasked frames after relay
   TLS termination. It checks that invite and renewal keys, titles, session
   IDs, workspace paths and JSON-RPC markers stay off the wire in plaintext.
   The [channel tests](../../src/ash/platform/remoteTunnel/test/common/encryptedMobileChannel.test.ts)
   also cover altered messages, cross-connection replay, order and direction.

   ```sh
   ASH_TEST_CLOUD_BIN="$PWD/../ash-cloud/target/debug/ash-cloud" \
     node test/smoke/run.ts electron-app-server mobile-access.spec.ts --grep "Hosted Ash Cloud" --workers=1
   ```

The [browser tests](../../test/integration/browser/sessionsMobile.integration.spec.ts)
exercise navigation, thread and mode changes, draft attachments, picker
placement and focus, approval decisions and transcript scrolling through the
shared Sessions fixture. Check physical keyboards, touch screen readers and
live provider updates on devices with a connected host as well.
Full artifact editing, terminal, split editors, automation management and
native packaging are later decisions. Gate their commands and preserve their
saved state. Unsupported links should explain where the target can open.
