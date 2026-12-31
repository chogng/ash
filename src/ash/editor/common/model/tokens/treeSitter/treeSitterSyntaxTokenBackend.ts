import { throwIfCancelled, CancellationTokenSource, CancellationToken } from '../../../../../base/common/cancellation.js';
import type {
	TreeSitterSyntaxSession,
	TreeSitterBracket,
	TreeSitterFacts,
	TreeSitterSyntaxResult,
	RelativeToken,
	TreeSitterTokenStyle,
	TreeSitterTokenizationMeasure,
} from '../../../services/treeSitter/treeSitterLibraryService.js';
import { raceCancellationError, RunOnceScheduler, runWhenGlobalIdle } from '../../../../../base/common/async.js';
import { Emitter, type Event } from '../../../../../base/common/event.js';
import { Disposable, MutableDisposable, type IDisposable } from '../../../../../base/common/lifecycle.js';
import { Range } from '../../../core/range.js';
import { LineRange, LineRangeSet } from '../../../core/ranges/lineRange.js';
import { BackgroundTokenizationState, SynchronousTokenizationUnavailableError } from '../../../tokenizationTextModelPart.js';
import type { LanguageToken } from '../../../tokens/languageTokens.js';
import type { TextModelChange } from '../../../core/textChange.js';
import type { TextModel } from '../../textModel.js';

interface InverseViewport {
	readonly version: number;
	readonly offset: number;
	readonly remove: string;
	readonly insert: string;
	readonly coverage: LineRangeSet;
	readonly rows: NonNullable<TreeSitterSyntaxResult['rows']>;
	readonly brackets: readonly TreeSitterBracket[];
}

