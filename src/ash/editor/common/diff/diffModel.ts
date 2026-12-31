import { RunOnceScheduler } from '../../../base/common/async.js';
import { CancellationTokenSource } from '../../../base/common/cancellation.js';
import { Emitter, type Event } from '../../../base/common/event.js';
import { toError } from '../../../base/common/errors.js';
import { Disposable, toDisposable } from '../../../base/common/lifecycle.js';
import type { ITextModel } from '../model.js';
import { TextModel } from '../model/textModel.js';
import { type DiffSnapshotAlignment, type IDocumentDiffProvider, type IDocumentDiffProviderOptions } from './documentDiffProvider.js';
import { readReviewPatch } from './reviewSnapshot.js';
import { toLineDiff, type LineDiff } from './lineDiff.js';

export interface DiffModelOptions {
	readonly original: ITextModel;
	readonly modified: ITextModel;
	readonly diffProvider: IDocumentDiffProvider;
	readonly diffOptions: IDocumentDiffProviderOptions;
	/** A provider patch is only valid for the initial snapshot. */
	readonly patch?: string;
	/** Valid only for the immutable pair used to construct the model. */
	readonly initialAlignment?: DiffSnapshotAlignment;
}

export interface DiffModelLoadingState {
	readonly kind: 'loading';
	readonly originalVersion: number;
	readonly modifiedVersion: number;
}

export interface DiffModelReadyState {
	readonly kind: 'ready';
	readonly originalVersion: number;
	readonly modifiedVersion: number;
	readonly identical: boolean;
	readonly quitEarly: boolean;
	readonly diff: LineDiff;
}

export interface DiffModelErrorState {
	readonly kind: 'error';
	readonly originalVersion: number;
	readonly modifiedVersion: number;
	readonly error: Error;
}

/** The current version-pinned state of one original/modified text comparison. */
export type DiffModelState = DiffModelLoadingState | DiffModelReadyState | DiffModelErrorState;

/**
 * DOM-free derived model for one pair of caller-owned text documents.
 *
 * It owns request cancellation and result validity, but never either source
 * TextModel or the computation service. A result becomes visible only when
 * both source versions still match the request that produced it.
 */
export class DiffModel extends Disposable {
	private readonly changeEmitter = this._register(new Emitter<DiffModelState>());
	private activeRequest: CancellationTokenSource | undefined;
	private readonly scheduled = this._register(new RunOnceScheduler(() => this.startComparison(), 16));
	private lastEdit = -Infinity;
	private lastComparison = -Infinity;
	private requestGeneration = 0;
	private _state: DiffModelState;
	private diffOptions: IDocumentDiffProviderOptions;
	readonly original: TextModel;
	readonly modified: TextModel;

	readonly onDidChange: Event<DiffModelState> = this.changeEmitter.event;

	constructor(private readonly options: DiffModelOptions) {
		super();
		validateOptions(options);
		// Inline and multi-diff views require the editor's token and tracked range implementations.
		if (!(options.original instanceof TextModel) || !(options.modified instanceof TextModel)) {
			throw new TypeError('Diff views require editor text models');
		}
		this.original = options.original;
		this.modified = options.modified;
		this.diffOptions = options.diffOptions;
		this._state = Object.freeze({
			kind: 'loading',
			originalVersion: options.original.getVersionId(),
			modifiedVersion: options.modified.getVersionId(),
		});
		this._register(options.original.onDidChangeContent(() => this.onEdit()));
		this._register(options.modified.onDidChangeContent(() => this.onEdit()));
		// Language-specific policy is resolved by the host through updateOptions;
		// a language change alone does not change this text comparison.
		this._register(options.original.onWillDispose(() => this.dispose()));
		this._register(options.modified.onWillDispose(() => this.dispose()));
		this._register(options.diffProvider.onDidChange(() => this.refresh()));
		this._register(toDisposable(() => {
			this.activeRequest?.dispose(true);
			this.activeRequest = undefined;
		}));
		this.refresh();
	}

	get state(): DiffModelState {
		return this._state;
	}

