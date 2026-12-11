import { ContextKeyExpr, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { AgentWindowModeContext } from '../../../common/contextkeys.js';
import type { SymphonyProjectSortOrder } from './symphonyService.js';

export const SymphonyProjectCommands = {
	create: 'sessions.symphony.createProject',
	sort: 'sessions.symphony.sortProjects',
	edit: 'sessions.symphony.project.edit',
	remove: 'sessions.symphony.project.remove',
	bots: 'sessions.symphony.project.bots',
	pin: 'sessions.symphony.pinProject',
	unpin: 'sessions.symphony.unpinProject',
} as const;

export const InSymphonyContext = ContextKeyExpr.and(AgentWindowModeContext.isEqualTo('code'), ContextKeyExpr.has('sessions.activity.symphonySelected'));
export const SymphonyCanCreateProjectContext = new RawContextKey<boolean>('symphony.canCreateProject', false);
export const SymphonyProjectSortContext = new RawContextKey<SymphonyProjectSortOrder>('symphony.projectSort', 'updated');
export const SymphonyProjectPinnedContext = new RawContextKey<boolean>('symphony.projectPinned', false);