/** Renderer cache only. Parsing, queries and structural facts run in the shared background session. */
export class TreeSitterSyntaxTokenBackend extends Disposable {
	private readonly changeEmitter = this._register(new Emitter<readonly { fromLineNumber: number; toLineNumber: number; }[]>());
	private readonly errorEmitter = this._register(new Emitter<unknown>());
	readonly onDidChangeTokens = this.changeEmitter.event;
	readonly onDidEncounterError = this.errorEmitter.event;
	private readonly rows = new Map<number, readonly RelativeToken[]>();
	// Views request the same dense line for layout, direction and styling.
	// Key by the immutable capture array; shifted rows and shorter edits must
	// still rebuild their one-based, clipped ranges.
	private recentStyledRows = 0;
	private styledRows = new WeakMap<readonly RelativeToken[], { line: number; length: number; language: string; tokens: readonly LanguageToken[]; }>();
	private readonly accurate = new Set<number>();
	private readonly previousLine = (line: number) => this.accurate.has(line - 1) ? this.rows.get(line - 1) : undefined;
	private readonly styles = new Map<string, Map<string, Pick<LanguageToken, 'tokenType' | 'modifiers' | 'presentation'> | undefined>>();
	private visible: readonly LineRange[] = [new LineRange(1, 2)];
	private pending: Promise<void> = Promise.resolve();
	private controller: CancellationTokenSource | undefined;
	private readonly prefetch = this._register(new RunOnceScheduler(() => this.prepareNearby(), 100));
	private readonly idle = this._register(new MutableDisposable<IDisposable>());
	private background: CancellationTokenSource | undefined;
	private factsQuery: CancellationTokenSource | undefined;
	private factsRequest: { version: number; controller: CancellationTokenSource; promise: Promise<TreeSitterFacts>; } | undefined;
	private parsedVersion = -1;
	private coveredRanges = new LineRangeSet();
	private brackets: readonly TreeSitterBracket[] = [];
	private inverse: InverseViewport | undefined;
	private eol: string;
	private count = 0;
	private failure: unknown;
	private queued = false;
	private requestedRanges: readonly LineRange[] = [];
	constructor(
		private readonly model: TextModel,
		private readonly session: TreeSitterSyntaxSession,
		private readonly resolveStyle: (capture: string, language: string) => TreeSitterTokenStyle | undefined,
		private readonly measure?: (sample: TreeSitterTokenizationMeasure) => void,
		onContentChange: Event<TextModelChange> = model.onDidChangeContent,
		private readonly snapshot = false,
	) {
		super();
		this.eol = model.getEOL();
		this._register(session);
		void session.initialPaint?.then(result => {
			if (this.isDisposed || !result?.rows?.length || this.parsedVersion !== -1 || result.revision !== model.version) return;
			for (const row of result.rows) {
				this.rows.set(row.row, row.tokens);
				this.count += row.tokens.length;
			}
			this.changeEmitter.fire([{ fromLineNumber: 1, toLineNumber: result.rows[result.rows.length - 1]!.row + 1 }]);
		});
		this.session.setTabSize(model.getOptions().tabSize);
		this._register(model.onDidChangeOptions(event => {
			if (!event.tabSize) return;
			this.inverse = undefined;
			this.session.setTabSize(model.getOptions().tabSize);
			this.invalidateQueries();
			this.queueRefresh();
		}));
		this._register(model.onWillDispose(() => this.dispose()));
		this._register(onContentChange(change => {
			const started = this.measure && performance.now();
			const contiguous = this.execution === 'rust' && this.parsedVersion + 1 === change.version
				&& change.version === this.model.version && !this.controller && !change.isEolChange && this.eol === change.eol;
			this.eol = change.eol;
			// All three local paths need the same pre-edit viewport. Check it
			// once before any path can replace rows or invalidate coverage.
			const localCandidate = contiguous && change.changes.length === 1 && this.coversCurrentViewport();
			const identifier = localCandidate ? this.reuseIdentifier(change) : undefined;
			const previous = this.inverse;
			this.inverse = undefined;
			const restored = localCandidate && identifier === undefined ? this.exchangeViewport(change, previous) : undefined;
			const reused = identifier !== undefined || restored !== undefined;
			const row = change.changes[0]?.range.startLineNumber;
			const requestedAt = !reused && this.measure ? performance.now() : undefined;
			const local = localCandidate && !reused && row !== undefined
				&& this.accurate.has(row - 1) && this.session.parseLocal
				? this.session.parseLocal(change, this.rows.get(row - 1) ?? [], this.previousLine) : undefined;
			const parsedAt = local && this.measure ? performance.now() : undefined;
			this.invalidateQueries(reused || !!local);
			this.session.update(change, contiguous && !reused && !local && this.visible.length ? 'viewport' : undefined);
			if (reused || local) {
				if (local) {
					this.applyRows([{ row: row! - 1, tokens: local.tokens }]);
				} else if (restored) {
					this.accurate.clear();
					this.applyRows(restored.rows);
					this.coveredRanges = restored.coverage;
					this.brackets = restored.brackets;
				}
				this.parsedVersion = change.version;
				if (started !== undefined) {
					const appliedAt = performance.now();
					const sample = { appliedAt, completed: true, version: change.version, lines: this.model.getLineCount(), incremental: true };
					this.measure?.(parsedAt !== undefined && requestedAt !== undefined
						? { ...sample, operation: 'local', localParser: local?.parser, requestedAt, duration: parsedAt - requestedAt, applyMs: appliedAt - parsedAt }
						: { ...sample, operation: 'reuse', reuseKind: restored ? 'inverse' : 'identifier', duration: appliedAt - started });
				}
				this.prefetch.schedule();
				this.changeEmitter.fire(restored ? restored.coverage.ranges.map(range => ({
					fromLineNumber: range.startLineNumber, toLineNumber: range.endLineNumberExclusive - 1,
				})) : [{ fromLineNumber: row!, toLineNumber: row! }]);
				return;
			}
			const edit = localCandidate ? change.changes[0] : undefined;
			const patchLine = edit && !this.snapshot && edit.range.startLineNumber === edit.range.endLineNumber
				&& !/[\r\n]/.test(edit.text) && this.canPatchViewport(edit.range.startLineNumber) ? edit.range.startLineNumber : undefined;
			this.accurate.clear();
			// Old paint data remains available while current-version syntax is prepared.
			// Shift it for line insertions, but never certify it as current syntax.
			const edits = change.changes.length === 1 ? change.changes : [...change.changes].sort((a, b) => b.rangeOffset - a.rangeOffset);
			for (const edit of edits) {
				const first = edit.range.startLineNumber - 1, last = edit.range.endLineNumber - 1;
				if (first === last && !edit.text.includes('\n')) continue;
				const delta = edit.text.split('\n').length - 1 - (last - first);
				if (delta !== 0) {
					const rows = [...this.rows]; this.rows.clear();
					for (const [row, tokens] of rows) { if (row < first || row > last) this.rows.set(row > last ? row + delta : row, tokens); else this.count -= tokens.length; }
				}
			}
			// Send the first visible query while the remaining synchronous model
			// listeners run. Subsequent edits in a burst still coalesce.
			this.queueRefresh(contiguous, patchLine);
		}));
		this.queueRefresh();
	}
	// A single insertion has a known inverse without retaining source lines.
	// Once that exact inverse is observed, its own inverse is known too.
	// No text hash, model history ID or same-length replacement implies equality.
	private exchangeViewport(change: TextModelChange, previous: InverseViewport | undefined): InverseViewport | undefined {
		const { rangeOffset, rangeLength, text, range } = change.changes[0]!;
		if (range.startLineNumber !== range.endLineNumber || text.length > 8192 || /[\r\n]/.test(text)) return;
		const restored = previous && previous.version === change.version - 1 && previous.offset === rangeOffset
			&& previous.remove.length === rangeLength && previous.insert === text
			&& this.visible.every(line => previous.coverage.ranges.some(covered => covered.containsRange(line))) ? previous : undefined;
		if (!restored && rangeLength !== 0) return;

		// Retain only the most recent bounded, complete viewport. A single
		// character can recolor every line (for instance opening a comment).
		if (this.brackets.length > 512 || this.coveredRanges.ranges.length > 8) return restored;
		const rows: { row: number; tokens: readonly RelativeToken[]; }[] = [];
		let tokensLeft = 4096;
		for (const part of this.coveredRanges.ranges) {
			if (part.length + rows.length > 256) return restored;
			for (let row = part.startLineNumber - 1; row < part.endLineNumberExclusive - 1; row++) {
				const tokens = this.rows.get(row);
				if (!tokens || !this.accurate.has(row) || (tokensLeft -= tokens.length) < 0) return restored;
				rows.push({ row, tokens });
			}
		}
		this.inverse = {
			version: change.version, offset: rangeOffset, remove: text, insert: restored?.remove ?? '',
			rows, coverage: this.coveredRanges, brackets: this.brackets
		};
		return restored;
	}
	private cancelBackground(): void {
		this.prefetch.cancel();
		this.idle.clear();
		this.background?.dispose(true);
		this.background = undefined;
	}
	// The native parser certifies complete ASCII captures. A JS member name
	// has no spelling predicates and accepts reserved words, so its suffix can
	// change. Bindings must retain both endpoints to preserve the proof.
	private reuseIdentifier(change: TextModelChange): number | undefined {
		const { range, text } = change.changes[0]!;
		const line = range.startLineNumber;
		if (line !== range.endLineNumber || !this.accurate.has(line - 1) || text.length > 8192 || /[^A-Za-z0-9_$]/.test(text)) return;
		const tokens = this.rows.get(line - 1);
		const start = range.startColumn - 1, end = range.endColumn - 1;
		if (!tokens) return;
		const identifier = tokens.find(t => t.stableIdentifier && t.start < start
			&& (end < t.end || (end === t.end && t.name === 'property')));
		if (!identifier) return;

		const delta = text.length - (end - start);
		if (delta !== 0) {
			this.rows.set(line - 1, tokens.map(t => t === identifier ? { ...t, end: t.end + delta }
				: t.start >= end ? { ...t, start: t.start + delta, end: t.end + delta } : t));
			const shift = (r: TreeSitterBracket['range']) => {
				const left = r.startLineNumber === line && r.startColumn > end;
				const right = r.endLineNumber === line && r.endColumn > end;
				return left || right ? new Range(r.startLineNumber, r.startColumn + (left ? delta : 0),
					r.endLineNumber, r.endColumn + (right ? delta : 0)) : r;
			};
			this.brackets = this.brackets.map(pair => ({
				...pair, range: shift(pair.range), opening: shift(pair.opening), closing: pair.closing && shift(pair.closing),
			}));
		}
		return line;
	}
	private invalidateQueries(retainViewport = false): void {
		this.cancelBackground();
		this.controller?.dispose(true);
		this.controller = undefined;
		this.factsRequest?.controller.dispose(true);
		this.factsRequest = undefined;
		if (!retainViewport) {
			this.coveredRanges = new LineRangeSet();
			this.brackets = [];
		}
	}
	getSharedDocumentId(revision: number) { return this.session.getSharedDocumentId?.(revision); }
	get execution(): 'rust' | 'worker' { return this.session.execution ?? 'worker'; }
	get modelVersion(): number { return this.parsedVersion; }
	get tokenCount(): number { return this.count; }
	get backgroundTokenizationState(): BackgroundTokenizationState { return this.parsedVersion === this.model.version && this.visible.every(range => { for (let line = range.startLineNumber; line < range.endLineNumberExclusive; line++) if (!this.accurate.has(line - 1)) return false; return true; }) ? BackgroundTokenizationState.Completed : BackgroundTokenizationState.InProgress; }
	get lines(): readonly { lineIndex: number; tokens: readonly LanguageToken[]; }[] { return [...this.rows.keys()].sort((a, b) => a - b).map(row => ({ lineIndex: row, tokens: this.getLanguageTokens(row + 1) })); }
	async whenReady(token: CancellationToken): Promise<void> {
		let pending: Promise<void>;
		do {
			throwIfCancelled(token);
			if (this.isDisposed) throw new Error('Syntax backend was disposed');
			if (this.failure) throw this.failure;
			await Promise.resolve();
			pending = this.pending;
			await raceCancellationError(pending, token, 'Syntax preparation cancelled');
			if (this.failure) throw this.failure;
		} while (this.parsedVersion !== this.model.version || pending !== this.pending);
	}
	hasAccurateTokensForLine(line: number): boolean { return this.parsedVersion === this.model.version && this.accurate.has(line - 1); }
	isCheapToTokenize(line: number): boolean { return this.hasAccurateTokensForLine(line); }
	forceTokenization(line: number): void { if (!this.hasAccurateTokensForLine(line)) { this.refreshRange(line, line); throw new SynchronousTokenizationUnavailableError(line); } }
	setVisibleLines(ranges: readonly { startLineNumber: number; endLineNumber: number; }[]): void {
		const viewport = new LineRangeSet();
		for (const range of ranges) viewport.addRange(new LineRange(range.startLineNumber, range.endLineNumber + 1));
		this.visible = ranges.length ? viewport.ranges : [new LineRange(1, 2)];
		this.queueRefresh();
	}
	refreshRange(startLineNumber: number, endLineNumber: number): void {
		const range = new LineRange(startLineNumber, endLineNumber + 1);
		if (this.coveredRanges.ranges.some(covered => covered.containsRange(range))) return;
		if (!this.visible.some(visible => visible.containsRange(range))) {
			const viewport = new LineRangeSet([...this.visible]);
			viewport.addRange(range);
			this.visible = viewport.ranges;
		}
		this.queueRefresh();
	}
	/** Returns accurate parser captures for token inspection without another parse or text copy. */
	getTokenCaptures(line: number): readonly RelativeToken[] {
		return this.hasAccurateTokensForLine(line) ? this.rows.get(line - 1) ?? [] : [];
	}
	getLanguageTokens(line: number): readonly LanguageToken[] {
		const length = this.model.getLineLength(line);
		const row = this.rows.get(line - 1);
		if (!row?.length) return [];
		const modelLanguage = this.model.getLanguageId();
		const cached = this.styledRows.get(row);
		if (cached?.line === line && cached.length === length && cached.language === modelLanguage) return cached.tokens;
		const tokens: LanguageToken[] = [];
		for (const token of row) {
			if (token.start >= length) continue;
			const language = token.languageId ?? modelLanguage;
			let styles = this.styles.get(language);
			if (!styles) this.styles.set(language, styles = new Map());
			if (!styles.has(token.name)) {
				const resolved = this.resolveStyle(token.name, language);
				if (resolved) {
					const { tokenType, modifiers, ...presentation } = resolved;
					if (presentation.fontStyle) presentation.fontStyle = Object.freeze([...presentation.fontStyle]);
					styles.set(token.name, { tokenType, modifiers: modifiers ?? [], presentation: Object.freeze(presentation) });
				} else {
					styles.set(token.name, undefined);
				}
			}
			const style = styles.get(token.name);
			if (!style && !token.languageId) continue;
			tokens.push({
				range: new Range(line, token.start + 1, line, Math.min(length, token.end) + 1),
				tokenType: style?.tokenType ?? 'source', languageId: token.languageId,
				modifiers: style?.modifiers ?? [], presentation: style?.presentation ?? {},
			});
		}
		// Most visible code rows have few tokens and are revisited by both
		// layout and painting. Bound retained styles even on a long scroll.
		if (++this.recentStyledRows > 512) {
			this.styledRows = new WeakMap();
			this.recentStyledRows = 1;
		}
		this.styledRows.set(row, { line, length, language: modelLanguage, tokens: Object.freeze(tokens) });
		return tokens;
	}
	resetStyles(): void { this.styledRows = new WeakMap(); this.styles.clear(); this.changeEmitter.fire(this.visible.map(range => ({ fromLineNumber: range.startLineNumber, toLineNumber: range.endLineNumberExclusive - 1 }))); }
	tokenizeLinesAt(line: number, _lines: readonly string[]): readonly LanguageToken[][] { throw new SynchronousTokenizationUnavailableError(line); }
	async tokenizeLinesAtAsync(line: number, lines: readonly string[], token: CancellationToken): Promise<readonly (readonly LanguageToken[])[]> {
		const result = await this.session.request('preview', { line, lines }, token);
		if (result.revision !== this.model.version) throw new Error('Obsolete hypothetical syntax');
		return (result.preview ?? []).map(tokens => tokens.flatMap(token => {
			const style = this.resolveStyle(token.tokenType, token.languageId ?? this.model.getLanguageId());
			return style ? [{ ...token, range: Range.lift(token.range), tokenType: style.tokenType, presentation: style }] : [];
		}));
	}
	getBracketPairs(range: Range): readonly TreeSitterBracket[] {
		// Folding and decoration queries can span the entire document. Only
		// views and explicit token requests should expand the highlight viewport.
		if (this.parsedVersion !== this.model.version) return [];
		return this.brackets.filter(pair => Range.areIntersectingOrTouching(pair.range, range));
	}

