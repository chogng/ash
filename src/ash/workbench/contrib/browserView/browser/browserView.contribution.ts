import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { AccessibleViewProviderId, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { IBrowserPasswordService, type BrowserPasswordState, type BrowserSavedPassword } from '../../../../platform/browserView/common/browserPasswordService.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { registerManagementSection } from '../../../services/management/browser/managementSections.js';
import type { ManagementFormField, ManagementFormListRow, ManagementFormModel } from '../../../services/management/common/managementForms.js';
import { BrowserDownloadDirectorySetting, BrowserDownloadAskSetting } from '../../../../platform/browserView/common/browserDownloads.js';
import { posix, win32 } from '../../../../base/common/path.js';
import { isWindows } from '../../../../base/common/platform.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { ConfigurationScope, Extensions, type IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { localize } from '../../../../nls.js';
import { BROWSER_SEARCH_NONE, BrowserSearchEngineId, BrowserSearchEngineSettingId } from '../common/browserSearch.js';
import { BrowserCDPSettingId, BrowserChatToolsSettingId, BrowserOpenLocalhostLinksSettingId, BrowserOpenLinksSettingId } from '../../../../platform/browserView/common/browserView.js';
import { BrowserNewTabPlacementSettingId, type BrowserNewTabPlacement } from '../common/browserView.js';

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: BrowserSearchEngineSettingId, defaultValue: BROWSER_SEARCH_NONE,
	parse: value => {
		if (typeof value !== 'string' || (value !== BROWSER_SEARCH_NONE && !Object.values(BrowserSearchEngineId).includes(value as BrowserSearchEngineId))) { throw new TypeError('Invalid browser search engine'); }
		return value;
	},
	setting: {
		valueType: 'select',
		options: [
			{ value: BROWSER_SEARCH_NONE, get label() { return localize({ bundle: 'ash.workbench', key: 'browser.searchDisabled' }, 'Search disabled'); } },
			...Object.values(BrowserSearchEngineId).map(value => ({ value, label: value })),
		],
		get title() { return localize({ bundle: 'ash.workbench', key: 'browser.searchEngine' }, 'Browser search engine'); },
		get description() { return localize({ bundle: 'ash.workbench', key: 'browser.searchEngineDescription' }, 'Use none to disable address bar search, or choose bing, google, yahoo or duckduckgo.'); },
	},
});

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: BrowserChatToolsSettingId, defaultValue: true, scope: ConfigurationScope.WINDOW,
	parse: value => { if (typeof value !== 'boolean') { throw new TypeError('Invalid browser tools preference'); } return value; },
	setting: {
		valueType: 'boolean',
		get title() { return localize({ bundle: 'ash.workbench', key: 'browser.chatToolsSetting' }, 'Allow Agent browser tools'); },
		get description() { return localize({ bundle: 'ash.workbench', key: 'browser.chatToolsDescription' }, 'Allow agents to open, observe and interact with isolated browser pages. Turning this off cancels browser operations, closes Agent pages and revokes shared page access.'); },
	},
});
Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: BrowserCDPSettingId, defaultValue: false, scope: ConfigurationScope.APPLICATION,
	parse: value => { if (typeof value !== 'boolean') { throw new TypeError('Invalid CDP preference'); } return value; },
	setting: {
		valueType: 'boolean',
		get title() { return localize({ bundle: 'ash.workbench', key: 'browser.cdpSetting' }, 'Allow advanced browser control (CDP)'); },
		get description() { return localize({ bundle: 'ash.workbench', key: 'browser.cdpDescription' }, 'Allow agents to send reviewed Chrome DevTools Protocol commands to isolated Agent pages. File uploads require the task’s file permissions; direct host filesystem access is blocked. Turning this off releases CDP connections and temporary contexts.'); },
	},
});
Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration({
	key: BrowserOpenLocalhostLinksSettingId, defaultValue: false, agentsWindow: { default: true }, scope: ConfigurationScope.WINDOW,
	parse: value => { if (typeof value !== 'boolean') { throw new TypeError('Invalid localhost link preference'); } return value; },
	setting: {
		valueType: 'boolean',
		get title() { return localize({ bundle: 'ash.workbench', key: 'browser.localLinksSetting' }, 'Open localhost links in Browser'); },
		get description() { return localize({ bundle: 'ash.workbench', key: 'browser.localLinksDescription' }, 'Open localhost links (such as localhost, 127.0.0.1 and [::1]) and all-interfaces links (such as 0.0.0.0 and [::]) from Chat, terminals and other sources in the integrated browser. When disabled, these links open in the system browser by default.'); },
	},
});
Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration<BrowserNewTabPlacement>({
	key: BrowserNewTabPlacementSettingId, defaultValue: 'activeGroup', agentsWindow: { default: 'activeGroup', readOnly: true }, scope: ConfigurationScope.WINDOW,
	parse: value => {
		if (value === 'activeGroup' || value === 'sideGroup' || value === 'window') return value;
		throw new TypeError('Invalid browser tab placement');
	},
	setting: {
		valueType: 'select',
		get title() { return localize({ bundle: 'ash.workbench', key: 'browser.tabPlacement' }, 'New browser tab placement'); },
		get description() { return localize({ bundle: 'ash.workbench', key: 'browser.tabPlacementDescription' }, 'Choose where new browser tabs open in the IDE. The side group and separate window are reserved for browser tabs.'); },
		options: [
			{ value: 'activeGroup', get label() { return localize({ bundle: 'ash.workbench', key: 'browser.tabPlacementActive' }, 'Active Editor Group'); } },
			{ value: 'sideGroup', get label() { return localize({ bundle: 'ash.workbench', key: 'browser.tabPlacementSide' }, 'Browser Group to the Side'); } },
			{ value: 'window', get label() { return localize({ bundle: 'ash.workbench', key: 'browser.tabPlacementWindow' }, 'Separate Browser Window'); } },
		],
	},
});

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration<'ash' | 'system'>({
	key: BrowserOpenLinksSettingId, defaultValue: 'system', agentsWindow: { default: 'ash' }, scope: ConfigurationScope.APPLICATION,
	schema: { type: 'string', enum: ['ash', 'system'] },
	parse: value => {
		if (value === 'ash' || value === 'system') return value;
		throw new TypeError('Invalid web link destination');
	},
	setting: {
		valueType: 'select',
		get title() { return localize({ bundle: 'ash', key: 'sessions.browser.webDestination' }, 'Web URL and link opening location'); },
		get description() { return localize({ bundle: 'ash', key: 'sessions.browser.webDestination.description' }, 'Choose where web URLs and links open. Local development sites use their own setting.'); },
		options: [
			{ value: 'ash', label: 'Ash' },
			{ value: 'system', get label() { return localize({ bundle: 'ash', key: 'sessions.browser.systemDestination' }, 'Default browser'); } },
		],
	},
});

Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration<string>({
	key: BrowserDownloadDirectorySetting, defaultValue: '', scope: ConfigurationScope.APPLICATION,
	parse: value => {
		if (typeof value !== 'string' || value.includes('\0') || value && !(isWindows ? win32 : posix).isAbsolute(value)) throw new TypeError('Invalid browser download directory');
		return value;
	},
	setting: {
		valueType: 'text', placeholder: '',
		get title() { return localize({ bundle: 'ash', key: 'downloads.location' }, 'Download location'); },
		get description() { return localize({ bundle: 'ash', key: 'downloads.location.description' }, 'Save downloaded files in this folder. Leave empty to use the system Downloads folder.'); },
	},
});
Registry.as<IConfigurationRegistry>(Extensions.Configuration).registerConfiguration<boolean>({
	key: BrowserDownloadAskSetting, defaultValue: true, scope: ConfigurationScope.APPLICATION,
	parse: value => { if (typeof value !== 'boolean') throw new TypeError('Invalid browser download prompt preference'); return value; },
	setting: {
		valueType: 'boolean',
		get title() { return localize({ bundle: 'ash', key: 'downloads.ask' }, 'Ask where to save each file before downloading'); },
		get description() { return localize({ bundle: 'ash', key: 'downloads.ask.description' }, 'Choose a save location for each download.'); },
	},
});

