import { ISessionDraftsService } from '../../../../../workbench/contrib/sessions/browser/sessionDraftsService.js';
import { openChatDraftWith } from '../../../chat/browser/chatDraftContext.js';
import '../media/sessionsViewPane.css';
import { IAgentWorkbenchLayoutService } from '../../../../browser/workbench.js';
import { getWindow } from '../../../../../base/browser/dom.js';
import { SyncDescriptor } from '../../../../../platform/instantiation/common/descriptors.js';
import type { IViewPaneOptions } from '../../../../../workbench/browser/parts/views/viewPane.js';
import { SessionsViewRegistry } from '../../../../common/views.js';
import { localize } from '../../../../../nls.js';
import { ViewContainerLocation } from '../../../../../workbench/common/views.js';
import { SessionsView as BaseSessionsView } from '../../../../../workbench/contrib/sessions/browser/views/sessionsView.js';
import type { SessionsListPresentation } from '../../../../../workbench/contrib/sessions/browser/views/sessionsList.js';
import type { SessionsCatalogAccessibility } from '../../../../../workbench/contrib/sessions/browser/views/sessionsCatalogList.js';
import { IChatWorkspaceListModel } from '../../../../../workbench/contrib/sessions/browser/chat/chatListModel.js';
import { CHAT_WORKSPACE_NAVIGATION_ID } from '../../../../../workbench/services/sessions/common/chatWorkspace.js';
import { IProjectDialogService } from '../../../projects/browser/projectDialogService.js';
import { CREATE_PROJECT_COMMAND, type ChatProjectEdit } from '../../../../../workbench/contrib/sessions/browser/projects/projectsActions.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { DisposableStore, MutableDisposable, toDisposable, type IDisposable } from '../../../../../base/common/lifecycle.js';

export const SESSIONS_NAVIGATION_CONTAINER_ID = 'sessions.navigation.chats';
export const CODE_NAVIGATION_CONTAINER_ID = 'sessions.navigation.code';

export function registerSessionsNavigation(): IDisposable {
	const hasChatCatalog = SessionsViewRegistry.getViewContainers(ViewContainerLocation.Sidebar).some(container => container.id === CHAT_WORKSPACE_NAVIGATION_ID);
	const registrations = new DisposableStore();
	for (const [id, title, key, ctorDescriptor] of [
		[SESSIONS_NAVIGATION_CONTAINER_ID, localize('sessions.activity.chat', 'Chat'), 'sessions.activity.chat', new SyncDescriptor(SessionsView, ['chat'])],
		[CODE_NAVIGATION_CONTAINER_ID, localize({ bundle: 'ash', key: 'sessions.mode.code' }, 'Code'), 'sessions.mode.code', new SyncDescriptor(SessionsView, ['code'])],
	] as const) {
		if (id === SESSIONS_NAVIGATION_CONTAINER_ID && hasChatCatalog) continue;
		registrations.add(SessionsViewRegistry.registerViewContainer({ id, title, localizationKey: { bundle: 'ash', key }, location: ViewContainerLocation.Sidebar, order: 0 }));
		registrations.add(SessionsViewRegistry.registerViews(id, [{ id: id + '.view', title, localizationKey: { bundle: 'ash', key }, ctorDescriptor, canToggleVisibility: false }]));
	}
	return registrations;
}

export class SessionsView extends BaseSessionsView {
	constructor(presentation: SessionsListPresentation | { readonly chatAccessibility: SessionsCatalogAccessibility; }, parent: HTMLElement, options: IViewPaneOptions,
		@IInstantiationService instantiation: IInstantiationService,
		@IProjectDialogService private readonly projectDialogs: IProjectDialogService,
		@ICommandService commands: ICommandService,
		@IChatWorkspaceListModel chatCatalog: IChatWorkspaceListModel,
		@ISessionDraftsService drafts: ISessionDraftsService,
	) {
		super(parent, options);
		this.contentElement.classList.add('ash-sessions-navigation-view');
		this._register(toDisposable(() => this.onHideList()));
		const openProjectChat = (projectId: string) => instantiation.invokeFunction(openChatDraftWith, { projectId });
		const createChatProject = async () => {
			if (!this.isBodyVisible()) return;
			this.projectDialogs.showChatProjectDialog(this.element, () => this.list?.focusCreateProject());
		};
		if (typeof presentation !== 'string' && 'chatAccessibility' in presentation) {
			this._register(chatCatalog.attach(getWindow(this.element), () => this.isBodyVisible()));
			const pendingEdit = this._register(new MutableDisposable());
			presentation = {
				catalog: chatCatalog,
				accessibility: presentation.chatAccessibility,
				createChatProject, openProjectChat,
				createProjectForConversation: (creator, restoreFocus) => {
					if (!this.isBodyVisible()) return;
					restoreFocus();
					this.projectDialogs.showChatProjectDialog(this.element, restoreFocus, undefined, creator);
				},
				editProject: async (read: (signal: AbortSignal) => Promise<ChatProjectEdit>, restoreFocus: () => void) => {
					if (!this.isBodyVisible()) return;
					const controller = new AbortController();
					const request = pendingEdit.value = toDisposable(() => controller.abort());
					try {
						const edit = await read(controller.signal);
						if (!controller.signal.aborted && this.isBodyVisible()) {
							restoreFocus();
							this.projectDialogs.showChatProjectDialog(this.element, restoreFocus, edit);
						}
					} catch (error) {
						if (!controller.signal.aborted) throw error;
					} finally {
						if (pendingEdit.value === request) pendingEdit.clear();
					}
				},
			};
		}
		if (presentation === 'chat') {
			presentation = { createChatProject, openProjectChat };
		} else if (presentation === 'code') {
			presentation = {
				createProject: () => commands.executeCommand<void>(CREATE_PROJECT_COMMAND),
				editProject: async (id: string, restoreFocus: () => void) => { await this.projectDialogs.showCodeProjectDialog(this.element, { id, restoreFocus }); },
				manageProjectBots: (id: string, restoreFocus: () => void) => this.projectDialogs.showCodeProjectBotsDialog(this.element, { id, restoreFocus }),
			};
		}
		const layout = instantiation.get(IAgentWorkbenchLayoutService);
		this.mountList(instantiation, {
			...presentation, pendingSections: drafts.sections,
			rowHeight: layout.isPhoneLayout ? 44 : undefined,
			onDidOpenConversation: layout.isPhoneLayout ? () => {
				if (this.isBodyVisible()) layout.hidePart('sidebar');
			} : undefined,
		});
	}

	protected override onHideList(): void {
		this.projectDialogs.close(this.element);
	}
}
