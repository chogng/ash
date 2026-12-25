import type { StartTurnOptions } from '../../../../services/chat/common/chatService.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { registerWorkbenchContribution, WorkbenchPhase } from '../../../../common/contributions.js';
import { ChatSideChatProvider } from '../../../chat/browser/chatSideChatProvider.js';
import { sendSideChatRequest } from './sideChatOrchestration.js';
import { ISessionsManagementService } from '../../common/sessionsManagement.js';

registerWorkbenchContribution(ChatSideChatProvider.ID, WorkbenchPhase.BlockRestore, accessor => {
	const services = accessor.get(IInstantiationService);
	return services.createInstance(ChatSideChatProvider, (request: StartTurnOptions, checkCurrent: () => void) =>
		sendSideChatRequest(services.get(ISessionsManagementService), request, checkCurrent));
});
