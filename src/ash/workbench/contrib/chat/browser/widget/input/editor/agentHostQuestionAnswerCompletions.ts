import { type CancellationToken, withAbortSignal } from '../../../../../../../base/common/cancellation.js';
import { Event } from '../../../../../../../base/common/event.js';
import { Disposable, MutableDisposable } from '../../../../../../../base/common/lifecycle.js';
import type { Position } from '../../../../../../../editor/common/core/position.js';
import { Range } from '../../../../../../../editor/common/core/range.js';
import { type CompletionContext, CompletionItemKind, type CompletionItemProvider, type CompletionList } from '../../../../../../../editor/common/languages.js';
import type { ITextModel } from '../../../../../../../editor/common/model.js';
import { ILanguageFeaturesService } from '../../../../../../../editor/common/services/languageFeatures.js';
import { IAgentHostInputCompletionService } from '../../../../../../../platform/agentHost/common/agentService.js';
import { IWorkspaceContextService } from '../../../../../../../platform/workspace/common/workspace.js';
import { LocalChatSessionUri } from '../../../../common/model/chatUri.js';
import { CHAT_QUESTION_ANSWER_SCHEME, getChatQuestionAnswerSessionResource } from '../../chatContentParts/chatQuestionAnswerEditor.js';
import { createHostCompletionRequest } from './agentHostInputCompletionsBase.js';
import { isAtTriggerCharacterToken, isBareChatCompletion } from './chatInputCompletionUtils.js';

/** Answer completions apply one plain text edit without attaching resources to the conversation. */
export class AgentHostQuestionAnswerCompletions extends Disposable implements CompletionItemProvider {
	triggerCharacters: readonly string[] = [];

	constructor(
		private readonly sessionId: string,
		private readonly isEnabled: (model: ITextModel) => boolean,
		@ILanguageFeaturesService languageFeatures: ILanguageFeaturesService,
		@IAgentHostInputCompletionService private readonly completions: IAgentHostInputCompletionService,
		@IWorkspaceContextService private readonly workspace: IWorkspaceContextService,
	) {
		super();
		const provider = this._register(new MutableDisposable());
		const register = () => {
			this.triggerCharacters = completions.getTriggerCharacters(sessionId);
			provider.value = this.triggerCharacters.length
				? languageFeatures.completionProvider.register({ scheme: CHAT_QUESTION_ANSWER_SCHEME, hasAccessToAllModels: true }, this)
				: undefined;
		};
		register();
		this._register(Event.any(completions.onDidChangeConnection, workspace.onDidChangeWorkspace)(register));
	}

	provideCompletionItems(document: ITextModel, position: Position, _context: CompletionContext, token: CancellationToken): Promise<CompletionList | undefined> | undefined {
		if (!this.isEnabled(document) || !isAtTriggerCharacterToken(document, position, this.triggerCharacters)) return undefined;
		const session = getChatQuestionAnswerSessionResource(document.uri);
		const conversation = session && LocalChatSessionUri.parse(session);
		if (!conversation || conversation.sessionId !== this.sessionId) return undefined;
		return withAbortSignal(token, async signal => {
			const text = document.getValue();
			const offset = document.getOffsetAt(position);
			const bare = isBareChatCompletion(text.slice(0, offset));
			const request = createHostCompletionRequest(text, offset, this.workspace.getWorkspace(), conversation);
			const items = await this.completions.complete(request, signal);
			if (signal.aborted || document.isDisposed() || !this.isEnabled(document)) return undefined;
			return {
				incomplete: true,
				suggestions: items.map((item, index) => {
					const end = item.end + (item.insertText.endsWith(' ') && /[ \t]/u.test(text[item.end] ?? '') ? 1 : 0);
					return {
						label: item.label, detail: item.detail,
						kind: item.value.kind === 'resource' ? item.value.isDirectory ? CompletionItemKind.Folder : CompletionItemKind.File : CompletionItemKind.Text,
						range: Range.fromPositions(document.getPositionAt(item.start), document.getPositionAt(end)),
						insertText: item.insertText, filterText: text.slice(item.start, offset),
						preselect: !bare && item.preselect, sortText: String(index).padStart(6, '0'),
					};
				}),
			};
		});
	}
}
