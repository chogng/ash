import type { CancellationToken } from '../../../base/common/cancellation.js';
import { createServiceIdentifier } from '../../instantiation/common/instantiation.js';

export const CloudSandboxPortForwardingEnabledSettingId = 'chat.agentHost.cloudSandbox.portForwarding.enabled';
export const CLOUD_SANDBOX_ON_DEMAND_ENVIRONMENT_ID = 'github-sandbox';
export const CLOUD_SANDBOX_ADDRESS_PREFIX = 'cloudsandbox:';

export function cloudSandboxEnvironmentId(address: string): string | undefined {
	return address.startsWith(CLOUD_SANDBOX_ADDRESS_PREFIX) ? address.slice(CLOUD_SANDBOX_ADDRESS_PREFIX.length) : undefined;
}

export interface ICloudSandboxForwardedPort {
	readonly port: number;
	readonly url: string;
}

export interface ICloudSandboxEnvironment {
	readonly id: string;
	readonly capabilities?: { readonly features?: readonly string[]; };
}

export const ICloudSandboxApiService = createServiceIdentifier<ICloudSandboxApiService>('cloudSandboxApiService');

/** Port operations on the authenticated environment. Credentials never belong in returned URLs. */
export interface ICloudSandboxApiService {
	readonly _serviceBrand: undefined;
	getEnvironment(environmentId: string, token: CancellationToken): Promise<ICloudSandboxEnvironment>;
	listPorts(environmentId: string, token: CancellationToken): Promise<readonly ICloudSandboxForwardedPort[]>;
	forwardPort(environmentId: string, port: number, token: CancellationToken): Promise<ICloudSandboxForwardedPort>;
	stopForwardingPort(environmentId: string, port: number, token: CancellationToken): Promise<void>;
}

export class CloudSandboxAuthenticationRequiredError extends Error {
	constructor() {
		super('Connecting to a cloud sandbox requires a signed-in GitHub account.');
		this.name = 'CloudSandboxAuthenticationRequiredError';
	}
}

export class CloudSandboxRequestError extends Error {
	get code(): string | undefined { return this.metadata?.code; }

	constructor(readonly statusCode: number | undefined, message: string, readonly retryAfterSeconds?: number,
		readonly metadata?: { readonly code?: string; readonly requestId?: string; }, readonly outcome?: 'indeterminate') {
		super(message);
		this.name = 'CloudSandboxRequestError';
	}
}

export interface ICloudSandboxBackend {
	readonly api: ICloudSandboxApiService;
	readonly relay?: import('./cloudSandboxPortRelay.js').ICloudSandboxPortRelayService;
}
