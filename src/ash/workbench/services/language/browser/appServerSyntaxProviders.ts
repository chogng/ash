import { ITextModel } from '../../../../editor/common/model.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { supportsTreeSitterDiagnostics, syntaxLanguageForEditorLanguage, syntaxEditorLanguageIds } from '../../../../platform/syntax/common/syntaxApi.js';
export { syntaxLanguageForEditorLanguage } from '../../../../platform/syntax/common/syntaxApi.js';
import { foldingRangeUpdate } from '../../../../editor/contrib/folding/common/languageFoldingRanges.js';
import { SymbolKinds, FoldingContext, createLanguageFeatureRequest, nestDocumentSymbols } from '../../../../editor/common/languages.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { raceCancellationError } from '../../../../base/common/async.js';
import { Disposable, DisposableMap } from '../../../../base/common/lifecycle.js';
import type { ISyntaxApi, SyntaxAnalyzeResult, SyntaxDiagnostic, SyntaxSelectionRangesResult, SyntaxSymbol, SyntaxRange, SyntaxLanguage, SyntaxEdit } from '../../../../platform/syntax/common/syntaxApi.js';
import { Position } from '../../../../editor/common/core/position.js';
import { Range } from '../../../../editor/common/core/range.js';
import { type TextSnapshot } from '../../../../editor/common/core/textChange.js';
import { type DocumentSymbol, type DocumentSymbolProvider, type FoldingRange, type FoldingRangeProvider, type FoldingRangeSnapshot, type SelectionRangeProvider, type SyntaxProvider, type SyntaxProviderRequest, LanguageDiagnosticSeverity, type LanguageDiagnosticResult } from '../../../../editor/common/languages.js';
import type { ILanguageFeaturesService } from '../../../../editor/common/services/languageFeatures.js';

const MAX_SYNTAX_INPUT_BYTES = 4 * 1024 * 1024;

interface CachedSyntaxFacts {
	readonly generation: number;
	readonly language: SyntaxLanguage;
	readonly version: number;
	readonly text: string;
	readonly promise: Promise<SyntaxAnalyzeResult>;
}

interface SynchronizedSyntaxDocument {
	readonly generation: number;
	readonly language: SyntaxLanguage;
	readonly version: number;
}

/**
 * Registers asynchronous parser features; lexical tokens belong to the editor tokenization backends.
 */
export class AppServerSyntaxProviders extends Disposable {
	constructor(languageFeatures: ILanguageFeaturesService, api: ISyntaxApi) {
		super();
		const provider = this._register(new AppServerSyntaxProvider(api));
		this._register(languageFeatures.syntaxProvider.register(provider));
		this._register(languageFeatures.documentSymbolProvider.register(APP_SERVER_SYNTAX_LANGUAGE_IDS, provider));
		this._register(languageFeatures.foldingRangeProvider.register(APP_SERVER_SYNTAX_LANGUAGE_IDS, provider));
		this._register(languageFeatures.selectionRangeProvider.register(APP_SERVER_SYNTAX_LANGUAGE_IDS, provider));
	}
}

class AppServerSyntaxProvider extends Disposable implements SyntaxProvider, DocumentSymbolProvider, FoldingRangeProvider, SelectionRangeProvider {
	readonly id = 'ash.appServer.syntax';
	readonly languageIds = APP_SERVER_SYNTAX_LANGUAGE_IDS.filter(supportsTreeSitterDiagnostics);
	readonly diagnosticPriority = 100;
	private readonly sessions = this._register(new DisposableMap<ITextModel, ModelSyntaxSession>());

	constructor(private readonly syntax: ISyntaxApi) {
		super();
	}

	async provideDiagnostics(request: SyntaxProviderRequest, token: CancellationToken): Promise<LanguageDiagnosticResult | undefined> {
		if (!request.model) throw new Error('App Server syntax diagnostics require an editor model');
		const result = await this.analyze(request.model, request.languageId, request.snapshot, token);
		return result ? projectAppServerSyntaxDiagnostics(result, request.snapshot) : undefined;
	}

