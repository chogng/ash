import { withAbortSignal, throwIfCancelled, CancellationToken } from '../../../../base/common/cancellation.js';
import type {
	TreeSitterSyntaxSession,
	TreeSitterFacts,
	TreeSitterSyntaxResult,
	TreeSitterTokenizationMeasure,
} from '../../../../editor/common/services/treeSitter/treeSitterLibraryService.js';
import { syntaxLanguageForEditorLanguage } from '../../../../platform/syntax/common/syntaxApi.js';
import { raceCancellationError, timeout } from '../../../../base/common/async.js';
import { CancellationError } from '../../../../base/common/errors.js';
import { Range, type IRange } from '../../../../editor/common/core/range.js';
import { StringEdit, StringReplacement } from '../../../../editor/common/core/edits/stringEdit.js';
import { OffsetRange } from '../../../../editor/common/core/ranges/offsetRange.js';
import { TextModelChangeReason } from '../../../../editor/common/core/textChange.js';
import type { TextModel } from '../../../../editor/common/model/textModel.js';
import type { ISyntaxApi, SyntaxQueryResult, SyntaxRange, SyntaxFactsDelta, SyntaxFactsSplice, SyntaxPosition, SyntaxUpdateParams } from '../../../../platform/syntax/common/syntaxApi.js';

