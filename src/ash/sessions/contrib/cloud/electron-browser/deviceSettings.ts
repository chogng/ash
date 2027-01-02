import { decodeBase64 } from '../../../../base/common/buffer.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { CloudSettingsSectionId, isPairingOrigin, pairingCode, parseCloudServerOrigin } from '../../../../platform/cloud/common/cloud.js';
import type { CloudDeviceState, CloudJob, CloudOutcome, CloudPeer, DeviceClient } from '../../../../platform/cloud/common/cloudDevices.js';
import { ICloudHostService } from '../../../../platform/cloud/common/cloudHost.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import type { ManagementFormField, ManagementFormModel } from '../../../../workbench/services/management/common/managementForms.js';
import { ICloudService } from '../../../services/cloud/browser/cloud.js';
import { commandArguments, deviceLabel } from './deviceActions.js';

function outcome(value: CloudOutcome | null): string {
	if (value === null) return localize('cloudDevice.running', 'Running');
	if (value === 'cancelled') return localize('cloudDevice.cancelled', 'Cancelled');
	if (value === 'timedOut') return localize('cloudDevice.timeout', 'Timed out');
	if ('error' in value) return value.error;
	return localize('cloudDevice.exit', 'Exit code {0}', value.exit);
}

export class DeviceSettings extends Disposable implements ManagementFormModel {
	readonly categoryId = CloudSettingsSectionId;
	readonly groupId = null;
	readonly itemId = 'ash-cloud.devices';
	readonly title = localize('cloudDevice.title', 'Remote execution');
	readonly description = localize('cloudDevice.description', 'Choose a computer to run commands and tests, or give a trusted device access to this computer.');
	readonly help = this.description;
	readonly showDescription = true;
	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;
	private readonly client: DeviceClient;
	private address = '';
	private code = '';
	private line = '';
	private controllerId = '';
	private visible = false;
	private pending = false;
	private busy = false;
	private error = '';
	private state?: CloudDeviceState;
	private jobs: CloudJob[] = [];
	private log?: { id: string; target: string; cursor: number; text: string; decoder: TextDecoder; done: boolean; };
	private timer?: ReturnType<typeof setTimeout>;

	constructor(
		@ICloudHostService host: ICloudHostService,
		@ICloudService private readonly cloud: ICloudService,
		@IDialogService private readonly dialogs: IDialogService,
	) {
		super();
		this.client = host.device!;
		this.address = this.cloud.origin ?? '';
	}

	override dispose(): void {
		this.setVisible(false);
		super.dispose();
	}

	setVisible(visible: boolean): void {
		if (visible === this.visible) return;
		this.visible = visible;
		clearTimeout(this.timer);
		if (visible) {
			void this.refresh();
			if (!this.address) void this.cloud.discover().then(addresses => {
				if (!this.address && addresses.length === 1 && this.visible) {
					this.address = addresses[0];
					this.changed.fire();
				}
			}).catch(() => { });
		}
	}

	private async pair(): Promise<void> {
		const origin = parseCloudServerOrigin(this.address.trim());
		if (!origin || !isPairingOrigin(origin)) throw new Error(localize('cloudDevice.lan', 'Enter the private HTTPS address shown in Ash Cloud.'));
		const code = pairingCode(this.code);
		if (!code) throw new Error(localize('sessions.cloud.pairFormat', 'Enter the 20-character code. Hyphens are optional.'));
		await this.client({ op: 'pair', origin, code });
		this.code = '';
	}

	private async submit(target: CloudPeer, test: boolean): Promise<void> {
		const command = commandArguments(this.line);
		if (!command.length) throw new Error(localize('cloudDevice.invalid', 'Enter a program and close any open quotes.'));
		const result = await this.client({ op: 'run', target: target.id, command, test });
		if (result) this.watch(target.id, result.id);
	}

	private watch(target: string, id: string): void {
		this.log = { id, target, cursor: 0, text: '', decoder: new TextDecoder(), done: false };
	}

	private async read(): Promise<void> {
		const log = this.log;
		if (!log || log.done) return;
		for (let page = 0; page < 4; page++) {
			const result = await this.client({ op: 'read', id: log.id, cursor: log.cursor, target: log.target });
			if (result.start > log.cursor) {
				log.text += '\n' + localize('cloudDevice.missing', '{0} earlier bytes expired.', result.start - log.cursor) + '\n';
				log.decoder = new TextDecoder();
			}
			log.done = result.outcome !== null;
			log.text += log.decoder.decode(decodeBase64(result.bytes).buffer, { stream: !log.done });
			if (log.text.length > 8 * 1024 * 1024) log.text = log.text.slice(-8 * 1024 * 1024);
			if (log.cursor === result.next) break;
			log.cursor = result.next;
			if (log.done) break;
		}
	}

