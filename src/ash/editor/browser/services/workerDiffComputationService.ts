import { RunOnceScheduler } from '../../../base/common/async.js';
import { throwIfCancelled, type CancellationToken } from '../../../base/common/cancellation.js';
import { Event } from '../../../base/common/event.js';
import { CancellationError } from '../../../base/common/errors.js';
import { Disposable, MutableDisposable, type IDisposable } from '../../../base/common/lifecycle.js';
import { WebWorkerClient, type WebWorkerClientPort, type IWebWorkerClient } from '../../../base/common/worker/webWorker.js';
import { Range } from '../../common/core/range.js';
import { TextModelChangeReason, type TextModelChange } from '../../common/core/textChange.js';
import { StringText } from '../../common/core/text/abstractText.js';
import { type DiffComputationRequest, type LiveDiffEdit, compactDiffRequest, diffWorkerChannel, maxLiveEditLength, maxLiveEdits } from '../../common/diff/diffComputationService.js';
import { nullDocumentDiff, type DiffLineStatistics, type DiffSnapshot, type DiffSnapshotAlignment, type IDocumentDiff, type IDocumentDiffProvider, type IDocumentDiffProviderOptions } from '../../common/diff/documentDiffProvider.js';
import { cacheDiffResult, type DiffResultBase, readDiffResult, readDiffStatistics } from '../../common/diff/diffResultTransfer.js';
import type { DiffLineIndex } from '../../common/diff/verifyLinesDiff.js';
import type { LinesDiff } from '../../common/diff/linesDiffComputer.js';
import { type ITextModel } from '../../common/model.js';

/** Owns one lazy frontend Worker and independent, cancellable document comparisons. */
export class WorkerDiffComputationService extends Disposable implements IDocumentDiffProvider {
	private readonly client = this._register(new MutableDisposable<IWebWorkerClient<object>>());
	private readonly failureListener = this._register(new MutableDisposable<IDisposable>());
	private readonly live = this._register(new MutableDisposable<LiveDiffPair>());
	// The disposal listener must not share a closure with a request's full text snapshots.
	private readonly releaseLive = () => {
		const pair = this.live.value;
		if (!pair) return;
		this.forget.cancel();
		this.live.clear();
		const client = this.client.value;
		try { client?.send('release', { base: pair.id }); }
		catch (error) { client?.invalidate(error); }
	};
	private readonly forget = this._register(new RunOnceScheduler(this.releaseLive, 30_000));
	private requestId = 0;
	public readonly onDidChange = Event.None;

	constructor(private readonly createPort: () => WebWorkerClientPort | IWebWorkerClient<object>) {
		super();
	}

	/** Overlap Worker loading with model resolution for an explicit comparison. */
	public prewarm(): void {
		this.assertNotDisposed();
		if (!this.client.value) this.createClient();
	}

	public async computeDiff(original: ITextModel, modified: ITextModel, options: IDocumentDiffProviderOptions, cancellationToken: CancellationToken, alignment?: DiffSnapshotAlignment): Promise<IDocumentDiff> {
		this.assertNotDisposed();
		throwIfCancelled(cancellationToken);
		const controller = new AbortController();
		const cancellation = cancellationToken.onCancellationRequested(() => controller.abort(new CancellationError()));
		try {
			throwIfCancelled(cancellationToken);
			const languageId = original.getLanguageId();
			const request: DiffComputationRequest = {
				original: snapshot(original),
				modified: snapshot(modified),
				options: { ...options, languageId: languageId === modified.getLanguageId() ? languageId : undefined },
			};
			if (alignment) {
				return await this.computeSnapshotDiff(request.original.text, request.modified.text, request.options, controller.signal, alignment);
			}
			const diff = await this.compareModels(original, modified, request, controller.signal);
			this.assertNotDisposed();
			throwIfCancelled(cancellationToken);
			if (diff === 'identical') return nullDocumentDiff;
			return {
				identical: false,
				quitEarly: diff.hitTimeout,
				changes: diff.changes,
				moves: diff.moves,
			};
		} finally {
			cancellation.dispose();
		}
	}