/** The editor owns text; this handle owns the full Rust document and a short-lived first-paint preview. */
export function createAppServerTreeSitterSession(api: ISyntaxApi, model: TextModel, documentId: string): TreeSitterSyntaxSession {
	const generation = api.generation;
	let tabSize = model.getOptions().tabSize;
	let length = model.getValueLength();
	let disposed = false;
	let ready = false;
	let failure: unknown;
	let pending: { previousRevision: number; revision: number; edit: StringEdit; } | undefined;
	let queued: ReturnType<typeof setTimeout> | undefined;
	let facts: { revision: number; tabSize: number; value: TreeSitterFacts; } | undefined;
	const revision = model.version;
	const language = syntaxLanguageForEditorLanguage(model.getLanguageId())!;
	let text = model.getValue();
	let prefixController = length >= 1024 * 1024 && model.getLineCount() > 96 ? new AbortController() : undefined;
	function stopPreview(): void {
		const controller = prefixController;
		prefixController = undefined;
		controller?.abort();
	}
	// Parse a bounded prefix in an isolated document. A cut through a multiline
	// construct can change captures, so never reuse its tree for real queries.
	async function paintPrefix(signal: AbortSignal) {
		const prefixId = documentId + '-prefix';
		const lines = 96;
		const end = model.getOffsetAt({ lineNumber: lines + 1, column: 1 });
		if (end > 64 * 1024) return undefined;
		await api.open({ documentId: prefixId, revision, language, text: text.slice(0, end) }, 'shared');
		try {
			if (signal.aborted || disposed || generation !== api.generation || model.version !== revision) return undefined;
			const result = await api.query({
				documentId: prefixId, revision, kind: 'highlight', tabSize,
				ranges: [{ startLineIndex: 0, endLineIndex: lines }], lines: [],
			}, signal);
			if (signal.aborted || disposed || generation !== api.generation || model.version !== revision) return undefined;
			return editorResult(result, 'highlight', lines);
		} finally {
			if (generation === api.generation) void api.close({ documentId: prefixId }).catch(() => undefined);
		}
	}
	// Limit how long the full parse waits, independently of the preview
	// lifetime. A late prefix can still paint until the real document opens.
	const initialPaint = prefixController ? paintPrefix(prefixController.signal).catch(() => undefined) : undefined;
	async function startAfterPreview(preview: Promise<unknown>) {
		const deadline = timeout(100);
		try {
			await Promise.race([preview, deadline]);
		} finally {
			deadline.cancel();
		}
		await timeout(0);
		await openDocument();
	}
	function openDocument() {
		if (disposed || generation !== api.generation) throw new CancellationError();
		const opening = api.open({ documentId, revision, language, text }, 'shared');
		text = '';
		return opening;
	}
	const opened = (initialPaint ? startAfterPreview(initialPaint) : openDocument()).then(() => {
		ready = true;
	}).finally(stopPreview);
	// Once open, post flushed updates and queries in call order. The backend's
	// document resource serializes execution; waiting for each acknowledgement here
	// would put a second scheduling barrier behind synchronous input listeners.
	void opened.catch(error => { failure = error; });
	function send<T>(action: () => Promise<T>, token?: CancellationToken): Promise<T> {
		const invoke = (): Promise<T> => {
			if (token) throwIfCancelled(token);
			if (disposed || api.generation !== generation) {
				throw new Error('Syntax session is unavailable');
			}
			if (failure) {
				throw failure;
			}
			return action();
		};
		try { return ready ? invoke() : opened.then(invoke); }
		catch (error) { return Promise.reject(error); }
	}
	// A slow parse can span many input tasks. Compose later edits while the
	// server is busy, but still pipeline the query for the update just sent.
	let updating: { acknowledged: Promise<void>; background: boolean; } | undefined;
	function flush(background = false): void {
		if (queued !== undefined) {
			clearTimeout(queued);
			queued = undefined;
		}
		if (updating) return;
		const batch = pending;
		pending = undefined;
		if (!batch || disposed) return;
		const edits = batch.edit.replacements.map(edit => ({ startOffset: edit.replaceRange.start, endOffset: edit.replaceRange.endExclusive, text: edit.newText }));
		sendUpdate({ documentId, previousRevision: batch.previousRevision, revision: batch.revision, edits }, background);
	}
	function sendUpdate(params: SyntaxUpdateParams, background = false): void {
		const previous = updating;
		const current = send(() => api.update(params))
			.catch(error => { failure = error; });
		// The per-document FIFO orders the writes. Sharing a document and
		// independent structure queries still need both acknowledgements.
		const acknowledged = previous ? Promise.all([previous.acknowledged, current]).then(() => undefined) : current;
		const sent = updating = { acknowledged, background };
		void acknowledged.then(() => {
			if (updating !== sent) return;
			updating = undefined;
			flush();
		});
	}
	return {
		execution: 'rust',
		getSharedDocumentId: version => ready && !pending && !updating && !failure && !disposed
			&& generation === api.generation && api.isAvailable && version === model.version ? documentId : undefined,
		independentFacts: true,
		initialPaint,
		[Symbol.dispose]() { this.dispose(); },
		setTabSize: value => { tabSize = value; },
		update: (change, priority) => {
			if (disposed) return;
			if (prefixController) stopPreview();
			// Reserve one extra FIFO slot for a viewport miss behind a
			// background text sync. Never stack multiple viewport updates.
			if (priority === 'viewport' && ready && !pending && (!updating || updating.background) && !change.isEolChange && change.changes.length === 1) {
				const { rangeOffset, rangeLength, text } = change.changes[0]!;
				length = model.getValueLength();
				sendUpdate({
					documentId, previousRevision: change.version - 1, revision: change.version,
					edits: [{ startOffset: rangeOffset, endOffset: rangeOffset + rangeLength, text }]
				});
				return;
			}
			const edit = change.isEolChange
				? StringEdit.replace(new OffsetRange(0, length), model.getValue())
				: new StringEdit(change.changes.map(edit => new StringReplacement(OffsetRange.ofStartAndLength(edit.rangeOffset, edit.rangeLength), edit.text)));
			let combined = pending ? pending.edit.compose(edit) : edit;
			// Collapse only the affected span if a multi-cursor batch exceeds the
			// wire limit. Pending edits keep their original revision boundary.
			if (combined.replacements.length > 1024) {
				const start = combined.replacements[0]!.replaceRange.start;
				const end = combined.replacements.at(-1)!.replaceRange.endExclusive;
				const range = Range.fromPositions(model.getPositionAt(start), model.getPositionAt(end + combined.getLengthDelta()));
				combined = StringEdit.replace(new OffsetRange(start, end), model.getValueInRange(range));
			}
			pending = { previousRevision: pending?.previousRevision ?? change.version - 1, revision: change.version, edit: combined };
			length = model.getValueLength();
			// History already reports a complete replay. Send it while synchronous
			// editor listeners run, so parsing can overlap their work as before.
			if (change.reason === TextModelChangeReason.Undo || change.reason === TextModelChangeReason.Redo || change.reason === TextModelChangeReason.HistoryCancellation) {
				flush();
				return;
			}
			// Local highlights already cover the edit. Move transport off the
			// input task. A real query or undo flushes the pending batch first.
			if (!updating && queued === undefined) queued = setTimeout(() => flush(true), 0);
		},
		request: async (operation, data, token): Promise<TreeSitterSyntaxResult> => {
			const revision = model.version, queuedAt = performance.now();
			// Pipeline the viewport behind its queued or just-sent update.
			// An older in-flight update still blocks flushing a newer batch.
			if (operation !== 'highlight' || !ready || (!pending && !updating)) await Promise.resolve();
			if (pending && updating && revision === model.version) {
				await raceCancellationError(updating.acknowledged, token, 'Syntax update superseded');
			}
			throwIfCancelled(token);
			if (revision !== model.version) throw new CancellationError('Obsolete syntax query');
			flush();
			// Only facts use a separate server FIFO. Wait for the corresponding
			// text acknowledgement there, keeping highlights pipelined.
			if (operation === 'facts' && updating) {
				await raceCancellationError(updating.acknowledged, token, 'Syntax update superseded');
				throwIfCancelled(token);
				if (revision !== model.version) throw new CancellationError('Obsolete syntax facts');
			}
			if (operation === 'selection') {
				const { ranges } = data as { ranges: readonly IRange[]; };
				const result = await raceCancellationError(send(() => api.selectionRanges({ documentId, revision, ranges: ranges.map(toSyntaxRange) }), token), token, 'Syntax selection cancelled');
				if (disposed || generation !== api.generation || revision !== model.version || result.revision !== revision) throw new CancellationError('Obsolete syntax selection');
				return { revision: result.revision, selections: result.ranges.map(value => fromSyntaxRange(value.range)), measures: [] };
			}
			const values = data as { ranges?: readonly { startLineNumber: number; endLineNumber: number; }[]; line?: number; lines?: readonly string[]; highlightBaseRevision?: number; };
			const base = facts, requestedTabSize = tabSize;
			let dispatchedAt = queuedAt;
			const result = await raceCancellationError(send(() => {
				if (revision !== model.version) throw new CancellationError('Obsolete syntax query');
				dispatchedAt = performance.now();
				return withAbortSignal(token, signal => api.query({
					documentId, revision, kind: operation, tabSize: requestedTabSize, factsRevision: base?.revision, factsTabSize: base?.tabSize,
					highlightBaseRevision: values.highlightBaseRevision,
					ranges: values.ranges?.map(range => ({ startLineIndex: range.startLineNumber - 1, endLineIndex: range.endLineNumber })) ?? [],
					lineIndex: values.line === undefined ? undefined : values.line - 1,
					lines: values.lines ?? [],
				}, signal));
			}, token), token, 'Syntax query cancelled');
			const receivedAt = performance.now();
			throwIfCancelled(token);
			if (disposed || api.generation !== generation) {
				throw new Error('Syntax session is unavailable');
			}
			if (revision !== model.version || result.revision !== revision) throw new CancellationError('Obsolete syntax result');
			const converted = editorResult(result, operation, model.getLineCount(), {
				requestedAt: queuedAt, dispatchedAt, receivedAt, queueMs: dispatchedAt - queuedAt, server: result.timing,
			});
			if (result.facts) {
				const value = applyFactsDelta(result.facts, base);
				// Concurrent requests can finish after a newer result. Each applies
				// against its captured base, and only the newest advances the cache.
				if (requestedTabSize === tabSize && (!facts || facts.revision <= result.revision)) {
					facts = { revision: result.revision, tabSize: requestedTabSize, value };
				}
				return { ...converted, facts: value };
			}
			return converted;
		},
		dispose: () => {
			if (disposed) return;
			disposed = true;
			if (queued !== undefined) clearTimeout(queued);
			stopPreview();
			pending = undefined;
			facts = undefined;
			void opened.then(() => { if (api.generation === generation) return api.close({ documentId }); }).catch(() => undefined);
		},
	};
}

