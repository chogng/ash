import { consumeTestTicket, resolveTestTarget } from '../node/cloudTest.js';
import { isRecord } from '../../../base/common/types.js';
import { localize } from '../../../nls.js';
import { type IEncryptionMainService, KnownStorageProvider } from '../../encryption/common/encryptionService.js';
import { StorageScope, StorageTarget } from '../../storage/common/storage.js';
import type { IApplicationStorageMainService } from '../../storage/electron-main/storageMainService.js';
import { cloudToken, isPairingOrigin, pairingCode } from '../common/cloud.js';
import type { CloudDevice, CloudDirectory, CloudPeer, CloudTestStart, DeviceRequest } from '../common/cloudDevices.js';
import type { CloudDeviceProcess, DeviceCredential } from '../node/cloudDeviceProcess.js';

interface SavedDevice {
	readonly connection: DeviceCredential;
	readonly controller?: CloudDevice;
	readonly target?: CloudPeer;
}
interface DeviceDialogs {
	allow(controller: CloudDevice, origin: string): Promise<boolean>;
	project(target: CloudPeer): Promise<string | undefined>;
}
const identity = { scope: StorageScope.APPLICATION, id: 'application' };
const key = 'ashCloud.execution.v2';
const deviceId = /^[a-f0-9]{32}$/u;

export class CloudDeviceService {
	private saved?: SavedDevice;
	private ready = false;
	private stop?: () => void;
	private retry?: ReturnType<typeof setTimeout>;
	private disposed = false;
	private changing = false;
	private epoch = 0;

	constructor(
		private readonly helper: CloudDeviceProcess,
		private readonly dialogs: DeviceDialogs,
		private readonly encryption: IEncryptionMainService,
		private readonly storage: IApplicationStorageMainService,
		private readonly memoryOnly: boolean,
	) { }

	get hosting(): boolean { return !!this.saved?.controller && !this.disposed; }

	private async secure(): Promise<void> {
		if (this.memoryOnly || !await this.encryption.isEncryptionAvailable() || await this.encryption.getKeyStorageProvider() === KnownStorageProvider.basicText) {
			throw new Error(localize('cloudDevice.secure', 'Enable secure device storage to use remote execution.'));
		}
	}

	async restore(): Promise<void> {
		const entry = (await this.storage.getItems(identity)).entries[key];
		if (!entry || this.memoryOnly) return;
		await this.secure();
		const saved: SavedDevice = JSON.parse(await this.encryption.decrypt(entry.value));
		const { connection, controller, target } = saved;
		if (!isPairingOrigin('https://' + connection.addr) || !cloudToken.test(connection.token) || !deviceId.test(connection.id)
			|| (controller && !deviceId.test(controller.id)) || (target && !deviceId.test(target.id))) throw new Error('Invalid saved device');
		this.saved = saved;
		this.start();
	}

	private async save(next?: SavedDevice): Promise<void> {
		if (next) await this.secure();
		const entry = next ? { value: await this.encryption.encrypt(JSON.stringify(next)), target: StorageTarget.MACHINE } : null;
		await this.storage.updateItems(identity, key, entry);
		const changed = this.saved?.controller?.id !== next?.controller?.id || this.saved?.connection !== next?.connection;
		this.saved = next;
		if (changed) {
			this.shutdown();
			this.start();
		}
	}

	private shutdown(): void {
		++this.epoch;
		clearTimeout(this.retry);
		this.stop?.();
		this.stop = undefined;
		this.ready = false;
	}

	[Symbol.dispose](): void { this.dispose(); }

	dispose(): void {
		this.disposed = true;
		this.shutdown();
	}

	private async directory(connection: DeviceCredential): Promise<CloudDirectory> {
		const directory = await this.helper.call<CloudDirectory | null>(connection, { op: 'list' });
		if (directory) return directory;
		if (!this.changing && this.saved?.connection === connection && !this.disposed) {
			await this.request({ op: 'forget' });
		}
		throw new Error(localize('cloudDevice.removed', 'Cloud revoked this device. Add it again to reconnect.'));
	}

	private start(): void {
		const current = this.saved;
		if (this.disposed || !current?.controller) return;
		const generation = ++this.epoch;
		const ended = () => {
			if (generation !== this.epoch) return;
			this.ready = false;
			this.stop = undefined;
			// Recheck the original controller after loss of a grant. Never look
			// up a replacement by its display name.
			this.retry = setTimeout(async () => {
				try {
					const list = await this.directory(current.connection);
					if (generation !== this.epoch) return;
					if (!list.peers.some(device => device.id === current.controller?.id)) {
						if (!this.changing) {
							await this.request({ op: 'revoke' });
							return;
						}
						ended();
						return;
					}
					this.start();
				} catch { ended(); }
			}, 5000);
		};
		try {
			this.stop = this.helper.serve(current.connection, current.controller.id, ready => {
				if (generation === this.epoch) this.ready = ready;
			}, ended);
		} catch { ended(); }
	}

