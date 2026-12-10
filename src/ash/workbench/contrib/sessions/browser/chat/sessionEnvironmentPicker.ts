import { Lxicon } from '../../../../../base/common/lxicons.js';
import { localize } from '../../../../../nls.js';
import { isSSHAgentHost, type IRemoteAgentHostService } from '../../../../../platform/agentHost/common/remoteAgentHostService.js';
import type { IRemoteConnectionService, RemoteConnectionDefinition } from '../../../../../platform/remote/common/remoteConnectionService.js';
import type { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../common/agentHostSessionsProvider.js';
import type { ISessionsProvider } from '../../common/sessionsProvider.js';
import { listSavedTunnelEndpoints } from '../../providers/remoteAgentHost/browser/tunnelAgentHostStorage.js';

export function isWSLEnvironmentProvider(provider: ISessionsProvider): boolean {
	const workspace = provider.currentWorkspace();
	return workspace.type === 'remote' && workspace.authority.startsWith('wsl+');
}

/** Resolves the hosts offered by the environment picker independently of the active draft. */
export class SessionEnvironmentCatalog {
	constructor(
		private readonly remoteHosts: IRemoteAgentHostService,
		private readonly connections: IRemoteConnectionService,
		private readonly storage: IStorageService,
	) { }

	load() {
		return {
			saved: this.remoteHosts.isAvailable && this.connections.available ? this.connections.list() : Promise.resolve([]),
			distros: this.remoteHosts.isAvailable ? this.remoteHosts.listWSLDistros().catch(() => []) : Promise.resolve([]),
		};
	}

	getHostGroups(providers: readonly ISessionsProvider[], saved: readonly RemoteConnectionDefinition[]) {
		const disconnected = saved.filter(target => !this.findSSHProvider(target, providers));
		const local = providers.find(provider => provider.id === LOCAL_AGENT_HOST_PROVIDER_ID);
		const wslProviders = providers.filter(isWSLEnvironmentProvider);
		const savedTunnels = this.remoteHosts.isAvailable ? listSavedTunnelEndpoints(this.storage) : [];
		const tunnelByAuthority = new Map(this.remoteHosts.connections.flatMap(({ connection, host }) =>
			!isSSHAgentHost(connection) && connection.type === 'tunnel' && host
				? [[host.directory.uri.authority, connection.endpoint] as const] : []));
		const tunnelForProvider = (provider: ISessionsProvider): string | undefined => {
			const workspace = provider.currentWorkspace();
			return workspace.type === 'remote' ? tunnelByAuthority.get(workspace.authority) : undefined;
		};
		const remote = providers.filter(provider => {
			if (provider === local || wslProviders.includes(provider)) return false;
			const endpoint = tunnelForProvider(provider);
			return !endpoint || !savedTunnels.includes(endpoint) || this.getRemoteConnection(provider) !== undefined;
		});
		const offlineTunnels = savedTunnels.filter(endpoint => !remote.some(provider => tunnelForProvider(provider) === endpoint));
		return { local, wslProviders, remote, disconnected, offlineTunnels };
	}

	findRemoteProvider(providers: readonly ISessionsProvider[], authority: string, root?: string): ISessionsProvider | undefined {
		return providers.find(provider => {
			const workspace = provider.currentWorkspace();
			return workspace.type === 'remote' && workspace.authority === authority && (root === undefined || workspace.root === root);
		});
	}

	findSSHProvider(target: RemoteConnectionDefinition, providers: readonly ISessionsProvider[]): ISessionsProvider | undefined {
		return providers.find(provider => {
			const workspace = provider.currentWorkspace();
			return workspace.type === 'ssh' && workspace.host === target.host && workspace.root === target.workspace;
		});
	}

	getRemoteConnection(provider: ISessionsProvider) {
		const workspace = provider.currentWorkspace();
		return this.remoteHosts.connections.find(({ connection, host }) => {
			if (!host || (workspace.type !== 'ssh' && workspace.type !== 'remote') || workspace.root !== connection.workspace) return false;
			return isSSHAgentHost(connection) ? workspace.type === 'ssh' && workspace.host === connection.host
				: workspace.type === 'remote' && workspace.authority === host.directory.uri.authority;
		});
	}

	getConnectionPresentation(provider: ISessionsProvider) {
		if (provider.id === LOCAL_AGENT_HOST_PROVIDER_ID) return;
		const connection = this.getRemoteConnection(provider);
		const state = connection?.state;
		if (state === 'restarting' || connection?.host?.api.appServer.recovery?.status === 'recovering') {
			return { label: localize({ bundle: 'ash.workbench', key: 'agentHosts.status.reconnecting' }, 'Reconnecting'), icon: Lxicon.progress };
		}
		if (state === 'crashed' || state === 'stopped' || provider.connectionStatus?.get() === 'disconnected') {
			return { label: localize('sessions.environment.disconnectedStatus', 'Disconnected'), icon: Lxicon.circle };
		}
		if (state === 'starting' || state === 'initializing' || provider.connectionStatus?.get() === 'connecting') {
			return { label: localize('sessions.environment.connectingStatus', 'Connecting'), icon: Lxicon.progress };
		}
		if (state === 'ready' || provider.connectionStatus?.get() === 'connected') {
			return { label: localize('sessions.environment.connectedStatus', 'Connected'), icon: Lxicon.remote };
		}
	}
}