function editorResult(result: SyntaxQueryResult, operation: 'highlight' | 'facts' | 'preview', lineCount: number, phases?: Pick<TreeSitterTokenizationMeasure, 'requestedAt' | 'dispatchedAt' | 'receivedAt' | 'queueMs' | 'server'>): TreeSitterSyntaxResult {
	const timing = { incremental: result.incremental, completed: true, lines: lineCount };
	const measures: TreeSitterTokenizationMeasure[] = [{
		...timing, ...phases, operation: operation === 'facts' ? 'facts' : 'query', duration: result.queryMs,
	}];
	if (result.parseMs > 0) measures.unshift({ ...timing, operation: 'parse', duration: result.parseMs });
	const common = { revision: result.revision, measures };
	if (operation === 'preview') {
		return {
			...common, preview: result.rows.map(row => row.tokens.map(token => ({
				range: new Range(row.row + 1, token.start + 1, row.row + 1, token.end + 1),
				tokenType: token.name, languageId: token.languageId ?? undefined, modifiers: [],
			})))
		};
	}
	if (operation === 'highlight') {
		return {
			// SyntaxCaptureDto omits the language for document tokens. Its
			// immutable rows can be consumed directly by the editor.
			...common, highlightBaseRevision: result.highlightBaseRevision, rows: result.rows, brackets: result.brackets.map(pair => ({
				...pair,
				range: fromSyntaxRange(pair.range), opening: fromSyntaxRange(pair.opening),
				closing: pair.closing ? fromSyntaxRange(pair.closing) : undefined,
				closeText: pair.closeText ?? undefined,
			}))
		};
	}
	return common;
}

