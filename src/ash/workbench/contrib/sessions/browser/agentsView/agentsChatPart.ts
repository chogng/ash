import { combinedDisposable, toDisposable, type IDisposable } from '../../../../../base/common/lifecycle.js';
import type { IObservable } from '../../../../../base/common/observable.js';
import type { URI } from '../../../../../base/common/uri.js';
import { createServiceIdentifier } from '../../../../../platform/instantiation/common/instantiation.js';
import type { ChatAgent } from '../../../../services/chat/common/chatService.js';
import type { IEditorPart } from '../../../../browser/parts/editor/editorPart.js';
import type { GroupDirection } from '../../../../services/editor/common/editorGroupsService.js';
import { ISessionHostService, ISessionHost } from '../../../../services/sessions/browser/sessionHost.js';
import type { IChat, ISession } from '../../../../services/sessions/common/session.js';
import { IViewsService } from '../../../../services/views/common/viewsService.js';
import { CHAT_VIEW_CONTAINER_ID, CHAT_VIEW_ID } from '../../../chat/common/chat.js';
import { IEditorWindowSessionsPresenterService } from '../editorWindow/editorWindowSessionsPresenter.js';
import type { SessionChatViewPane } from './sessionChatViewPane.js';

export const IAgentsChatPartService = createServiceIdentifier<IAgentsChatPartService>('agentsChatPartService');

export interface IAgentsChatPartService {
	readonly _serviceBrand: undefined;
	readonly mainWindowHost: ISessionHost;
	readonly editorPart: IEditorPart | undefined;
	readonly activeChat: IObservable<{ readonly session: ISession; readonly chat: IChat; } | undefined>;
	attach(view: SessionChatViewPane): IDisposable;
	openComposer(options?: { readonly focus?: boolean; readonly agent?: ChatAgent; }): Promise<boolean>;
	isShowing(resource: URI): boolean;
	hasComposer(): boolean;
	closeChat(resource?: URI): Promise<void>;
	closeAllChats(): Promise<void>;
	splitChat(direction: GroupDirection, resource?: URI): Promise<void>;
	show(): Promise<boolean>;
	hide(): void;
	focus(): void;
}

/** Window-scoped operations on the retained Chat tabs. Reading or closing a tab never creates the view. */
export class AgentsChatPartService implements IAgentsChatPartService {
	declare readonly _serviceBrand: undefined;
	private view: SessionChatViewPane | undefined;
	readonly activeChat;

	constructor(
		@IEditorWindowSessionsPresenterService private readonly presenters: IEditorWindowSessionsPresenterService,
		@ISessionHost readonly mainWindowHost: ISessionHost,
		@ISessionHostService private readonly hosts: ISessionHostService,
		@IViewsService private readonly views: IViewsService,
	) {
		this.activeChat = mainWindowHost.content.map(content => content.kind === 'chat' ? content : undefined);
	}

	attach(view: SessionChatViewPane): IDisposable {
		if (this.view) throw new Error('The Chat area already has a view');
		this.view = view;
		return combinedDisposable(
			toDisposable(() => this.view = undefined),
			this.presenters.registerPresenter(view),
			this.hosts.registerHost(this.mainWindowHost),
		);
	}

	openComposer(options?: { readonly focus?: boolean; readonly agent?: ChatAgent; }): Promise<boolean> {
		return this.presenters.openComposer(options);
	}

	isShowing(resource: URI): boolean {
		return this.view?.findChatTab(resource) !== undefined;
	}

	hasComposer(): boolean {
		return this.view?.chatTabs.some(tab => tab.pane.model.untitledSessionId !== undefined) ?? false;
	}

	async closeChat(resource?: URI): Promise<void> {
		const view = this.view;
		if (!view) return;
		const tab = view.findChatTab(resource);
		if (tab) await view.closeChatTab(tab);
	}

	get editorPart(): IEditorPart | undefined {
		return this.view?.chatEditorPart;
	}

	async splitChat(direction: GroupDirection, resource?: URI): Promise<void> {
		if (await this.show()) await this.view?.splitChat(direction, resource);
	}

	async closeAllChats(): Promise<void> {
		const view = this.view;
		if (!view) return;
		for (const tab of view.chatTabs) {
			if (this.view !== view) return;
			await view.closeChatTab(tab, false);
		}
	}

	show(): Promise<boolean> {
		return this.views.focusView(CHAT_VIEW_ID);
	}

	hide(): void {
		this.views.closeViewContainer(CHAT_VIEW_CONTAINER_ID);
	}

	focus(): void {
		this.view?.focusChatTab();
	}
}