	private async refresh(action?: () => Promise<void>): Promise<void> {
		if (this.busy) return;
		if (this.pending) {
			if (!action) return;
			// An in-flight directory refresh must not swallow a clicked action.
			await this.refreshing;
			if (this.busy) return;
		}
		clearTimeout(this.timer);
		this.pending = true;
		if (action) { this.busy = true; this.changed.fire(); }
		const before = this.summary();
		this.refreshing = (async () => {
			try {
				if (action) await action();
				const updated = await this.client({ op: 'status' });
				if (this.state?.target?.id !== updated?.target?.id) this.line = '';
				this.state = updated;
				const target = this.current();
				if (this.log?.target !== this.state?.target?.id) this.log = undefined;
				this.jobs = target ? await this.client({ op: 'jobs', target: target.id }) : [];
				if (target && this.log) {
					if (!this.jobs.some(job => job.id === this.log?.id)) this.log = undefined;
					else await this.read();
				}
				this.error = '';
			} catch (e) {
				this.error = toErrorMessage(e);
			} finally {
				this.pending = this.busy = false;
				if (action || before !== this.summary()) this.changed.fire();
				if (this.visible && this.state) this.timer = setTimeout(() => void this.refresh(), (this.log && !this.log.done) || this.current()?.busy ? 900 : 5000);
			}
		})();
		await this.refreshing;
	}

	private refreshing?: Promise<void>;

	private summary(): string {
		return JSON.stringify([this.state, this.jobs, this.log?.cursor, this.error]);
	}

	private current(): CloudPeer | undefined {
		const selected = this.state?.target;
		return this.state?.directory?.peers.find(peer => peer.id === selected?.id && peer.os && peer.os === selected.os);
	}

