import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { isNative } from '../../../../base/common/platform.js';
import { localize } from '../../../../nls.js';
import { AccessibleViewProviderId, AccessibilityVerbositySettingId } from '../../../../platform/accessibility/browser/accessibleView.js';
import { ashCloudPrivateChat, ashCloudSection, ashCloudServer, cloudOrigin } from '../../../../platform/ashCloud/common/ashCloud.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { registerSettingsSection } from '../../../../workbench/contrib/preferences/browser/settingsTreeModels.js';
import type { ManagementFormField, ManagementFormModel } from '../../../../workbench/services/management/common/managementForms.js';
import { cloudCommands } from './ashCloudActions.js';
import { type AshCloudService, IAshCloudService } from './ashCloudService.js';

class AshCloudSettings extends Disposable implements ManagementFormModel {
	readonly categoryId = ashCloudSection;
	readonly groupId = null;
	readonly title = localize('sessions.cloud.connection', 'Server connection');
	readonly description = localize('sessions.cloud.serverDetail', 'Use one HTTPS address for Share, Sites and Files. Leave empty to disable publishing.');
	readonly help = localize('sessions.cloud.help', 'Choose a trusted server or enter its HTTPS address. Trust the server certificate on this device. Share uses per-link keys. Sites and Files require the server admin key.');
	readonly settingIds = [ashCloudServer, ashCloudPrivateChat];
	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;
	private visible = false;
	private busy = false;
	private error = '';
	private admin = false;
	private editingOrigin?: string;
	private discovering = false;
	private servers: string[] = [];

