import { isWeb } from '../../../../base/common/platform.js';
import type { AutomationTarget } from '../../../services/automation/common/automation.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../common/agentHostSessionsProvider.js';

export const SCHEDULED_CUSTOM_VIEW_ID = 'sessions.customView.scheduled';

export type ScheduledScope = 'all' | 'chat' | 'code';

export function matchesScheduledScope(target: AutomationTarget, scope: ScheduledScope = 'all'): boolean {
	if (target.session.type === 'newChat') {
		return scope !== 'code' && !isWeb && target.providerId === LOCAL_AGENT_HOST_PROVIDER_ID;
	}
	return scope !== 'chat';
}
