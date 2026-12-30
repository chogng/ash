# Managed network proxy

[`ash-network-proxy`](../network-proxy/src/lib.rs) owns the outbound connections of a managed
command or MCP child. The sandbox restricts the process to its execution's proxy endpoint.
Environment variables tell cooperating clients how to reach it. Changing those variables
cannot grant a process direct network access.

The reference for the comparison below is
[Codex network-proxy at 8eb11e410dab](https://github.com/openai/codex/tree/8eb11e410dab255ba2cb9ab4545b73e4805a3e1a/codex-rs/network-proxy).

## Command network rules

The local shell uses `NetworkAccess::Managed` when a rule selects a network destination,
`ActionKind::NetworkRequest`, or a network capability. This includes selectors nested in
`All`. Without such rules the shell stays offline. The `rg` tool stays offline in both cases.
User Config and `execPolicy/rule/upsert` own persistent rules.

This rule requests approval for each CONNECT to the specified destination.

```json
{
  "id": "ask-api",
  "selector": {
    "type": "network",
    "protocol": "https_connect",
    "host": { "type": "exact", "value": "api.example.com" },
    "port": 443
  },
  "effect": { "type": "requireApproval" }
}
```

The [App Server](../app-server/src/network_policy.rs) binds a review to the execution, request
sequence, protocol, host, port, HTTP method when visible, and action policy revision.
Core uses the existing approval interaction to resume the waiting request in the same shell.
A grant expires with that request. A command prefix cannot authorize a network action.
An unmatched network action is denied. A network grant leaves file and process restrictions
intact. Increasing file access leaves the configured network policy in place.

[Exec Server](../exec-server/src/execution.rs) starts a proxy with the execution's policy
and route. Every permitted destination requires a host decision before DNS.
[Remote execution](../exec-server/src/network_approval.rs) also enforces the
execution host's restrictions. [MCP](../ext/mcp/src/stdio_server_launcher.rs) limits a plugin
to its approved exact public HTTPS hosts on port 443. Neither caller loads proxy settings
from the child.

### WebSocket approvals

Use `"protocol": "ws"` in a network selector for plain WebSocket upgrades. This selector
is specific to Ash. Codex can forward an upgrade inside an already authorized tunnel.
Ash gives a visible upgrade its own decision so an `http` rule for the same host and port
covers ordinary HTTP only. A rule with no protocol matches all supported protocols.
Approvals identify the `ws://host:port` destination and bind the GET handshake to this
execution. The [execution protocol](../exec-server-protocol/src/lib.rs)
is now version 9. Update remote execution hosts and clients together. Older peers cannot
represent the new approval and fail the version check.

The [handshake](../network-proxy/src/websocket.rs) accepts an HTTP/1.1 GET with an
absolute `ws://` or `http://` target or an origin-form path. It checks the Host, upgrade
tokens, version 13, a 16-byte client nonce and any requested subprotocols. It omits extension
offers. The origin must return a valid 101 with the expected accept value and may select
one offered subprotocol. Other HTTP responses stay HTTP. After the switch the proxy relays
bytes, including any early frames, until disconnect, cancellation or execution end.
An opaque CONNECT to a `wss://` destination still requires a CONNECT grant.

### Sandboxed MCP HTTPS

The [MCP launcher](../ext/mcp/src/stdio_server_launcher.rs) opts into
[`host-https`](../network-proxy/src/host_https.rs) for network-enabled packages.
The only endpoint available to the child is its managed proxy. Ash checks the exact
hostname grant and port 443 before asking the OS to resolve the name. Local addresses,
IP literals and mixed public and synthetic answers are denied. The launcher snapshots
the host proxy settings with Hyper's system matcher, including `NO_PROXY`.

- Direct public connections use the checked sockets.
- A host HTTP, HTTPS or SOCKS5 proxy receives the approved hostname and port. Credentials
  stay with the host. SOCKS5 can try other checked gateway addresses during TCP
  connection setup. A proxy refusal ends the request without retrying another
  gateway address or connecting directly.
- If all answers are IPv4 addresses in `198.18.0.0/15` and no proxy applies, Ash checks
  the [OS route](../network-proxy/src/host_tun.rs) without sending a probe packet.
  It requires an active point-to-point interface with a synthetic source, rejects
  local interface addresses and binds the connection to the selected source.
  macOS and Linux also bind the socket to the interface index.

Ash checks the [TLS ClientHello](../network-proxy/src/host_tls.rs) for the approved
server name before forwarding plugin bytes. The plugin handles TLS and certificate
verification. Ash relies on the host proxy or tunnel for the final destination behind
that route. It cannot inspect the final IP there. There is no additional DNS service
or plugin setting. Shell network rules remain unchanged.

### Optional upstream gateway

An [Exec Server](../exec-server/src/main.rs) operator can append
`--network managed --tcp-upstream-proxy 127.0.0.1:3128` to the launch command.
The address selects one trusted plaintext HTTP CONNECT gateway. It must be an IP and a
nonzero port. Bracket IPv6 addresses. URLs, credentials and hostnames are rejected.
The endpoint is fixed for the host lifetime. Ordinary managed executions continue to
connect to checked addresses directly from the proxy when no gateway is set.

The [connector](../network-proxy/src/tcp_upstream.rs) applies to HTTP, WebSocket, CONNECT
and SOCKS5 TCP. After approval the host checks every DNS answer, then requests a tunnel
to the first checked IP and port. The outer CONNECT carries only that authority and Host.
The original HTTP Host, request headers and path travel inside the tunnel. A plaintext
gateway can read plaintext HTTP and WebSocket traffic. Configure only a trusted gateway.
Local and non-public destinations are blocked because their meaning can change across
machines. The proxy also blocks the gateway itself. Refusal, timeout or an invalid gateway
response ends the request without a direct retry. Child proxy settings cannot change
this route.

## Embedding the proxy

[`ash-network-policy-types`](../network-policy-types/src/lib.rs) defines the wire types.
The [execution protocol](../exec-server-protocol/src/lib.rs) imports `NetworkProtocol`
directly. The proxy re-exports these types and supplies the server implementation behind
the `server` feature. There is no separate policy engine crate.

The [builder](../network-proxy/src/server.rs) accepts a trusted, immutable
[`NetworkProxyConfig`](../network-proxy/src/config.rs), an optional `NetworkPolicyHandle`
and an optional bounded audit sender. The static rules and limited mode are opt-in library
settings. They do not add shell configuration keys or alter existing shell approvals.

- A static allow covers every port allowed by the mode. WebSocket upgrades always require
  a host decision. Use a decider for port-specific permissions. A missing decider blocks
  any request that still requires review.
- `domains: None` delegates to the host. A configured list requires an exact entry for
  `localhost` or a non-public IP. A wildcard cannot grant that exception.
- An explicit denial wins. `review_domains` requires a decision even for a static allow.
  Other misses can be reviewed unless `managed_allowed_domains_only` fixes the list.
  Only `NetworkDecision::Allow` authorizes the current request. Both `Deny` and `Ask`
  block it. Interactive hosts wait for an answer inside the decision future.
- [Domain selectors](../network-proxy/src/domain_matcher.rs) support exact names,
  `*.example.org` for descendants, `**.example.org` for the apex and descendants,
  `*` for zero or more bytes and `?` for one byte, including a dot. A global wildcard
  is valid only for an explicit allow or review. Matching folds ASCII case. Use Punycode
  for internationalized request hosts. Ash rejects empty labels and scoped IPv6 targets.
- `NetworkProxyConfig::try_from(EnvironmentNetworkPolicy)` imports domain rules, mandatory
  reviews and the fixed-list setting. Use `NetworkProxyConfig::from_environment_policy`
  with a host-supplied `TcpUpstreamProxy` to select a gateway. The environment must permit
  that route with `allowUpstreamProxy`. Permission alone selects no gateway.
- `NetworkMode::Limited` accepts plain HTTP GET, HEAD and OPTIONS. Method override headers,
  WebSocket upgrades, CONNECT and SOCKS5 tunnels are blocked. The proxy cannot inspect requests inside TLS.
  This is a method filter. A server can still implement side effects on a GET.

The listener uses one ephemeral IPv4 loopback port for all four protocols.
Each HTTP request gets its own upstream connection. Direct connections and explicit
execution gateways use only checked addresses. Sandboxed MCP HTTPS can also use
the host routes described above. Localhost may resolve to loopback with explicit authorization.
IP denials and reviews cover mapped IPv4 and the well-known NAT64 prefix. A hostname grant
cannot satisfy a separate IP review unless the hostname itself underwent mandatory review.
Approvals are serialized within an execution. Dropping the proxy cancels pending reviews,
closes active tunnels and joins its worker.

## Observable behavior

| Request                                                            | Result                                                                                                                                                                                   |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| HTTP absolute form or origin form                                  | The proxy validates the target and any Host header before review. It preserves the path and query and removes hop-by-hop fields, proxy credentials, internal tool metadata and trailers. |
| Invalid or duplicate Host, authority mismatch, unsupported Upgrade | HTTP 400 before authorization. An unsolicited upstream 101 fails with HTTP 502.                                                                                                          |
| Blocked HTTP or WebSocket                                          | HTTP 403 with `x-proxy-error` and JSON fields `status`, `host`, `port`, `protocol`, `reason`, `decision`, `source` and `message`.                                                        |
| Malformed WebSocket request or invalid switching response          | HTTP 400 before authorization or HTTP 502 before forwarding upgraded bytes, respectively.                                                                                                |
| Blocked CONNECT                                                    | HTTP 403 with `x-proxy-error` and a short plain-text explanation.                                                                                                                        |
| Blocked SOCKS5 TCP                                                 | Reply code 2. Unsupported commands, including UDP association, get code 7.                                                                                                               |
| Failed upstream                                                    | HTTP 502 or 504. Host errors, secrets and raw resolver errors stay out of the response.                                                                                                  |

Policy error headers distinguish `blocked-by-allowlist`, `blocked-by-denylist`,
`blocked-by-method-policy`, `blocked-by-mitm-required` and `blocked-by-policy`.
Audit events carry the validated request, timestamp, decision source and a public decision
code. They omit URLs, headers and host diagnostics. Full or disconnected audit channels
drop events without blocking authorization.

## Comparison and platform boundaries

| Capability                   | Ash behavior and remaining difference                                                                                                                                                                                                                                                                                                      |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Listener and policy lifetime | Codex supports configurable listeners and policy reload. Ash freezes the listener and policy per execution to keep approvals tied to the reviewed revision. Cancel the execution to revoke active tunnels.                                                                                                                                 |
| Protocols                    | Ash exposes `http`, `ws`, `https_connect` and `socks5_tcp`. Its sandbox permits one TCP endpoint. UDP association would require a datagram relay and packet-level authorization. Transparent TCP would require OS-enforced redirection and original destination metadata. Unix socket forwarding would also need filesystem authorization. |
| Upstream                     | Codex can discover proxies from the environment. Ash discovers host routes for sandboxed MCP HTTPS. Managed commands use an explicit gateway when configured. Both Ash paths check destination IPs on the execution host.                                                                                                                  |
| Child environment            | [ProxyEnvironment](../network-proxy/src/environment.rs) resets inherited proxy aliases and bypass lists, enables Node and Electron proxy support and supplies HTTP, WebSocket and SOCKS routes. Direct clients also get package-manager and Docker variables. Ash keeps bypass lists empty.                                                |
| macOS                        | MXC Seatbelt shares the proxy's loopback address. The child receives tool-specific proxy URLs. A private port alone cannot prove the connecting process belongs to an execution.                                                                                                                                                           |
| Linux and WSL                | The sandbox may remap the host listener to a gateway. Only standard URL variables understood by the backend cross that boundary. Tool-specific host URLs are removed. Linux isolation depends on Bubblewrap, slirp4netns, util-linux and iptables.                                                                                         |
| Windows                      | The [account sandbox](../windows-sandbox/src/windows.rs) installs tool-specific URLs at its own gateway and checks process identity. The strict MXC process container refuses managed networking where it cannot enforce the boundary.                                                                                                     |
| WebSocket and TLS            | Codex can inspect TLS and broker selected upgrades. Ash validates plain WebSocket handshakes. A permitted CONNECT can carry WSS or other bytes. The proxy cannot see the inner method or path. Command proxy tests do not validate model Responses, Realtime or Live transports.                                                           |
| Credentials                  | Codex supports scoped credential substitution and signing. Ash keeps model API keys with the trusted App Server and profile SecretStore. Credential type declarations grant no secret access. See [model credential ownership](../../docs/secrets.md#12-模型-api-key-的进程边界).                                                          |

## Requirements for additional capabilities

1. **Verify the caller.** Codex uses trusted bridge metadata on Linux and restricted process
   SIDs on Windows. Check whether MXC supplies equivalent evidence for each backend. A port
   number, an execution ID in a log or a token readable by the child cannot prove process
   identity. Test that an unrelated process running as the same user cannot borrow an
   execution's approval. Keep real credentials out of the proxy until this holds.
2. **Require inspection for encrypted content rules.** Before adding TLS inspection, verify
   caller identity and sandbox isolation. Verify the upstream certificate and authorize
   each inspected target and method again. Reject uninspectable tunnels. Isolate trust
   material per execution, keep private keys out of child processes, logs and persistent
   files, and test cleanup with concurrent executions.
3. **Scope any future credential substitution.** The credential owner must authorize the
   execution, protocol, destination and credential version. Only placeholders may reach
   the child. Require a matching path and verified upstream TLS before adding credentials.
   Test redirects, rotation, deletion and cancellation. Verify that unrelated destinations,
   other executions and proxy responses cannot receive secrets.

## Verification

```sh
just verify ash-network-policy-types --features schema
just verify ash-exec-server-protocol
just verify ash-execpolicy-rules
just verify ash-execpolicy
just verify ash-network-proxy
just verify ash-network-proxy --features server
just verify ash-network-proxy --features host-https
just test ash-exec-server --lib network_approval
just test ash-exec-server --lib managed_session_read_failure
just test ash-exec-server --test execution -- network:: rejects_wrong_credential_version_and_incarnation_before_mutation
just test ash-tool-executor --lib managed_command_can_reach_only_its_authorized_proxy_destinations
just test ash-mcp-extension --lib stdio_server_launcher
just test ash-app-server-runtime --lib -- approval_resumes_the_same_shell_process_through_rpc --test-threads=1
```

The opt-in live test requires an active point-to-point TUN with synthetic IPv4
DNS answers for `example.com` in `198.18.0.0/15`. It checks route selection, opens
a managed CONNECT tunnel, verifies the TLS certificate and sends an HTTPS HEAD
request. Exclude the destination from host proxies for this command only.

```sh
NO_PROXY=example.com no_proxy=example.com just test ash-network-proxy --features host-https --lib -- live_tun_https --ignored
```

The local command and App Server RPC tests require macOS. The remote Exec Server gateway
test runs on macOS by default and in the [Linux sandbox suite](../../scripts/test-linux-sandbox.sh).
To run it separately on Linux, use a host with user namespaces, the sandbox tools above
and `/usr/bin/curl`.

```sh
just test ash-exec-server --test execution -- --ignored --exact network::remote_upgrade_waits_for_its_own_approval_before_using_the_host_gateway
```

Verify direct connection attempts, access to another execution's proxy, rejection before
DNS, cancellation and process-tree shutdown with the actual sandbox on each supported platform. Native tests include
[Linux](../mxc-sandbox/tests/linux.rs) and [Windows](../windows-sandbox/tests/windows.rs).
The [MXC matrix](../mxc-sandbox/tests/network_matrix.rs) and the
[Windows account matrix](../windows-sandbox/tests/network_matrix.rs) exercise IPv4, IPv6,
names, WebSocket ping and pong, TCP and UDP DNS and descendants. The Windows account case also checks listeners.
The DNS fixtures use separate TCP and UDP ports to accommodate Windows port reservations.

On macOS and Linux, set `ASH_DNS_SERVER` to a reachable resolver socket address on port 53
that supports both TCP and UDP. The optional `ASH_PUBLIC_IPV6_HTTP_ENDPOINT` supplies a
public IPv6 HTTP endpoint. The unrestricted control must succeed before the restricted checks.

```sh
cargo build --profile ci-test -p ash-network-proxy --example matrix
ASH_NETWORK_MATRIX_PROBE="$PWD/.build/cargo/ci-test/examples/matrix" \
  just test ash-mxc-sandbox --test network_matrix -- --ignored --exact dns_ipv6_and_host_routes_preserve_the_network_boundary
```

Record the OS, target and native sandbox results separately for macOS, Linux GNU and musl,
and Windows x64 and ARM64. Cross-compilation only checks the platform build. Keep managed
networking disabled on backends that cannot enforce the required isolation.
