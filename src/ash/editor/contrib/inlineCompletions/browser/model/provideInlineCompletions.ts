import { CancellationTokenSource, type CancellationToken } from '../../../../../base/common/cancellation.js';
import { onUnexpectedExternalError } from '../../../../../base/common/errors.js';
import { DirectedGraph } from './graph.js';
import type { InlineCompletionsSource, InlineSuggestionLifetime } from './inlineCompletionsSource.js';
import type { InlineSuggestion } from './inlineCompletionsModel.js';
import { type Position } from '../../../../common/core/position.js';
import { type LanguageFeatureRegistry } from '../../../../common/languageFeatureRegistry.js';
import { InlineCompletionTriggerKind, type InlineCompletion, type InlineCompletionsProvider, type InlineCompletionContext, type InlineCompletionsDisposeReason } from '../../../../common/languages.js';
import { type TextModel } from '../../../../common/model/textModel.js';
import { Range } from '../../../../common/core/range.js';
import { normalizeTextLineEndings } from '../../../../common/core/textChange.js';
import { type ILanguageConfigurationService } from '../../../../common/languages/languageConfigurationRegistry.js';
import { fixBracketsInLine } from '../../../../common/model/bracketPairsTextModelPart/fixBrackets.js';
import { createSnippetVariables, parseSnippet, type Snippet } from '../../../snippet/common/snippetParser.js';
import { LineTokens } from '../../../../common/tokens/lineTokens.js';

export type NormalizedInlineCompletion = Omit<InlineCompletion, 'insertText'> & {
	readonly insertText: string;
	readonly snippet?: Snippet;
	readonly lifetime: InlineSuggestionLifetime;
};

/** Independent providers race. A dependent provider waits only for groups it yields to. */
export async function provideInlineCompletions(
	model: TextModel,
	providers: LanguageFeatureRegistry<InlineCompletionsProvider>,
	position: Position,
	context: InlineCompletionContext,
	source: InlineCompletionsSource,
	languageConfigurationService: ILanguageConfigurationService,
	resolve: (item: NormalizedInlineCompletion) => InlineSuggestion | undefined,
	matchProvider?: (provider: InlineCompletionsProvider) => boolean,
): Promise<InlineSuggestion[]> {
	const { token } = source;
	const version = model.getVersionId();
	const languageId = model.getLanguageId();
	const request = { model, position, languageId, context };
	const running = new Set<CancellationTokenSource>();
	const ordered = providers.ordered(model);
	const selected = matchProvider && ordered.find(matchProvider);
	const excluded = new Set(ordered.flatMap(p => p.excludesGroupIds ?? []));
	const available = selected ? [selected] : ordered.filter(p => !p.groupId || !excluded.has(p.groupId));
	const names = available.map(p => p.providerId?.toStringWithoutVersion() ?? p.displayName ?? p.groupId ?? 'unknown').join(',');
	const graph = DirectedGraph.from(available, provider => available.filter(p => !!p.groupId && provider.yieldsToGroupIds?.includes(p.groupId)));
	graph.removeCycles();
	const suggestions: InlineSuggestion[] = [];
	const queries = new Map<InlineCompletionsProvider, Promise<boolean>>();
	let pending = available.length;
	let winner = false;
	let finish!: () => void;
	const ready = new Promise<void>(resolve => { finish = resolve; });
	const cancellation = token.onCancellationRequested(finish);

	function query(provider: InlineCompletionsProvider): Promise<boolean> {
		const cached = queries.get(provider);
		if (cached) return cached;
		if (token.isCancellationRequested) return Promise.resolve(false);
		const controller = new CancellationTokenSource(token);
		running.add(controller);
		const task = run(provider, controller).catch(error => {
			if (!controller.token.isCancellationRequested) onUnexpectedExternalError(error);
			return false;
		}).finally(() => {
			running.delete(controller);
			controller.dispose();
			if (--pending === 0) finish();
		});
		queries.set(provider, task);
		return task;
	}

	async function run(provider: InlineCompletionsProvider, controller: CancellationTokenSource): Promise<boolean> {
		const providerToken = controller.token;
		const current = () => !providerToken.isCancellationRequested && !model.isDisposed()
			&& model.getVersionId() === version && model.getLanguageId() === languageId;
		const reason = (): InlineCompletionsDisposeReason => ({ kind: winner ? 'lostRace' : 'tokenCancellation' });
		for (const preferred of graph.getOutgoing(provider)) {
			if (await query(preferred)) return false;
		}
		if (!current()) return false;
		const start = Date.now();
		const result = await provider.provideInlineCompletions(model, position, context, providerToken);
		if (!result) return false;
		const list = source.add(provider, result, request, start, names, current() ? undefined : reason());
		if (!current()) return false;
		using release = providerToken.onCancellationRequested(() => source.release(list, reason()));
		const candidates: InlineSuggestion[] = [];
		for (const lifetime of list) {
			try {
				const item = normalizeItem(lifetime, model);
				const edit = lifetime.original.showInlineEditMenu || item.isInlineEdit || item.jumpToPosition || item.uri;
				if (edit ? !context.includeInlineEdits : !context.includeInlineCompletions) continue;
				const completed = item.completeBracketPairs && (!item.uri || item.uri.toString() === model.uri.toString())
					? await completeBrackets(model, item, position, providerToken, languageConfigurationService) : item;
				if (!current()) { source.release(list, reason()); return false; }
				const suggestion = resolve(completed);
				if (suggestion) candidates.push(suggestion);
			} catch (error) {
				if (!providerToken.isCancellationRequested) onUnexpectedExternalError(error);
			}
		}
		if (providerToken.isCancellationRequested) return false;
		if (!candidates.length) source.release(list, { kind: 'notTaken' });
		running.delete(controller);
		suggestions.push(...candidates);
		if (context.triggerKind === InlineCompletionTriggerKind.Automatic && candidates.some(s => s.kind === 'ghostText' && !s.item.lifetime.original.showInlineEditMenu)) {
			winner = true;
			source.finish();
			for (const other of running) other.cancel();
			finish();
		}
		return candidates.length > 0;
	}

	for (const provider of available) void query(provider);
	if (pending) await ready;
	cancellation.dispose();
	if (!winner) source.finish();
	return suggestions.sort((a, b) => Number(!!a.item.lifetime.original.showInlineEditMenu) - Number(!!b.item.lifetime.original.showInlineEditMenu));
}

