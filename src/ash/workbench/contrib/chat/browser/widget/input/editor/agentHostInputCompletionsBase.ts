import { raceCancellationError } from '../../../../../../../base/common/async.js';
import { CancellationTokenSource, type CancellationToken } from '../../../../../../../base/common/cancellation.js';
import { isCancellationError, onUnexpectedError } from '../../../../../../../base/common/errors.js';
import { Disposable, DisposableMap, DisposableStore, toDisposable } from '../../../../../../../base/common/lifecycle.js';
import type { URI } from '../../../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../../../base/common/uuid.js';
import type { Position } from '../../../../../../../editor/common/core/position.js';
import { Range } from '../../../../../../../editor/common/core/range.js';
import { CompletionItemKind, type CompletionCandidate, type CompletionCandidateList, type CompletionContext, type CompletionProviderRegistrationOptions } from '../../../../../../../editor/common/languages.js';
import type { ITextModel } from '../../../../../../../editor/common/model.js';
import type { ILanguageFeaturesService } from '../../../../../../../editor/common/services/languageFeatures.js';
import type { IChatInputCompletionItem, IChatSessionsService } from '../../../../common/chatSessionsService.js';
import { isAtTriggerCharacterToken, isBareChatCompletion } from './chatInputCompletionUtils.js';

/** Owns the editor registrations for this window, one per contributing session scheme. */
export abstract class AgentHostInputCompletionsBase<TContext> extends Disposable {
	private readonly registrations = this._register(new DisposableMap<string, DisposableStore>());

	constructor(
		private readonly languageFeatures: ILanguageFeaturesService,
		private readonly sessions: IChatSessionsService,
		private readonly inputScheme: string,
	) {
		super();
		this._register(sessions.onDidChangeContentProviderSchemes(({ added, removed, changed }) => {
			for (const scheme of removed) this.registrations.deleteAndDispose(scheme);
			for (const scheme of [...added, ...(changed ?? [])]) this._registerForScheme(scheme);
		}));
		for (const scheme of sessions.getContentProviderSchemes()) this._registerForScheme(scheme);
	}

	private _registerForScheme(scheme: string): void {
		const store = this.registrations.set(scheme, new DisposableStore());
		const lifetime = new AbortController();
		store.add(toDisposable(() => lifetime.abort()));
		void this.sessions.getChatInputCompletionTriggerCharacters(scheme).then(characters => {
			if (store.isDisposed || !characters) return;
			const triggers = this.triggerCharacters(scheme, characters);
			if (!triggers.length) return;
			store.add(this.languageFeatures.completionProvider.register({
				id: 'ash.chat.agentHost.' + generateUuid(),
				selector: { scheme: this.inputScheme, hasAccessToAllModels: true },
				languageIds: ['*'],
				triggerCharacters: triggers,
				provideCompletionItems: (model, position, context, token) => {
					if (store.isDisposed || model.isDisposed() || !isAtTriggerCharacterToken(model, position, triggers)) return undefined;
					return this._provide(model, position, context, token, scheme, lifetime.signal);
				},
				executeCompletionCommand: this.executeCompletionCommand?.bind(this),
			}));
		}).catch(error => { if (!store.isDisposed) onUnexpectedError(error); });
	}

	protected triggerCharacters(_scheme: string, characters: readonly string[]): readonly string[] { return characters; }
	protected abstract _resolveContext(model: ITextModel, position: Position): { sessionResource: URI; context: TContext; lifecycle?: AbortSignal; } | undefined;
	protected executeCompletionCommand?: CompletionProviderRegistrationOptions['executeCompletionCommand'];
	protected fallback?(context: TContext, model: ITextModel, position: Position, request: CompletionContext, token: CancellationToken): ReturnType<CompletionProviderRegistrationOptions['provideCompletionItems']>;

	private async _provide(model: ITextModel, position: Position, request: CompletionContext, token: CancellationToken, scheme: string, lifetime: AbortSignal): Promise<CompletionCandidateList | undefined> {
		const target = this._resolveContext(model, position);
		if (!target || target.sessionResource.scheme !== scheme) return undefined;
		const { sessionResource, context, lifecycle } = target;
		const signal = lifecycle ? AbortSignal.any([lifetime, lifecycle]) : lifetime;
		using source = CancellationTokenSource.fromAbortSignal(signal);
		using listener = token.onCancellationRequested(() => source.cancel());
		if (token.isCancellationRequested || source.token.isCancellationRequested) return undefined;
		const version = model.getVersionId();
		const text = model.getValue();
		const offset = model.getOffsetAt(position);
		try {
			const result = await raceCancellationError(this.sessions.provideChatInputCompletions(sessionResource, { text, offset }, source.token), source.token);
			if (source.token.isCancellationRequested || model.isDisposed() || model.getVersionId() !== version) return undefined;
			const current = this._resolveContext(model, position);
			if (!current || current.lifecycle !== lifecycle || current.sessionResource.toString() !== sessionResource.toString()) return undefined;
			if (!result) return await this.fallback?.(context, model, position, request, source.token) ?? undefined;
			const bare = isBareChatCompletion(text.slice(0, offset));
			const suggestions: CompletionCandidate[] = [];
			for (const [index, item] of result.items.entries()) {
				const attachment = item.attachment;
				const start = model.getOffsetAt(item.start ?? position);
				let end = model.getOffsetAt(item.end ?? position);
				// Leave the following space intact until a resource has been attached.
				if (item.insertText.endsWith(' ') && /[ \t]/u.test(text[end] ?? '') && !(attachment.kind === 'resource' && this.executeCompletionCommand)) end++;
				const candidate = this._buildItem({
					id: String(index), label: item.label ?? item.insertText, detail: item.detail,
					kind: attachment.kind === 'resource' ? attachment.isDirectory ? CompletionItemKind.Folder : CompletionItemKind.File : CompletionItemKind.Text,
					range: Range.fromPositions(item.start ?? position, model.getPositionAt(end)),
					insertText: item.insertText, filterText: text.slice(start, offset),
					preselect: !bare && item.preselect, sortText: String(index).padStart(6, '0'),
				}, item, context, signal, text, start, end);
				if (candidate) suggestions.push(candidate);
			}
			return { incomplete: true, suggestions };
		} catch (error) {
			if (source.token.isCancellationRequested || isCancellationError(error)) return undefined;
			throw error;
		}
	}

	protected _buildItem(candidate: CompletionCandidate, _item: IChatInputCompletionItem, _context: TContext, _signal: AbortSignal, _text: string, _start: number, _end: number): CompletionCandidate | undefined {
		return candidate;
	}
}