/** Supplies account metadata and confirmed mutations to the shared settings section. */
class BrowserPasswords extends Disposable implements ManagementFormModel {
	readonly categoryId = 'browser';
	readonly itemId = 'browser.savedPasswords';
	readonly groupId = 'browser.passwords';
	readonly hideInnerTitle = true;
	readonly keywords = ['password', 'autofill', 'login', 'credentials'];
	readonly title = localize('browser.passwords.title', 'Saved website passwords');
	readonly description = localize('browser.passwords.description', 'Manage encrypted website logins on this device. Accounts are isolated by browser storage session. Password values are never displayed here.');
	readonly help = localize('browser.passwords.help', 'Saved website passwords\nUse Search saved accounts to filter sites and usernames. Tab reaches Refresh, Delete all, and each account’s Edit and Delete buttons. Editing requires entering a new password; existing passwords are never shown. Escape cancels dialogs. Saved accounts use system encryption and are isolated by browser storage session. The save and autofill switches are in this Browser settings page. Autofill requires interaction with a visible same-origin login form or SPA panel. Username-first login can continue within this page and origin for two minutes. Verification codes are never filled. Agent and ephemeral sessions do not use saved accounts.');
	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;
	private state: BrowserPasswordState = { available: false, entries: [], corrupted: 0 };
	private rows: readonly ManagementFormListRow[] = [];
	private query = '';
	private status = '';
	private visible = false;
	private revision = 0;

	constructor(
		@IBrowserPasswordService private readonly passwords: IBrowserPasswordService,
		@IDialogService private readonly dialogs: IDialogService,
	) {
		super();
		this._register(passwords.onDidChange(() => { if (this.visible) { void this.load(); } }));
	}