	private async compareModels(original: ITextModel, modified: ITextModel, request: DiffComputationRequest, signal: AbortSignal): Promise<LinesDiff | 'identical'> {
		const read = (result: unknown, id: number, base?: DiffResultBase): LinesDiff | 'identical' => {
			this.assertNotDisposed();
			signal.throwIfAborted();
			if (result === 'identical') return result;
			const diff = readDiffResult(result, request, modelIndex(original, request.original.version), modelIndex(modified, request.modified.version), base);
			const current = this.live.value;
			if (current?.id === id) current.reply = cacheDiffResult(id, diff);
			return diff;
		};
		const pair = this.live.value;
		if (pair && pair.original.model === original && pair.modified.model === modified) {
			// DiffModel may refresh from an earlier listener on the same content event.
			// Wait for our edit journal, keeping the caller's snapshots for late replies.
			if (!pair.matches(request)) await Promise.resolve();
			this.assertNotDisposed();
			signal.throwIfAborted();
			const current = this.client.value;
			if (current && pair === this.live.value && pair.matches(request) && canMirror(original, modified)) {
				const delta = pair.take(++this.requestId);
				if (delta) {
					this.forget.schedule();
					const id = pair.id;
					const base = pair.reply;
					pair.reply = undefined;
					const result = await current.request(id, { delta, options: request.options, resultBase: base?.id }, signal);
					if (result !== 'resync') return read(result, id, base);
					signal.throwIfAborted();
					this.assertNotDisposed();
				}
			}
		}

		if (request.original.text === request.modified.text) {
			if (pair === this.live.value) this.releaseLive();
			return 'identical';
		}
		const client = this.client.value ?? this.createClient();
		const id = ++this.requestId;
		const remember = !original.isDisposed() && !modified.isDisposed()
			&& original.getVersionId() === request.original.version && modified.getVersionId() === request.modified.version
			&& canMirror(original, modified);
		if (remember) {
			this.live.value = new LiveDiffPair(original, modified, id, this.releaseLive);
			this.forget.schedule();
		} else if (pair === this.live.value) {
			this.releaseLive();
		}
		return read(await client.request(id, { ...compactDiffRequest(request), remember }, signal), id);
	}

	public async computeSnapshotDiff(before: DiffSnapshot, after: DiffSnapshot, options: IDocumentDiffProviderOptions, signal: AbortSignal, alignment?: DiffSnapshotAlignment): Promise<IDocumentDiff> {
		this.assertNotDisposed();
		signal.throwIfAborted();
		const original = snapshotText(before);
		const modified = snapshotText(after);
		if (original.value === modified.value) return nullDocumentDiff;
		const request: DiffComputationRequest = { original: { text: original.value, version: 1 }, modified: { text: modified.value, version: 1 }, options };
		const client = this.client.value ?? this.createClient();
		const spans = alignment && (!options.ignoreTrimWhitespace || alignment.trimCompatible) ? alignment.spans : undefined;
		const message = snapshotRequest(request, original, modified, spans);
		const pending = client.request(++this.requestId, message, signal);
		// Index the immutable buffers while the worker is matching. Validation
		// and the preview then reuse the same line starts and ends.
		const left = snapshotIndex(original);
		const right = snapshotIndex(modified);
		const result = await pending;
		signal.throwIfAborted();
		const diff = readDiffResult(result, request, left, right);
		return { identical: false, quitEarly: diff.hitTimeout, changes: diff.changes, moves: diff.moves };
	}

	public async computeLineStatistics(original: string, modified: string, options: IDocumentDiffProviderOptions, signal: AbortSignal): Promise<DiffLineStatistics | undefined> {
		this.assertNotDisposed();
		signal.throwIfAborted();
		const request: DiffComputationRequest = { original: { text: original, version: 1 }, modified: { text: modified, version: 1 }, options };
		const client = this.client.value ?? this.createClient();
		const result = await client.request(++this.requestId, { ...compactDiffRequest(request, true), statisticsOnly: true }, signal);
		return readDiffStatistics(result);
	}

	private createClient(): IWebWorkerClient<object> {
		const port = this.createPort();
		const client = 'request' in port ? port : new WebWorkerClient(port, diffWorkerChannel);
		this.client.value = client;
		// A failed shared transport must not poison every later comparison in the window.
		this.failureListener.value = client.onDidFail(() => {
			this.forget.cancel();
			this.live.clear();
			this.failureListener.clear();
			this.client.clear();
		});
		return client;
	}
}

