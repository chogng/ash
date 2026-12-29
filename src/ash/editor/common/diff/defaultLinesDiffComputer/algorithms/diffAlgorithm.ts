import { timeout } from '../../../../../base/common/async.js';
import type { ILinesDiffComputerOptions } from '../../linesDiffComputer.js';

export type Match = readonly [originalIndex: number, modifiedIndex: number];
/** Zero-based, half-open original and modified line intervals shared with ash-diff. */
export type Span = readonly [originalStart: number, originalEnd: number, modifiedStart: number, modifiedEnd: number];

/** Equal gaps in a valid candidate script. They bound the shortest edit
 * distance but need not be part of the final alignment.
 */
export interface SearchBounds {
	readonly maxEdits: number;
	readonly equalRuns: readonly Span[];
}

/** Run all phases against one deadline, yielding periodically for Worker cancellation. */
export async function runDiffAlgorithm<T>(computation: Generator<void, T>, options: ILinesDiffComputerOptions, signal: AbortSignal, started = performance.now()): Promise<T | undefined> {
	const deadline = options.maxComputationTimeMs === 0 ? Infinity : started + options.maxComputationTimeMs;
	let yieldAt = started + 8;
	for (; ;) {
		signal.throwIfAborted();
		const now = performance.now();
		if (now >= deadline) return undefined;
		if (now >= yieldAt) {
			await timeout(0);
			yieldAt = performance.now() + 8;
			continue;
		}
		const step = computation.next();
		if (step.done) return step.value;
	}
}
