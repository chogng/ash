import { withAbortSignal, CancellationToken } from '../../../../../../../base/common/cancellation.js';
import { raceCancellationError } from '../../../../../../../base/common/async.js';
import { CancellationError } from '../../../../../../../base/common/errors.js';
import { toDisposable } from '../../../../../../../base/common/lifecycle.js';
import type { URI } from '../../../../../../../base/common/uri.js';
import { localize } from '../../../../../../../nls.js';
import { Range } from '../../../../../../../editor/common/core/range.js';
import { createCompletionRequest, CompletionItemKind, type LanguageCompletionProviderRequest, type CompletionCandidateList } from '../../../../../../../editor/common/languages.js';
import { ILanguageFeaturesService } from '../../../../../../../editor/common/services/languageFeatures.js';
import type { ITextModel } from '../../../../../../../editor/common/model.js';
import { IAgentHostInputCompletionService } from '../../../../../../../platform/agentHost/common/agentService.js';
import type { AgentHostInputCompletionItem } from '../../../../../../../platform/agentHost/common/agent.js';
import type { SkillReference } from '../../../../../../../platform/agentHost/common/appServerApi.js';
import { IWorkspaceContextService, type IWorkspace } from '../../../../../../../platform/workspace/common/workspace.js';
import { AgentHostInputCompletionsBase, createHostCompletionRequest } from './agentHostInputCompletionsBase.js';
import { chatResourceCompletionGroup, createChatSkillCompletionProvider } from './chatInputCompletions.js';
import { isBareChatCompletion } from './chatInputCompletionUtils.js';
import type { SkillSelectorCatalog } from '../../../../common/skillSelectors.js';

interface AcceptedCompletion {
	readonly item: AgentHostInputCompletionItem;
	readonly text: string;
	readonly workspace: IWorkspace;
	readonly lifecycle: AbortSignal;
}

/** Composer-owned admission; the provider never keeps a second attachment inventory. */
export interface AgentHostInputCompletionHost {
	readonly skills: boolean;
	readonly fallbackSkills?: SkillSelectorCatalog;
	currentLifecycle(): AbortSignal;
	getContext(): { readonly sessionId?: string; readonly threadId?: string; };
	isEnabled(): boolean;
	acceptSkill(skill: SkillReference): void;
	acceptResource(resource: URI, isDirectory: boolean, replacement: { readonly start: number; readonly end: number; }, signal: AbortSignal): Promise<void>;
}

/** Maps host candidates to editor edits, then admits captured resources or pinned skills. */
export class AgentHostInputCompletions extends AgentHostInputCompletionsBase {
	private readonly candidates = new Map<string, AcceptedCompletion>();
	private generation = 0;
	private registered = false;
	private workspaceLifetime = new AbortController();

	constructor(
		model: ITextModel,
		private readonly host: AgentHostInputCompletionHost,
		@ILanguageFeaturesService languageFeatures: ILanguageFeaturesService,
		@IAgentHostInputCompletionService private readonly completions: IAgentHostInputCompletionService,
		@IWorkspaceContextService private readonly workspace: IWorkspaceContextService,
	) {
		super(model, () => host.currentLifecycle(), () => host.isEnabled(), languageFeatures);
		const retire = () => {
			this.workspaceLifetime.abort();
			this.workspaceLifetime = new AbortController();
			this.candidates.clear();
			if (this.registered) this.register();
		};
		this._register(workspace.onDidChangeWorkspace(retire));
		this._register(completions.onDidChangeConnection(retire));
		this._register(toDisposable(() => this.workspaceLifetime.abort()));
	}

