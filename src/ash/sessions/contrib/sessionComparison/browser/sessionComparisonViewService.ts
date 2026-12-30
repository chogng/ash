import { createServiceIdentifier } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { ISessionGroupsService } from '../../../../workbench/contrib/sessions/browser/sessionGroupsService.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { ISessionComparisonService, type ComparisonThread } from '../../../../workbench/contrib/sessions/common/sessionComparison.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';

export const ISessionComparisonViewService = createServiceIdentifier<ISessionComparisonViewService>('sessionComparisonViewService');

export interface ISessionComparisonViewService {
	readonly _serviceBrand: undefined;
	open(comparisonId: string): Promise<void>;
}

export class SessionComparisonViewService implements ISessionComparisonViewService {
	declare readonly _serviceBrand: undefined;
	constructor(
		@ISessionComparisonService private readonly comparisons: ISessionComparisonService,
		@ISessionGroupsService private readonly groups: ISessionGroupsService,
		@ISessionsManagementService private readonly management: ISessionsManagementService,
		@ISessionsService private readonly views: ISessionsService,
		@INotificationService private readonly notifications: INotificationService,
	) { }

	async open(comparisonId: string): Promise<void> {
		const group = this.groups.getGroups().find(group => group.sectionId === comparisonId && group.kind === 'comparison');
		if (!group) return;

		// Groups from before comparison records stored the attempts as ordinary members.
		const attempts: readonly ComparisonThread[] = this.comparisons.getComparison(comparisonId)?.attempts ?? group.sessionIds.flatMap(sessionId => {
			const session = this.management.getSession(sessionId);
			if (session?.isArchived.get()) return [];
			const thread = session?.chats.get().find(chat => chat.isArchived.get() === false && chat.origin.get().type === 'root')
				?? session?.chats.get().find(chat => chat.isArchived.get() === false);
			return thread ? [{ sessionId, threadId: thread.threadId }] : [];
		});
		for (const { sessionId, threadId } of attempts) {
			const session = this.management.getSession(sessionId);
			if (session?.isArchived.get()) continue;
			if (!session?.chats.get().some(chat => chat.threadId === threadId && chat.isArchived.get() === false)) continue;
			const revision = this.views.navigationRevision;
			try {
				await this.views.openThread(sessionId, threadId, { sideBySide: true });
			} catch (error) {
				this.notifications.error(String(error));
				if (this.views.navigationRevision !== revision + 1) break;
				continue;
			}
			const active = this.views.codeHost.selection.get();
			if (active?.kind !== 'session' || active.active.session.sessionId !== sessionId || active.active.threadId !== threadId) break;
		}
	}
}
