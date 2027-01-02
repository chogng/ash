import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { CloudPrivateChatSettingId, CloudServerSettingId, CloudSettingsSectionId, isPairingOrigin, pairingCode, parseCloudServerOrigin } from '../../../../platform/cloud/common/cloud.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import type { ManagementFormField, ManagementFormModel } from '../../../../workbench/services/management/common/managementForms.js';
import { ICloudService } from '../../../services/cloud/browser/cloud.js';
import { cloudCommands } from './cloud.js';
import { scanPairingInvite } from './cloudPairingScanner.js';

export class CloudSettings extends Disposable implements ManagementFormModel {
	readonly categoryId = CloudSettingsSectionId;
	readonly groupId = null;
	readonly title = localize('sessions.cloud.connection', 'Server connection');
	readonly description = localize('sessions.cloud.serverDetail', 'Use one HTTPS address for Share, Sites and Files. Leave empty to disable publishing.');
	readonly help = localize('sessions.cloud.help', 'Run ash-cloud up on the server. In Ash Desktop, select the server and enter its one-time pairing code to manage Share, Sites and Files.');
	readonly settingIds = [CloudServerSettingId, CloudPrivateChatSettingId];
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
		@ICloudService private readonly cloud: ICloudService,
		@IConfigurationService private readonly configuration: IConfigurationService,
		@ICommandService private readonly commands: ICommandService,
		@IQuickInputService private readonly input: IQuickInputService,
		@IDialogService private readonly dialogs: IDialogService,
		@IInstantiationService private readonly services: IInstantiationService,
	) {
		super();
		this._register(configuration.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(CloudServerSettingId) && this.visible && !this.busy) void this.refresh();
			if (event.affectsConfiguration(CloudPrivateChatSettingId)) this.changed.fire();
		}));
	}

	setVisible(visible: boolean): void {
		if (visible === this.visible) return;
		this.visible = visible;
		if (!visible) return;
		void this.refresh();
		if (this.cloud.supportsPairing) void this.discover();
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
			this.admin = !!await this.cloud.getManagement();
		} catch (error) {
			this.error = toErrorMessage(error);
			this.admin = false;
		} finally {
			this.busy = false;
			this.changed.fire();
		}
	}

	private async scan(): Promise<void> {
		const source = await this.input.pick([
			{ camera: true, label: localize('sessions.cloud.qrCamera', 'Scan with camera') },
			{ camera: false, label: localize('sessions.cloud.qrImage', 'Choose QR image…') },
		], { title: localize('sessions.cloud.qr', 'Pair with QR code') });
		if (!source) return;
		try {
			const invite = await this.services.invokeFunction(scanPairingInvite, source.camera);
			if (!invite || !this.visible) return;
			const { origin, code } = invite;
			const result = await this.dialogs.confirm({
				custom: true, message: localize('sessions.cloud.trust', 'Connect to {0}?', origin),
				detail: localize('sessions.cloud.qrConfirm', 'Check that this address matches your terminal. This device will have administrator access to the server.'),
				primaryButton: localize('sessions.cloud.use', 'Connect'),
			});
			if (result.confirmed) await this.refresh(() => this.cloud.pair(origin, code));
		} catch (error) {
			this.error = toErrorMessage(error);
			this.changed.fire();
		}
	}

	private async connect(address?: string): Promise<void> {
		const value = address ?? await this.input.input({
			title: localize('sessions.cloud.server', 'Ash Cloud server'),
			value: this.cloud.origin, placeHolder: 'https://…',
			validateInput: async text => parseCloudServerOrigin(text.trim()) ? undefined : localize('sessions.share.invalidOrigin', 'Enter an HTTPS service origin or an HTTP loopback origin for local testing.'),
		});
		const origin = parseCloudServerOrigin(value?.trim());
		if (!origin) return;
		if (this.cloud.supportsPairing && isPairingOrigin(origin)) {
			const code = await this.input.input({
				title: localize('sessions.cloud.pairTitle', 'Pair with {0}', origin),
				placeHolder: localize('sessions.cloud.pairHint', 'Enter the code from ash-cloud up or ash-cloud pair'),
				password: true,
				validateInput: async text => pairingCode(text) ? undefined : localize('sessions.cloud.pairFormat', 'Enter the 20-character code. Hyphens are optional.'),
			});
			if (code) await this.refresh(() => this.cloud.pair(origin, code));
			return;
		}
		if (origin !== this.cloud.origin && !(await this.dialogs.confirm({
			custom: true, message: localize('sessions.cloud.trust', 'Connect to {0}?', origin),
			detail: localize('sessions.cloud.trustDetail', 'Check this address against the server before connecting. New links, sites and files will go here. Existing content stays on its original server.'),
			primaryButton: localize('sessions.cloud.use', 'Connect'),
		})).confirmed) return;
		await this.refresh(() => this.cloud.select(origin));
	}

	private connectionStatus(origin: string | undefined, lan: boolean): string {
		if (this.busy) return localize('sessions.cloud.checking', 'Checking connection…');
		if (this.error) return this.error;
		if (!origin) return localize('sessions.cloud.disconnected', 'No server selected. Run ash-cloud up on the host device.');
		if (!this.admin) {
			return lan ? localize('sessions.cloud.needsPair', 'Select the server and enter its pairing code to enable Sites and Files.')
				: localize('sessions.cloud.shareOnly', 'Share is ready. Add the admin key to publish sites and manage files.');
		}
		if (lan && this.cloud.temporary) return localize('sessions.cloud.pairTemporary', 'Connected. Secure storage is unavailable. Pair again after restarting Ash.');
		return localize('sessions.cloud.ready', 'Connected · Share, Sites and Files are ready.');
	}

	get fields(): readonly ManagementFormField[] {
		const origin = this.cloud.origin;
		const enabled = !this.busy;
		const lan = this.cloud.supportsPairing && !!origin && isPairingOrigin(origin);
		const fields: ManagementFormField[] = [
			{
				id: 'server', kind: 'action', presentation: 'setting', settingId: CloudServerSettingId, enabled,
				label: localize('sessions.cloud.server', 'Ash Cloud server'), description: origin ?? this.description,
				actionLabel: localize('sessions.cloud.manual', 'Enter address'), run: () => this.connect(),
			},
			{ id: 'status', kind: 'status', text: this.connectionStatus(origin, lan), error: !!this.error },
			{ id: 'check', kind: 'action', hidden: !origin, enabled, label: localize('sessions.cloud.test', 'Test connection'), run: () => this.refresh() },
			{ id: 'disconnect', kind: 'action', hidden: !origin, enabled, label: lan ? localize('sessions.cloud.unpair', 'Disconnect and forget server') : localize('sessions.cloud.disconnect', 'Disconnect and forget key'), run: () => this.refresh(() => this.cloud.select(undefined)) },
		];
		if (this.cloud.supportsPairing) {
			const scan = localize('sessions.cloud.nearby', 'Local network');
			fields.push({
				id: 'qr', kind: 'action', enabled, label: localize('sessions.cloud.qr', 'Pair with QR code'),
				run: () => this.scan(),
			}, {
				id: 'discover', kind: 'action', presentation: 'setting', enabled: !this.discovering && enabled,
				label: scan, actionLabel: localize('sessions.cloud.scan', 'Search again'),
				description: this.discovering ? localize('sessions.cloud.finding', 'Looking for Ash Cloud servers…')
					: this.servers.length ? localize('sessions.cloud.pick', 'Choose a server you recognize.') : localize('sessions.cloud.none', 'No servers found. Check local network access or enter the address manually.'),
				run: () => this.discover(),
			}, {
				id: 'servers', kind: 'list', label: scan, showTitle: false, actionsEnabled: enabled,
				rows: this.servers.map(address => ({
					id: address, label: address, actions: origin === address && this.admin ? [] : [{
						label: localize('sessions.cloud.use', 'Connect'), ariaLabel: localize('sessions.cloud.trust', 'Connect to {0}?', address),
						run: () => this.connect(address),
					}],
				})),
			});
			fields.push({
				id: 'legacyKey', kind: 'action', hidden: !origin || lan, enabled,
				label: localize('sessions.cloud.key', 'Admin key'),
				run: async () => {
					if (!origin) return;
					const value = await this.input.input({
						title: localize('sessions.cloud.enterKey', 'Admin key for {0}', origin), password: true,
						placeHolder: localize('sessions.cloud.keyHint', 'Run ash-cloud token on your server'),
					});
					if (value) await this.refresh(() => this.cloud.authorize(origin, value));
				},
			});
		} else fields.push({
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
		});
		fields.push({
			id: 'privateChat', kind: 'boolean', settingId: CloudPrivateChatSettingId, enabled,
			label: localize('sessions.cloud.private', 'Open shared chats only in Ash'), description: localize('sessions.cloud.privateDetail', 'Use the private Ash Cloud listener for chat links. Recipients need Ash and network access.'),
			value: this.configuration.getValue<boolean>(CloudPrivateChatSettingId),
			setValue: value => this.configuration.updateValue(CloudPrivateChatSettingId, value, ConfigurationTarget.USER_LOCAL),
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
