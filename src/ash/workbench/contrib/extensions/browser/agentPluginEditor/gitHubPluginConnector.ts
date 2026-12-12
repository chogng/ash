import { addDisposableListener, h } from '../../../../../base/browser/dom.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { appendIcon } from '../../../../../base/browser/ui/lxicons/lxicon.js';
import { RunOnceScheduler } from '../../../../../base/common/async.js';
import { Disposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { localize } from '../../../../../nls.js';
import { IAccountService } from '../../../../../platform/accounts/common/accountService.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { IConnectorService } from '../../../../../platform/connectors/common/connectorService.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import type { ExtensionsBuiltInProvider } from '../../../../../platform/extensionManagement/common/extensionManagementService.js';
import { IGitHubService, type GitHubAccount } from '../../../../../platform/github/common/githubService.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { defaultButtonStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { IGitHubConnectionService } from '../../../../services/accounts/common/gitHubConnectionService.js';
import { ILanguageModelToolsService } from '../../../chat/common/tools/languageModelToolsService.js';
import { describeConnectorState, promptConnectorApiToken } from '../extensionsActions.js';
import type { BuiltInPluginConnector } from './agentPluginItems.js';

/** The host selects one sign-in route for the entire plugin, including when signed out. */
export class GitHubPluginConnector extends Disposable {
	private readonly button: Button;
	private accountRequest = 0;
	private readonly signIn: HTMLElement;
	private readonly avatarListener = this._register(new MutableDisposable());
	private action: 'connect' | 'cancel' | 'retry' | GitHubAccount = 'connect';

	constructor(
		parent: HTMLElement, connector: BuiltInPluginConnector, provider: Pick<ExtensionsBuiltInProvider, 'enabled' | 'connectorId'>,
		@IConnectorService private readonly connectors: IConnectorService,
		@IAccountService private readonly accounts: IAccountService,
		@IGitHubService private readonly github: IGitHubService,
		@IGitHubConnectionService private readonly connection: IGitHubConnectionService,
		@IDialogService private readonly dialogs: IDialogService,
		@ILanguageModelToolsService private readonly tools: ILanguageModelToolsService,
		@IClipboardService private readonly clipboard: IClipboardService,
		@INotificationService private readonly notifications: INotificationService,
	) {
		super();
		const doc = parent.ownerDocument;
		const section = h(doc, 'section', { className: 'extension-plugin-connectors' });
		const card = h(doc, 'div', { className: 'extension-connector' });
		const row = h(doc, 'div', { className: 'extension-connector-row' });
		const details = h(doc, 'dl');
		section.append(h(doc, 'h2', localize({ bundle: 'ash.extensions', key: 'pluginConnectors' }, 'Connectors')), card);
		card.append(row, details);
		parent.append(section);
		this._register(toDisposable(() => section.remove()));

		appendIcon(Lxicon.github, row);
		row.append(h(doc, 'span', { className: 'extension-connector-name' }, 'GitHub'));
		this.button = this._register(new Button(row, {
			...defaultButtonStyles, presentation: 'secondary', size: 'small', enabled: false,
			label: localize({ bundle: 'ash.extensions', key: 'mcpConnect' }, 'Connect'),
		}));
		const toggleLabel = localize({ bundle: 'ash.extensions', key: 'pluginConnectorDetails' }, '{0} connector details', 'GitHub');
		const toggle = this._register(new Button(row, {
			...defaultButtonStyles, iconOnly: true, icon: Lxicon.chevronDownCompact, label: toggleLabel, title: toggleLabel,
		}));
		toggle.element.setAttribute('aria-expanded', 'true');
		this._register(toggle.onDidClick(() => {
			details.hidden = !details.hidden;
			toggle.element.setAttribute('aria-expanded', String(!details.hidden));
			toggle.icon = details.hidden ? Lxicon.chevronRightCompact : Lxicon.chevronDownCompact;
		}));

		this._register(addDisposableListener(row, 'click', event => {
			const path = event.composedPath();
			if (!path.includes(this.button.element) && !path.includes(toggle.element)) {
				toggle.element.click();
			}
		}));

		this.signIn = h(doc, 'dd', { className: 'extension-connector-account', attributes: { 'aria-live': 'polite' } });
		if (provider.connectorId === undefined) {
			this.addAddress(details, connector.url,
				localize({ bundle: 'ash.extensions', key: 'pluginConnectorUrl' }, 'Connector URL'),
				localize({ bundle: 'ash.extensions', key: 'pluginCopyUrl' }, 'Copy connector URL'));
		}
		const mcp = connector.mcp;
		if (mcp && (provider.connectorId === undefined || provider.connectorId === mcp.connectorId)) {
			this.addAddress(details, mcp.url,
				localize({ bundle: 'ash.extensions', key: 'pluginMcpUrl' }, 'MCP URL'),
				localize({ bundle: 'ash.extensions', key: 'pluginCopyMcpUrl' }, 'Copy MCP URL'),
				provider.connectorId === undefined
					? localize({ bundle: 'ash.extensions', key: 'pluginRemoteMcpUrl' }, 'Public GitHub MCP address for other clients. Ash runs GitHub MCP locally.')
					: undefined);
		}
		const names = h(doc, 'dd', { className: 'extension-connector-tools' });
		details.append(
			h(doc, 'dt', localize({ bundle: 'ash.extensions', key: 'mcpToolsHeading' }, 'Tools')), names,
			h(doc, 'dt', localize({ bundle: 'ash.extensions', key: 'pluginSignIn' }, 'Sign-in')),
			this.signIn,
		);
		if (provider.enabled) {
			this.showTools(names, connector.toolSet);
		} else {
			names.textContent = localize({ bundle: 'ash.extensions', key: 'pluginToolsDisabled' }, 'Enable the plugin to use its tools.');
		}

		if (provider.connectorId === undefined) {
			this._register(this.button.onDidClick(() => void this.activate()));
			this._register(accounts.onDidChangeAccounts(() => void this.refreshAccount()));
			void this.refreshAccount();
		} else {
			this.signIn.textContent = localize({ bundle: 'ash.extensions', key: 'mcpUnavailable' }, 'Unavailable');
			if (provider.enabled && provider.connectorId === mcp?.connectorId) { void this.showCatalogConnection(provider.connectorId); }
		}
	}

	// The editor replaces the panel on connector changes. Bind each action to its catalog revision.
	private async showCatalogConnection(id: string): Promise<void> {
		const catalog = await this.connectors.list().catch(() => undefined);
		if (this.isDisposed) { return; }
		const connector = catalog?.connectors.find(item => item.id === id && item.mcpDeclarationId);
		if (!catalog || !connector) { return; }
		const connected = connector.state.status === 'connected';
		this.signIn.textContent = describeConnectorState(connector.state, connector.enabled);
		if (!connected && !connector.canConnectOAuth && !connector.canConnectApiToken) { return; }
		this.button.label = connected && connector.enabled
			? localize({ bundle: 'ash.extensions', key: 'mcpDisconnect' }, 'Disconnect')
			: !connected && !connector.canConnectOAuth
				? localize({ bundle: 'ash.extensions', key: 'connectorConnectToken' }, 'Connect with API token')
				: localize({ bundle: 'ash.extensions', key: 'mcpConnect' }, 'Connect');
		this.button.enabled = true;
		this._register(this.button.onDidClick(async () => {
			this.button.enabled = false;
			try {
				if (connected) {
					await this.connectors.setEnabled(connector, catalog.generation, !connector.enabled);
				} else if (connector.canConnectOAuth) {
					await this.connectors.connectOAuth(connector, catalog.generation);
				} else {
					const token = await promptConnectorApiToken(this.dialogs, connector.displayName);
					if (token && !this.isDisposed) { await this.connectors.connectApiToken(connector, catalog.generation, token); }
				}
			} catch (error) {
				this.notifications.error(error instanceof Error ? error : String(error));
			} finally {
				if (!this.isDisposed) { this.button.enabled = true; }
			}
		}));
	}

	private showTools(container: HTMLElement, toolSet: string): void {
		const unavailable = localize({ bundle: 'ash.extensions', key: 'pluginToolsUnavailable' }, 'Tools unavailable');
		if (!this.tools.isAvailable) { container.textContent = unavailable; return; }
		container.textContent = localize({ bundle: 'ash.extensions', key: 'pluginToolsLoading' }, 'Loading tools…');
		const doc = container.ownerDocument;
		const count = h(doc, 'span');
		const summary = h(doc, 'summary', count);
		appendIcon(Lxicon.chevronRightCompact, summary);
		const list = h(doc, 'div');
		const details = h(doc, 'details', summary, list);
		const render = () => {
			const set = [...this.tools.toolSets.get()].find(set => set.kind === 'capability' && set.id === toolSet);
			const names = set ? [...set.getTools()].map(tool => tool.id) : [];
			if (!names.length) { container.textContent = unavailable; return; }
			count.textContent = names.length === 1
				? localize({ bundle: 'ash.extensions', key: 'pluginToolCountOne' }, '{0} tool', names.length)
				: localize({ bundle: 'ash.extensions', key: 'pluginToolCount' }, '{0} tools', names.length);
			list.textContent = names.sort().join(', ');
			if (details.parentElement !== container) { container.replaceChildren(details); }
		};
		this._register(this.tools.onDidChangeTools(render));
		void this.tools.refresh().catch(() => { if (!this.isDisposed) { container.textContent = unavailable; } });
	}

	private addAddress(details: HTMLElement, url: string, heading: string, label: string, hint?: string): void {
		const doc = details.ownerDocument;
		const parent = h(doc, 'dd', { className: 'extension-connector-address' });
		const address = h(doc, 'span', url);
		if (hint) {
			address.title = hint;
			address.setAttribute('aria-description', hint);
		}
		parent.append(address);
		details.append(h(doc, 'dt', heading), parent);
		const copy = this._register(new Button(parent, {
			...defaultButtonStyles, iconOnly: true, icon: Lxicon.copy, label, title: label,
		}));
		const reset = this._register(new RunOnceScheduler(() => {
			copy.icon = Lxicon.copy;
			copy.label = label;
			copy.setTitle(label);
		}, 1800));
		this._register(copy.onDidClick(async () => {
			try {
				await this.clipboard.writeText(url);
				if (this.isDisposed) { return; }
				const copied = localize({ bundle: 'ash.extensions', key: 'pluginUrlCopied' }, '{0} copied', heading);
				copy.icon = Lxicon.check;
				copy.label = copied;
				copy.setTitle(copied);
				reset.schedule();
			} catch {
				this.notifications.error(localize({ bundle: 'ash.extensions', key: 'pluginCopyFailed' }, 'Could not copy {0}.', heading));
			}
		}));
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
			this.setAction('retry', localize({ bundle: 'ash.extensions', key: 'pluginRetry' }, 'Retry'));
		} else if (account?.status === 'ready') {
			this.setAction(account, localize({ bundle: 'ash.extensions', key: 'pluginDisconnect' }, 'Disconnect'));
		} else if (account?.status === 'reauthenticationRequired') {
			this.setAction('connect', localize({ bundle: 'ash.extensions', key: 'pluginReconnect' }, 'Reconnect'));
		} else {
			this.setAction('connect', localize({ bundle: 'ash.extensions', key: 'mcpConnect' }, 'Connect'));
		}
	}

	private setAction(action: typeof this.action, label: string): void {
		if (typeof action === 'string' || typeof this.action === 'string' || action.id !== this.action.id || action.login !== this.action.login) {
			this.avatarListener.clear();
			this.signIn.textContent = typeof action === 'string' ? localize({ bundle: 'ash.extensions', key: 'pluginSignInRequired' }, 'Required') : action.login;
			if (typeof action !== 'string' && /^[1-9]\d*$/u.test(action.id)) {
				const avatar = h(this.signIn.ownerDocument, 'img', { attributes: { alt: '', referrerpolicy: 'no-referrer', crossorigin: 'anonymous' } });
				this.avatarListener.value = addDisposableListener(avatar, 'error', () => avatar.remove());
				avatar.src = `https://avatars.githubusercontent.com/u/${action.id}?s=40&v=4`;
				this.signIn.prepend(avatar);
			}
		}
		this.action = action;
		this.button.label = label;
		this.button.enabled = true;
	}

	private async activate(): Promise<void> {
		++this.accountRequest;
		this.button.enabled = false;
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
