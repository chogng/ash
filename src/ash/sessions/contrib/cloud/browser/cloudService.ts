import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { CloudServerSettingId, cloudToken, parseCloudServerOrigin } from '../../../../platform/cloud/common/cloud.js';
import { type AccountRequest, type AccountResult, ICloudHostService, type PersonalSession } from '../../../../platform/cloud/common/cloudHost.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import type { ICloudManagement, ICloudService } from '../../../services/cloud/browser/cloud.js';
import { CloudAccessDenied, CloudClient, unavailable, verifyCloudAccess, verifyCloudServer } from './cloudClient.js';

export class CloudService extends Disposable implements ICloudService {
	declare readonly _serviceBrand: undefined;
	private temporaryOrigin?: string;
	private current?: PersonalSession;
	private readonly accountChanged = this._register(new Emitter<void>());
	readonly onDidChangeAccount = this.accountChanged.event;

	constructor(
		@IConfigurationService private readonly configuration: IConfigurationService,
		@ICloudHostService private readonly host: ICloudHostService,
	) {
		super();
		this._register(configuration.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(CloudServerSettingId)) this.accountChanged.fire();
		}));
	}

	get personal(): boolean {
		return !!this.host.personal && this.configuration.getValue(CloudServerSettingId) === 'auto';
	}

	get supportsPersonal(): boolean {
		return !!this.host.account;
	}

	get origin(): string | undefined {
		return this.personal ? this.current?.origin : parseCloudServerOrigin(this.configuration.getValue(CloudServerSettingId));
	}

	private setSession(session: PersonalSession | undefined): void {
		const previous = this.current;
		this.current = session;
		if (previous?.accountId !== session?.accountId || previous?.origin !== session?.origin || previous?.email !== session?.email) {
			this.accountChanged.fire();
		}
	}

	private async session(refresh = false) {
		const session = await this.host.personal?.(refresh).catch(() => {
			throw new Error(localize('sessions.cloud.personalError', 'Cannot open personal space. Check the network and unlock secure storage, then retry.'));
		});
		this.setSession(session);
		return session;
	}

	async resolveOrigin(): Promise<string | undefined> {
		if (this.personal) await this.session();
		return this.origin;
	}

	get accountId(): string | undefined { return this.personal ? this.current?.accountId : undefined; }
	get email(): string | undefined { return this.personal ? this.current?.email : undefined; }

	async accountDirectory(): Promise<string | undefined> {
		return this.host.accountDirectory?.();
	}

	async account(request: AccountRequest): Promise<AccountResult> {
		if (!this.host.account) throw unavailable();
		const previous = this.configuration.getValue(CloudServerSettingId);
		const result = await this.host.account(request).catch(() => {
			throw new Error(localize('sessions.cloud.personalError', 'Cannot open personal space. Check the network and unlock secure storage, then retry.'));
		});
		if (request.kind === 'logout' && request.accountId === this.current?.accountId) this.setSession(undefined);
		if (result.status === 428 && request.kind === 'login' || result.status === 422 && 'code' in request) return result;
		switch (result.status) {
			case 0: throw new Error(localize('sessions.cloud.logoutOffline', 'Signed out on this device. Cloud could not confirm session revocation.'));
			case 400: throw new Error(localize('sessions.cloud.credentials', 'Check the email and use a password of 15–128 characters.'));
			case 401: throw new Error(localize('sessions.cloud.loginError', 'Check your email and password or sign in again.'));
			case 403: throw new Error(localize('sessions.cloud.closed', 'Registration is closed. Ask the administrator for an account.'));
			case 409: throw new Error(localize('sessions.cloud.duplicate', 'This email is already registered. Sign in instead.'));
			case 503: throw new Error(localize('sessions.cloud.notReady', 'Cloud or its mail service is unavailable. Contact the administrator.'));
			case 429: throw new Error(localize('sessions.cloud.retry', 'Too many attempts. Try again in a minute.'));
		}
		if (result.status < 200 || result.status >= 300) throw unavailable();
		if (request.kind === 'login') {
			if (this.configuration.getValue(CloudServerSettingId) !== previous) throw unavailable();
			await this.configuration.updateValue(CloudServerSettingId, 'auto', ConfigurationTarget.USER_LOCAL);
			await this.forget();
			await this.session();
		}
		return result;
	}

	async shareToken(origin: string, accountId: string): Promise<string> {
		if (!this.personal) throw unavailable();
		const current = await this.session();
		if (!this.personal || current?.origin !== origin || current.accountId !== accountId) throw unavailable();
		return current.token;
	}

	get temporary(): boolean {
		return !!this.temporaryOrigin && this.temporaryOrigin === this.origin;
	}

	get supportsPairing(): boolean {
		return this.host.supportsPairing;
	}

	discover(): Promise<string[]> {
		return this.host.discover();
	}

	async pair(origin: string, code: string): Promise<void> {
		if (!this.supportsPairing) throw unavailable();
		const saved = await this.host.pair(origin, code).catch(() => {
			throw new Error(localize('sessions.cloud.pairFailed', 'Pairing failed. Check the server and code, or run ash-cloud pair on the server for a new code.'));
		});
		this.temporaryOrigin = saved ? undefined : origin;
		await this.configuration.updateValue(CloudServerSettingId, origin, ConfigurationTarget.USER_LOCAL);
	}

	async select(origin: string | undefined): Promise<void> {
		if (origin) await verifyCloudServer(origin);
		if (this.personal || !origin || origin !== this.origin) {
			await this.forget();
			await this.configuration.updateValue(CloudServerSettingId, origin ?? '', ConfigurationTarget.USER_LOCAL);
		}
	}

	private async forget(): Promise<void> {
		await this.host.forget();
		this.temporaryOrigin = undefined;
	}

	async authorize(origin: string, token: string): Promise<void> {
		if (this.personal || origin !== this.origin) throw unavailable();
		if (!token) return this.forget();
		if (!cloudToken.test(token)) throw new Error(localize('sessions.cloud.keyFormat', 'Enter the 64-character admin key.'));
		await verifyCloudServer(origin);
		if (this.personal || origin !== this.origin) throw unavailable();
		await verifyCloudAccess(origin, token);
		if (this.personal || origin !== this.origin) throw unavailable();
		const saved = await this.host.save(origin, token);
		this.temporaryOrigin = saved ? undefined : origin;
	}

	async getManagement(refresh = false): Promise<ICloudManagement | undefined> {
		if (this.personal) {
			const session = await this.session(refresh);
			if (!session || !this.personal) return undefined;
			const { origin, token } = session;
			await verifyCloudServer(origin);
			try {
				await verifyCloudAccess(origin, token, true);
			} catch (error) {
				// A local administrator may revoke the session before its access token expires.
				if (!(error instanceof CloudAccessDenied) || refresh || !this.personal || this.current?.token !== token) throw error;
				const renewed = await this.session(true);
				if (!this.personal || renewed?.origin !== origin || renewed.accountId !== session.accountId) return undefined;
				await verifyCloudAccess(origin, renewed.token, true);
			}
			if (!this.personal || this.origin !== origin || this.accountId !== session.accountId) return undefined;
			return new CloudClient(origin, () => this.shareToken(origin, session.accountId), async rejected => {
				if (this.personal && this.current?.token === rejected) await this.session(true);
			});
		}
		const origin = this.origin;
		if (!origin) return undefined;
		await verifyCloudServer(origin);
		const token = await this.host.load(origin);
		if (!token || this.personal || this.origin !== origin) return undefined;
		await verifyCloudAccess(origin, token);
		if (this.personal || this.origin !== origin) return undefined;
		// A picker can outlive a disconnect or a server change. Recheck before each request.
		return new CloudClient(origin, async () => {
			const current = await this.host.load(origin);
			if (this.personal || !current || origin !== this.origin) throw unavailable();
			return current;
		});
	}
}
