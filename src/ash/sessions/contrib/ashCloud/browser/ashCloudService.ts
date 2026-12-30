import { isNative } from '../../../../base/common/platform.js';
import { isRecord } from '../../../../base/common/types.js';
import { localize } from '../../../../nls.js';
import { ashCloudServer, cloudOrigin } from '../../../../platform/ashCloud/common/ashCloud.js';
import { IAshCloudHost } from '../../../../platform/ashCloud/common/ashCloudHost.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { createServiceIdentifier, IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { shareToken } from '../../../../platform/share/common/shareLink.js';

export const IAshCloudService = createServiceIdentifier<AshCloudService>('ashCloudService');

function unavailable(): Error {
	return new Error(localize('sessions.cloud.unavailable', 'Cannot reach Ash Cloud. Check the server address and network, or pair again in Settings.'));
}

async function request(origin: string, path: string, token?: string, method = 'GET', body?: FormData, version?: number): Promise<Response> {
	const url = new URL(path, origin);
	if (url.origin !== origin || !cloudOrigin(origin) || token && !url.pathname.startsWith('/v1/')) throw unavailable();
	const headers = new Headers();
	if (token) headers.set('Authorization', 'Bearer ' + token);
	if (version !== undefined) headers.set('If-Match', String(version));
	const response = await fetch(url, {
		method, headers, body, credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
		signal: AbortSignal.timeout(body ? 120_000 : path === '/health' ? 5000 : 30_000),
	}).catch(() => { throw unavailable(); });
	if (response.status === 401) throw new Error(localize('sessions.cloud.denied', 'Ash Cloud rejected this credential. Reconnect in Settings.'));
	if (response.status === 409 || response.status === 412) throw new Error(localize('sessions.cloud.conflict', 'The site changed on the server. Reopen Sites and try again.'));
	if (!response.ok) throw new Error(localize('sessions.cloud.error', 'Ash Cloud could not complete the request (HTTP {0}).', response.status));
	return response;
}

export class AshCloudService {
	declare readonly _serviceBrand: undefined;
	private readonly desktop?: IAshCloudHost;
	private session?: { origin: string; token?: string; };

	constructor(
		@IConfigurationService private readonly configuration: IConfigurationService,
		@IInstantiationService services: IInstantiationService,
	) {
		if (isNative) this.desktop = services.invokeFunction(accessor => accessor.get(IAshCloudHost));
	}

	get origin(): string | undefined {
		return cloudOrigin(this.configuration.getValue(ashCloudServer));
	}

	get temporary(): boolean {
		return !!this.session && this.session.origin === this.origin;
	}

	discover(): Promise<string[]> {
		return this.desktop?.discover() ?? Promise.resolve([]);
	}

	async verify(origin: string): Promise<void> {
		const response = await request(origin, '/health');
		if (response.headers.get('X-Ash-Cloud-Protocol') !== '1' || response.headers.get('X-Ash-Share-Protocol') !== '1'
			|| response.headers.get('X-Ash-Share-Mode') === 'private') throw unavailable();
	}

	async pair(origin: string, code: string): Promise<void> {
		if (!this.desktop) throw unavailable();
		const saved = await this.desktop.pair(origin, code).catch(() => {
			throw new Error(localize('sessions.cloud.pairFailed', 'Pairing failed. Check the server and code, or run ash-cloud pair on the server for a new code.'));
		});
		this.session = saved ? undefined : { origin };
		await this.configuration.updateValue(ashCloudServer, origin, ConfigurationTarget.USER_LOCAL);
	}

	async select(origin: string | undefined): Promise<void> {
		if (origin) await this.verify(origin);
		if (!origin || origin !== this.origin) {
			await this.forget();
			await this.configuration.updateValue(ashCloudServer, origin ?? '', ConfigurationTarget.USER_LOCAL);
		}
	}

	async forget(): Promise<void> {
		await this.desktop?.forget();
		this.session = undefined;
	}

	private async credential(origin: string): Promise<string | undefined> {
		if (this.session?.origin === origin && this.session.token) return this.session.token;
		return this.desktop?.load(origin);
	}

	private async verifyAdmin(origin: string, token: string): Promise<void> {
		const info: unknown = await (await request(origin, '/v1/info', token)).json();
		if (!isRecord(info) || info.protocol !== 1 || !Array.isArray(info.capabilities)
			|| !info.capabilities.includes('sites') || !info.capabilities.includes('files')) throw unavailable();
	}

	async check(origin: string): Promise<boolean> {
		await this.verify(origin);
		const token = await this.credential(origin);
		if (!token || this.origin !== origin) return false;
		await this.verifyAdmin(origin, token);
		return true;
	}

	async authorize(origin: string, token: string): Promise<void> {
		if (origin !== this.origin) throw unavailable();
		if (!token) return this.forget();
		if (!shareToken.test(token)) throw new Error(localize('sessions.cloud.keyFormat', 'Enter the 64-character admin key.'));
		await this.verify(origin);
		if (origin !== this.origin) throw unavailable();
		await this.verifyAdmin(origin, token);
		if (origin !== this.origin) throw unavailable();
		const saved = await this.desktop?.save(origin, token);
		this.session = saved ? undefined : { origin, token };
	}

	/** A workflow stays bound to the original host even while a file picker is open. */
	async admin(origin: string, path: string, method = 'GET', body?: FormData, version?: number): Promise<Response> {
		const token = await this.credential(origin);
		if (!token || origin !== this.origin || !/^\/(?:sites|files)(?:[/?]|$)/u.test(path)) throw unavailable();
		return request(origin, '/v1' + path, token, method, body, version);
	}
}
