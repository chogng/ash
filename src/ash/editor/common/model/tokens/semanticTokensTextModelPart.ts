import { RunOnceScheduler } from '../../../../base/common/async.js';
import { throwIfCancelled, CancellationToken } from '../../../../base/common/cancellation.js';
import { Emitter, type Event } from '../../../../base/common/event.js';
import { Range } from '../../core/range.js';
import { TextModelChangeReason } from '../../core/textChange.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { LanguageFeatureRegistry } from '../../languageFeatureRegistry.js';
import { LanguageRequestCoordinator, type LanguageRequestOptions, type LanguageRequestOutcome, type LanguageWorker, type LanguageWorkerRequest } from '../languageRequestCoordinator.js';
import { LanguageResultAcceptance } from '../languageResultStore.js';
import { type DocumentSemanticTokensProvider, type SemanticTokensEdit, type SemanticTokensLegend } from '../../languages.js';
import { type SemanticTokenModelSource, createLanguageTokenStore, type LanguageToken, type LanguageTokenResult } from '../../tokens/languageTokens.js';
import { LanguageTokenLineIndex } from '../../tokens/languageTokenLineIndex.js';
import { type TextModel } from '../textModel.js';

const SEMANTIC_TOKENS_LANE = 'semanticTokens';
type SemanticTokensLane = typeof SEMANTIC_TOKENS_LANE;

interface SemanticTokensPayload {
	readonly languageId: string;
}

/** Owns provider requests, version gating, and the semantic line index for one model. */
export class SemanticTokensTextModelPart extends Disposable implements SemanticTokenModelSource {
	private readonly errorEmitter = this._register(new Emitter<unknown>());
	private readonly tokens: ReturnType<typeof createLanguageTokenStore>;
	private readonly index: LanguageTokenLineIndex;
	private readonly coordinator: LanguageRequestCoordinator<SemanticTokensLane, SemanticTokensPayload, LanguageTokenResult>;
	private requestGeneration = 0;
	private activeGeneration: number | undefined;
	private readonly afterTyping = this._register(new RunOnceScheduler(() => this.schedule(), 100));

	readonly onDidChange: LanguageTokenLineIndex['onDidChange'];
	readonly onDidEncounterError: Event<unknown> = this.errorEmitter.event;

	constructor(readonly textModel: TextModel, private readonly providers: LanguageFeatureRegistry<DocumentSemanticTokensProvider>) {
		super();
		this.tokens = this._register(createLanguageTokenStore(textModel));
		this.index = this._register(new LanguageTokenLineIndex(this.tokens));
		this.onDidChange = this.index.onDidChange;
		this.coordinator = this._register(new LanguageRequestCoordinator(
			textModel,
			() => new SemanticTokensProviderWorker(textModel, providers),
		));
		this._register(textModel.onDidChangeContent(change => {
			// The coordinator cancels obsolete work synchronously. If edits
			// outpace the provider, restart once after the burst instead of
			// creating another full-document request for every revision.
			if (change.reason === TextModelChangeReason.Edit && (this.activeGeneration !== undefined || this.afterTyping.isScheduled())) {
				this.requestGeneration++;
				this.afterTyping.schedule();
			} else {
				this.schedule();
			}
		}));
		const listeners = this._register(new DisposableStore());
		const refresh = () => {
			listeners.clear();
			this.coordinator.restartWorker();
			this.tokens.clear();
			for (const provider of this.providers.ordered(textModel)) {
				if (provider.onDidChange) listeners.add(provider.onDidChange(() => this.schedule()));
			}
			this.schedule();
		};
		this._register(textModel.onDidChangeLanguage(refresh));
		this._register(providers.onDidChange(refresh));
		refresh();
	}

	get lines() {
		return this.index.lines;
	}

	getLineTokens(lineIndex: number) {
		return this.index.getLineTokens(lineIndex);
	}

	requestTokens(languageId: string, options: LanguageRequestOptions = {}): Promise<LanguageRequestOutcome> {
		this.afterTyping.cancel();
		return this.coordinator.runLatest(SEMANTIC_TOKENS_LANE, Object.freeze({ languageId }), result => {
			const acceptance = this.tokens.accept(result);
			if (acceptance !== LanguageResultAcceptance.Applied) throw new Error(`Semantic-token result store rejected current result as '${acceptance}'`);
		}, options);
	}

	private schedule(): void {
		this.afterTyping.cancel();
		const generation = ++this.requestGeneration;
		if (this.textModel.largeFile.tooLargeForTokenization || this.textModel.largeFile.tooLargeForSynchronization || !this.providers.has(this.textModel)) return;
		const languageId = this.textModel.getLanguageId();
		queueMicrotask(() => void this.request(generation, languageId));
	}

