import { isRecord } from '../../../base/common/types.js';
import type { IServerChannel } from '../../../base/parts/ipc/common/ipc.js';
import { cloudToken, parseCloudServerOrigin } from '../common/cloud.js';
import type { ICloudHostService } from '../common/cloudHost.js';

export class CloudChannel implements IServerChannel<string> {
	constructor(
		private readonly service: ICloudHostService,
		private readonly authorized: (context: string) => boolean,
		private readonly devices?: { request(input: unknown): Promise<unknown>; },
	) { }

	listen(): never { throw new Error('Unsupported Ash Cloud event'); }

	async call<T>(context: string, command: string, value?: unknown): Promise<T> {
		if (!this.authorized(context)) throw new Error('Ash Cloud unavailable');
		if (command === 'device' && this.devices) return this.devices.request(value) as Promise<T>;
		if (command === 'accountDirectory') return await this.service.accountDirectory?.() as T;
		if (command === 'account' && this.service.account && isRecord(value)) {
			const { kind, directory, accountId, email, password, newPassword, code, purpose } = value;
			if (typeof directory === 'string' && directory.startsWith('https://') && parseCloudServerOrigin(directory) === directory) {
				if (kind === 'options') return this.service.account({ kind, directory }) as Promise<T>;
				if (typeof email === 'string' && email.length <= 254) {
					if (kind === 'code' && purpose === 'reset') {
						return this.service.account({ kind, directory, email, purpose }) as Promise<T>;
					}
					if (typeof password === 'string' && password.length <= 256) {
						if (kind === 'login' && code === undefined) return this.service.account({ kind, directory, email, password }) as Promise<T>;
						if ((kind === 'login' || kind === 'reset') && typeof code === 'string' && /^\d{8}$/u.test(code)) {
							return this.service.account({ kind, directory, email, password, code }) as Promise<T>;
						}
					}
				}
			}
			if (typeof accountId === 'string' && /^[a-f0-9]{32}$/u.test(accountId)) {
				if (kind === 'logout') return this.service.account({ kind, accountId }) as Promise<T>;
				if (kind === 'password' && typeof password === 'string' && password.length <= 256 && typeof newPassword === 'string' && newPassword.length <= 256) {
					return this.service.account({ kind, accountId, password, newPassword }) as Promise<T>;
				}
			}
			throw new TypeError('Invalid account request');
		}
		if (command === 'personal') return await this.service.personal?.(value === true) as T;
		if (command === 'discover') return this.service.discover() as Promise<T>;
		if (command === 'forget') return this.service.forget() as Promise<T>;
		if (!isRecord(value) || typeof value.origin !== 'string' || parseCloudServerOrigin(value.origin) !== value.origin) throw new TypeError('Invalid origin');
		if (command === 'load') return this.service.load(value.origin) as Promise<T>;
		if (command === 'pair' && typeof value.code === 'string') return this.service.pair(value.origin, value.code) as Promise<T>;
		if (command === 'save' && typeof value.token === 'string' && cloudToken.test(value.token)) {
			return this.service.save(value.origin, value.token) as Promise<T>;
		}
		throw new TypeError('Invalid Ash Cloud request');
	}
}
