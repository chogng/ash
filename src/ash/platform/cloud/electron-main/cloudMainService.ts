import { TaskQueue } from '../../../base/common/async.js';
import { isRecord } from '../../../base/common/types.js';
import { IEncryptionMainService, KnownStorageProvider } from '../../encryption/common/encryptionService.js';
import { StorageScope, StorageTarget } from '../../storage/common/storage.js';
import { IApplicationStorageMainService } from '../../storage/electron-main/storageMainService.js';
import { cloudToken, parseCloudServerOrigin } from '../common/cloud.js';
import type { AccountRequest, AccountResult, ICloudHostService, PersonalSession } from '../common/cloudHost.js';
import { discoverCloud } from '../node/discovery.js';
import { type CloudCredential, pairCloud, trustsCloudCertificate } from '../node/pairing.js';

const identity = { scope: StorageScope.APPLICATION, id: 'application' };
const key = 'ashCloud.credential';
const accountKey = 'ashCloud.account.v2';

interface SavedAccount {
	readonly directory: string;
	readonly accountId: string;
	readonly email: string;
	readonly refreshToken: string;
}

function https(value: unknown): value is string {
	return typeof value === 'string' && value.startsWith('https://') && parseCloudServerOrigin(value) === value;
}

function isAccount(value: unknown): value is Omit<SavedAccount, 'directory'> & Record<string, unknown> {
	return isRecord(value) && typeof value.accountId === 'string' && /^[a-f0-9]{32}$/u.test(value.accountId)
		&& typeof value.email === 'string' && value.email.length <= 254 && /^[!-~]+@[!-~]+$/u.test(value.email)
		&& typeof value.refreshToken === 'string' && cloudToken.test(value.refreshToken);
}

async function send(directory: string, action: AccountRequest['kind'] | 'refresh', body?: object, refreshToken?: string): Promise<Response> {
	if (!https(directory)) throw new Error('Invalid account directory');
	const headers = new Headers();
	if (refreshToken) headers.set('Authorization', 'Bearer ' + refreshToken);
	if (body) headers.set('Content-Type', 'application/json');
	return fetch(new URL('/v1/account/' + action, directory), {
		method: action === 'options' ? 'GET' : 'POST', headers, body: body && JSON.stringify(body),
		credentials: 'omit', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(15000),
	});
}

export class CloudMainService implements ICloudHostService {
	declare readonly _serviceBrand: undefined;
	readonly supportsPairing = true;
	private discovery?: Promise<string[]>;
	private credential?: CloudCredential;
	private session?: PersonalSession & { readonly refreshAt: number; };
	private readonly accounts = new TaskQueue();
	private saved?: SavedAccount;

	constructor(
		private readonly memoryOnly: boolean,
		private readonly directory: string | undefined,
		@IEncryptionMainService private readonly encryption: IEncryptionMainService,
		@IApplicationStorageMainService private readonly storage: IApplicationStorageMainService,
	) { }

	private async canPersist(): Promise<boolean> {
		return !this.memoryOnly && await this.encryption.isEncryptionAvailable()
			&& await this.encryption.getKeyStorageProvider() !== KnownStorageProvider.basicText;
	}

	async accountDirectory(): Promise<string | undefined> { return this.directory; }

	private async loadAccount(): Promise<SavedAccount | undefined> {
		if (this.saved || this.memoryOnly) return this.saved;
		const entry = (await this.storage.getItems(identity)).entries[accountKey];
		if (!entry) return undefined;
		if (!await this.canPersist()) throw new Error('Secure storage unavailable');
		const record: unknown = JSON.parse(await this.encryption.decrypt(entry.value));
		if (!isAccount(record) || !https(record.directory)) throw new Error('Invalid saved account');
		this.saved = { ...record, directory: record.directory };
		return this.saved;
	}

	private async clearAccount(): Promise<void> {
		this.session = undefined;
		this.saved = undefined;
		if (!this.memoryOnly) await this.storage.updateItems(identity, accountKey, null);
	}

	private async accept(directory: string, response: Response, previous?: SavedAccount): Promise<PersonalSession> {
		const info: unknown = await response.json();
		if (!isAccount(info) || info.protocol !== 2 || !https(info.origin)
			|| typeof info.token !== 'string' || !cloudToken.test(info.token) || info.token === info.refreshToken
			|| typeof info.expiresIn !== 'number' || !Number.isSafeInteger(info.expiresIn) || info.expiresIn < 60 || info.expiresIn > 900
			|| previous && (previous.accountId !== info.accountId || previous.refreshToken !== info.refreshToken)) {
			throw new Error('Invalid personal session');
		}
		const { accountId, email, refreshToken, token, origin } = info;
		if (!previous) {
			const record = { directory, accountId, email, refreshToken };
			const value = await this.encryption.encrypt(JSON.stringify(record));
			await this.storage.updateItems(identity, accountKey, { value, target: StorageTarget.MACHINE });
			this.saved = record;
		}
		this.session = { accountId, email, origin, token, refreshAt: Date.now() + (info.expiresIn - 30) * 1000 };
		return this.session;
	}

