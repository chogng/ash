import { isWeb } from '../../../../base/common/platform.js';
import type { AutomationTarget } from '../../../services/automation/common/automation.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../common/agentHostSessionsProvider.js';

export const SCHEDULED_CUSTOM_VIEW_ID = 'sessions.customView.scheduled';

export function matchesScheduledScope(target: AutomationTarget, chat?: boolean): boolean {
	if (target.session.type === 'workflow') return !isWeb && target.providerId === LOCAL_AGENT_HOST_PROVIDER_ID;
	const isChat = target.session.type === 'newChat';
	return (chat === undefined || chat === isChat) && (!isChat || (!isWeb && target.providerId === LOCAL_AGENT_HOST_PROVIDER_ID));
}