function fromSyntaxRange(range: SyntaxRange): Range {
	return new Range(range.start.lineIndex + 1, range.start.columnIndex + 1, range.end.lineIndex + 1, range.end.columnIndex + 1);
}
function toSyntaxRange(range: IRange): SyntaxRange {
	return { start: { lineIndex: range.startLineNumber - 1, columnIndex: range.startColumn - 1 }, end: { lineIndex: range.endLineNumber - 1, columnIndex: range.endColumn - 1 } };
}

function applyFactsDelta(delta: SyntaxFactsDelta, base: { revision: number; value: TreeSitterFacts; } | undefined): TreeSitterFacts {
	if (delta.baseRevision !== null && delta.baseRevision !== base?.revision) {
		throw new Error('Syntax facts base revision mismatch');
	}
	const previous = delta.baseRevision === null ? undefined : base!.value;
	let symbols = previous?.symbols ?? [], folds = previous?.folds ?? [], diagnostics = previous?.diagnostics ?? [];
	for (const edit of delta.edits) {
		const shift = (range: IRange): IRange => {
			// Most nodes are on unrelated lines. Preserve their objects, especially
			// during a name edit that moves no following rows.
			if (range.endLineNumber - 1 < edit.range.start.lineIndex
				|| edit.range.end.lineIndex === edit.end.lineIndex && range.startLineNumber - 1 > edit.range.end.lineIndex) {
				return range;
			}
			const start = shiftPosition({ lineIndex: range.startLineNumber - 1, columnIndex: range.startColumn - 1 }, edit);
			const end = shiftPosition({ lineIndex: range.endLineNumber - 1, columnIndex: range.endColumn - 1 }, edit);
			if (start.lineNumber === range.startLineNumber && start.column === range.startColumn && end.lineNumber === range.endLineNumber && end.column === range.endColumn) {
				return range;
			}
			return Range.fromPositions(start, end);
		};
		symbols = symbols.map(symbol => {
			const range = shift(symbol.range), selectionRange = shift(symbol.selectionRange);
			return range === symbol.range && selectionRange === symbol.selectionRange ? symbol : { ...symbol, range, selectionRange };
		});
		if (edit.range.start.lineIndex !== edit.range.end.lineIndex || edit.range.end.lineIndex !== edit.end.lineIndex) {
			folds = folds.map(fold => ({
				...fold,
				startLineIndex: shiftPosition({ lineIndex: fold.startLineIndex, columnIndex: 0 }, edit).lineNumber - 1,
				endLineIndex: shiftPosition({ lineIndex: fold.endLineIndex, columnIndex: 0 }, edit).lineNumber - 1,
			}));
		}
		diagnostics = diagnostics.map(diagnostic => {
			const range = shift(diagnostic.range);
			return range === diagnostic.range ? diagnostic : { ...diagnostic, range };
		});
	}
	return {
		symbols: spliceFacts(symbols, { ...delta.symbols, items: delta.symbols.items.map(symbol => ({ ...symbol, range: fromSyntaxRange(symbol.range), selectionRange: fromSyntaxRange(symbol.selectionRange) })) }),
		folds: spliceFacts(folds, delta.folds),
		diagnostics: spliceFacts(diagnostics, { ...delta.diagnostics, items: delta.diagnostics.items.map(diagnostic => ({ range: fromSyntaxRange(diagnostic.range), missing: diagnostic.kind === 'missing' })) }),
	};
}
function spliceFacts<T>(previous: readonly T[], change: SyntaxFactsSplice<T>): readonly T[] {
	if (change.start < 0 || change.deleteCount < 0 || change.start + change.deleteCount > previous.length) {
		throw new Error('Invalid syntax facts splice');
	}
	if (change.deleteCount === 0 && change.items.length === 0) return previous;
	return [...previous.slice(0, change.start), ...change.items, ...previous.slice(change.start + change.deleteCount)];
}
function shiftPosition(point: SyntaxPosition, edit: SyntaxFactsDelta['edits'][number]): { lineNumber: number; column: number; } {
	const before = (left: SyntaxPosition, right: SyntaxPosition): boolean => left.lineIndex < right.lineIndex || left.lineIndex === right.lineIndex && left.columnIndex < right.columnIndex;
	let shifted = point;
	if (!before(point, edit.range.start)) {
		shifted = before(point, edit.range.end) ? edit.range.start : {
			lineIndex: point.lineIndex - edit.range.end.lineIndex + edit.end.lineIndex,
			columnIndex: point.lineIndex === edit.range.end.lineIndex ? point.columnIndex - edit.range.end.columnIndex + edit.end.columnIndex : point.columnIndex,
		};
	}
	return { lineNumber: shifted.lineIndex + 1, column: shifted.columnIndex + 1 };
}