	personal(refresh = false): Promise<PersonalSession | undefined> {
		return this.accounts.schedule(async () => {
			if (!refresh && this.session && this.session.refreshAt > Date.now()) return this.session;
			const saved = await this.loadAccount();
			if (!saved) return undefined;
			const response = await send(saved.directory, 'refresh', undefined, saved.refreshToken);
			if (response.status === 401) {
				await this.clearAccount();
				return undefined;
			}
			if (!response.ok) throw new Error('Cannot renew account session');
			return this.accept(saved.directory, response, saved);
		});
	}

	account(input: AccountRequest): Promise<AccountResult> {
		return this.accounts.schedule(async () => {
			const { kind } = input;
			if ('directory' in input && this.directory && input.directory !== this.directory) throw new Error('Unexpected directory');
			if (kind === 'options') {
				const response = await send(input.directory, kind);
				if (!response.ok) return { status: response.status };
				const info: unknown = await response.json();
				if (!isRecord(info) || info.protocol !== 2 || typeof info.registrationOpen !== 'boolean') throw new Error('Invalid directory');
				return { status: response.status, registrationOpen: info.registrationOpen, mailReady: info.mailReady === true };
			}
			if (kind === 'code') {
				const response = await send(input.directory, kind, { email: input.email, purpose: input.purpose });
				return { status: response.status };
			}
			if (kind === 'reset') {
				const response = await send(input.directory, kind, { email: input.email, password: input.password, code: input.code });
				const previous = await this.loadAccount();
				if (response.ok && previous?.directory === input.directory && previous.email === input.email.toLowerCase()) await this.clearAccount();
				return { status: response.status };
			}
			if (kind === 'logout' || kind === 'password') {
				const saved = await this.loadAccount();
				if (!saved || input.accountId !== saved.accountId) return { status: 401 };
				if (kind === 'logout') {
					await this.clearAccount();
					const response = await send(saved.directory, kind, undefined, saved.refreshToken).catch(() => undefined);
					return { status: response?.ok ? 204 : 0 };
				}
				const response = await send(saved.directory, kind, {
					email: saved.email, password: input.password, newPassword: input.newPassword,
				}, saved.refreshToken);
				return { status: response.status };
			}
			if (!await this.canPersist()) throw new Error('Secure storage unavailable');
			const response = await send(input.directory, kind, { email: input.email, password: input.password, code: input.code });
			if (response.ok) {
				const prior = await this.loadAccount();
				await this.accept(input.directory, response);
				if (prior) await send(prior.directory, 'logout', undefined, prior.refreshToken).catch(() => undefined);
			}
			return { status: response.status };
		});
	}

	async restore(): Promise<void> {
		if (this.memoryOnly) return;
		const saved = (await this.storage.getItems(identity)).entries[key];
		if (!saved || !await this.canPersist()) return;
		const record: unknown = JSON.parse(await this.encryption.decrypt(saved.value));
		if (isRecord(record) && typeof record.origin === 'string' && parseCloudServerOrigin(record.origin) === record.origin
			&& typeof record.token === 'string' && cloudToken.test(record.token)) {
			this.credential = { origin: record.origin, token: record.token, ca: typeof record.ca === 'string' ? record.ca : undefined };
		}
	}

	trusts(url: string, error: string, certificate: string): boolean {
		return error === 'net::ERR_CERT_AUTHORITY_INVALID' && !!this.credential && trustsCloudCertificate(this.credential, url, certificate);
	}

	private async store(record: CloudCredential): Promise<boolean> {
		const persist = await this.canPersist();
		if (persist) {
			const encrypted = await this.encryption.encrypt(JSON.stringify(record));
			await this.storage.updateItems(identity, key, { value: encrypted, target: StorageTarget.MACHINE });
		} else if (!this.memoryOnly) {
			await this.storage.updateItems(identity, key, null);
		}
		this.credential = record;
		return persist;
	}

	discover(): Promise<string[]> {
		return this.discovery ??= discoverCloud().finally(() => this.discovery = undefined);
	}

	async pair(origin: string, code: string): Promise<boolean> {
		const record = await pairCloud(origin, code).catch(() => { throw new Error('Pairing failed'); });
		return this.store(record);
	}

	async load(origin: string): Promise<string | undefined> {
		return this.credential?.origin === origin ? this.credential.token : undefined;
	}

	save(origin: string, token: string): Promise<boolean> {
		return this.store({ origin, token });
	}

	async forget(): Promise<void> {
		this.credential = undefined;
		if (!this.memoryOnly) await this.storage.updateItems(identity, key, null);
	}
}
