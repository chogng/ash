import { transaction } from '../../../../../base/common/observable.js';
import type { ModelReasoningEffort } from '../../../../services/chat/common/modelCatalog.js';
import type { ISessionHost } from '../../../../services/sessions/browser/sessionHost.js';
import { ChatModelSource, type ModelRef } from '../../../../services/sessions/common/session.js';
import { chatComposer } from '../../common/sessionModel.js';

/** All presentations of a chat share the choice, including an explicit reset to Auto. */
export class SessionModelSelection {
	constructor(private readonly host: ISessionHost) { }

	get effort() { return chatComposer(this.host.chat.get())?.effortChoice.get(); }

	resolve(lastTurn: { readonly model?: ModelRef | null; readonly modelRouting?: unknown; } | undefined) {
		const chat = this.host.chat.get();
		const state = chatComposer(chat);
		const choice = state?.modelChoice.get();
		const inherited = this.host.session.get()?.model.get() ?? undefined;
		const restored = chat?.modelSource.get() === ChatModelSource.Chosen && chat.modelId.get() === state?.ownModelRef?.model
			? state?.ownModelRef : undefined;
		return {
			model: choice?.model ?? lastTurn?.model ?? restored ?? inherited,
			automatic: choice ? !choice.model : lastTurn?.modelRouting !== undefined,
		};
	}

	select(model: ModelRef | undefined, effort: ModelReasoningEffort | undefined, reset = false): void {
		const state = chatComposer(this.host.chat.get());
		transaction(tx => {
			state?.modelChoice.set(reset ? undefined : { model }, tx);
			state?.effortChoice.set(reset ? undefined : { effort }, tx);
		});
	}
}
