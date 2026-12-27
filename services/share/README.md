# Ash Share

The [Share command](../../src/ash/sessions/contrib/share/browser/shareActions.ts) opens a preview. **Create and copy link** shares that version. **Copy link** reuses the address. Editing, autosaving, opening Share and exporting files keep work local. New links expire after seven days unless the owner chooses a different duration or **No expiration**.

## Content

- **Chat and Code** include user messages and completed assistant replies from the selected branch. [Chat](../../src/ash/sessions/contrib/chat/browser/nativeChatShare.ts) prepares the exact preview, excluding tools, drafts and intermediate replies. The shared transcript is immutable. Stop sharing and create a new link to share a later version.
- **Docs** exports the current document body, formatting, tables and embedded images. It excludes review threads and replaces remote images with their descriptions. Connected Word files use the editor's text projection.
- **Sheets** includes all non-hidden worksheets with calculated values, merged cells and charts. Temporary filter views are local to the editor. Check all visible sheets before sharing.
- **Data** renders the entire dashboard with its applied filters, including paginated query results. The source preview, file paths and connection settings stay local.
- **Motion** plays the exported keyframes in browsers with motion enabled. **Brand** exports visible frames.
- **Design** uses the first visible top-level frame as its home page. Other frames get separate paths. Navigation and HTTP(S) click links work in the browser.
- **Slides** exports visible slides in order with links to the adjacent pages. Speaker notes are omitted.
- **Whiteboard** renders one scene with visible frames, loose notes and connectors.

Anyone with a public link can view and save the shared content without signing in. This can include the original bytes of cropped images. For editable sources, **Update shared copy** replaces the content at the same address and keeps the expiration. **Stop sharing** removes the remote copy and keeps the original. **Stop sharing and delete** waits for remote deletion before removing the local artifact. The Command Palette action **Revoke Ash Share Link** also works for saved chat links whose original conversation is no longer open.

## Protocol and storage

The default public origin is `https://ash-share.ash-studio.workers.dev`. Set `sessions.share.serviceUrl` to select a different HTTPS origin or a loopback HTTP service. Ash stores the management key and link metadata in the local profile's `ash-share` IndexedDB database. The public URL contains no owner credential. Keep the profile until revocation.

- `GET /s/<id>/` and `GET /s/<id>/<slug>/` serve public content. Reads check expiration and return 404 after expiry or revocation. Responses use `no-store`. Recipients may retain their own copies.
- `PUT /v1/shares/<id>` accepts a JSON array of at most 64 HTML files and 4 MiB total, or a transcript with media type `application/vnd.ash.chat+json` limited to 2,000 messages and 1 MiB. Creation accepts `?ttl=<seconds>`, with zero for permanent links. Repeating the same request preserves the deadline and URL.
- All management requests use the owner credential. `GET` returns metadata. Updates to HTML files and `PATCH ?ttl=<seconds>` require the current version in `If-Match`. `DELETE` removes the content. A short-lived marker prevents late writes from restoring a revoked link during its 15-minute creation window.
- One SQLite-backed Durable Object per address owns the manifest, content and expiry alarm. The alarm removes expired data even when Ash is closed. Cloudflare maintains its own [recovery history](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/#pitr-point-in-time-recovery-api).
- The Worker limits writes to 20 per client IP per minute per Cloudflare location. Monitor [Worker usage](https://developers.cloudflare.com/workers/platform/limits/) and [Durable Object usage](https://developers.cloudflare.com/durable-objects/platform/pricing/).

## Deployment

Run `wrangler deploy --config services/share/wrangler.jsonc` from the repository root. Verify `GET /health` returns 204 with `X-Ash-Share-Protocol: 1`. The same Worker serves both formats.

## Private-network service

Run the same Worker on a network-accessible internal host using `workerd` and the private configuration. The service stores snapshots on the host in `data/` and keeps the public HTML route disabled. Build the bundle once, then copy the bundle and configuration to the internal host. The running service does not require a Cloudflare account or Internet access.

```sh
mkdir -p .build/share-private/data
cp services/share/private.capnp .build/share-private/
pnpm exec esbuild services/share/worker.ts --bundle --platform=browser --format=esm --outfile=.build/share-private/worker.mjs
cd .build/share-private
workerd serve private.capnp
```

Put the loopback listener behind an HTTPS proxy on a private interface reachable by both devices. Use a certificate trusted by both devices, keep the `data/` directory across restarts, and configure `sessions.chat.privateShareServiceUrl` on the publisher with the proxy origin. HTTP on `127.0.0.1` works for local tests. `GET /health` on the private service includes `X-Ash-Share-Mode: private`.

Use **Share** to create an `ash://share/` link. The receiving device opens it in Ash's read-only transcript editor. The link carries a read-only credential, so send it to the intended recipient. The issuer changes expiration and revokes from the same Ash commands as web shares. Revocation and expiration stop further downloads from the service.

## Verification

Run a local Worker in a separate terminal with `wrangler dev --local --config services/share/wrangler.jsonc --ip 127.0.0.1 --port 8876`. Use Node 24 and the repository's esbuild to run the runtime and in-memory tests.

```sh
pnpm exec esbuild services/share/worker.test.ts --bundle --platform=node --format=esm | node --input-type=module -
pnpm exec esbuild services/share/chat.test.ts --bundle --platform=node --format=esm | node --input-type=module -
```

Set `ASH_SHARE_TEST_ORIGIN` for the Worker runtime test only when creating temporary public test shares is intended. Browser integration tests intercept requests. The optional desktop tests create synthetic shares and check access from an isolated recipient profile.

```sh
ASH_NATIVE_SHARE_TEST_ORIGIN=https://ash-share.ash-studio.workers.dev pnpm run smoketest-no-compile test/smoke/areas/sessions/nativeSharePublic.live.spec.ts
ASH_PRIVATE_SHARE_TEST_ORIGIN=http://127.0.0.1:8791 pnpm run smoketest-no-compile test/smoke/areas/sessions/nativeChatSharePrivate.live.spec.ts
```
