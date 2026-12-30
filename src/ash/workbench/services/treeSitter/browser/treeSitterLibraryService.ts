import { foldingRangeUpdate } from '../../../../editor/contrib/folding/common/languageFoldingRanges.js';
import { ITextModel } from '../../../../editor/common/model.js';
import { withAbortSignal } from '../../../../base/common/cancellation.js';
import type { TextModelSyntaxSession } from '../../../../editor/common/tokenizationTextModelPart.js';
import { isWeb } from '../../../../base/common/platform.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { type IWebWorkerClient } from '../../../../base/common/worker/webWorker.js';
import { IWebWorkerService } from '../../../../platform/webWorker/browser/webWorkerService.js';
import { WebWorkerDescriptor } from '../../../../platform/webWorker/browser/webWorkerDescriptor.js';
import { bundledEditorSyntaxLanguages, bundledSyntaxEditorLanguageIds, editorLanguageIdsForSyntaxLanguage, supportsTreeSitterDiagnostics, syntaxLanguageForEditorLanguage } from '../../../../platform/syntax/common/syntaxApi.js';
import { raceCancellationError } from '../../../../base/common/async.js';
import { CancellationError } from '../../../../base/common/errors.js';
import { ISyntaxApi } from '../../../../platform/syntax/common/syntaxApi.js';
import { createAppServerTreeSitterSession } from './appServerTreeSitterSession.js';
import { Range } from '../../../../editor/common/core/range.js';
import { SymbolKinds, FoldingRangeKind, LanguageDiagnosticSeverity, nestDocumentSymbols, type DocumentSymbol } from '../../../../editor/common/languages.js';
import { localize } from '../../../../nls.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { ITreeSitterLibraryService, treeSitterChannel, type TreeSitterSyntaxSession } from '../../../../editor/common/services/treeSitter/treeSitterLibraryService.js';
import type { TreeSitterFacts, TreeSitterSyntaxResult } from '../../../../editor/common/services/treeSitter/treeSitterLibraryService.js';
import type { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import type { TextModel } from '../../../../editor/common/model/textModel.js';
import { extensionTreeSitterWorkerChannel, type ExtensionTreeSitterGrammar, type ExtensionTreeSitterWorkerHost } from '../common/extensionTreeSitterGrammar.js';

/** Installed grammars run in a Worker. Built-ins use Rust when connected. */
export class TreeSitterLibraryService extends Disposable implements ITreeSitterLibraryService {
	declare readonly _serviceBrand: undefined;
	private readonly worker = this._register(new MutableDisposable<IWebWorkerClient<object>>());
	private readonly workerFailure = this._register(new MutableDisposable<IDisposable>());
	private readonly changed = this._register(new Emitter<void>());
	private readonly extensionGrammarsChanged = this._register(new Emitter<void>());
	private extensionGrammars = new Map<string, ExtensionTreeSitterGrammar>();
	private canRecover = true;
	private documentId = 0;
	private viewport?: Promise<import('./statementViewport.js').StatementViewport | undefined>;
	private requestId = 0;

	constructor(@ISyntaxApi private readonly syntax: ISyntaxApi, @IWebWorkerService private readonly workers: IWebWorkerService) { super(); }
	get onDidChange() { return Event.any(this.syntax.onDidChangeConnection, this.changed.event); }
	readonly onDidChangeExtensionGrammars = this.extensionGrammarsChanged.event;
	get extensionLanguageIds(): readonly string[] {
		return [...this.extensionGrammars.keys()].flatMap(id => {
			const builtin = syntaxLanguageForEditorLanguage(id);
			if (!builtin) return [id];
			return bundledEditorSyntaxLanguages.has(builtin) ? [] : editorLanguageIdsForSyntaxLanguage(builtin);
		});
	}

	replaceExtensionGrammars(grammars: readonly ExtensionTreeSitterGrammar[]): void {
		if (this.isDisposed) return;
		const next = new Map(grammars.map(grammar => [grammar.languageId, grammar]));
		const changed = next.size !== this.extensionGrammars.size || grammars.some(grammar => this.extensionGrammars.get(grammar.languageId)?.packageDigest !== grammar.packageDigest);
		this.extensionGrammars = next;
		if (!changed) return;
		// Retire old modules and queries together. Models retain their buffers and reopen their sessions.
		this.workerFailure.clear();
		this.worker.clear();
		this.extensionGrammarsChanged.fire();
		this.changed.fire();
	}

	supportsLanguage(languageId: string, snapshot = false): boolean {
		const builtin = syntaxLanguageForEditorLanguage(languageId);
		// The Desktop syntax service links these review grammars even without
		// their editor packages. Use the shared tree for viewport queries only
		// on supplied read-only snapshots. Installed grammars still take precedence.
		if (snapshot && !isWeb && this.syntax.isAvailable && (builtin === 'rust' || builtin === 'typescript' || builtin === 'typescriptreact')) return true;
		return this.extensionGrammars.has(builtin ?? languageId) || builtin !== undefined && bundledEditorSyntaxLanguages.has(builtin) && (isWeb || this.syntax.isAvailable);
	}
	private async loadViewport() {
		const [{ TreeSitterWasmLibrary }, { StatementViewport }, wasm] = await Promise.all([
			import('./treeSitterWasmLibrary.js'), import('./statementViewport.js'),
			import('../../../../../../.build/syntax-viewport/web/ash_syntax_viewport.js'),
		]);
		if (this.isDisposed) return;
		const library = this._register(new TreeSitterWasmLibrary());
		const [language, Parser] = await Promise.all([library.getLanguagePromise('javascript'), library.getParserClass(), wasm.default()]);
		const query = library.getHighlightingQueries('javascript');
		if (!language || !query || library.getInjectionQueries('javascript') || this.isDisposed) return;
		const parser = new Parser();
		this._register(toDisposable(() => parser.delete()));
		parser.setLanguage(language);
		return new StatementViewport(wasm, parser, query);
	}

	createSession(model: TextModel): TreeSitterSyntaxSession {
		this.assertNotDisposed();
		const languageId = model.getLanguageId();
		if (!this.extensionGrammars.has(syntaxLanguageForEditorLanguage(languageId) ?? languageId) && (!isWeb || this.syntax.isAvailable)) {
			const session = createAppServerTreeSitterSession(this.syntax, model, `shared-tree-${++this.documentId}`);
			if (languageId !== 'javascript' || isWeb) return session;
			// Native syntax is ready independently of the optional foreground parser.
			const viewport = this.viewport ??= this.loadViewport().catch(() => undefined);
			let parse: TreeSitterSyntaxSession['parseLocal'];
			void viewport.then(value => { if (value && !model.isDisposed()) parse = value.forModel(model); });
			return {
				...session, parseLocal: (change, tokens, previousLine) => {
					if (!parse || this.isDisposed) return;
					try { return parse(change, tokens, previousLine); }
					catch { parse = undefined; return; }
				}
			};
		}
		const worker = this.worker.value ?? this.createWorker(), document = ++this.documentId;
		worker.send('open', { document, text: model.getValue(), eol: model.getEOL(), revision: model.version, language: model.getLanguageId() });
		let disposed = false;
		const disposable = toDisposable(() => {
			disposed = true;
			if (!this.isDisposed && this.worker.value === worker) worker.send('close', { document });
		});
		return {
			...disposable,
			execution: 'worker',
			setTabSize: tabSize => { if (!disposed) worker.send('options', { document, tabSize }); },
			update: change => { if (!disposed) worker.send('update', { document, change }); },
			request: async (operation, data, token) => {
				if (disposed) throw new Error('Syntax session is disposed');
				const result = await withAbortSignal(token, signal => worker.request(++this.requestId, { ...data, document, revision: model.version, operation }, signal));
				this.canRecover = true;
				return decodeResult(result, model);
			},
		};
	}

	private createWorker(): IWebWorkerClient<object> {
		const worker = this.workers.createWorkerClient(new WebWorkerDescriptor({
			label: 'ash-tree-sitter', channel: treeSitterChannel,
			createWorker: () => new Worker(new URL('./treeSitterWorkerMain.ts', import.meta.url), { type: 'module', name: 'ash-tree-sitter' }),
		}));
		worker.setChannel<ExtensionTreeSitterWorkerHost>(extensionTreeSitterWorkerChannel, {
			getGrammar: async languageId => {
				if (typeof languageId !== 'string') throw new TypeError('Invalid extension grammar language');
				return this.extensionGrammars.get(languageId)?.load();
			},
		});
		this.worker.value = worker;
		this.workerFailure.value = worker.onDidFail(() => {
			this.workerFailure.clear();
			this.worker.clear();
			// A healthy replacement replenishes the budget. A persistent startup
			// failure must not turn model rebuilding into an unbounded restart loop.
			if (this.canRecover) {
				this.canRecover = false;
				this.changed.fire();
			}
		});
		return worker;
	}
}

function decodeResult(value: unknown, model: TextModel): TreeSitterSyntaxResult {
	if (!value || typeof value !== 'object') throw new TypeError('Invalid syntax Worker result');
	const result = value as TreeSitterSyntaxResult;
	if (!Number.isSafeInteger(result.revision) || !Array.isArray(result.measures)) throw new TypeError('Invalid syntax Worker revision');
	for (const measure of result.measures) if (!['parse', 'query', 'facts'].includes(measure.operation) || !Number.isFinite(measure.duration) || measure.duration < 0 || typeof measure.incremental !== 'boolean') throw new TypeError('Invalid syntax measurement');
	const range = (value: import('../../../../editor/common/core/range.js').IRange): void => {
		if (!value || ![value.startLineNumber, value.endLineNumber, value.startColumn, value.endColumn].every(n => Number.isSafeInteger(n) && n > 0) || value.startLineNumber > value.endLineNumber || value.startLineNumber === value.endLineNumber && value.startColumn > value.endColumn) throw new TypeError('Invalid syntax result range');
	};
	if (result.brackets) { if (!Array.isArray(result.brackets)) throw new TypeError('Invalid syntax brackets'); for (const pair of result.brackets) { range(pair.range); range(pair.opening); if (pair.closing) range(pair.closing); if (typeof pair.text !== 'string' || !Number.isSafeInteger(pair.level) || pair.level < 0 || !Number.isSafeInteger(pair.equalLevel)) throw new TypeError('Invalid syntax bracket'); } }
	if (result.rows !== undefined) {
		if (!Array.isArray(result.rows)) throw new TypeError('Invalid syntax rows');
		for (const row of result.rows) {
			if (!Number.isSafeInteger(row.row) || row.row < 0 || !Array.isArray(row.tokens)) throw new TypeError('Invalid syntax row');
			for (const token of row.tokens) if (!Number.isSafeInteger(token.start) || !Number.isSafeInteger(token.end) || token.start < 0 || token.end <= token.start || typeof token.name !== 'string' || token.languageId !== undefined && typeof token.languageId !== 'string') throw new TypeError('Invalid syntax capture');
		}
	}
	if (result.facts) {
		if (!Array.isArray(result.facts.folds) || !Array.isArray(result.facts.symbols) || !Array.isArray(result.facts.diagnostics)) throw new TypeError('Invalid syntax facts');
		for (const fold of result.facts.folds) if (!Number.isSafeInteger(fold.startLineIndex) || !Number.isSafeInteger(fold.endLineIndex) || fold.startLineIndex < 0 || fold.endLineIndex <= fold.startLineIndex) throw new TypeError('Invalid syntax fold');
		for (const symbol of result.facts.symbols) { if (typeof symbol.name !== 'string' || typeof symbol.kind !== 'string') throw new TypeError('Invalid syntax symbol'); range(symbol.range); range(symbol.selectionRange); }
		for (const diagnostic of result.facts.diagnostics) { range(diagnostic.range); if (typeof diagnostic.missing !== 'boolean') throw new TypeError('Invalid syntax diagnostic'); }
	}
	if (result.selections) { if (!Array.isArray(result.selections)) throw new TypeError('Invalid syntax selections'); result.selections.forEach(range); }
	// Stale revisions are discarded by each document consumer, before ranges touch its buffer.
	if (result.revision > model.version) throw new RangeError('Syntax Worker is ahead of the editor');
	return result;
}

let nextTelemetrySession = 0;

export function createTreeSitterSyntaxSession(model: TextModel, configuration: IConfigurationService, library: ITreeSitterLibraryService, themes: IThemeService, snapshot = false): TextModelSyntaxSession | undefined {
	if (!library.supportsLanguage(model.getLanguageId(), snapshot)) return undefined;
	const session = library.createSession(model);
	const sessionId = ++nextTelemetrySession;
	return {
		session, snapshot, resolveStyle: (capture, language) => {
			const [tokenType, ...modifiers] = capture.split('.');
			const theme = themes.getColorTheme();
			const metadata = theme.getTokenStyleMetadata(tokenType!, modifiers, language);
			const fontStyle = metadata ? (['italic', 'bold', 'underline', 'strikethrough'] as const).filter(style => metadata[style]) : undefined;
			return {
				tokenType: tokenType!, modifiers,
				...(metadata?.foreground === undefined ? {} : { foreground: theme.tokenColorMap[metadata.foreground] }),
				...(fontStyle?.length ? { fontStyle } : {}),
			};
		}, measure: configuration.getValue('editor.experimental.treeSitterTelemetry') === true ? sample => {
			performance.measure(`ash.treeSitter.${sample.operation}`, {
				start: performance.now() - sample.duration, duration: sample.duration,
				detail: {
					...sample, version: sample.version ?? model.version, model: model.uri.path, execution: sample.operation === 'local' ? 'wasm' : session.execution,
					sessionId, tabSize: model.getOptions().tabSize
				},
			});
		} : undefined
	};
}

/** Registers shared-tree consumers in both Desktop and Browser hosts. */
export class TreeSitterSyntaxProviders extends Disposable {
	private readonly symbols = new WeakMap<TreeSitterFacts, Promise<readonly DocumentSymbol[]>>();
	private readonly symbolItems = new WeakMap<TreeSitterFacts['symbols'][number], DocumentSymbol>();
	constructor(
		private readonly features: import('../../../../editor/common/services/languageFeatures.js').ILanguageFeaturesService,
		library?: TreeSitterLibraryService,
	) {
		super();
		if (bundledSyntaxEditorLanguageIds.length) this._register(this.registerLanguages(bundledSyntaxEditorLanguageIds, 'ash.treeSitter.syntax'));
		if (library) {
			const installed = this._register(new MutableDisposable());
			const refresh = () => {
				const languages = library.extensionLanguageIds;
				installed.clear();
				if (languages.length) installed.value = this.registerLanguages(languages, 'ash.treeSitter.extensions');
			};
			this._register(library.onDidChangeExtensionGrammars(refresh));
			refresh();
		}
	}

	private registerLanguages(languages: readonly string[], id: string): IDisposable {
		const registration = new DisposableStore();
		registration.add(this.features.documentSymbolProvider.register(languages, {
			provideDocumentSymbols: async (document, token) => {
				const version = document.getVersionId();
				const facts = await document.tokenization.syntaxTree?.getFacts(token);
				if (!facts) return [];
				let pending = this.symbols.get(facts);
				if (!pending) {
					pending = this.documentSymbols(facts, document, version);
					this.symbols.set(facts, pending);
					void pending.catch(() => this.symbols.delete(facts));
				}
				return raceCancellationError(pending, token, 'Document symbols cancelled');
			}
		}));
		registration.add(this.features.foldingRangeProvider.register(languages, {
			id,
			provideFoldingRanges: async (document, context, token) => (await document.tokenization.syntaxTree?.getFacts(token))?.folds.map(projectFold),
			provideFoldingRangeEdits: async (document, previous, token) => {
				const facts = await document.tokenization.syntaxTree?.getFacts(token);
				return facts && foldingRangeUpdate(previous, facts.folds, (fold, range, shift) =>
					fold.startLineIndex + 1 === range.start + shift && fold.endLineIndex + 1 === range.end + shift && fold.kind === range.kind?.value,
					fold => fold.startLineIndex + 1, projectFold);
			},
		}));
		registration.add(this.features.selectionRangeProvider.register(languages, {
			provideSelectionRanges: async (document, positions, token) => {
				const ranges = await document.tokenization.syntaxTree?.getSelectionRanges(positions.map(position => Range.fromPositions(position)), token) ?? [];
				return positions.map(position => ranges.filter(range => range.containsPosition(position)).map(range => ({ range })));
			}
		}));
		const diagnosticLanguages = languages.filter(supportsTreeSitterDiagnostics);
		if (diagnosticLanguages.length === 0) return registration;
		registration.add(this.features.syntaxProvider.register({
			id, languageIds: diagnosticLanguages, diagnosticPriority: 100, provideDiagnostics: async (request, token) => {
				const tree = request.model?.tokenization.syntaxTree; if (!tree) return undefined;
				const facts = await tree.getFacts(token);
				return { diagnostics: facts.diagnostics.map(diagnostic => ({ range: Range.lift(diagnostic.range), severity: LanguageDiagnosticSeverity.Error, message: diagnostic.missing ? localize('treeSitter.missingSyntax', 'Missing required syntax') : localize('treeSitter.syntaxError', 'Syntax error'), code: diagnostic.missing ? 'syntax-missing' : 'syntax-error', source: 'ash-syntax' })) };
			}
		}));
		return registration;
	}
	private async documentSymbols(facts: TreeSitterFacts, model: ITextModel, version: number): Promise<readonly DocumentSymbol[]> {
		const symbols: DocumentSymbol[] = [];
		for (let start = 0; start < facts.symbols.length; start += 4096) {
			if (this.isDisposed || model.isDisposed() || model.getVersionId() !== version) throw new CancellationError();
			for (const source of facts.symbols.slice(start, start + 4096)) {
				let symbol = this.symbolItems.get(source);
				if (!symbol) {
					symbol = {
						...source,
						kind: SymbolKinds.fromParserKind(model.getLanguageId() === 'markdown' && source.kind === 'module' ? 'string' : source.kind),
						range: Range.lift(source.range),
						selectionRange: Range.lift(source.selectionRange),
					};
					this.symbolItems.set(source, symbol);
				}
				symbols.push(symbol);
			}
			// Share version-bound work between consumers. Their cancellation stays
			// independent; an edit/disposal ends the underlying work at the next slice.
			if (start + 4096 < facts.symbols.length) await new Promise<void>(resolve => setTimeout(resolve, 0));
		}
		if (this.isDisposed || model.isDisposed() || model.getVersionId() !== version) throw new CancellationError();
		return nestDocumentSymbols(symbols);
	}
}

function projectFold(fold: TreeSitterFacts['folds'][number]) {
	return { start: fold.startLineIndex + 1, end: fold.endLineIndex + 1, ...(fold.kind ? { kind: FoldingRangeKind.fromValue(fold.kind) } : {}) };
}
