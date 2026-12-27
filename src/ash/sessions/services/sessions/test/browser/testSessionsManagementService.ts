import type { IStorageService } from '../../../../../platform/storage/common/storage.js';
import type { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import type { ISessionsProvider } from '../../../../../workbench/contrib/sessions/common/sessionsProvider.js';
import type { IProjectService } from '../../../../../platform/projects/common/projectService.js';
import { SessionsManagementService } from '../../../../../workbench/contrib/sessions/browser/sessionsManagementService.js';
import { SessionsProvidersService } from '../../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';

/** Keeps single-provider fixtures explicit while production consumes the live registry. */
export class TestSessionsManagementService extends SessionsManagementService {
	private readonly registry: SessionsProvidersService;
	constructor(readonly provider: ISessionsProvider, projects?: IProjectService, storage?: IStorageService, services?: IInstantiationService) {
		const registry = new SessionsProvidersService();
		const registration = registry.registerProvider(provider);
		super(provider.id, registry, storage, undefined, undefined, projects, undefined, undefined, services);
		this.registry = registry;
		this._register(provider);
		this._register(registration);
	}
	override dispose(): void { super.dispose(); this.registry.dispose(); }
}
