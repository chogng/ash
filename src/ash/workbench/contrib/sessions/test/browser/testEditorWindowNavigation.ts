import type { ServiceIdentifier } from '../../../../../platform/instantiation/common/instantiation.js';
import type { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { ServiceCollection } from '../../../../../platform/instantiation/common/serviceCollection.js';
import { IChatSessionNavigationService } from '../../../../services/chat/common/chatSessionNavigationService.js';
import { ISessionHost, ISessionHostService } from '../../../../services/sessions/browser/sessionHost.js';
import { IAgentsChatPartService } from '../../browser/agentsView/agentsChatPart.js';
import { IEditorWindowSessionsPresenterService } from '../../browser/editorWindow/editorWindowSessionsPresenter.js';
import { getEditorWindowSessionsSingletons } from '../../browser/editorWindow/editorWindowSessionsServices.js';
import { SessionHostService } from '../../browser/sessionHostService.js';

function registerEditorServices(services: InstantiationService, ...ids: ServiceIdentifier<unknown>[]): void {
	const descriptors = getEditorWindowSessionsSingletons();
	const collection = new ServiceCollection();
	for (const id of ids) {
		const descriptor = descriptors.get(id);
		if (!descriptor) throw new Error(`Missing editor window service: ${id}`);
		collection.set(id, descriptor);
	}
	services.registerCollection(collection);
}

export function registerTestEditorWindowChatPart(services: InstantiationService): void {
	registerEditorServices(services, ISessionHostService, ISessionHost, IEditorWindowSessionsPresenterService, IAgentsChatPartService);
}

/** Use the editor contribution's navigation registration with the fixture's window hosts. */
export function registerTestEditorWindowNavigation(services: InstantiationService, hosts: ISessionHostService = new SessionHostService()): void {
	services.registerInstance(ISessionHostService, hosts);
	if (!services.has(IEditorWindowSessionsPresenterService)) {
		registerEditorServices(services, IEditorWindowSessionsPresenterService);
	}
	registerEditorServices(services, IChatSessionNavigationService);
}
