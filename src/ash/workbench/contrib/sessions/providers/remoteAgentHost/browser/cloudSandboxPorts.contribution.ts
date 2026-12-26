import { Disposable, DisposableMap, DisposableStore } from '../../../../../../base/common/lifecycle.js';
import { observableSignalFromEvent } from '../../../../../../base/common/observable.js';
import { isWeb } from '../../../../../../base/common/platform.js';
import { CLOUD_SANDBOX_ON_DEMAND_ENVIRONMENT_ID } from '../../../../../../platform/agentHost/common/cloudSandboxAgentHost.js';
import { IGitHubService } from '../../../../../../platform/github/common/githubService.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { registerWorkbenchContribution2, WorkbenchPhase } from '../../../../../common/contributions.js';
import { ISessionPortsService } from '../../../../../services/sessions/common/sessionPorts.js';
import { ISessionsProvidersService } from '../../../browser/sessionsProvidersService.js';
import type { ISessionsProvider } from '../../../common/sessionsProvider.js';
import { CloudSandboxPortsProvider, type CloudSandboxEnvironmentResolver } from './cloudSandboxPorts.js';

export class CloudSandboxPortsContribution extends Disposable {
	constructor(
		@ISessionsProvidersService providers: ISessionsProvidersService,
		@ISessionPortsService ports: ISessionPortsService,
		@IInstantiationService instantiation: IInstantiationService,
	) {
		super();
		const bindings = this._register(new DisposableMap<ISessionsProvider, DisposableStore>());
		const bind = (provider: ISessionsProvider) => {
			const binding = provider.cloudSandbox;
			if (!binding?.accountId) return;
			const backend = instantiation.invokeFunction(accessor => accessor.getOptional(IGitHubService)?.createCloudSandbox?.(binding.accountId));
			if (!backend) return;
			const changed = observableSignalFromEvent(provider, provider.onDidChangeSessions);
			const store = new DisposableStore();
			const resolve: CloudSandboxEnvironmentResolver = (resource, reader) => {
				changed.read(reader);
				const session = provider.getSession(resource);
				if (!session || session.providerId !== provider.id) return undefined;
				const id = binding.getEnvironmentId(session, reader);
				return id === CLOUD_SANDBOX_ON_DEMAND_ENVIRONMENT_ID ? undefined : id;
			};
			const adapter = instantiation.createInstance(CloudSandboxPortsProvider, resolve, isWeb ? undefined : backend.relay, backend.api);
			store.add(ports.registerProvider(adapter));
			store.add(adapter);
			bindings.set(provider, store);
		};
		for (const provider of providers.getProviders()) bind(provider);
		this._register(providers.onDidChangeProviders(({ added, removed }) => {
			for (const provider of removed) bindings.deleteAndDispose(provider);
			for (const provider of added) bind(provider);
		}));
	}
}

registerWorkbenchContribution2('sessions.cloudSandboxPorts', CloudSandboxPortsContribution, WorkbenchPhase.AfterRestored);
