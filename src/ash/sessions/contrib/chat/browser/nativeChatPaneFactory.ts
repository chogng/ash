import { SessionArtifacts } from '../../../../workbench/contrib/sessions/browser/chat/sessionArtifacts.js';
import { ISessionProviderScopeService } from '../../../../workbench/contrib/sessions/browser/sessionProviderScope.js';
import { ScopedSessionConversationPane } from '../../../browser/parts/scopedSessionConversationPane.js';
import type { SessionsViewSelection } from '../../../../workbench/services/sessions/browser/visibleSessions.js';
import type { ISessionsConversationPane } from '../../../../workbench/contrib/sessions/browser/parts/sessionView.js';
import { NativeChatWidget } from './widget/nativeChatWidget.js';
import { AshChatModel } from './ashChatModel.js';
import { ReplyChatInputFactory } from '../../../../workbench/contrib/sessions/browser/chat/replyChatInput.js';
import type { ChatInputDelegate } from '../../../../workbench/contrib/chat/browser/widget/input/chatInput.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import type { InstantiationService } from '../../../../platform/instantiation/common/instantiationService.js';

/** Composes the native Chat pane in the selected provider scope. */
export class NativeChatPaneFactory extends Disposable {
	constructor(
		@ISessionProviderScopeService private readonly providerScopes: ISessionProviderScopeService,
	) {
		super();
	}

	public createModel(selection: SessionsViewSelection, owner: DisposableStore): AshChatModel {
		const scope = owner.add(this.createScope(selection));
		return owner.add(this.instantiateModel(scope, selection));
	}

	public createPane(container: HTMLElement, panelId: string, selection: SessionsViewSelection, createNewSession: () => void): ISessionsConversationPane {
		const owner = new DisposableStore();
		let model: AshChatModel | undefined;
		try {
			const scope = owner.add(this.createScope(selection));
			model = this.instantiateModel(scope, selection);
			const inputModel = model;
			const inputs = scope.createInstance(ReplyChatInputFactory);
			const pane = scope.createInstance<NativeChatWidget<AshChatModel>>(NativeChatWidget, container, panelId, model, createNewSession,
				(inputContainer: HTMLElement, delegate: ChatInputDelegate) => inputs.createSessionInput(inputContainer, delegate, inputModel, owner));
			owner.add(scope.createInstance(SessionArtifacts, pane, model));
			return new ScopedSessionConversationPane(pane, owner, model);
		} catch (error) { model?.dispose(); owner.dispose(); throw error; }
	}
	private createScope(selection: SessionsViewSelection): InstantiationService {
		return this.providerScopes.createScope(selection.kind === 'session' ? selection.active.session.sessionId : undefined, selection.kind === 'untitled' ? selection.session.providerId : undefined);
	}

	private instantiateModel(scope: InstantiationService, selection: SessionsViewSelection): AshChatModel {
		return scope.createInstance(AshChatModel, selection, 'session');
	}
}
