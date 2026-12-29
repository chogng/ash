import { ContextKeyExpr, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { AgentWindowModeContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';

export const SymphonyProjectCommands = {
	add: 'sessions.symphony.addProject',
	unschedule: 'sessions.symphony.project.unschedule',
	pin: 'sessions.symphony.pinProject',
	unpin: 'sessions.symphony.unpinProject',
} as const;

export const InSymphonyContext = ContextKeyExpr.and(AgentWindowModeContext.isEqualTo('code'), ContextKeyExpr.has('sessions.activity.symphonySelected'));
export const SymphonyProjectPinnedContext = new RawContextKey<boolean>('symphony.projectPinned', false);