	constructor(
		@IAshCloudService private readonly cloud: AshCloudService,
		@IConfigurationService private readonly configuration: IConfigurationService,
		@ICommandService private readonly commands: ICommandService,
		@IQuickInputService private readonly input: IQuickInputService,
		@IDialogService private readonly dialogs: IDialogService,
	) {
		super();
		this._register(configuration.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(ashCloudServer) && this.visible && !this.busy) void this.refresh();
			if (event.affectsConfiguration(ashCloudPrivateChat)) this.changed.fire();
		}));
	}

	setVisible(visible: boolean): void {
		if (visible === this.visible) return;
		this.visible = visible;
		if (!visible) return;
		void this.refresh();
		if (isNative) void this.discover();
	}

	private async discover(): Promise<void> {
		if (this.discovering) return;
		this.discovering = true;
		this.changed.fire();
		try { this.servers = await this.cloud.discover(); }
		catch { this.servers = []; }
		finally { this.discovering = false; this.changed.fire(); }
	}

	private async refresh(action?: () => Promise<void>): Promise<void> {
		if (this.busy) return;
		this.busy = true;
		this.error = '';
		this.changed.fire();
		try {
			await action?.();
			const origin = this.cloud.origin;
			this.admin = !!origin && await this.cloud.check(origin);
		} catch (error) {
			this.error = toErrorMessage(error);
			this.admin = false;
		} finally {
			this.busy = false;
			this.changed.fire();
		}
	}

	private async connect(address?: string): Promise<void> {
		const value = address ?? await this.input.input({
			title: localize('sessions.cloud.server', 'Ash Cloud server'),
			value: this.cloud.origin, placeHolder: 'https://…',
			validateInput: async text => cloudOrigin(text.trim()) ? undefined : localize('sessions.share.invalidOrigin', 'Enter an HTTPS service origin or an HTTP loopback origin for local testing.'),
		});
		const origin = cloudOrigin(value?.trim());
		if (!origin) return;
		if (origin !== this.cloud.origin && !(await this.dialogs.confirm({
			custom: true, message: localize('sessions.cloud.trust', 'Connect to {0}?', origin),
			detail: localize('sessions.cloud.trustDetail', 'Check this address against the server before connecting. New links, sites and files will go here. Existing content stays on its original server.'),
			primaryButton: localize('sessions.cloud.use', 'Connect'),
		})).confirmed) return;
		await this.refresh(() => this.cloud.select(origin));
	}

	get fields(): readonly ManagementFormField[] {
		const origin = this.cloud.origin;
		const enabled = !this.busy;
		const status = !enabled ? localize('sessions.cloud.checking', 'Checking connection…') : this.error || (!origin
			? localize('sessions.cloud.disconnected', 'No server selected. Start Ash Cloud with --lan on the host device.')
			: !this.admin ? localize('sessions.cloud.shareOnly', 'Share is ready. Add the admin key to publish sites and manage files.')
				: localize('sessions.cloud.ready', 'Connected · Share, Sites and Files are ready.'));
		const fields: ManagementFormField[] = [
			{
				id: 'server', kind: 'action', presentation: 'setting', settingId: ashCloudServer, enabled,
				label: localize('sessions.cloud.server', 'Ash Cloud server'), description: origin ?? this.description,
				actionLabel: localize('sessions.cloud.manual', 'Enter address'), run: () => this.connect(),
			},
			{ id: 'status', kind: 'status', text: status, error: !!this.error },
			{ id: 'check', kind: 'action', hidden: !origin, enabled, label: localize('sessions.cloud.test', 'Test connection'), run: () => this.refresh() },
			{ id: 'disconnect', kind: 'action', hidden: !origin, enabled, label: localize('sessions.cloud.disconnect', 'Disconnect and forget key'), run: () => this.refresh(() => this.cloud.select(undefined)) },
		];
		if (isNative) {
			const scan = localize('sessions.cloud.nearby', 'Local network');
			fields.push({
				id: 'discover', kind: 'action', presentation: 'setting', enabled: !this.discovering && enabled,
				label: scan, actionLabel: localize('sessions.cloud.scan', 'Search again'),
				description: this.discovering ? localize('sessions.cloud.finding', 'Looking for Ash Cloud servers…')
					: this.servers.length ? localize('sessions.cloud.pick', 'Choose a server you recognize.') : localize('sessions.cloud.none', 'No servers found. Check local network access or enter the address manually.'),
				run: () => this.discover(),
			}, {
				id: 'servers', kind: 'list', label: scan, showTitle: false, actionsEnabled: enabled,
				rows: this.servers.map(address => ({
					id: address, label: address, actions: origin === address ? [] : [{
						label: localize('sessions.cloud.use', 'Connect'), ariaLabel: localize('sessions.cloud.trust', 'Connect to {0}?', address),
						run: () => this.connect(address),
					}],
				})),
			});
		}
		fields.push({
			id: 'key', kind: 'secret', enabled: enabled && !!origin, configured: this.admin,
			label: localize('sessions.cloud.key', 'Admin key'),
			ariaLabel: localize('sessions.cloud.enterKey', 'Admin key for {0}', origin ?? 'Ash Cloud'),
			placeholder: localize('sessions.cloud.keyHint', 'Run ash-cloud token on your server'),
			description: this.cloud.temporary ? localize('sessions.cloud.temporary', 'Secure storage is unavailable. The key is kept in memory until this window closes.')
				: localize('sessions.cloud.keyHint', 'Run ash-cloud token on your server'),
			onEdit: () => this.editingOrigin = origin,
			save: async value => {
				if (!origin || origin !== this.editingOrigin) throw new Error(localize('sessions.cloud.keyFormat', 'Enter the 64-character admin key.'));
				await this.cloud.authorize(origin, value);
			},
			afterSave: () => this.refresh(),
			reportError: error => toErrorMessage(error),
		}, {
			id: 'privateChat', kind: 'boolean', settingId: ashCloudPrivateChat, enabled,
			label: localize('sessions.cloud.private', 'Open shared chats only in Ash'), description: localize('sessions.cloud.privateDetail', 'Use the private Ash Cloud listener for chat links. Recipients need Ash and network access.'),
			value: this.configuration.getValue<boolean>(ashCloudPrivateChat),
			setValue: value => this.configuration.updateValue(ashCloudPrivateChat, value, ConfigurationTarget.USER_LOCAL),
		});
		for (const area of ['sites', 'files'] as const) fields.push({
			id: area, kind: 'action', presentation: 'setting', enabled: enabled && !!origin && this.admin,
			label: area === 'sites' ? 'Sites' : 'Files',
			description: area === 'sites' ? localize('sessions.cloud.sitesDetail', 'Publish static sites, switch versions and take sites offline.') : localize('sessions.cloud.filesDetail', 'Upload private files and manage expiring download links.'),
			actionLabel: localize('sessions.cloud.manage', 'Manage'),
			ariaLabel: area === 'sites' ? localize('sessions.cloud.sitesCommand', 'Ash Cloud: Manage Sites') : localize('sessions.cloud.filesCommand', 'Ash Cloud: Manage Files'),
			run: async () => { await this.commands.executeCommand(cloudCommands[area]); await this.refresh(); },
		});
		return fields;
	}
}

registerSettingsSection({
	id: 'ash-cloud-connection', categoryId: ashCloudSection, host: 'sessions', loadOnMount: true,
	model: new SyncDescriptor(AshCloudSettings),
	accessibleViewProviderId: AccessibleViewProviderId.SessionsSettings,
	accessibilityVerbositySettingId: AccessibilityVerbositySettingId.SessionsSettings,
});