	get fields(): readonly ManagementFormField[] {
		const search = localize('browser.passwords.search', 'Search saved accounts');
		return [
			{
				id: 'search', kind: 'text', label: search, value: this.query, placeholder: '', enabled: true, setValue: value => {
					this.query = value;
					this.updateRows();
					this.changed.fire();
				}
			},
			{ id: 'refresh', kind: 'action', label: localize('browser.passwords.refresh', 'Refresh saved passwords'), enabled: true, run: () => this.load() },
			{
				id: 'clear', kind: 'action', label: localize('browser.passwords.clear', 'Delete all saved website passwords'), enabled: true, run: () => this.perform(async () => {
					const result = await this.dialogs.confirm({
						message: localize('browser.passwords.clearConfirm', 'Delete all saved website passwords on this device?'),
						detail: localize('browser.passwords.clearDetail', 'This removes accounts from all browser storage sessions. HTTP and proxy authentication credentials are separate.'),
					});
					if (result.confirmed) await this.passwords.clear();
					return result.confirmed;
				})
			},
			{ id: 'status', kind: 'status', text: this.status },
			{ id: 'accounts', kind: 'list', label: this.title, rows: this.rows },
		];
	}

	setVisible(visible: boolean): void {
		if (this.visible === visible) return;
		this.visible = visible;
		this.revision++;
		if (visible) void this.load();
	}

	private async load(): Promise<void> {
		const revision = ++this.revision;
		try {
			const state = await this.passwords.readState();
			if (this.isDisposed || !this.visible || revision !== this.revision) return;
			this.state = state;
			this.status = !state.available ? localize('browser.passwords.unavailable', 'Website password storage requires Desktop and available system encryption.')
				: state.corrupted ? localize('browser.passwords.corrupted', '{0} saved accounts. {1} encrypted records could not be read and have been preserved.', state.entries.length, state.corrupted)
					: localize('browser.passwords.count', '{0} saved accounts.', state.entries.length);
			this.updateRows();
			this.changed.fire();
		} catch {
			if (revision === this.revision) this.showFailure();
		}
	}

	private updateRows(): void {
		const filter = this.query.toLowerCase();
		this.rows = this.state.entries.filter(entry => `${entry.origin} ${entry.username}`.toLowerCase().includes(filter)).map(entry => ({
			label: `${entry.origin} · ${entry.username} · ${entry.scope === 'global' ? localize('browser.passwords.global', 'Global') : localize('browser.passwords.workspace', 'Workspace')}`,
			actions: [{
				label: localize('browser.passwords.edit', 'Edit'),
				ariaLabel: localize('browser.passwords.editAccount', 'Edit account {0} on {1}', entry.username, entry.origin),
				run: () => this.perform(() => this.edit(entry)),
			}, {
				label: localize('browser.passwords.delete', 'Delete'),
				ariaLabel: localize('browser.passwords.deleteAccount', 'Delete account {0} on {1}', entry.username, entry.origin),
				run: () => this.perform(async () => {
					const result = await this.dialogs.confirm({
						message: localize('browser.passwords.deleteConfirm', 'Delete the saved account {0} on {1}?', entry.username, entry.origin),
					});
					if (result.confirmed) await this.passwords.delete(entry.id);
					return result.confirmed;
				}),
			}],
		}));
	}

	private async edit(entry: BrowserSavedPassword): Promise<boolean> {
		const result = await this.dialogs.input({
			title: localize('browser.passwords.editTitle', 'Edit saved website account'),
			message: entry.origin,
			inputs: [
				{ placeholder: localize({ bundle: 'ash.workbench', key: 'browser.auth.username' }, 'Username'), value: entry.username },
				{ type: 'password', placeholder: localize('browser.passwords.newPassword', 'New password') },
			],
		});
		if (!result.confirmed) return false;
		const [username, password] = result.values ?? [];
		if (!username || !password) {
			this.status = localize('browser.passwords.required', 'Enter a username and a new password.');
			this.changed.fire();
			return false;
		}
		await this.passwords.update(entry.id, username, password);
		return true;
	}

	private async perform(run: () => Promise<boolean>): Promise<void> {
		try {
			if (await run() && this.visible && !this.isDisposed) await this.load();
		} catch {
			this.showFailure();
		}
	}

	private showFailure(): void {
		if (this.isDisposed || !this.visible) return;
		this.status = localize('browser.passwords.failed', 'Could not access saved website passwords. Check system encryption and retry.');
		this.changed.fire();
	}
}

registerManagementSection({
	id: 'browser.savedPasswords',
	categoryId: 'browser',
	host: 'workbench',
	model: new SyncDescriptor(BrowserPasswords),
	accessibleViewProviderId: AccessibleViewProviderId.Browser,
	accessibilityVerbositySettingId: AccessibilityVerbositySettingId.Browser,
});
