import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ISessionsProvidersService } from '../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { IAutomationDialogService } from '../../../../workbench/contrib/chat/common/automations/automationDialogService.js';
import { localize } from '../../../../nls.js';

export async function openAutomationToolResult(services: ServicesAccessor, providerId: string, automationId: string, assertCurrent: () => void): Promise<void> {
	const store = services.get(ISessionsProvidersService).getProvider(providerId)?.automations;
	if (!store?.getAutomationByBackendId) throw new Error(localize('chat.tool.resultUnavailable', 'This result is unavailable on its originating host.'));
	await store.refresh();
	assertCurrent();
	const existing = store.getAutomationByBackendId(automationId);
	if (!existing) throw new Error(localize('chat.tool.resultUnavailable', 'This result is unavailable on its originating host.'));
	await services.get(IAutomationDialogService).showAutomationDialog({ existing });
}
