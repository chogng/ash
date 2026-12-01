# Ash conversation sharing

The Agents window uses **Share** in Chat and Code. ChatGPT conversations publish through ChatGPT. For a native Ash conversation, Ash reads the selected Thread, previews its user messages and completed assistant replies, and publishes that exact text after confirmation. A snapshot keeps its own lifetime when the source conversation changes or is deleted.

A share is readable at `/s/<id>` without an account. The publisher can select 24 hours, 7 days, 1 month (30 days), or permanent. A finite duration runs from publication or the most recent duration change, using the service clock. The publisher can reopen **Share** to copy the link or adjust its duration, or run **Revoke Ash Share Link** from the Command Palette. Management keys stay in the publisher's browser profile as non-exportable keys. Management requests send a derived credential separately from the guest URL.

The Worker owns one SQLite-backed Durable Object per link. Creation is idempotent for the same snapshot and credential. Revocation removes the snapshot and prevents a pending publication from restoring it. An alarm cleans up expired content. The recipient page contains no scripts or embedded remote images and has a `no-store` cache policy.

## Deployment

The default service origin is `https://ash-chat-share.lanxiang0901.workers.dev`. Deploy the Worker in the Cloudflare account that owns the `lanxiang0901` Workers subdomain. Wrangler applies the Durable Object migration at deployment. Use `sessions.chat.shareServiceUrl` to point a development profile at a different HTTPS origin or at HTTP on `127.0.0.1`.

```sh
wrangler deploy --config services/chat-share/wrangler.jsonc
```

`GET /health` returns HTTP 204 and the `X-Ash-Share-Protocol: 1` header. For local development, run:

```sh
wrangler dev --config services/chat-share/wrangler.jsonc --ip 127.0.0.1 --port 8791
```

## Private-network service

Run the same Worker on a network-accessible internal host using `workerd` and the private configuration. The service stores snapshots on the host in `data/` and keeps the public HTML route disabled. Build the bundle once, then copy the bundle and configuration to the internal host. The running service does not require a Cloudflare account or Internet access.

```sh
mkdir -p .build/chat-share-private/data
cp services/chat-share/private.capnp .build/chat-share-private/
pnpm exec esbuild services/chat-share/worker.ts --bundle --platform=browser --format=esm --outfile=.build/chat-share-private/worker.mjs
cd .build/chat-share-private
workerd serve private.capnp
```

Put the loopback listener behind an HTTPS proxy on a private interface reachable by both devices. Use a certificate trusted by both devices, keep the `data/` directory across restarts, and configure `sessions.chat.privateShareServiceUrl` on the publisher with the proxy origin. HTTP on `127.0.0.1` works for local tests. `GET /health` on the private service includes `X-Ash-Share-Mode: private`.

Use **Share** to create an `ash://share/` link. The receiving device opens it in Ash's read-only transcript editor. The link carries a read-only credential, so send it to the intended recipient. The issuer changes expiration and revokes from the same Ash commands as web shares. Revocation and expiration stop further downloads from the service.

## Verification

```sh
pnpm exec esbuild services/chat-share/worker.test.ts --bundle --platform=node --format=esm --outfile=.build/chat-share-worker.test.mjs
node --test .build/chat-share-worker.test.mjs
```

Run the desktop smoke test against the deployed origin. It launches a disposable Ash profile and a fresh, signed-out Chrome context, publishes a synthetic conversation from both modes, and verifies that revocation returns 404. The Worker tests exercise expiration and delayed publication with a controlled clock.

```sh
ASH_NATIVE_SHARE_TEST_ORIGIN=https://your-share-worker.example pnpm run smoketest-no-compile test/smoke/areas/sessions/nativeSharePublic.live.spec.ts
```

Run private-link acceptance against a private host. It publishes from one Ash desktop profile, opens the link through the protocol handler in a second profile, and verifies read-only access and revocation.

```sh
ASH_PRIVATE_SHARE_TEST_ORIGIN=http://127.0.0.1:8791 pnpm run smoketest-no-compile test/smoke/areas/sessions/nativeChatSharePrivate.live.spec.ts
```
