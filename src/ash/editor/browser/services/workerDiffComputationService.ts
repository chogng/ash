import { throwIfCancelled, type CancellationToken } from '../../../base/common/cancellation.js';
import { Event } from '../../../base/common/event.js';
import { CancellationError } from '../../../base/common/errors.js';
import { Disposable, MutableDisposable, type IDisposable } from '../../../base/common/lifecycle.js';
import { WebWorkerClient, type WebWorkerClientPort, type IWebWorkerClient } from '../../../base/common/worker/webWorker.js';
import { Range } from '../../common/core/range.js';
import { StringText } from '../../common/core/text/abstractText.js';
import { type DiffComputationRequest } from '../../common/diff/diffComputationService.js';
import { nullDocumentDiff, type DiffLineStatistics, type DiffSnapshot, type DiffSnapshotAlignment, type IDocumentDiff, type IDocumentDiffProvider, type IDocumentDiffProviderOptions } from '../../common/diff/documentDiffProvider.js';
import { type DiffLineIndex, compactDiffRequest, diffWorkerChannel, readDiffResult, readDiffStatistics } from '../../common/diff/diffWorker.js';
import { type ITextModel } from '../../common/model.js';

/** Owns one lazy frontend Worker and independent, cancellable document comparisons. */
export class WorkerDiffComputationService extends Disposable implements IDocumentDiffProvider {
	private readonly client = this._register(new MutableDisposable<IWebWorkerClient<object>>());
	private readonly failureListener = this._register(new MutableDisposable<IDisposable>());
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
			if (request.original.text === request.modified.text) {
				throwIfCancelled(cancellationToken);
				return nullDocumentDiff;
			}
			if (alignment) {
				return await this.computeSnapshotDiff(request.original.text, request.modified.text, request.options, controller.signal, alignment);
			}
			const client = this.client.value ?? this.createClient();
			const result = await client.request(++this.requestId, compactDiffRequest(request), controller.signal);
			this.assertNotDisposed();
			throwIfCancelled(cancellationToken);
			const diff = readDiffResult(result, request, modelIndex(original, request.original.version), modelIndex(modified, request.modified.version));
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
	const chunks: string[] = [];
	for (let chunk = reader.read(); chunk !== null; chunk = reader.read()) {
		chunks.push(chunk);
	}
	return { version, text: chunks.join('').replace(/\r\n|\r/g, '\n') };
}
