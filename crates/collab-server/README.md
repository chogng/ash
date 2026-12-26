# ash-collab-server

- Hosts durable document collaboration, channel spaces and membership, and call membership APIs.
- Owns bearer authentication, browser-origin policy, HTTP framing, connection limits and SQLite lifecycle.
- Delegates document ordering to [`ash-collab`](../collab/README.md) and call authority to [`call`](../docs/design/collaboration-media.md#通话授权与重入).
- Manages configured LiveKit rooms through [`livekit-api`](../docs/design/collaboration-media.md#通话授权与重入).
- Retries durable pending media operations every second, including after restart; pending rooms reject joins until recovery completes.
- Has no App Server, workspace, tool, terminal or model execution authority.

## Call media deployment

Configure all four variables on the collaboration host to enable call APIs:

| Variable                 | Meaning                                                              |
| ------------------------ | -------------------------------------------------------------------- |
| `ASH_LIVEKIT_SERVER_URL` | Client-facing `wss://` endpoint, including a custom port when needed |
| `ASH_LIVEKIT_API_URL`    | Host-facing `https://` administrative endpoint                       |
| `ASH_LIVEKIT_API_KEY`    | Deployment API key identifier                                        |
| `ASH_LIVEKIT_API_SECRET` | Deployment signing secret, at least 32 bytes                         |

Loopback development endpoints may use `ws://` and `http://`. These addresses configure LiveKit signaling and administration; public ICE/UDP/TCP/TURN reachability remains part of the user's LiveKit deployment. A signaling port alone is not sufficient to configure a public media service.

Call requests use the existing origin policy and `Cache-Control: no-store`. Creation requires the deployment bearer; other operations require a call member credential. The caller generates and retains each 256-bit hexadecimal member credential before submitting it, so an interrupted request can be retried without issuing a second credential. Persisted credentials are hashed.

| Method/path                | JSON request                                                                                              |
| -------------------------- | --------------------------------------------------------------------------------------------------------- |
| `POST /v1/calls/create`    | `operationId`, `ownerCredential`                                                                          |
| `GET /v1/calls/read`       | No body                                                                                                   |
| `POST /v1/calls/documents` | `operationId`, `revision`, `change` (`share` with `document`, or `unshare` with `serverUrl` and `roomId`) |
| `POST /v1/calls/invite`    | `operationId`, `revision`, `memberCredential`, `role`                                                     |
| `POST /v1/calls/role`      | `operationId`, `revision`, `memberId`, `role`                                                             |
| `POST /v1/calls/remove`    | `operationId`, `revision`, `memberId`                                                                     |
| `POST /v1/calls/end`       | `operationId`, `revision`                                                                                 |
| `POST /v1/calls/join`      | `deviceId`                                                                                                |
| `POST /v1/calls/device`    | `operationId`, `revision`, `deviceId`                                                                     |

Mutations and reads return the current call snapshot. Join returns `call`, `member`, `microphone`, `participantId`, `serverUrl`, `participantToken` and `expiresAt` (Unix seconds). Only the member's selected device receives microphone permission; its first speaking-device join selects it atomically. The member can explicitly select another device, which replaces the media room. The member credential authorizes the call API; `participantToken` authorizes only the specified LiveKit room. Creation/invitation retries must reuse the same credential and operation ID; changing parameters under the same operation ID is a conflict. Roles are `owner`, `speaker`, `listener`, `agent`; invitation cannot create another owner, and role changes only switch human speakers/listeners.

Errors contain `error.code` and `error.message`: `invalidInput` (400), `accessDenied` (403), `revisionConflict`/`mediaNotReady` (409), `storageFailure` (500), or `mediaUnavailable` (503). Missing bearer authentication returns 401 through the shared HTTP boundary.

Permission changes replace the media room before new tickets are issued. Pending operations survive restart. The current call coordinator serializes operations within one host process; multi-host media-operation ownership is not implemented. The App Server composes call notifications and local service process management, and the Workbench provides the call UI; this host provides their control APIs. Call snapshots now include owner-managed document references; document authorization remains independent. The App Server's single-human voice path connects AI delegation to the original Chat task flow; inviting AI into arbitrary multi-human calls remains unimplemented. This host has no task-execution authority. See the [full design and acceptance status](../docs/design/collaboration-media.md).

## Persistent channels

Channels work without LiveKit. The Collaboration panel connects through the App
Server to this host; its channel tree is no longer a local preview. Use **Connect
Channels → Create Collaboration Space** with the HTTPS origin and deployment
administrator credential. Invite people through **Members and Permissions**;
they paste the resulting invitation into **Join with Invitation**. Keep **Copy My
Sign-in Key** privately before forgetting an account, especially for the sole
administrator. Another person's invitation should have its own member identity.

| Method/path                | Input and authorization                                                                           |
| -------------------------- | ------------------------------------------------------------------------------------------------- |
| `POST /v1/channels/create` | Deployment bearer; `name`, `memberName`, client-generated `credential`                            |
| `GET /v1/channels/read`    | Member bearer; returns that member's space snapshot                                               |
| `POST /v1/channels/edit`   | Member bearer; `spaceId`, `revision`, tagged `change`                                             |
| `POST /v1/channels/invite` | Owner bearer; `params: {spaceId, revision, name, role}`, generated `credential`                   |
| `POST /v1/channels/notes`  | Member bearer; `spaceId`, `channelId`; returns scoped notes access                                |
| `POST /v1/channels/call`   | Member bearer; `spaceId`, `channelId`; joins or starts the channel call and returns scoped access |

Changes are `create` (`name`, nullable `parentId`), `rename` (`channelId`, `name`),
`remove` (`channelId`, including descendants), `setRole` (`memberId`, `role`), or
`removeMember` (`memberId`). Every child inherits space membership. Roles are
`owner`, `editor`, `viewer`; only owners manage membership, and viewers cannot
modify channels. The last owner is protected. Space IDs and member IDs are
independent of Agent Teams, document rooms and calls. Member lists describe
authorization, not online presence.

The same SQLite database persists channels and credential digests across restarts.
Permission checks and optimistic revision checks run inside the write transaction,
including across host processes. Removed members immediately lose server access.
Channel errors return `error.code`: `invalidInput` (400), `accessDenied` (403),
`revisionConflict` (409), `storageFailure` (500), `transportFailure` (503).
Requests retain the shared bearer/origin checks and `Cache-Control: no-store`.

Each channel has one durable notes room and a stable call identity. Notes use
`arkdown-markdown-v1` over the document endpoints with a resource-scoped credential. Owners and editors can
edit and viewers can read. The server creates the initial empty Markdown replica and checks
current channel membership on every operation, including long polls. Channel notes
do not accept independent document invitations or the deployment bootstrap bearer.
Opening notes requires the renderer's origin in `ASH_COLLABORATION_ALLOWED_ORIGIN`.

Channel calls require LiveKit configuration. Owners/editors may start a call;
viewers may only join an existing call as listeners. Concurrent starts converge
on one call, and an ended call can be started again. Call members derive from the
space membership in the same SQLite transaction. Removed members and role changes
retire the old media room through the existing recoverable transition flow.
Manage channel call membership from the space, not standalone call invitations.
Browser hosts support notes; channel media currently requires the desktop app.

## Running one host

Run the listener behind a TLS reverse proxy. The binary deliberately accepts
only an IP:port because it does not terminate TLS itself.

```sh
export ASH_COLLABORATION_BEARER_TOKEN='a-random-visible-ascii-token-at-least-32-characters'
export ASH_COLLABORATION_ALLOWED_ORIGIN='https://desktop.example'
cargo run -p ash-collab-server -- 127.0.0.1:8421 /srv/ash/collaboration.sqlite3
```

`ASH_COLLABORATION_ALLOWED_ORIGIN` is a comma-separated allowlist. It must
include the exact browser origin serving Arkdown. Channel notes use the signed-in
member account. Standalone rooms prompt for a server and token.

The host exposes:

- `POST /v1/document-collaboration/rooms/open`
- `POST /v1/document-collaboration/rooms/submit`
- `GET /v1/document-collaboration/rooms/{roomId}/updates?afterVersion=N`
- `POST /v1/document-collaboration/rooms/presence`
- `GET /v1/document-collaboration/rooms/{roomId}/presence?afterGeneration=N`
- `POST /v1/document-collaboration/rooms/invites`
- `GET /v1/document-collaboration/rooms/{roomId}/members`
- `POST /v1/document-collaboration/rooms/members/rotate-token`
- `POST /v1/document-collaboration/rooms/members/revoke`
- `GET /v1/document-collaboration/rooms/{roomId}/audit`

Every non-preflight request requires `Authorization: Bearer <token>`. The
deployment token bootstraps the persistent `server-admin` room owner; an owner
can issue a room-scoped bearer token for an owner, editor, or viewer. A scoped
token cannot access another room. JSON responses use `Cache-Control: no-store`;
browser requests receive CORS headers only for an allowed origin. `GET updates`
and `GET presence` wait up to 25 seconds when no change is available, then
return a canonical replay or current ephemeral selection set.

Multiple processes can share one SQLite database. A local submission wakes
same-host polls immediately; other hosts recheck persisted state every 250 ms,
so ordered writes and presence do not wait for the 25-second long-poll timeout.

## Linking documents to calls

The Calls view lets the call owner link the active document after remote document
collaboration has started. `POST /v1/calls/documents` updates the durable call
snapshot and wakes the existing call watch. A document reference contains
`serverUrl`, `roomId`, `schemaId`, `contentType`, and `title`; it contains neither
credentials nor document contents. Service origins must use HTTPS, with HTTP
allowed only for loopback development. References are metadata and never cause
server-side requests to their target hosts.

Opening a reference creates a separate untitled editor and asks for that document
host's invitation token. Joining the call alone grants no document access.
Unlinking removes the reference, while existing document connections and grants
continue independently. Calls retain at most 32 document references.

For Mac/Windows development, one machine can run this host and LiveKit while both
clients run the full development app (`pnpm dev`). Tailscale can provide private
connectivity; SSH is optional remote administration. Keep an existing Tailscale
Serve configuration intact and use separate available HTTPS ports for this host
and LiveKit signaling. LiveKit must advertise an address reachable through the
tailnet, and its configured media UDP/TCP ports must also be reachable. A signaling
proxy or SSH TCP tunnel by itself does not establish WebRTC media reachability.

## Current security boundary

The deployment bearer is only a bootstrap credential, not a room share
capability. Room access is enforced through persistent identities and roles;
issued tokens are stored only as SHA-256 hashes and are returned once when
created or rotated. Owner-visible audit events record room creation, member
invitation/revocation, credential rotation, and accepted submissions. The host
validates the room schema, bounded Arkdown payloads and presence selections.
It applies each CRDT update to the stored replica to derive the next snapshot. Do not expose this endpoint directly to untrusted
networks without TLS, a strong secret, and an origin allowlist.

`just test ash-collab-server` exercises CORS preflight, auth,
room-role enforcement, credential rotation, audit access, presence, ordered
updates, and external updates observed through a second host.