	get diff(): LineDiff | undefined {
		return this._state.kind === 'ready' ? this._state.diff : undefined;
	}

	updateOptions(options: IDocumentDiffProviderOptions): void {
		if (this.diffOptions.ignoreTrimWhitespace === options.ignoreTrimWhitespace
			&& this.diffOptions.maxComputationTimeMs === options.maxComputationTimeMs
			&& this.diffOptions.computeMoves === options.computeMoves
			&& this.diffOptions.computeRawChanges === options.computeRawChanges
			&& this.diffOptions.extendToSubwords === options.extendToSubwords) return;
		this.diffOptions = options;
		this.refresh();
	}

	/** Starts a fresh computation for the current source-model versions. */
	refresh(): void {
		if (this.isDisposed) return;
		this.scheduled.cancel();
		this.invalidate();
		this.startComparison();
	}

	private onEdit(): void {
		const now = performance.now();
		// Keep isolated edits immediate. During a burst the Worker journal collects
		// both sides until a frame of quiet, with a bound for sustained typing.
		const defer = now - this.lastEdit < 32 && now - this.lastComparison < 100;
		this.lastEdit = now;
		this.invalidate();
		if (this.isDisposed) return;
		if (defer) this.scheduled.schedule();
		else {
			this.scheduled.cancel();
			this.startComparison();
		}
	}

	private invalidate(): void {
		this.activeRequest?.dispose(true);
		this.activeRequest = undefined;
		this.setState(Object.freeze({
			kind: 'loading',
			originalVersion: this.original.getVersionId(),
			modifiedVersion: this.modified.getVersionId(),
		}));
	}

	private startComparison(): void {
		if (this.isDisposed || this.activeRequest || this._state.kind !== 'loading') return;
		this.lastComparison = performance.now();
		const source = this.activeRequest = new CancellationTokenSource();
		void this.compute(++this.requestGeneration, source, this._state.originalVersion, this._state.modifiedVersion);
	}

	private async compute(generation: number, source: CancellationTokenSource, originalVersion: number, modifiedVersion: number): Promise<void> {
		try {
			const patch = generation === 1 && !this.diffOptions.computeMoves && this.options.patch;
			const supplied = patch ? readReviewPatch(patch, this.original, this.modified, this.diffOptions.ignoreTrimWhitespace) : undefined;
			const result = supplied ?? await this.options.diffProvider.computeDiff(
				this.original,
				this.modified,
				this.diffOptions,
				source.token,
				generation === 1 ? this.options.initialAlignment : undefined,
			);
			if (!this.isCurrentRequest(generation, source, originalVersion, modifiedVersion)) return;
			const diff = toLineDiff(result, this.original.getLineCount(), this.modified.getLineCount());
			source.dispose();
			this.activeRequest = undefined;
			this.setState(Object.freeze({
				kind: 'ready',
				originalVersion,
				modifiedVersion,
				identical: result.identical,
				quitEarly: result.quitEarly,
				diff,
			}));
		} catch (error) {
			if (source.token.isCancellationRequested || !this.isCurrentRequest(generation, source, originalVersion, modifiedVersion)) return;
			source.dispose();
			this.activeRequest = undefined;
			this.setState(Object.freeze({
				kind: 'error',
				originalVersion,
				modifiedVersion,
				error: toError(error),
			}));
		}
	}

	private isCurrentRequest(generation: number, source: CancellationTokenSource, originalVersion: number, modifiedVersion: number): boolean {
		return !this.isDisposed &&
			this.requestGeneration === generation &&
			this.activeRequest === source &&
			this.original.getVersionId() === originalVersion &&
			this.modified.getVersionId() === modifiedVersion;
	}

	private setState(state: DiffModelState): void {
		this._state = state;
		this.changeEmitter.fire(state);
	}
}

function validateOptions(options: DiffModelOptions): void {
	if (!options || typeof options !== 'object' || !options.original || !options.modified) {
		throw new TypeError('Diff model requires original and modified text models');
	}
	if (!options.diffProvider || typeof options.diffProvider.computeDiff !== 'function') {
		throw new TypeError('Diff model requires a document diff provider');
	}
}
