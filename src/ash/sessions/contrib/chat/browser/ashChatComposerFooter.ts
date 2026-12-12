import { Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { observableFromEvent, type IObservable } from '../../../../base/common/observable.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import type { IChatWidgetModel } from '../../../../workbench/contrib/chat/browser/widget/chatWidget.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ChatDraftProjectPicker, type ChatDraftProjectPickerSource, type ChatDraftProjectPickerState } from './chatDraftProjectPicker.js';
import type { ReplyChatDraftPicker } from './replyChatInput.js';
import { SessionWorkspaceStatus } from './sessionWorkspaceStatus.js';

/** Adapts the current Ash draft and saved conversation to their footer controls. */
export class AshChatComposerFooter extends Disposable implements ReplyChatDraftPicker {
	private readonly picker: ChatDraftProjectPicker;

	constructor(
		footer: HTMLElement,
		visible: IObservable<boolean>,
		model: IChatWidgetModel,
		@ISessionsManagementService sessions: ISessionsManagementService,
		@IInstantiationService instantiation: IInstantiationService,
	) {
		super();
		const state = observableFromEvent<ChatDraftProjectPickerState | undefined>(this, Event.any(model.onDidChange, sessions.onDidChange), () => {
			const draft = model.untitledSessionId && sessions.untitledSessions.find(candidate => candidate.untitledSessionId === model.untitledSessionId);
			if (!draft || draft.kind !== 'chat' || draft.forkSource || model.threadId) return undefined;
			const { aiDisabled, phase } = model.inputState;
			return {
				identity: draft.untitledSessionId,
				enabled: !aiDisabled && phase !== 'submitting',
				project: draft.projectId ? { source: 'ash', id: draft.projectId } : undefined,
			};
		});
		this._register(instantiation.createInstance(SessionWorkspaceStatus, footer, model));
		this.picker = this._register(instantiation.createInstance(ChatDraftProjectPicker, footer, visible, {
			state,
			setProject: project => {
				const current = state.get();
				return !!current?.enabled && project?.source !== 'provider' && sessions.setUntitledChatProject(current.identity, project?.id);
			},
		} satisfies ChatDraftProjectPickerSource));
	}

	getAttachMenuProjectActions() {
		return this.picker.getAttachMenuProjectActions();
	}
}
