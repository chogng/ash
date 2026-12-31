# GitHub authentication

The desktop app uses the profile-scoped `authentication.github` provider for GitHub.com and GitHub Enterprise. [Account authentication](src/auth.rs) owns browser sign-in, personal access token verification, grant validity, refresh and logout. The [GitHub API extension](../github/README.md) consumes a grant bound to a host and account.

## Account lifetime

The provider restores accounts from `provider/github/accounts` and migrates the legacy `provider/github/current/oauth` entry on first read. A grant becomes invalid when its credential changes or the account signs out. Account selection belongs to the window. Login completion goes to the initiating connection and other windows receive updated account metadata. Closing a window cancels its own pending login. Disabling the provider stops the process and preserves stored accounts.

## Connector authorization

[Connector OAuth](src/connector.rs) shares the authentication process and HTTP helpers. Brokered PKCE and device grants retain their own client IDs, scopes and versioned credentials. They never sign in a desktop account. Connector invocations can only use the endpoints needed for the current step and cannot read the account secret store.

The [connector service](../../docs/connectors.md#oauth-连接) owns callback validation, polling, connection generations and storage of opaque credentials. The browser flow keeps the confidential client secret at the broker. Device connections support local disconnect only. The host never sends credentials to the renderer.

See [broker deployment](../../services/github-auth/README.md) for account configuration.
