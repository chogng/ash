import { type CancellationToken, withAbortSignal } from '../../../../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../../../../base/common/errors.js';
import { generateUuid } from '../../../../../../../base/common/uuid.js';
import { localize } from '../../../../../../../nls.js';
import type { Position } from '../../../../../../../editor/common/core/position.js';
import { CompletionItemKind, type CompletionCandidate, type CompletionContext, type LanguageCompletionProviderCommandRequest } from '../../../../../../../editor/common/languages.js';
import { ILanguageFeaturesService } from '../../../../../../../editor/common/services/languageFeatures.js';
import type { ITextModel } from '../../../../../../../editor/common/model.js';
import { registerWorkbenchContribution2, WorkbenchPhase } from '../../../../../../common/contributions.js';
import { type IChatInputCompletionItem, IChatSessionsService } from '../../../../common/chatSessionsService.js';
import { LocalChatSessionUri } from '../../../../common/model/chatUri.js';
import { IChatWidgetService } from '../../../chat.js';
import type { IChatInputPart } from '../chatInputPart.js';
import { chatInputScheme } from '../chatInputEditorRegistry.js';
import { AgentHostInputCompletionsBase } from './agentHostInputCompletionsBase.js';
import { chatResourceCompletionGroup, createChatSkillCompletionProvider } from './chatInputCompletions.js';

export class AgentHostInputCompletions extends AgentHostInputCompletionsBase<IChatInputPart> {
	static readonly ID = 'workbench.contrib.agentHostInputCompletions';
	// The editor clones command arguments. Keep the original URI and pinned skill on the owning input.
	private readonly candidates = new WeakMap<IChatInputPart, {
		signal: AbortSignal;
		items: Map<string, { attachment: IChatInputCompletionItem['attachment']; text: string; start: number; end: number; }>;
	}>();

	constructor(
		@ILanguageFeaturesService languageFeatures: ILanguageFeaturesService,
		@IChatWidgetService private readonly widgets: IChatWidgetService,
		@IChatSessionsService sessions: IChatSessionsService,
	) {
		super(languageFeatures, sessions, chatInputScheme);
	}

	protected override triggerCharacters(scheme: string, characters: readonly string[]): readonly string[] {
		const triggers = characters.filter(character => character !== '/');
		if (scheme === LocalChatSessionUri.scheme && !triggers.includes('$')) triggers.push('$');
		return triggers;
	}

	protected override _resolveContext(model: ITextModel, position: Position) {
		const input = this.widgets.getWidgetByInputUri(model.uri)?.input;
		const sessionResource = input?.completionSessionResource;
		if (!sessionResource || input?.inputEditor?.getModel() !== model) return undefined;
		const prefix = model.getLineContent(position.lineNumber).slice(0, position.column - 1);
		if (/(?:^|\s)(?:[@#]attachment|#session):\S*$/iu.test(prefix) || (!input.completionSkills && /(?:^|\s)\$\S*$/u.test(prefix))) return undefined;
		return { sessionResource, context: input, lifecycle: input.inputSignal };
	}

	protected override fallback(input: IChatInputPart, model: ITextModel, position: Position, request: CompletionContext, token: CancellationToken) {
		if (!input.completionSkills) return undefined;
		return createChatSkillCompletionProvider(input.completionSkills).provideCompletionItems(model, position, request, token);
	}

	protected override _buildItem(candidate: CompletionCandidate, item: IChatInputCompletionItem, input: IChatInputPart, signal: AbortSignal, text: string, start: number, end: number): CompletionCandidate | undefined {
		const attachment = item.attachment;
		if (attachment.kind === 'text') return candidate;
		if (attachment.kind !== 'skill' && attachment.kind !== 'resource') return undefined;
		let label = candidate.label;
		if (attachment.kind === 'skill') {
			const suggestion = attachment.skill && input.completionSkills?.suggestionFor(attachment.skill);
			if (!suggestion) return undefined;
			label = suggestion.displayName ?? label;
		}
		// A resource is replaced only after capture succeeds. Failed reads preserve the query.
		const insertText = attachment.kind === 'resource' ? text.slice(start, end) : item.insertText;
		let pending = this.candidates.get(input);
		if (!pending || pending.signal !== signal) {
			pending = { signal, items: new Map() };
			this.candidates.set(input, pending);
		}
		const id = generateUuid();
		pending.items.set(id, {
			attachment, start, end,
			text: attachment.kind === 'resource' ? text : text.slice(0, start) + insertText + text.slice(end),
		});
		return {
			...candidate, label, insertText,
			command: { id: 'ash.chat.acceptHostInputCompletion', title: localize('chat.context.add', 'Add context'), arguments: [id] },
			kind: attachment.kind === 'skill' ? CompletionItemKind.Reference : candidate.kind,
			group: attachment.kind === 'resource' && text[start] === '@' ? chatResourceCompletionGroup(!!attachment.isDirectory) : undefined,
		};
	}

	protected override executeCompletionCommand = async (request: LanguageCompletionProviderCommandRequest, token: CancellationToken): Promise<void> => {
		const input = request.resource && this.widgets.getWidgetByInputUri(request.resource)?.input;
		const id = request.command.arguments[0];
		if (!input?.completionSessionResource || typeof id !== 'string' || token.isCancellationRequested) return;
		const pending = this.candidates.get(input);
		if (!pending || pending.signal.aborted) return;
		const candidate = pending.items.get(id);
		if (!candidate || candidate.text !== request.snapshot.getText()) return;
		this.candidates.delete(input);
		const { attachment, start, end } = candidate;
		if (attachment.kind === 'skill' && attachment.skill) input.captureSkill(attachment.skill);
		if (attachment.kind === 'resource') {
			try {
				await withAbortSignal(token, signal => input.acceptResourceCompletion(attachment.uri, !!attachment.isDirectory, { start, end }, AbortSignal.any([signal, pending.signal])));
			} catch (error) {
				if (!isCancellationError(error)) throw error;
			}
		}
	};
}

registerWorkbenchContribution2(AgentHostInputCompletions.ID, AgentHostInputCompletions, WorkbenchPhase.Eventually);