function normalizeItem(lifetime: InlineSuggestionLifetime, model: TextModel): NormalizedInlineCompletion {
	const item = lifetime.original;
	if (!item || typeof item !== 'object' || !item.jumpToPosition && typeof item.insertText !== 'string' && typeof item.insertText?.snippet !== 'string') {
		throw new TypeError('Inline completion must contain insert text');
	}
	if (item.completeBracketPairs !== undefined && typeof item.completeBracketPairs !== 'boolean') throw new TypeError('Inline completion completeBracketPairs must be a boolean');
	const snippet = !item.insertText || typeof item.insertText === 'string' || item.jumpToPosition ? undefined : parseSnippet(normalizeTextLineEndings(item.insertText.snippet), {
		variables: createSnippetVariables(item.uri ?? model.uri),
	});
	return Object.freeze({
		lifetime,
		insertText: item.jumpToPosition ? '' : typeof item.insertText === 'string' ? item.insertText : snippet!.text,
		...(snippet ? { snippet } : {}),
		...(item.supportsRename ? { supportsRename: true } : {}),
		...(item.uri ? { uri: item.uri } : {}),
		...(item.correlationId !== undefined ? { correlationId: item.correlationId } : {}),
		...(item.isInlineEdit !== undefined ? { isInlineEdit: item.isInlineEdit } : {}),
		...(item.showRange ? { showRange: Range.lift(item.showRange) } : {}),
		...(item.jumpToPosition ? { jumpToPosition: item.jumpToPosition } : {}),
		...(item.completeBracketPairs === undefined ? {} : { completeBracketPairs: item.completeBracketPairs }),
		...(item.range && !item.jumpToPosition ? { range: item.range } : {}),
		...(item.filterText !== undefined ? { filterText: item.filterText } : {}),
		...(item.commandId !== undefined ? { commandId: item.commandId } : {}),
		...(item.additionalTextEdits ? { additionalTextEdits: Object.freeze([...item.additionalTextEdits]) } : {}),
	});
}

async function completeBrackets(model: TextModel, item: NormalizedInlineCompletion, position: Position, token: CancellationToken, languageConfigurationService: ILanguageConfigurationService): Promise<NormalizedInlineCompletion> {
	const range = item.range ?? Range.fromPositions(position);
	const prefix = model.getLineContent(range.startLineNumber).slice(0, range.startColumn - 1);
	const text = prefix + normalizeTextLineEndings(item.insertText);
	const lines = await model.tokenization.tokenizeLinesAtAsync(range.startLineNumber, text.split('\n'), token);
	if (!lines || token.isCancellationRequested) return item;
	const segments: { text: string; metadata: number; }[] = [];
	for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
		const line = lines[lineIndex]!;
		for (let index = 0; index < line.getCount(); index++) {
			const start = index === 0 ? 0 : line.getEndOffset(index - 1);
			segments.push({ text: line.getLineContent().slice(start, line.getEndOffset(index)), metadata: line.getMetadata(index) });
		}
		if (lineIndex < lines.length - 1) segments.push({ text: '\n', metadata: line.getMetadata(line.getCount() - 1) });
	}
	const tokens = LineTokens.createFromTextAndMetadata(segments, lines[0]!.languageIdCodec);
	const insertText = fixBracketsInLine(tokens.sliceAndInflate(prefix.length, text.length, 0), languageConfigurationService);
	return Object.freeze({ ...item, insertText });
}