	get fields(): readonly ManagementFormField[] {
		const enabled = !this.busy;
		const fields: ManagementFormField[] = [];
		const state = this.state;
		fields.push(
			{ id: 'deviceError', kind: 'status', text: this.error, error: !!this.error },
			{ id: 'enrollment', kind: 'group', hidden: !!state },
			{
				id: 'deviceOrigin', parent: 'enrollment', kind: 'text', enabled, label: localize('cloudDevice.address', 'Execution device server'),
				value: this.address, placeholder: 'https://192.168.1.10:8876', setValue: value => { this.address = value; }
			},
			{
				id: 'deviceCode', parent: 'enrollment', kind: 'secret', draft: true, enabled,
				label: localize('cloudDevice.code', 'Device code'), ariaLabel: localize('cloudDevice.code', 'Device code'),
				placeholder: 'XXXXX-XXXXX-XXXXX-XXXXX', onEdit: value => { this.code = value; }
			},
			{
				id: 'deviceConnect', parent: 'enrollment', kind: 'action', presentation: 'setting', enabled,
				label: localize('cloudDevice.registration', 'This computer'), description: localize('cloudDevice.invite', 'Use the one-time code from Devices → Add execution device in the Cloud console.'),
				actionLabel: localize('cloudDevice.join', 'Add device'), run: () => this.refresh(() => this.pair())
			},
			{ id: 'devices', kind: 'group', hidden: !state },
		);
		if (!state) return fields;
		const peers = state.directory?.peers ?? [];
		const me = state.directory?.me;
		const allowed = state.controller;
		const target = this.current();
		const online = peers.filter(p => p.os);
		fields.push({
			id: 'deviceIdentity', parent: 'devices', kind: 'action', presentation: 'setting', enabled, label: me ? me.account + ' / ' + me.name : localize('cloudDevice.offline', 'Cloud unavailable'),
			description: state.origin, actionLabel: localize('cloudDevice.refresh', 'Refresh'), run: () => this.refresh(async () => { }),
		}, {
			id: 'controllerOptions', parent: 'devices', kind: 'group', hidden: !!allowed || !peers.length,
		}, {
			id: 'controllerId', parent: 'controllerOptions', kind: 'select', enabled,
			label: localize('cloudDevice.controller', 'Which device may run commands on this computer?'),
			value: peers.find(peer => peer.id === this.controllerId)?.id ?? peers[0]?.id,
			options: peers.map(peer => ({ value: peer.id, label: peer.name + ' · ' + peer.id.slice(0, 8) })),
			setValue: value => { this.controllerId = value; this.changed.fire(); },
		}, {
			id: 'deviceGrant', parent: 'devices', kind: 'action', presentation: 'setting', enabled: enabled && (!!allowed || peers.length > 0),
			label: localize('cloudDevice.access', 'Access to this computer'),
			description: allowed ? allowed.name + ' · ' + allowed.id.slice(0, 8) + ' · ' + (state.ready ? localize('cloudDevice.ready', 'Ready') : localize('cloudDevice.connecting', 'Connecting…'))
				: peers.length ? localize('cloudDevice.blocked', 'No other device has permission to run commands here.') : localize('cloudDevice.another', 'Add another computer to the same Cloud account first.'),
			actionLabel: allowed ? localize('cloudDevice.revoke', 'Revoke access') : localize('cloudDevice.allow', 'Allow device'),
			run: () => this.refresh(() => allowed ? this.client({ op: 'revoke' }) : this.client({ op: 'allow', id: peers.find(peer => peer.id === this.controllerId)?.id ?? peers[0].id })),
		});
		const options = online.map(peer => ({ value: peer.id, label: deviceLabel(peer) }));
		if (state.target && !target) options.unshift({ value: state.target.id, label: state.target.name + ' · ' + localize('cloudDevice.unreachable', 'Offline or not authorized') });
		if (!state.target) options.unshift({ value: '', label: localize('cloudDevice.choose', 'Choose a device…') });
		fields.push({
			id: 'deviceTarget', parent: 'devices', kind: 'select', label: localize('cloudDevice.environment', 'Execution environment'),
			value: state.target?.id ?? '', options, enabled: enabled && online.length > 0,
			setValue: id => { if (id) void this.refresh(() => this.client({ op: 'select', id })); },
		});
		fields.push({ id: 'deviceHint', parent: 'devices', kind: 'status', text: online.length ? '' : localize('cloudDevice.hint', 'On the other computer, open Ash Cloud settings and allow this device.') });
		fields.push({ id: 'commandGroup', parent: 'devices', kind: 'group', hidden: !target });
		if (target) {
			fields.push({
				id: 'deviceLine', parent: 'commandGroup', kind: 'text', enabled, value: this.line,
				label: localize('cloudDevice.command', 'Command'), placeholder: 'cargo test --locked',
				description: localize('cloudDevice.runHelp', 'Test a snapshot of tracked files, or run directly in the device’s home folder.'),
				setValue: value => { this.line = value; },
			});
			for (const test of [true, false]) fields.push({
				id: test ? 'deviceTest' : 'deviceExec', parent: 'commandGroup', kind: 'action', enabled: enabled && !target.busy,
				label: test ? localize('cloudDevice.test', 'Test Git project…') : localize('cloudDevice.exec', 'Run command'),
				run: () => this.refresh(() => this.submit(target, test)),
			});
			fields.push({ id: 'jobsGroup', parent: 'commandGroup', kind: 'group', hidden: !this.jobs.length }, {
				id: 'deviceJobs', parent: 'jobsGroup', kind: 'list', label: localize('cloudDevice.jobs', 'Recent jobs'), actionsEnabled: enabled,
				rows: this.jobs.map(job => ({
					id: job.id, label: (job.kind === 'test' ? localize('cloudDevice.project', 'Project test') : localize('cloudDevice.command', 'Command')) + ' · ' + job.id.slice(4, 12),
					description: new Date(job.startedAt * 1000).toLocaleString() + ' · ' + outcome(job.outcome),
					actions: [{
						label: localize('cloudDevice.log', 'View log'), ariaLabel: localize('cloudDevice.jobLog', 'View log for {0}', job.id),
						run: () => this.refresh(async () => this.watch(target.id, job.id)),
					}, ...(!job.outcome ? [{
						label: localize('cloudDevice.stop', 'Stop'), ariaLabel: localize('cloudDevice.stopJob', 'Stop {0}', job.id),
						run: () => this.refresh(() => this.client({ op: 'cancel', target: target.id, id: job.id })),
					}] : [])],
				})),
			});
		}
		fields.push({ id: 'logGroup', parent: 'devices', kind: 'group', hidden: !this.log });
		if (this.log) fields.push({
			id: 'deviceOutput', parent: 'logGroup', kind: 'report', label: localize('cloudDevice.output', 'Job output'),
			blocks: [{ kind: 'preformatted', label: this.log.id, text: this.log.text || localize('cloudDevice.empty', 'No output') }],
		});
		fields.push({
			id: 'deviceDisconnect', parent: 'devices', kind: 'action', enabled, label: me ? localize('cloudDevice.leave', 'Disconnect execution device') : localize('cloudDevice.forget', 'Forget this device locally'),
			run: () => this.refresh(async () => {
				const message = me ? localize('cloudDevice.leaveDetail', 'Disconnect this device and stop any jobs running here?') : localize('cloudDevice.forgetDetail', 'Stop hosting and clear local access? Remove this device in the Cloud console separately.');
				if ((await this.dialogs.confirm({ message })).confirmed) {
					await this.client({ op: me ? 'disconnect' : 'forget' });
					this.line = this.controllerId = '';
					this.log = undefined;
				}
			}),
		});
		return fields;
	}
}