	async request(value: unknown): Promise<unknown> {
		if (!isRecord(value) || this.disposed) throw new TypeError('Invalid device request');
		const input = value as DeviceRequest;
		const current = this.saved;
		if (input.op === 'status') {
			if (!current) return undefined;
			const directory = await this.directory(current.connection).catch(() => undefined);
			if (current !== this.saved) return this.request({ op: 'status' });
			return { origin: 'https://' + current.connection.addr, directory, controller: current.controller, target: current.target, ready: this.ready };
		}
		if (input.op === 'agentTest') {
			const plan = await consumeTestTicket(input.ticket);
			if (!current) throw new Error('Add an execution device in Ash Cloud settings first.');
			const directory = await this.directory(current.connection);
			const peer = resolveTestTarget(directory, current.target, plan);
			if (this.disposed || this.changing || current !== this.saved) throw new Error('Execution device changed. No test was started.');
			const receipt = await this.helper.call<Pick<CloudTestStart, 'id' | 'tree' | 'includedUntracked' | 'skippedUntracked' | 'syncMode' | 'uploadedBytes' | 'cacheReused'>>(current.connection, {
				op: 'run', target: peer.id, os: peer.os, command: plan.command, repo: plan.repo, requireRoot: true,
				includeUntracked: plan.includeUntracked,
			});
			return {
				id: receipt.id, tree: receipt.tree, includedUntracked: receipt.includedUntracked, skippedUntracked: receipt.skippedUntracked,
				syncMode: receipt.syncMode, uploadedBytes: receipt.uploadedBytes, cacheReused: receipt.cacheReused,
				target: peer.id, name: peer.name, os: peer.os, command: plan.command,
			};
		}
		// A retained job stays bound to its original device, even if the
		// user has since selected a different environment for manual jobs.
		if (input.op === 'agentLog' && current && typeof input.target === 'string' && deviceId.test(input.target)
			&& typeof input.id === 'string' && /^cmd-[a-f0-9]{32}$/u.test(input.id)
			&& Number.isSafeInteger(input.cursor) && input.cursor >= 0) {
			return this.helper.call(current.connection, { op: 'read', target: input.target, id: input.id, cursor: input.cursor });
		}
		if ('target' in input) {
			const peer = current?.target;
			if (!current || !peer?.os || input.target !== peer.id) throw new Error(localize('cloudDevice.selectFirst', 'Select an authorized execution environment first.'));
			const target = peer.id;
			if (input.op === 'jobs') return this.helper.call(current.connection, { op: 'jobs', target });
			if (input.op === 'run' && typeof input.test === 'boolean' && Array.isArray(input.command)
				&& input.command.length && input.command.every(arg => typeof arg === 'string') && JSON.stringify(input.command).length < 32768) {
				// The renderer cannot nominate a path for uploading a checkout.
				const repo = input.test ? await this.dialogs.project(peer) : undefined;
				if (current !== this.saved || (input.test && !repo)) return undefined;
				return this.helper.call(current.connection, { op: 'run', target, os: peer.os, command: input.command, repo });
			}
			if ('id' in input && typeof input.id === 'string' && /^cmd-[a-f0-9]{32}$/u.test(input.id)) {
				if (input.op === 'cancel') return this.helper.call(current.connection, { op: 'cancel', target, id: input.id });
				if (input.op === 'read' && Number.isSafeInteger(input.cursor) && input.cursor >= 0) {
					return this.helper.call(current.connection, { op: 'read', target, id: input.id, cursor: input.cursor });
				}
			}
			throw new TypeError('Invalid job request');
		}
		if (this.changing) throw new Error('Device settings are busy');
		this.changing = true;
		try {
			if (input.op === 'pair' && !current && typeof input.origin === 'string' && isPairingOrigin(input.origin)
				&& typeof input.code === 'string' && pairingCode(input.code)) {
				await this.secure();
				const connection = await this.helper.call<DeviceCredential>(undefined, { op: 'pair', origin: input.origin, code: pairingCode(input.code) });
				try { await this.save({ connection }); }
				catch (error) {
					await this.helper.call(connection, { op: 'disconnect' }).catch(() => undefined);
					throw error;
				}
				return;
			}
			if (!current) throw new Error('No execution device');
			if (input.op === 'revoke') return await this.save({ ...current, controller: undefined });
			if (input.op === 'disconnect' || input.op === 'forget') {
				if (input.op === 'disconnect') await this.helper.call(current.connection, { op: 'disconnect' });
				return await this.save(undefined);
			}
			if ((input.op === 'allow' || input.op === 'select') && typeof input.id === 'string' && deviceId.test(input.id)) {
				const directory = await this.directory(current.connection);
				const peer = directory.peers.find(p => p.id === input.id && p.account === directory.me.account && p.id !== directory.me.id);
				if (!peer) throw new Error('Unknown device');
				if (input.op === 'select' && peer.os) return await this.save({ ...current, target: peer });
				if (input.op === 'allow' && !current.controller) {
					const controller = { id: peer.id, account: peer.account, name: peer.name };
					if (await this.dialogs.allow(controller, 'https://' + current.connection.addr) && !this.disposed) await this.save({ ...current, controller });
					return;
				}
			}
			throw new Error(localize('cloudDevice.denied', 'Device unavailable. Check its authorization in Ash Cloud settings.'));
		} finally {
			this.changing = false;
		}
	}
}