	public register(): void {
		this.registered = true;
		const service = this.completions;
		const host = this.host;
		const fallback = host.skills && host.fallbackSkills ? createChatSkillCompletionProvider(host.fallbackSkills) : undefined;
		this.registerProvider({
			get triggerCharacters() {
				const triggers = service.getTriggerCharacters(host.getContext().sessionId)
					.filter(character => character !== '/' && (character !== '$' || host.skills));
				if (fallback && !triggers.includes('$')) triggers.push('$');
				return triggers;
			},
			provideCompletionItems: (document, position, context, token) => {
				const prefix = document.getLineContent(position.lineNumber).slice(0, position.column - 1);
				if (/(?:^|\s)(?:[@#]attachment|#session):\S*$/iu.test(prefix)) return undefined;
				if (fallback && /(?:^|\s)\$\S*$/u.test(prefix) && !service.getTriggerCharacters(host.getContext().sessionId).includes('$')) {
					return fallback.provideCompletionItems(document, position, context, token);
				}
				const request = createCompletionRequest(document, position, context);
				return this.provideCandidates(request, token);
			},
			executeCompletionCommand: async (request, token) => {
				return withAbortSignal(token, async signal => {
					const id = request.command.arguments[0];
					const candidate = typeof id === 'string' ? this.candidates.get(id) : undefined;
					this.candidates.clear();
					if (!candidate || candidate.workspace !== this.workspace.getWorkspace() || candidate.lifecycle !== this.currentLifecycle()
						|| candidate.text !== request.snapshot.getText()) throw new CancellationError();
					const value = candidate.item.value;
					if (value.kind === 'skill') this.host.acceptSkill(value.skill);
					if (value.kind === 'resource') await this.host.acceptResource(value.resource, value.isDirectory, candidate.item, AbortSignal.any([signal, this.workspaceLifetime.signal]));
				});
			},
		});
	}

	private async provideCandidates(request: LanguageCompletionProviderRequest, token: CancellationToken): Promise<CompletionCandidateList> {
		return withAbortSignal(token, async signal => {
			signal = AbortSignal.any([signal, this.workspaceLifetime.signal]);
			const text = request.snapshot.getText();
			const offset = this.model.getOffsetAt(request.position);
			const bare = isBareChatCompletion(text.slice(0, offset));
			const workspace = this.workspace.getWorkspace();
			const lifecycle = this.currentLifecycle();
			const generation = ++this.generation;
			const found = await raceCancellationError(this.completions.complete(createHostCompletionRequest(text, offset, workspace, this.host.getContext()), signal), signal);
			if (signal.aborted || workspace !== this.workspace.getWorkspace() || generation !== this.generation) throw new CancellationError();
			this.candidates.clear();
			return {
				suggestions: found.flatMap((item, index) => {
					const value = item.value;
					if (value.kind === 'command') return [];
					let label = item.label;
					if (value.kind === 'skill') {
						if (!this.host.skills) return [];
						const catalog = this.host.fallbackSkills;
						const suggestion = catalog?.suggestionFor(value.skill);
						if (catalog && !suggestion) return [];
						label = suggestion?.displayName ?? item.label;
					}
					const id = `${generation}:${index}`;
					// A resource is replaced only after capture succeeds. Failed reads preserve the query.
					const insertText = value.kind === 'resource' ? text.slice(item.start, item.end) : item.insertText;
					this.candidates.set(id, { item, text: text.slice(0, item.start) + insertText + text.slice(item.end), workspace, lifecycle });
					return [{
						id, label, insertText,
						kind: value.kind === 'skill' ? CompletionItemKind.Reference : value.isDirectory ? CompletionItemKind.Folder : CompletionItemKind.File,
						group: value.kind === 'resource' && text[item.start] === '@' ? chatResourceCompletionGroup(value.isDirectory) : undefined,
						range: Range.fromPositions(this.model.getPositionAt(item.start), this.model.getPositionAt(item.end)),
						filterText: text.slice(item.start, offset), detail: item.detail, sortText: index.toString().padStart(6, '0'), preselect: !bare && item.preselect,
						command: { id: 'ash.chat.acceptHostInputCompletion', title: localize('chat.context.add', 'Add context'), arguments: [id] },
					}];
				}),
				incomplete: true,
			};
		});
	}
}
