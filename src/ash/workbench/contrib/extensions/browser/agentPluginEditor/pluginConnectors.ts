import { addDisposableListener, h } from '../../../../../base/browser/dom.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { appendIcon } from '../../../../../base/browser/ui/lxicons/lxicon.js';
import { status as announceStatus } from '../../../../../base/browser/ui/aria/aria.js';
import { Action } from '../../../../../base/common/actions.js';
import { Disposable, type IDisposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import type { Icon } from '../../../../../base/common/icon.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { localize } from '../../../../../nls.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { type ConnectorView, IConnectorService } from '../../../../../platform/connectors/common/connectorService.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { defaultButtonStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { CopyActionViewItem } from '../../../chat/browser/widget/copyActionViewItem.js';
import { ILanguageModelToolsService } from '../../../chat/common/tools/languageModelToolsService.js';
import { describeConnectorState, promptConnectorAuthorization, promptConnectorApiToken } from '../extensionsActions.js';

export interface PluginAccount {
	readonly status: string;
	readonly label: string;
	readonly avatar?: string;
	readonly run?: () => Promise<void>;
}

type PluginToolSource = { readonly kind: 'capability' | 'mcp'; readonly id: string; };

export interface PluginConnector {
	readonly name: string;
	readonly icon: Icon;
	readonly url?: string;
	readonly mcpUrl?: string;
	readonly mcpHint?: string;
	readonly tools?: PluginToolSource;
	readonly enabled: boolean;
	readonly account?:
	| { readonly kind: 'catalog'; readonly connector: ConnectorView; readonly generation: number; }
	| ({ readonly kind: 'local'; } & PluginAccount)
	| { readonly kind: 'provider'; bind(update: (account: PluginAccount) => void): IDisposable; };
}

/** All connections in one plugin overview share a heading and the lifetime of the current detail snapshot. */
export class PluginConnectors extends Disposable {
	constructor(
		@IConnectorService private readonly connectors: IConnectorService,
		@IDialogService private readonly dialogs: IDialogService,
		@ILanguageModelToolsService private readonly tools: ILanguageModelToolsService,
		@IClipboardService private readonly clipboard: IClipboardService,
		@INotificationService private readonly notifications: INotificationService,
	) { super(); }

	public mount(parent: HTMLElement, items: readonly PluginConnector[]): this {
		const doc = parent.ownerDocument;
		const section = h(doc, 'section', { className: 'extension-plugin-connectors' });
		section.append(h(doc, 'h2', localize({ bundle: 'ash.extensions', key: 'pluginConnectors' }, 'Connectors')));
		this._register(toDisposable(() => section.remove()));
		for (const item of items) { this.addCard(section, item); }
		parent.append(section);
		return this;
	}

	private addCard(section: HTMLElement, item: PluginConnector): void {
		const doc = section.ownerDocument;
		const card = h(doc, 'div', { className: 'extension-connector' });
		const row = h(doc, 'div', { className: 'extension-connector-row' });
		const details = h(doc, 'dl');
		card.append(row, details);
		section.append(card);
		appendIcon(item.icon, row);
		row.append(h(doc, 'span', { className: 'extension-connector-name' }, item.name));
		const button = this._register(new Button(row, {
			...defaultButtonStyles, presentation: 'secondary', size: 'small', enabled: false,
			label: localize({ bundle: 'ash.extensions', key: 'mcpConnect' }, 'Connect'),
		}));
		const toggleLabel = localize({ bundle: 'ash.extensions', key: 'pluginConnectorDetails' }, '{0} connector details', item.name);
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
			if (!path.includes(button.element) && !path.includes(toggle.element)) {
				toggle.element.click();
			}
		}));

		if (item.url) {
			this.addAddress(details, item.url,
				localize({ bundle: 'ash.extensions', key: 'pluginConnectorUrl' }, 'Connector URL'),
				localize({ bundle: 'ash.extensions', key: 'pluginCopyUrl' }, 'Copy connector URL'));
		}
		if (item.mcpUrl) {
			this.addAddress(details, item.mcpUrl,
				localize({ bundle: 'ash.extensions', key: 'pluginMcpUrl' }, 'MCP URL'),
				localize({ bundle: 'ash.extensions', key: 'pluginCopyMcpUrl' }, 'Copy MCP URL'), item.mcpHint);
		}
		if (item.tools) {
			const names = h(doc, 'dd', { className: 'extension-connector-tools' });
			details.append(h(doc, 'dt', localize({ bundle: 'ash.extensions', key: 'mcpToolsHeading' }, 'Tools')), names);
			if (item.enabled) {
				this.showTools(names, item.tools);
			} else {
				names.textContent = localize({ bundle: 'ash.extensions', key: 'pluginToolsDisabled' }, 'Enable the plugin to use its tools.');
			}
		}
		const signIn = h(doc, 'dd', { className: 'extension-connector-account', attributes: { 'aria-live': 'polite' } });
		const heading = item.account?.kind === 'local' ? localize({ bundle: 'ash.extensions', key: 'mcpState' }, 'Status')
			: localize({ bundle: 'ash.extensions', key: 'pluginSignIn' }, 'Sign-in');
		details.append(h(doc, 'dt', heading), signIn);
		signIn.textContent = localize({ bundle: 'ash.extensions', key: 'mcpUnavailable' }, 'Unavailable');
		const avatarListener = this._register(new MutableDisposable());
		let action: PluginAccount['run'];
		const update = (account: PluginAccount) => {
			avatarListener.clear();
			signIn.textContent = account.status;
			if (account.avatar) {
				const avatar = h(doc, 'img', { attributes: { alt: '', referrerpolicy: 'no-referrer', crossorigin: 'anonymous' } });
				avatarListener.value = addDisposableListener(avatar, 'error', () => avatar.remove());
				avatar.src = account.avatar;
				signIn.prepend(avatar);
			}
			action = account.run;
			button.label = account.label;
			button.enabled = !!action;
		};
		this._register(button.onDidClick(async () => {
			if (!action) { return; }
			button.enabled = false;
			try { await action(); }
			catch (error) {
				if (!this.isDisposed) { this.notifications.error(error instanceof Error ? error : String(error)); }
			} finally {
				if (!this.isDisposed) { button.enabled = !!action; }
			}
		}));
		if (item.account?.kind === 'provider') {
			this._register(item.account.bind(update));
		} else if (item.account?.kind === 'local') {
			update({ ...item.account, run: item.enabled ? item.account.run : undefined });
		} else if (item.account && item.enabled) {
			update(this.catalogAccount(item.account.connector, item.account.generation));
		}
	}

	// The detail provider replaces the card when the catalog changes. Actions retain the displayed revision.
	private catalogAccount(connector: ConnectorView, generation: number): PluginAccount {
		const status = describeConnectorState(connector.state, connector.enabled);
		const connect = localize({ bundle: 'ash.extensions', key: 'mcpConnect' }, 'Connect');
		if (connector.state.status === 'connected') {
			return {
				status, label: connector.enabled ? localize({ bundle: 'ash.extensions', key: 'mcpDisconnect' }, 'Disconnect') : connect,
				run: () => this.connectors.setEnabled(connector, generation, !connector.enabled),
			};
		}
		if (!connector.canConnectOAuth && !connector.canConnectApiToken) { return { status, label: connect }; }
		return {
			status, label: connector.canConnectOAuth ? connect : localize({ bundle: 'ash.extensions', key: 'connectorConnectToken' }, 'Connect with API token'),
			run: async () => {
				if (connector.canConnectOAuth && connector.canConnectApiToken) {
					const method = await promptConnectorAuthorization(this.dialogs, connector);
					if (!method || this.isDisposed) { return; }
					if (method === 'oauth') { return this.connectors.connectOAuth(connector, generation); }
				} else if (connector.canConnectOAuth) {
					await this.connectors.connectOAuth(connector, generation);
					return;
				}
				const token = await promptConnectorApiToken(this.dialogs, connector.displayName);
				if (token && !this.isDisposed) { await this.connectors.connectApiToken(connector, generation, token); }
			},
		};
	}

	private showTools(container: HTMLElement, source: PluginToolSource): void {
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
			const set = [...this.tools.toolSets.get()].find(set => source.kind === 'capability'
				? set.kind === 'capability' && set.id === source.id
				: set.kind === 'source' && set.source === 'mcp' && set.sourceId === source.id);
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
		const action = this._register(new Action('plugin.copyAddress', label));
		action.icon = Lxicon.copy;
		action.tooltip = localize({ bundle: 'ash.extensions', key: 'pluginCopyAddress' }, 'Copy');
		const copy = this._register(new CopyActionViewItem(action, { iconOnly: true, buttonStyles: defaultButtonStyles }, () => ({
			run: () => this.clipboard.writeText(url),
			onSuccess: () => announceStatus(localize({ bundle: 'ash.extensions', key: 'pluginUrlCopied' }, '{0} copied', heading)),
			onError: () => this.notifications.error(localize({ bundle: 'ash.extensions', key: 'pluginCopyFailed' }, 'Could not copy {0}.', heading)),
		})));
		copy.render(parent);
	}
}