function snapshotRequest(request: DiffComputationRequest, original: StringText, modified: StringText, spans: DiffSnapshotAlignment['spans'] | undefined) {
	// Only replacements are independent of context. Boundary rotation for
	// insertions/deletions and move detection require the complete snapshots.
	if (!spans?.length || request.options.computeMoves || original.value.length + modified.value.length < 64 * 1024
		|| spans.some(([a, b, c, d]) => a === b || c === d)) {
		return { ...compactDiffRequest(request), compactSnapshot: true, spans };
	}
	const block = (text: StringText, start: number, end: number) =>
		text.getValueOfRange(new Range(start + 1, 1, end, text.getTransformer().getLineLength(end) + 1));
	return {
		compactSnapshot: true, spans,
		fullLengths: [original.length.lineCount + 1, modified.length.lineCount + 1],
		request: {
			original: { version: 1, text: spans.map(([a, b]) => block(original, a, b)).join('\n') },
			modified: { version: 1, text: spans.map(([, , c, d]) => block(modified, c, d)).join('\n') },
			options: request.options,
		},
	};
}

// Validate against the original snapshot if the model changed while the Worker ran.
function modelIndex(model: ITextModel, version: number): DiffLineIndex | undefined {
	if (model.isDisposed() || model.getVersionId() !== version) return undefined;
	return { lineCount: model.getLineCount(), getLineLength: line => model.getLineLength(line) };
}

function snapshotIndex(text: StringText): DiffLineIndex {
	const offsets = text.getTransformer();
	return { lineCount: text.length.lineCount + 1, getLineLength: line => offsets.getLineLength(line) };
}

function snapshotText(source: DiffSnapshot): StringText {
	if (typeof source !== 'string' && !source.value.includes('\r')) return source;
	const text = typeof source === 'string' ? source : source.value;
	return new StringText(text.replace(/\r\n?/g, '\n'));
}

function snapshot(model: ITextModel): DiffComputationRequest['original'] {
	const version = model.getVersionId();
	const reader = model.createSnapshot();
	let text: string | undefined;
	return {
		version,
		get text() {
			if (text === undefined) {
				const chunks: string[] = [];
				for (let chunk = reader.read(); chunk !== null; chunk = reader.read()) chunks.push(chunk);
				text = chunks.join('').replace(/\r\n?/g, '\n');
			}
			return text;
		},
	};
}

function canMirror(original: ITextModel, modified: ITextModel): boolean {
	const length = original.getValueLength() + modified.getValueLength();
	return length >= 128 * 1024 && length <= 8 * 1024 * 1024
		&& original.getLineCount() <= 200_000 && modified.getLineCount() <= 200_000;
}

/** One active pair, with a bounded journal of changes since the last ordered send. */
class LiveDiffPair extends Disposable {
	readonly original: LiveDocument;
	readonly modified: LiveDocument;
	reply?: DiffResultBase;

	constructor(original: ITextModel, modified: ITextModel, public id: number, release: () => void) {
		super();
		this.original = this._register(new LiveDocument(original));
		this.modified = this._register(new LiveDocument(modified));
		this._register(original.onWillDispose(release));
		this._register(modified.onWillDispose(release));
	}

	matches(request: DiffComputationRequest): boolean {
		return this.original.version === request.original.version && this.modified.version === request.modified.version;
	}

	take(next: number) {
		const original = this.original.take();
		const modified = this.modified.take();
		if (!original || !modified) return undefined;
		const base = this.id;
		this.id = next;
		return { base, original, modified };
	}
}

class LiveDocument extends Disposable {
	version: number;
	private edits: LiveDiffEdit[] | undefined = [];
	private size = 0;

	constructor(readonly model: ITextModel) {
		super();
		this.version = model.getVersionId();
		this._register(model.onDidChangeContent(change => this.record(change)));
	}

	private record(change: TextModelChange): void {
		if (change.version !== this.version + 1 || change.reason === TextModelChangeReason.Reset) this.edits = undefined;
		this.version = change.version;
		if (!this.edits) return;
		// Transaction ranges refer to the pre-edit version. Apply later ranges first.
		for (let i = change.changes.length - 1; i >= 0; i--) {
			const { range, text } = change.changes[i]!;
			this.size += text.length;
			if (this.size > maxLiveEditLength || this.edits.length >= maxLiveEdits) {
				this.edits = undefined;
				return;
			}
			this.edits.push([
				range.startLineNumber - 1, range.startColumn - 1,
				range.endLineNumber - 1, range.endColumn - 1,
				text.replace(/\r\n?/g, '\n'),
			]);
		}
	}

	take(): LiveDiffEdit[] | undefined {
		const edits = this.edits;
		this.edits = [];
		this.size = 0;
		return edits;
	}
}