	async getFacts(token: CancellationToken): Promise<TreeSitterFacts> {
		this.assertNotDisposed();
		throwIfCancelled(token);
		// Content listeners can ask for folds before the renderer's queued paint
		// request runs. Put visible syntax on the wire before bulk structure work.
		this.queueRefresh(true);
		if (this.factsRequest?.version !== this.model.version) {
			const controller = new CancellationTokenSource(), version = this.model.version;
			const promise = this.requestFacts(controller.token).then(result => {
				throwIfCancelled(controller.token);
				if (result.revision !== version || version !== this.model.version || !result.facts) throw new Error('Obsolete syntax facts');
				for (const sample of result.measures) this.measure?.({ ...sample, version });
				return result.facts;
			});
			void promise.catch(() => {
				// A rejected request is not a cache entry. A late rejection must
				// never clear the replacement for a newer version or tab size.
				if (this.factsRequest?.controller === controller) this.factsRequest = undefined;
				controller.dispose();
			});
			this.factsRequest = { version, controller, promise };
		}
		return raceCancellationError(this.factsRequest.promise, token, 'Syntax facts cancelled');
	}
	private async requestFacts(token: CancellationToken): Promise<TreeSitterSyntaxResult> {
		const version = this.model.version, lines = this.model.getLineCount();
		while (true) {
			throwIfCancelled(token);
			const query = this.factsQuery = new CancellationTokenSource(token);
			const requestedAt = this.measure && performance.now();
			try {
				const result = await this.session.request('facts', {}, query.token);
				throwIfCancelled(query.token);
				return result;
			} catch (error) {
				if (!query.token.isCancellationRequested) throw error;
				if (requestedAt !== undefined) this.measure?.({
					operation: 'facts', requestedAt, duration: performance.now() - requestedAt, lines, version,
					incremental: this.parsedVersion !== -1, completed: false,
					cancellation: token.isCancellationRequested ? 'superseded' : 'viewport',
				});
				if (token.isCancellationRequested) throw error;
				// Coalesce repeated scrolls before restarting an interrupted traversal.
				await this.whenReady(token);
			} finally {
				query.dispose();
				if (this.factsQuery === query) this.factsQuery = undefined;
			}
		}
	}
	async getSelectionRanges(ranges: readonly Range[], token: CancellationToken): Promise<readonly Range[]> {
		const result = await this.session.request('selection', { ranges }, token);
		if (result.revision !== this.model.version) return [];
		return (result.selections ?? []).map(range => Range.lift(range));
	}
	private coversCurrentViewport(): boolean {
		const covered = this.controller && !this.controller.token.isCancellationRequested ? this.requestedRanges : this.coveredRanges.ranges;
		if (this.snapshot && this.execution === 'rust' && this.visible.length === 1) {
			// Ask for another batch while the current frame is still fully colored.
			const range = this.visible[0]!;
			const start = Math.max(1, range.startLineNumber - 20);
			const end = Math.min(this.model.getLineCount() + 1, range.endLineNumberExclusive + 20);
			return covered.some(r => r.startLineNumber <= start && r.endLineNumberExclusive >= end);
		}
		return this.visible.every(range => covered.some(requested => requested.containsRange(range)));
	}
	private canPatchViewport(line: number): boolean {
		const range = this.visible[0];
		if (!range || this.visible.length !== 1 || !range.contains(line) || range.length > 256) return false;
		for (let i = range.startLineNumber - 1; i < range.endLineNumberExclusive - 1; i++) {
			if (!this.accurate.has(i) || !this.rows.has(i)) return false;
		}
		return true;
	}
	private queueRefresh(immediate = false, patchLine?: number): void {
		if (this.isDisposed || this.coversCurrentViewport()) return;
		if (immediate) { this.refresh(patchLine); return; }
		if (this.queued) return;
		this.queued = true;
		queueMicrotask(() => {
			this.queued = false;
			if (!this.isDisposed && !this.coversCurrentViewport()) this.refresh();
		});
	}
	private refresh(patchLine?: number): void {
		this.cancelBackground();
		const lineCount = this.model.getLineCount();
		const viewport = new LineRangeSet();
		const batch = this.snapshot && this.execution === 'rust' && this.visible.length === 1;
		for (const range of this.visible) {
			viewport.addRange(new LineRange(
				Math.max(1, Math.min(lineCount, range.startLineNumber - (batch ? 64 : 0))),
				Math.max(2, Math.min(lineCount + 1, range.endLineNumberExclusive + (batch ? 64 : 0))),
			));
		}
		const missing = viewport.ranges.flatMap(range => this.coveredRanges.subtractFrom(range).ranges);
		if (!missing.length) {
			this.controller?.dispose(true);
			this.controller = undefined;
			return;
		}
		// The Worker allows at most 1,000 ranges. Subtraction can create more ranges than the viewport supplied.
		const requested = missing.length > 1000 ? viewport.ranges : missing;
		const ranges = requested.map(range => ({ startLineNumber: range.startLineNumber, endLineNumber: range.endLineNumberExclusive - 1 }));
		this.controller?.dispose(true);
		// Rust observes cancellation during its traversal. A worker can only
		// receive cancellation after its synchronous query has already finished.
		if (this.session.execution === 'rust' && !this.session.independentFacts) this.factsQuery?.dispose(true);
		const controller = this.controller = new CancellationTokenSource();
		this.requestedRanges = viewport.ranges;
		const version = this.model.version, started = performance.now();
		const stale = () => {
			// Closing a diff can retire the model before its cancelled query settles.
			// The host reads the live model's options when recording a sample.
			if (this.isDisposed) return;
			this.measure?.({ operation: 'query', version, completed: false, incremental: this.parsedVersion !== -1, lines: lineCount, duration: performance.now() - started });
		};
		const highlightBaseRevision = patchLine === undefined ? undefined : this.parsedVersion;
		const request = highlightBaseRevision === undefined ? { ranges } : { ranges, highlightBaseRevision };
		this.pending = this.session.request('highlight', request, controller.token).then(result => {
			if (controller.token.isCancellationRequested || this.isDisposed || result.revision !== this.model.version) { stale(); return; }
			this.controller = undefined;
			const applyStart = performance.now();
			if (result.highlightBaseRevision !== undefined) {
				if (patchLine === undefined || result.highlightBaseRevision !== highlightBaseRevision
					|| result.rows?.length !== 1 || result.rows[0]!.row !== patchLine - 1) {
					if (patchLine !== undefined) { this.refresh(); return; }
					this.failure = new Error('Unexpected syntax highlight patch');
					this.errorEmitter.fire(this.failure);
					return;
				}
				// The original rows stayed available for paint, but were not
				// accurate for this version until the server proved the patch.
				const range = requested[0]!;
				for (let i = range.startLineNumber - 1; i < range.endLineNumberExclusive - 1; i++) this.accurate.add(i);
			}
			this.applyRows(result.rows);
			this.parsedVersion = result.revision;
			this.applyBracketCoverage(viewport, result.brackets ?? []);
			const appliedAt = performance.now(), applyMs = appliedAt - applyStart;
			for (const sample of result.measures) this.measure?.(sample.operation === 'query' ? {
				...sample, applyMs, appliedAt, version, returnedRows: result.rows?.length, highlightBaseRevision: result.highlightBaseRevision,
			} : sample);
			if (!batch && this.execution === 'rust') this.prefetch.schedule();
			this.changeEmitter.fire(ranges.map(range => ({ fromLineNumber: range.startLineNumber, toLineNumber: range.endLineNumber })));
		}, error => {
			if (controller.token.isCancellationRequested || this.isDisposed) { stale(); return; }
			this.failure = error;
			this.errorEmitter.fire(error);
		});
	}
	private applyRows(rows: TreeSitterSyntaxResult['rows']): void {
		for (const row of rows ?? []) {
			const previous = this.rows.get(row.row);
			this.count += row.tokens.length - (previous?.length ?? 0);
			// Native queries cover the viewport. Preserve the token identity used
			// by styledRows for unchanged neighbors, including short code lines.
			if (!previous || previous.length !== row.tokens.length || !previous.every((token, i) => {
				const next = row.tokens[i]!;
				return token.start === next.start && token.end === next.end && token.name === next.name && token.languageId === next.languageId && token.stableIdentifier === next.stableIdentifier;
			})) this.rows.set(row.row, row.tokens);
			this.accurate.add(row.row);
		}
	}
	private prepareNearby(): void {
		if (this.controller || this.parsedVersion !== this.model.version) return;
		const coverage = new LineRangeSet([...this.coveredRanges.ranges]);
		// Bound speculative work even for heavily folded or split views.
		if (coverage.ranges.length > 8) return;
		for (const range of this.coveredRanges.ranges) {
			coverage.addRange(new LineRange(Math.max(1, range.startLineNumber - 32), Math.min(this.model.getLineCount() + 1, range.endLineNumberExclusive + 32)));
		}
		const missing = coverage.ranges.flatMap(range => this.coveredRanges.subtractFrom(range).ranges);
		const controller = this.background = new CancellationTokenSource();
		const cached = this.rows.keys();
		const warm = async (lines: readonly LineRange[], nearby: boolean) => {
			if (lines.length) {
				const ranges = lines.map(range => ({ startLineNumber: range.startLineNumber, endLineNumber: range.endLineNumberExclusive - 1 }));
				const result = await this.session.request('highlight', { ranges }, controller.token);
				if (controller.token.isCancellationRequested || result.revision !== this.model.version) return;
				this.applyRows(result.rows);
				if (nearby) this.applyBracketCoverage(coverage, result.brackets ?? []);
			}
			// Revisit previously painted rows at idle without retaining a second
			// document-sized token cache for lines the user has never visited.
			this.idle.value = runWhenGlobalIdle(() => {
				const batch = new LineRangeSet();
				for (let scanned = 0; scanned < 128; scanned++) {
					const next = cached.next();
					if (next.done) {
						if (!batch.ranges.length) return;
						break;
					}
					const row = next.value;
					if (this.accurate.has(row) || row >= this.model.getLineCount()) continue;
					batch.addRange(new LineRange(row + 1, row + 2));
				}
				void warm(batch.ranges, false).catch(() => undefined);
			});
		};
		void warm(missing, true).catch(() => undefined);
	}
	private applyBracketCoverage(coverage: LineRangeSet, brackets: readonly TreeSitterBracket[]): void {
		// A query can return ancestors whose opening delimiter is outside the requested lines.
		// Keep pairs intersecting this viewport and discard pairs from earlier, unrelated views.
		const pairs = new Map<string, TreeSitterBracket>();
		for (const source of [this.brackets, brackets]) {
			for (const pair of source) {
				if (!coverage.ranges.some(range => pair.range.startLineNumber < range.endLineNumberExclusive && range.startLineNumber <= pair.range.endLineNumber)) continue;
				const { startLineNumber, startColumn, endLineNumber, endColumn } = pair.range;
				pairs.set(`${startLineNumber}:${startColumn}:${endLineNumber}:${endColumn}:${pair.text}`, pair);
			}
		}
		this.brackets = [...pairs.values()].sort((a, b) => Range.compareRangesUsingStarts(a.range, b.range));
		this.coveredRanges = coverage;
	}

	override dispose(): void { if (this.isDisposed) return; this.inverse = undefined; this.cancelBackground(); this.controller?.dispose(true); this.factsRequest?.controller.dispose(true); this.rows.clear(); super.dispose(); }
}