	private async request(generation: number, languageId: string): Promise<void> {
		try {
			if (this.isDisposed || generation !== this.requestGeneration || languageId !== this.textModel.getLanguageId()) return;
			this.activeGeneration = generation;
			await this.requestTokens(languageId);
		} catch (error) {
			if (this.isDisposed || generation !== this.requestGeneration || isCancellation(error)) return;
			this.errorEmitter.fire(error);
		} finally {
			if (this.activeGeneration === generation) this.activeGeneration = undefined;
		}
	}
}

class SemanticTokensProviderWorker implements LanguageWorker<SemanticTokensLane, SemanticTokensPayload, LanguageTokenResult> {
	constructor(private readonly model: TextModel, private readonly providers: LanguageFeatureRegistry<DocumentSemanticTokensProvider>) { }

	private previous: { provider: DocumentSemanticTokensProvider; data: Uint32Array; resultId?: string; } | undefined;

	async run(_request: LanguageWorkerRequest<SemanticTokensLane, SemanticTokensPayload>, token: CancellationToken): Promise<LanguageTokenResult> {
		for (const provider of this.providers.ordered(this.model)) {
			throwIfCancelled(token);
			const previous = this.previous?.provider === provider ? this.previous : undefined;
			const result = await provider.provideDocumentSemanticTokens(this.model, previous?.resultId ?? null, token);
			if (!result) continue;
			try {
				throwIfCancelled(token);
				const data = 'data' in result ? result.data : applyEdits(previous?.data, result.edits);
				const decoded = decodeTokens(data, provider.getLegend());
				throwIfCancelled(token);
				this.release();
				this.previous = { provider, resultId: result.resultId, data };
				return decoded;
			} catch (error) {
				provider.releaseDocumentSemanticTokens(result.resultId);
				throw error;
			}
		}
		throwIfCancelled(token);
		this.release();
		return EMPTY_RESULT;
	}

	private release(): void {
		const previous = this.previous;
		this.previous = undefined;
		previous?.provider.releaseDocumentSemanticTokens(previous.resultId);
	}

	dispose(): void { this.release(); }
	[Symbol.dispose](): void { this.dispose(); }
}

function applyEdits(previous: Uint32Array | undefined, edits: readonly SemanticTokensEdit[]): Uint32Array {
	if (!previous) throw new Error('Semantic token edits require a previous result');
	let size = previous.length;
	let cursor = 0;
	for (const { start, deleteCount, data } of edits) {
		if (!Number.isSafeInteger(start) || !Number.isSafeInteger(deleteCount) || start < cursor || deleteCount < 0 || start + deleteCount > previous.length) {
			throw new RangeError('Invalid semantic token edit');
		}
		cursor = start + deleteCount;
		size += (data?.length ?? 0) - deleteCount;
	}
	const result = new Uint32Array(size);
	cursor = 0;
	let offset = 0;
	for (const { start, deleteCount, data } of edits) {
		result.set(previous.subarray(cursor, start), offset);
		offset += start - cursor;
		if (data) {
			result.set(data, offset);
			offset += data.length;
		}
		cursor = start + deleteCount;
	}
	result.set(previous.subarray(cursor), offset);
	return result;
}

function decodeTokens(data: Uint32Array, legend: SemanticTokensLegend): LanguageTokenResult {
	if (!(data instanceof Uint32Array) || data.length % 5 !== 0) throw new TypeError('Invalid semantic token data');
	const tokens: LanguageToken[] = [];
	let line = 1, column = 1;
	for (let i = 0; i < data.length; i += 5) {
		const delta = data[i]!;
		line += delta;
		column = (delta ? 1 : column) + data[i + 1]!;
		const length = data[i + 2]!;
		const tokenType = legend.tokenTypes[data[i + 3]!];
		if (!tokenType || !length) throw new RangeError('Invalid semantic token');
		const modifiers: string[] = [];
		for (let bits = data[i + 4]!, bit = 0; bits; bits >>>= 1, bit++) {
			if (!(bits & 1)) continue;
			const modifier = legend.tokenModifiers[bit];
			if (!modifier) throw new RangeError('Unknown semantic token modifier');
			modifiers.push(modifier);
		}
		tokens.push({ range: new Range(line, column, line, column + length), tokenType, modifiers });
	}
	return { tokens };
}

const EMPTY_RESULT: LanguageTokenResult = Object.freeze({ tokens: Object.freeze([]) });

function isCancellation(error: unknown): boolean {
	return error instanceof Error && (error.name === 'AbortError' || error.name === 'Canceled' || error.name === 'CancellationError');
}
