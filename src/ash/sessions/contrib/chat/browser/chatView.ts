import { ILogService } from '../../../../platform/log/common/log.js';
import { logSessionHistoryBinding } from '../../../services/sessions/browser/sessionOpenTelemetryService.js';
import './media/chatView.css';
import type { URI } from '../../../../base/common/uri.js';
import { LocalChatSessionUri } from '../../../../workbench/contrib/chat/common/model/chatUri.js';
import { ChatView } from '../../../../workbench/contrib/sessions/browser/chat/chatView.js';
import { ISessionsChatViewStateService } from '../../../../workbench/contrib/sessions/browser/chat/chatViewStateService.js';
import { IChatService } from '../../../../workbench/services/chat/common/chatService.js';
import { ISessionProviderScopeService } from '../../../../workbench/contrib/sessions/browser/sessionProviderScope.js';
import { ChatWidgetModel, type ChatWidgetSelection, type IChatWidgetRequestHandler } from '../../../browser/chatWidgetModel.js';
import { SessionInfoRail } from '../../../browser/parts/sessionInfoRail.js';
import type { ISessionsConversationPane } from '../../../browser/parts/sessionView.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { ISessionContext } from '../../../services/sessions/browser/sessionContext.js';
import { NewChatInSessionWidget } from './newChatInSessionWidget.js';
import { NewChatWidget } from './newChatWidget.js';
import type { ChatMessagePresentation } from '../../../../workbench/contrib/chat/browser/chat.js';
import { SessionEnvironmentActions } from './sessionEnvironmentActions.js';
import type { InstantiationService } from '../../../../platform/instantiation/common/instantiationService.js';
import type { SessionChatInputOptions } from './sharedChatInputComposer.js';

export interface INewChatViewOptions {
	readonly model?: typeof ChatWidgetModel;
	readonly panelId: string;
	readonly selection: ChatWidgetSelection;
	readonly createNewSession: () => void;
	readonly onDidChangeInfo: () => void;
	readonly messagePresentation?: ChatMessagePresentation;
	readonly requestHandler?: IChatWidgetRequestHandler;
	readonly input?: SessionChatInputOptions;
}

/** Retains one Code surface and its provider scope when a draft acquires a durable Session identity. */
export class NewChatView extends ChatView<NewChatWidget> implements ISessionsConversationPane {
	private readonly info: SessionInfoRail;
	private viewStateResource: URI | undefined;
	private readonly presentationScope: string | undefined;

	constructor(
		container: HTMLElement,
		options: INewChatViewOptions,
		@ISessionProviderScopeService providerScopes: ISessionProviderScopeService,
		@IChatService chatService: IChatService,
		@ISessionsManagementService sessions: ISessionsManagementService,
		@ISessionsChatViewStateService private readonly viewStateService: ISessionsChatViewStateService,
	) {
		const { selection, panelId, createNewSession, onDidChangeInfo } = options;
		let scope!: InstantiationService;
		super(container, (element, owner) => {
			scope = owner.add(providerScopes.createScope(
				selection.kind === 'session' ? selection.active.session.sessionId : undefined,
				selection.kind === 'untitled' ? selection.session.providerId : undefined,
			));
			const view = scope.getOptional(ISessionsService);
			const model = scope.createInstance(options.model ?? ChatWidgetModel, chatService, {
				selection, requestHandler: options.requestHandler,
				recoverMissingThread: view?.recoverMissingThread.bind(view),
			}, sessions);
			try {
				scope.registerInstance(ISessionContext, model);
				const log = scope.getOptional(ILogService);
				if (log) owner.add(logSessionHistoryBinding(log, model.onDidFinishHistoryBinding));
				return scope.createInstance(model.isNestedDraft ? NewChatInSessionWidget : NewChatWidget,
					element, { panelId, model, createNewSession, messagePresentation: options.messagePresentation, input: options.input });
			} catch (error) {
				model.dispose();
				throw error;
			}
		});
		const model = this.model;
		this.presentationScope = options.input?.draftScope;
		try {
			this.info = this._register(scope.createInstance(SessionInfoRail, this.element, model, () => this.widget.focus(),
				(container: HTMLElement) => scope.createInstance(SessionEnvironmentActions, container, model)));
			this._register(this.info.onDidChange(onDidChangeInfo));
			const updateLoading = () => {
				this.widget.element.querySelector(':scope > .ash-chat-list-widget')?.setAttribute('aria-busy', String(model.state === 'loading'));
				this.restoreConversationViewState();
			};
			this._register(model.onDidChange(updateLoading));
			this._register(model.onDidChangeComposer(() => {
				// The outgoing transcript is still mounted before the model switches Threads.
				this.saveConversationViewState();
				this.viewStateResource = undefined;
			}));
			updateLoading();
		} catch (error) {
			this.dispose();
			throw error;
		}
	}

	public async didHistoryFail(): Promise<boolean> {
		if (!this.sessionId) return false;
		await this.model.pendingHistoryBinding;
		return !!this.model.historyStatus && this.model.items.length === 0;
	}

	public get infoVisible(): boolean { return this.info.visible; }
	public get hasConversation(): boolean { return this.widget.hasConversation; }
	public toggleInfo(): void { this.info.toggle(); }
	public saveState(): Promise<void> { return this.widget.saveState(); }
	public focusDraftPicker(picker: 'workspace' | 'environment'): void {
		if (picker === 'workspace') this.widget.focusWorkspacePicker();
		else this.widget.focusEnvironmentPicker();
	}
	override setVisible(visible: boolean): void {
		if (!visible) this.saveConversationViewState();
		super.setVisible(visible);
		this.info.setVisible(visible);
		this.restoreConversationViewState();
	}

	protected override disposeCore(): void {
		this.saveConversationViewState();
		super.disposeCore();
	}

	private saveConversationViewState(): void {
		if (this.viewStateResource && this.visible) {
			this.viewStateService.set(this.viewStateResource, this.widget.getViewState());
		}
	}

	private restoreConversationViewState(): void {
		if (!this.visible || this.viewStateResource) return;
		const { sessionId, threadId, thread } = this.model;
		if (!sessionId || !threadId || thread?.threadId !== threadId) return;

		// Only a bound transcript can restore a reading anchor or disclosure state.
		const threadResource = LocalChatSessionUri.forSession(sessionId, threadId);
		const resource = this.viewStateResource = this.presentationScope ? threadResource.with({ fragment: this.presentationScope }) : threadResource;
		const state = this.viewStateService.get(resource);
		if (state) this.widget.restoreViewState(state);
	}
}
