import type { RemoteConnectionDefinition } from '../../../../platform/remote/common/remoteConnectionService.js';
import type { IObservable } from '../../../../base/common/observable.js';
import type { ISessionsProvider } from './sessionsProvider.js';
import type { URI } from '../../../../base/common/uri.js';
import type { SessionExecutionTarget } from '../../../services/sessions/common/workspaceSelection.js';
import type { CancellationToken } from '../../../../base/common/cancellation.js';
import type { Event } from '../../../../base/common/event.js';
import { agentHostConnectionAddress, type IAgentHostConnectionInfo } from '../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { isSSHAgentHost } from '../../../../platform/agentHost/common/remoteAgentHostService.js';

export const LOCAL_AGENT_HOST_PROVIDER_ID = 'local-agent-host';
export const SSH_AGENT_HOST_PROVIDER_PREFIX = 'ssh-agent-host:';

export function isAgentHostProviderId(id: string): boolean {
	return id === LOCAL_AGENT_HOST_PROVIDER_ID || id === 'remote-agent-host' || /^[a-z]+-agent-host:/u.test(id);
}

export function sshAgentHostProviderId(connection: RemoteConnectionDefinition): string {
	return `${SSH_AGENT_HOST_PROVIDER_PREFIX}${JSON.stringify([connection.host, connection.workspace])}`;
}

/** Stable Sessions namespace shared by every domain presented for this host. */
export function remoteAgentHostProviderId(info: IAgentHostConnectionInfo): string {
	const connection = info.remoteConnection!;
	return isSSHAgentHost(connection) ? sshAgentHostProviderId(connection) : `${connection.type}-agent-host:${connection.type === 'tunnel' ? info.directory!.uri.authority : agentHostConnectionAddress(connection)}`;
}

/** The adapter owns connection state; Sessions consumers never inspect its transport. */
export interface IAgentHostSessionsProvider extends ISessionsProvider {
	readonly connectionStatus: IObservable<'connecting' | 'connected' | 'disconnected'>;
	authorizeWorkspace?(target: SessionExecutionTarget, signal: AbortSignal, onTrustDeclined?: () => void): Promise<boolean>;
	readonly onDidChangeDevContainerAvailability?: Event<void>;
	isDevContainerWorkspaceAvailable?(workspaceUri: URI, token?: CancellationToken): Promise<boolean>;
	/** Returns undefined when this host does not support observing availability. */
	waitForDevContainerAvailability?(workspaceUri: URI, available: boolean, token: CancellationToken): Promise<boolean | undefined>;
	/** Window-scoped snapshot of the host's shared engine. Undefined means no shared capability. */
	observeDevContainerEngineAvailability?(workspaceUri: URI): IObservable<boolean | undefined> | undefined;
	/** Checks the project configuration independently of the engine. */
	checkDevContainerWorkspaceConfiguration?(workspaceUri: URI, token: CancellationToken): Promise<boolean | undefined>;
}
