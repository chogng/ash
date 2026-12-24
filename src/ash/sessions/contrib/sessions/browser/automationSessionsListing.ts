import { AgentWindowModeContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { autorun, derived, observableFromEvent } from '../../../../base/common/observable.js';
import { localize } from '../../../../nls.js';
import { IContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IAutomationDialogService } from '../../../../workbench/contrib/chat/common/automations/automationDialogService.js';
import { SCHEDULED_CUSTOM_VIEW_ID, matchesScheduledScope } from '../../../../workbench/contrib/sessions/browser/automationsConstants.js';
import { ICustomViewService } from '../../../../workbench/contrib/sessions/browser/customView.js';
import { ISessionsListModelService } from '../../../../workbench/contrib/sessions/browser/sessionsListModelService.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { IAutomationService } from '../../../../workbench/services/automation/common/automationService.js';
import { IChatService } from '../../../../workbench/services/chat/common/chatService.js';
import { scheduledTaskMenu, scheduledTaskState } from './views/scheduledTask.js';

/** Plans have a stable entry before the first run. Run conversations retain their own visibility policy. */
export class AutomationSessionsListingContribution extends Disposable {
	static readonly ID = 'sessions.automationSessionsListing';

	constructor(
		@IChatService chat: IChatService,
		@ISessionsManagementService sessions: ISessionsManagementService,
		@ISessionsListModelService list: ISessionsListModelService,
		@IAutomationService automations: IAutomationService,
		@ICustomViewService views: ICustomViewService,
		@IAutomationDialogService dialogs: IAutomationDialogService,
		@INotificationService notifications: INotificationService,
		@IContextKeyService contexts: IContextKeyService,
	) {
		super();
		const pending = new Set<string>();
		const menu = {
			pending,
			perform: async (key: string, operation: () => Promise<unknown>) => {
				if (pending.has(key)) return;
				pending.add(key);
				try { await operation(); }
				catch (error) { if (!this.isDisposed) notifications.error(String(error)); }
				finally { pending.delete(key); }
			},
			onDeleted: (id: string) => {
				const opening = views.activeCustomViewOpen.get();
				if (!this.isDisposed && opening?.descriptor.id === SCHEDULED_CUSTOM_VIEW_ID && opening.state === scheduledTaskState(id)) {
					views.showCustomView(SCHEDULED_CUSTOM_VIEW_ID);
				}
			},
		};
		const activeTask = derived(reader => {
			const opening = views.activeCustomViewOpen.read(reader);
			return opening?.descriptor.id === SCHEDULED_CUSTOM_VIEW_ID ? opening.state : undefined;
		});
		const windowMode = observableFromEvent(this, contexts.onDidChangeContext, () => contexts.getValue(AgentWindowModeContext.key));
		const recentItems = derived(reader => {
			const selected = activeTask.read(reader);
			const chat = windowMode.read(reader) === 'chat';
			return automations.automations.read(reader).filter(plan => plan.enabled && matchesScheduledScope(plan.target, chat)).map(plan => {
				const id = scheduledTaskState(plan.id);
				return {
					id, title: plan.name, description: localize('scheduled.title', 'Scheduled'),
					sidebarIcon: Lxicon.hourglass, selected: selected === id,
					createdAt: plan.createdAt, updatedAt: plan.updatedAt,
					open: () => views.showCustomView(SCHEDULED_CUSTOM_VIEW_ID, { state: id }),
					getActions: () => scheduledTaskMenu(plan, automations, dialogs, menu),
				};
			});
		});
		this._register(list.registerRecentItems(recentItems));
		const taskSelected = contexts.createKey<boolean>('sessions.scheduledTaskSelected', false);
		this._register(autorun(reader => taskSelected.set(recentItems.read(reader).some(item => item.selected))));
		this._register(toDisposable(() => taskSelected.reset()));
		this._register(chat.onDidSubmitRequest(({ sessionId }) => {
			const session = sessions.sessions.find(candidate => candidate.sessionId === sessionId);
			if (session) list.recordAutomationSessionReply(session);
		}));
	}
}
