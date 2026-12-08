import type { ISessionsProvider } from '../../../../../workbench/contrib/sessions/common/sessionsProvider.js';
import { SessionsManagementService } from '../../../../../workbench/contrib/sessions/browser/sessionsManagementService.js';
import { SessionsProvidersService } from '../../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';

/** Keeps single-provider fixtures explicit while production consumes the live registry. */
export class TestSessionsManagementService extends SessionsManagementService {
	private readonly registry: SessionsProvidersService;
	constructor(provider: ISessionsProvider) {
		const registry = new SessionsProvidersService();
		const registration = registry.registerProvider(provider);
		super(provider.id, registry);
		this.registry = registry;
		this._register(provider);
		this._register(registration);
	}
	override dispose(): void { super.dispose(); this.registry.dispose(); }
}