	async provideDocumentSymbols(document: ITextModel, token: CancellationToken): Promise<readonly DocumentSymbol[]> {
		if (token.isCancellationRequested) return [];
		const request = { ...createLanguageFeatureRequest(document, document.getLanguageId(), token), resource: document.uri };
		const result = await this.analyze(request.model, request.languageId, request.snapshot, token);
		return result ? projectAppServerSyntaxSymbols(result, request.snapshot, request.languageId) : Object.freeze([]);
	}

	async provideFoldingRangeEdits(document: ITextModel, previous: FoldingRangeSnapshot | undefined, token: CancellationToken) {
		const ranges = await this.provideFoldingRanges(document, {}, token);
		return ranges && foldingRangeUpdate(previous, ranges, (next, old, shift) =>
			next.start === old.start + shift && next.end === old.end + shift, range => range.start, range => range);
	}

	async provideFoldingRanges(document: ITextModel, context: FoldingContext, token: CancellationToken): Promise<readonly FoldingRange[] | undefined> {
		if (token.isCancellationRequested) return [];
		const request = { ...createLanguageFeatureRequest(document, document.getLanguageId(), token), resource: document.uri };
		const result = await this.analyze(request.model, request.languageId, request.snapshot, token);
		return result ? projectAppServerSyntaxFoldingRanges(result, request.snapshot) : undefined;
	}

	async provideSelectionRanges(document: ITextModel, positions: Position[], token: CancellationToken): Promise<{ range: Range; }[][]> {
		if (token.isCancellationRequested) return [];
		const request = { ...createLanguageFeatureRequest(document, document.getLanguageId(), token), resource: document.uri, ranges: positions.map(position => Range.fromPositions(position)) };
		const language = syntaxLanguageForEditorLanguage(request.languageId);
		if (request.model.tokenization.syntaxTree || !language || request.ranges.length === 0) return [];
		const text = request.snapshot.getText();
		const session = this.session(request.model);
		if (VSBuffer.fromString(text).byteLength > MAX_SYNTAX_INPUT_BYTES) {
			session.markOversized();
			return [];
		}
		const result = await session.selectionRanges(language, request.snapshot.version, text,
			request.ranges.map(range => ({
				start: { lineIndex: range.startLineNumber - 1, columnIndex: range.startColumn - 1 },
				end: { lineIndex: range.endLineNumber - 1, columnIndex: range.endColumn - 1 },
			})),
			token);
		const ranges = result && !request.model.tokenization.syntaxTree ? projectAppServerSyntaxSelectionRanges(result, request.snapshot) : [];
		return positions.map(position => ranges.filter(range => range.containsPosition(position)).map(range => ({ range })));
	}

	private async analyze(model: ITextModel, languageId: string, snapshot: TextSnapshot, token: CancellationToken): Promise<SyntaxAnalyzeResult | undefined> {
		const language = syntaxLanguageForEditorLanguage(languageId);
		if (model.tokenization.syntaxTree || !language) return undefined;
		const text = snapshot.getText();
		const session = this.session(model);
		if (VSBuffer.fromString(text).byteLength > MAX_SYNTAX_INPUT_BYTES) {
			session.markOversized();
			return undefined;
		}
		const result = await session.analyze(language, snapshot.version, text, token);
		if (!result || model.tokenization.syntaxTree) return undefined;
		if (result.revision !== snapshot.version) {
			throw new Error('App Server syntax result does not match the requested editor model revision');
		}
		return result;
	}

	private session(model: ITextModel): ModelSyntaxSession {
		let session = this.sessions.get(model);
		if (!session) {
			session = this.sessions.set(model, new ModelSyntaxSession(this.syntax, model, () => this.sessions.deleteAndDispose(model)));
		}
		return session;
	}
}

class ModelSyntaxSession extends Disposable {
	private cached: CachedSyntaxFacts | undefined;
	private latestVersion = -1;
	private synchronized: SynchronizedSyntaxDocument | undefined;
	private queue: Promise<void> = Promise.resolve();
	private readonly pendingEdits = new Map<number, readonly SyntaxEdit[]>();
	private requiresReopen = false;

