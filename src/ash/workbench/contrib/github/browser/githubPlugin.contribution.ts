import { Lxicon } from '../../../../base/common/lxicons.js';
import { builtInPluginRegistry } from '../../extensions/browser/agentPluginEditor/builtInPluginRegistry.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { IAccountService } from '../../../../platform/accounts/common/accountService.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IGitHubService, type GitHubAccount } from '../../../../platform/github/common/githubService.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IGitHubConnectionService } from '../../../services/accounts/common/gitHubConnectionService.js';
import { getConnectorActionLabel } from '../../chat/browser/aiCustomization/connectorPresentation.js';
import type { PluginAccount } from '../../extensions/browser/agentPluginEditor/pluginConnectors.js';

/** Only the product-account route can sign the current profile out of GitHub. */
class GitHubPluginAccount extends Disposable {
	private accountRequest = 0;
	private action: 'connect' | 'cancel' | 'retry' | GitHubAccount = 'connect';

	constructor(
		private readonly update: (account: PluginAccount) => void,
		@IAccountService private readonly accounts: IAccountService,
		@IGitHubService private readonly github: IGitHubService,
		@IGitHubConnectionService private readonly connection: IGitHubConnectionService,
		@IDialogService private readonly dialogs: IDialogService,
		@INotificationService private readonly notifications: INotificationService,
	) { super(); }

	public watch(): this {
		this._register(this.accounts.onDidChangeAccounts(() => void this.refreshAccount()));
		void this.refreshAccount();
		return this;
	}

	private async refreshAccount(): Promise<void> {
		const request = ++this.accountRequest;
		if (this.connection.isConnecting) {
			this.setAction('cancel', localize({ bundle: 'ash.extensions', key: 'pluginCancel' }, 'Cancel'));
			return;
		}
		const accounts = await this.github.listAccounts().catch(() => undefined);
		if (this.isDisposed || request !== this.accountRequest) { return; }
		const account = accounts?.find(account => account.host === 'github.com');
		if (!accounts || account?.status === 'unavailable') {
			this.setAction('retry', getConnectorActionLabel('retry'));
		} else if (account?.status === 'ready') {
			this.setAction(account, localize({ bundle: 'ash.extensions', key: 'pluginDisconnect' }, 'Disconnect'));
		} else if (account?.status === 'reauthenticationRequired') {
			this.setAction('connect', getConnectorActionLabel('reconnect'));
		} else {
			this.setAction('connect', getConnectorActionLabel('connect'));
		}
	}

	private setAction(action: typeof this.action, label: string): void {
		this.action = action;
		const account = typeof action === 'string' ? undefined : action;
		this.update({
			label, status: account?.login ?? localize({ bundle: 'ash.extensions', key: 'pluginSignInRequired' }, 'Required'),
			avatar: account && /^[1-9]\d*$/u.test(account.id) ? `https://avatars.githubusercontent.com/u/${account.id}?s=40&v=4` : undefined,
			run: () => this.activate(),
		});
	}

	private async activate(): Promise<void> {
		++this.accountRequest;
		try {
			switch (this.action) {
				case 'retry': break;
				case 'cancel': await this.connection.cancel(); break;
				case 'connect': await this.connection.connect(); break;
				default: {
					const account = this.action;
					const review = await this.dialogs.confirm({
						message: localize({ bundle: 'ash.extensions', key: 'pluginDisconnectAccount' }, 'Disconnect {0} from GitHub?', account.login),
						detail: localize({ bundle: 'ash.extensions', key: 'pluginDisconnectScope' }, 'This signs this account out of GitHub across all Ash windows in this profile.'),
						primaryButton: localize({ bundle: 'ash.extensions', key: 'pluginDisconnect' }, 'Disconnect'),
					});
					if (review.confirmed && !this.isDisposed && this.action === account) {
						await this.accounts.logout('github', account.id);
					}
				}
			}
		} catch {
			this.notifications.error(localize({ bundle: 'ash.extensions', key: 'pluginAccountFailed' }, 'Could not update the GitHub connection.'));
		}
		if (!this.isDisposed) { await this.refreshAccount(); }
	}
}

builtInPluginRegistry.register({
	id: 'ash.github',
	registryIds: ['ash.github@ash', 'marketplace.github@ash'],
	icon: Lxicon.github,
	skillSummaries: new Map([['github-workflow', localize({ bundle: 'ash.extensions', key: 'skillGithubWorkflowSummary' }, 'Review GitHub issues, pull requests and CI checks, and make requested changes.')]]),
	account: {
		id: 'github',
		connectorId: 'builtin:ash.github:connector:github',
		mcpServerId: 'builtin:ash.github:mcp:github',
		mcpHint: localize({ bundle: 'ash.extensions', key: 'pluginRemoteMcpUrl' }, 'Public GitHub MCP address for other clients. Ash runs GitHub MCP locally.'),
		bind: (service, update) => service.createInstance(GitHubPluginAccount, update).watch(),
	},
});
