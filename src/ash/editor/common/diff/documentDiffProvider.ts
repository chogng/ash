import { type CancellationToken } from '../../../base/common/cancellation.js';
import { type Event } from '../../../base/common/event.js';
import { type ITextModel } from '../model.js';
import type { StringText } from '../core/text/abstractText.js';
import { type MovedText } from './linesDiffComputer.js';
import { type DetailedLineRangeMapping } from './rangeMapping.js';

export interface DiffLineStatistics {
	readonly additions: number;
	readonly deletions: number;
}

/** Preview texts carry their line index through validation and rendering. */
export type DiffSnapshot = string | StringText;

export interface DiffSnapshotAlignment {
	readonly spans: readonly (readonly [number, number, number, number])[];
	readonly trimCompatible: boolean;
}

/** Computes a document diff from two caller-owned text models. */
export interface IDocumentDiffProvider {
	computeDiff(original: ITextModel, modified: ITextModel, options: IDocumentDiffProviderOptions, cancellationToken: CancellationToken, alignment?: DiffSnapshotAlignment): Promise<IDocumentDiff>;
	/** Compare immutable LF snapshots without instantiating editor documents. */
	computeSnapshotDiff?(original: DiffSnapshot, modified: DiffSnapshot, options: IDocumentDiffProviderOptions, signal: AbortSignal, alignment?: DiffSnapshotAlignment): Promise<IDocumentDiff>;
	/** Count changed lines in immutable snapshots without creating text models. */
	computeLineStatistics?(original: string, modified: string, options: IDocumentDiffProviderOptions, signal: AbortSignal): Promise<DiffLineStatistics | undefined>;
	readonly onDidChange: Event<void>;
}

export interface IDocumentDiffProviderOptions {
	ignoreTrimWhitespace: boolean;
	maxComputationTimeMs: number;
	computeMoves: boolean;
	computeRawChanges?: boolean;
	extendToSubwords?: boolean;
}

export interface IDocumentDiff {
	readonly identical: boolean;
	readonly quitEarly: boolean;
	readonly changes: readonly DetailedLineRangeMapping[];
	readonly moves: readonly MovedText[];
}

export const nullDocumentDiff: IDocumentDiff = Object.freeze({
	identical: true,
	quitEarly: false,
	changes: Object.freeze([]),
	moves: Object.freeze([]),
});
