# Ash Share

[Workbench Share](../../src/ash/workbench/contrib/share/common/share.ts) matches registered providers against a resource URI and optional editor selection. Each window owns its registrations. The IDE registers the GitHub link provider. Sessions registers a [snapshot provider](../../src/ash/sessions/contrib/share/browser/shareProvider.ts) and keeps previews, export actions and publication credentials local. Only the selected provider handles the share request.

The [Share command](../../src/ash/sessions/contrib/share/browser/shareActions.ts) opens a preview. **Create and copy link** shares that version. **Copy link** reuses the address. Editing, autosaving, opening Share and exporting files keep work local. New links expire after seven days unless the owner chooses a different duration or **No expiration**.

## Content

- **Chat and Code** include user messages and completed assistant replies from the selected branch. [Chat](../../src/ash/sessions/contrib/chat/browser/nativeChatShare.ts) prepares the exact preview, excluding tools, drafts and intermediate replies. The shared transcript is immutable. Stop sharing and create a new link to share a later version.
- **Docs** exports the current document body, formatting, tables and embedded images. It excludes review threads and replaces remote images with their descriptions. Connected Word files use the editor's text projection.
- **Sheets** includes all non-hidden worksheets with calculated values, merged cells and charts. Temporary filter views are local to the editor. Check all visible sheets before sharing.
- **Data** renders the entire dashboard with its applied filters, including paginated query results. The source preview, file paths and connection settings stay local.
- **Motion** plays the exported keyframes in browsers with motion enabled.
- **Design** uses the first visible top-level frame as its home page. Other frames get separate paths. Navigation and HTTP(S) click links work in the browser.
- **Slides** exports visible slides in order with links to the adjacent pages. Speaker notes are omitted.
- **Whiteboard** renders one scene with visible frames, loose notes and connectors.

Anyone with a public link can view and save the shared content without signing in. This can include the original bytes of cropped images. For editable sources, **Update shared copy** replaces the content at the same address and keeps the expiration. **Stop sharing** removes the remote copy and keeps the original. **Stop sharing and delete** waits for remote deletion before removing the local artifact. The Command Palette action **Revoke Ash Share Link** also works for saved chat links whose original conversation is no longer open.

## Protocol and storage

Open **Settings → Ash Cloud** in the Agent Window. Select a trusted LAN server or enter its HTTPS address. Ash uses `ashCloud.serverUrl` for Share, Sites and Files. An empty setting leaves publishing disabled. Local export remains available. Share stores the per-link owner key in the profile's `ash-share` IndexedDB database. Switching servers keeps existing links on their original server. Select that same server and profile to manage them.

- `GET /s/<id>/` and `GET /s/<id>/<slug>/` serve public content. Reads check expiration and return 404 after expiry or revocation. Responses use `no-store`. Recipients may retain their own copies.
- `PUT /v1/shares/<id>` accepts a JSON array of at most 64 HTML files and 4 MiB total, or a transcript with media type `application/vnd.ash.chat+json` limited to 2,000 messages and 1 MiB. Creation accepts `?ttl=<seconds>`, with zero for permanent links. Repeating the same request preserves the deadline and URL.
- All management requests use the owner credential. `GET` returns metadata. Updates to HTML files and `PATCH ?ttl=<seconds>` require the current version in `If-Match`. `DELETE` removes the content. A short-lived marker prevents late writes from restoring a revoked link during its 15-minute creation window.

## Deployment

Run `ash-cloud up` on the host. The CLI selects a private LAN IPv4 address. In Ash Desktop, open **Settings → Ash Cloud**, choose **Pair with QR code** to scan the terminal with a camera or open a QR image. Confirm the address and administrator access. Alternatively, select the discovered address and enter the one-time code shown in the terminal. If multicast discovery on UDP 48876 is unavailable, enter the printed LAN URL manually. Run `ash-cloud pair` on the server to replace the code after five minutes or to pair another trusted administrator.

Pairing verifies the server and stores its certificate authority and a separate device credential in encrypted machine storage. Keep the server data directory private and the address stable. Ash uses HTTPS on port 8876 by default. External browsers need their own certificate trust. Link recipients should never receive a pairing code.

For private chat links, enable `ashCloud.privateChat`. The publisher checks the private listener on the next port for `X-Ash-Share-Mode: private` before uploading.

Use **Share** to create an `ash://share/` link. The receiving device opens it in Ash's read-only transcript editor. The link carries a read-only credential, so send it to the intended recipient. The issuer changes expiration and revokes from the same Ash commands as web shares. Revocation and expiration stop further downloads from the service.

## Verification

Run the Rust server on loopback. The older Worker implementation in this directory remains a protocol test fixture. The desktop client has no hosted default or fallback.

```sh
pnpm exec esbuild services/share/worker.test.ts --bundle --platform=node --format=esm | node --input-type=module -
pnpm exec esbuild services/share/chat.test.ts --bundle --platform=node --format=esm | node --input-type=module -
```

Set `ASH_SHARE_TEST_ORIGIN` for the runtime test only when creating temporary public test shares is intended. Browser integration tests intercept requests. The optional desktop tests create synthetic shares and check access from an isolated recipient profile.

```sh
ASH_NATIVE_SHARE_TEST_ORIGIN=http://127.0.0.1:8876 pnpm run smoketest-no-compile test/smoke/areas/sessions/nativeSharePublic.live.spec.ts
ASH_PRIVATE_SHARE_TEST_ORIGIN=http://127.0.0.1:8877 pnpm run smoketest-no-compile test/smoke/areas/sessions/nativeChatSharePrivate.live.spec.ts
```