	constructor(private readonly syntax: ISyntaxApi, private readonly model: ITextModel, onModelDispose: () => void) {
		super();
		this._register(model.onDidChangeContent(change => {
			this.pendingEdits.set(change.version, Object.freeze(change.changes.map(contentChange => Object.freeze({
				startOffset: contentChange.rangeOffset,
				endOffset: contentChange.rangeOffset + contentChange.rangeLength,
				text: contentChange.text,
			}))));
			if (model.getValueLength() > MAX_SYNTAX_INPUT_BYTES) this.requiresReopen = true;
		}));
		this._register(model.onWillDispose(onModelDispose));
		// A backend switch releases the old parser and its queued text deltas.
		this._register(model.onDidChangeTokens(() => { if (model.tokenization.syntaxTree) onModelDispose(); }));
	}

	public async analyze(language: SyntaxLanguage, version: number, text: string, token: CancellationToken): Promise<SyntaxAnalyzeResult | undefined> {
		if (!this.accept(version)) return undefined;
		let cached = this.cached;
		if (!cached || cached.generation !== this.syntax.generation || cached.language !== language || cached.version !== version || cached.text !== text) {
			const promise = this.run(language, version, text, () => this.syntax.analyze({ documentId: this.model.id, revision: version }));
			cached = Object.freeze({ generation: this.syntax.generation, language, version, text, promise });
			this.cached = cached;
			void promise.catch(() => {
				if (this.cached === cached) this.cached = undefined;
			});
		}
		return raceCancellationError(cached.promise, token, 'App Server syntax request was cancelled');
	}

	public async selectionRanges(language: SyntaxLanguage, version: number, text: string, ranges: readonly SyntaxRange[], token: CancellationToken): Promise<SyntaxSelectionRangesResult | undefined> {
		if (!this.accept(version)) return undefined;
		const promise = this.run(language, version, text, () => this.syntax.selectionRanges({ documentId: this.model.id, revision: version, ranges }));
		return raceCancellationError(promise, token, 'App Server syntax selection request was cancelled');
	}

	public accept(version: number): boolean {
		if (version < this.latestVersion) return false;
		this.latestVersion = version;
		return true;
	}

	public markOversized(): void {
		this.requiresReopen = true;
	}

	private run<T>(language: SyntaxLanguage, version: number, text: string, query: () => Promise<T>): Promise<T> {
		const result = this.queue.then(async () => {
			const current = this.synchronized;
			const generation = this.syntax.generation;
			if (!current || this.requiresReopen || current.generation !== generation || current.language !== language) {
				await this.syntax.open({ documentId: this.model.id, language, revision: version, text });
				this.pendingEdits.clear();
				this.requiresReopen = false;
			} else if (current.version < version) {
				for (let nextVersion = current.version + 1; nextVersion <= version; nextVersion += 1) {
					const edits = this.pendingEdits.get(nextVersion);
					if (!edits) throw new Error(`Missing editor changes for syntax revision ${nextVersion}`);
					await this.syntax.update({ documentId: this.model.id, previousRevision: nextVersion - 1, revision: nextVersion, edits });
					this.pendingEdits.delete(nextVersion);
				}
			} else if (current.version !== version) {
				throw new Error('App Server syntax request does not follow the editor model');
			}
			this.synchronized = Object.freeze({ generation, language, version });
			return query();
		});
		this.queue = result.then(() => undefined, () => undefined);
		return result;
	}

	protected override disposeCore(): void {
		super.disposeCore();
		void this.queue.then(() => this.syntax.close({ documentId: this.model.id })).catch(error => console.error('Failed to release App Server syntax document', error));
	}
}

export const APP_SERVER_SYNTAX_LANGUAGE_IDS = syntaxEditorLanguageIds;

export function projectAppServerSyntaxDiagnostics(result: SyntaxAnalyzeResult, snapshot: TextSnapshot): LanguageDiagnosticResult {
	assertMatchingRevision(result, snapshot);
	const lines = snapshotLines(snapshot);
	return Object.freeze({
		diagnostics: Object.freeze(result.diagnostics.flatMap(diagnostic => projectAppServerSyntaxDiagnostic(diagnostic, lines))),
	});
}

