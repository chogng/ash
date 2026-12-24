import { Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { observableFromEvent, type IObservable } from '../../../../base/common/observable.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import type { IChatWidgetModel } from '../../../../workbench/contrib/chat/browser/widget/chatWidget.js';
import type { ChatInputCompactControls, ChatInputControlHosts } from '../../../../workbench/contrib/chat/browser/widget/input/chatInputSurface.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ChatDraftProjectPicker, type ChatDraftProjectPickerSource, type ChatDraftProjectPickerState } from './chatDraftProjectPicker.js';
import { SessionWorkspaceStatus } from './sessionWorkspaceStatus.js';
import { canChangeChatContext } from '../../../../workbench/contrib/sessions/browser/chat/chatInputState.js';

/** Adapts the draft project picker and saved chat workspace status to the composer. */
export class AshChatComposerFooter extends Disposable implements ChatInputCompactControls {
	private readonly picker: ChatDraftProjectPicker;

	constructor(
		hosts: ChatInputControlHosts,
		visible: IObservable<boolean>,
		model: IChatWidgetModel,
		@ISessionsManagementService sessions: ISessionsManagementService,
		@IInstantiationService instantiation: IInstantiationService,
	) {
		super();
		const state = observableFromEvent<ChatDraftProjectPickerState | undefined>(this, Event.any(model.onDidChange, sessions.onDidChange), () => {
			const draft = model.untitledSessionId && sessions.untitledSessions.find(candidate => candidate.untitledSessionId === model.untitledSessionId);
			if (!draft || draft.mode !== 'chat' || draft.forkSource || model.threadId) return undefined;
			return {
				identity: `${model.composerGeneration}:${draft.untitledSessionId}`,
				enabled: canChangeChatContext(model.inputState) && sessions.canEditUntitledSessionContext(draft.untitledSessionId, 'projectId'),
				project: draft.projectId ? { source: 'ash', id: draft.projectId } : undefined,
			};
		});
		this._register(instantiation.createInstance(SessionWorkspaceStatus, hosts.footer, model));
		this.picker = this._register(instantiation.createInstance(ChatDraftProjectPicker, hosts.contextKeyService, visible, {
			state,
			setProject: project => {
				const id = model.untitledSessionId;
				return !!id && !!state.get()?.enabled && project?.source !== 'provider' && sessions.setUntitledSessionProject(id, project?.id);
			},
		} satisfies ChatDraftProjectPickerSource));
	}

	get actionViewItemProvider() { return this.picker.actionViewItemProvider; }
}