export function projectAppServerSyntaxSymbols(result: SyntaxAnalyzeResult, snapshot: TextSnapshot, languageId?: string): readonly DocumentSymbol[] {
	assertMatchingRevision(result, snapshot);
	const lines = snapshotLines(snapshot);
	return nestDocumentSymbols(result.symbols.map(symbol => projectAppServerSyntaxSymbol(symbol, lines, languageId)));
}

export function projectAppServerSyntaxSelectionRanges(result: SyntaxSelectionRangesResult, snapshot: TextSnapshot): readonly Range[] {
	assertMatchingRevision(result, snapshot);
	const lines = snapshotLines(snapshot);
	return Object.freeze(result.ranges.map(selection => projectRange(selection.range, lines)));
}

export function projectAppServerSyntaxFoldingRanges(result: SyntaxAnalyzeResult, snapshot: TextSnapshot): readonly FoldingRange[] {
	assertMatchingRevision(result, snapshot);
	const ranges: FoldingRange[] = [];
	for (const foldingRange of result.foldingRanges) {
		const startLineIndex = foldingRange.range.start.lineIndex;
		const endLineIndex = foldingRange.range.end.lineIndex - (foldingRange.range.end.columnIndex === 0 ? 1 : 0);
		if (!Number.isSafeInteger(startLineIndex) || !Number.isSafeInteger(endLineIndex) || startLineIndex < 0 || endLineIndex <= startLineIndex || endLineIndex >= snapshot.lineCount) continue;
		ranges.push(Object.freeze({ start: startLineIndex + 1, end: endLineIndex + 1 }));
	}
	return Object.freeze(ranges);
}

function projectAppServerSyntaxDiagnostic(diagnostic: SyntaxDiagnostic, lines: readonly string[]) {
	const range = projectRange(diagnostic.range, lines);
	return Object.freeze({
		range,
		severity: LanguageDiagnosticSeverity.Error,
		message: diagnostic.kind === 'missing' ? 'Missing required syntax' : 'Syntax error',
		code: diagnostic.kind === 'missing' ? 'syntax-missing' : 'syntax-error',
		source: 'ash-syntax',
	});
}

function projectAppServerSyntaxSymbol(symbol: SyntaxSymbol, lines: readonly string[], languageId?: string): DocumentSymbol {
	if (typeof symbol.name !== 'string' || symbol.name.trim().length === 0) {
		throw new TypeError('App Server syntax symbol must have a non-empty name');
	}
	return Object.freeze({
		name: symbol.name,
		kind: SymbolKinds.fromParserKind(languageId === 'markdown' && symbol.kind === 'module' ? 'string' : symbol.kind),
		range: projectRange(symbol.range, lines),
		selectionRange: projectRange(symbol.selectionRange, lines),
	});
}

function projectRange(range: SyntaxRange, lines: readonly string[]): Range {
	return Range.fromPositions(projectPosition(range.start, lines), projectPosition(range.end, lines));
}

function projectPosition(position: { readonly lineIndex: number; readonly columnIndex: number; }, lines: readonly string[]): Position {
	if (!Number.isSafeInteger(position.lineIndex) || !Number.isSafeInteger(position.columnIndex) || position.lineIndex < 0 || position.columnIndex < 0 || position.lineIndex >= lines.length || position.columnIndex > lines[position.lineIndex]!.length) {
		throw new RangeError('App Server syntax range is outside its editor snapshot');
	}
	return new Position((position.lineIndex) + 1, (position.columnIndex) + 1);
}

function snapshotLines(snapshot: TextSnapshot): readonly string[] {
	const text = snapshot.getText();
	const lines = text.split('\n');
	if (text.length !== snapshot.length || lines.length !== snapshot.lineCount) {
		throw new Error('Editor syntax snapshot metadata is inconsistent');
	}
	return Object.freeze(lines);
}

function assertMatchingRevision(result: Pick<SyntaxAnalyzeResult, 'revision'>, snapshot: TextSnapshot): void {
	if (result.revision !== snapshot.version) {
		throw new Error('App Server syntax result does not match the requested editor snapshot');
	}
}
