import type { Span } from './defaultLinesDiffComputer/algorithms/diffAlgorithm.js';
import { DefaultLinesDiffComputer, type LineAlignment, type LineChangeLookup } from './defaultLinesDiffComputer/defaultLinesDiffComputer.js';
import { independentReplacements, mixedChanges, oneSidedChanges } from './defaultLinesDiffComputer/lineSequence.js';
import { joinLines, linesEqual, type MatchingEdges } from './defaultLinesDiffComputer/utils.js';
import { ExternalLinesDiffComputer, type LineMatcher } from './externalLinesDiffComputer.js';
import type { ILinesDiffComputerOptions, LinesDiff } from './linesDiffComputer.js';
import { readExternalSpans } from './verifyLinesDiff.js';

interface AlignmentHints {
	readonly text?: readonly [string, string];
	readonly edges?: MatchingEdges;
	readonly alignment?: LineAlignment;
	readonly reuse?: LineChangeLookup;
}

/** Prefer a proven alignment, then WebAssembly. The built-in algorithm owns
 * refinement and can compute the entire diff when acceleration is unavailable.
 */
export class LinesDiffWithFallback {
	readonly builtin = new DefaultLinesDiffComputer();
	private readonly external: ExternalLinesDiffComputer | undefined;

	constructor(load?: () => Promise<LineMatcher>) {
		this.external = load && new ExternalLinesDiffComputer(load);
	}

	async computeDiff(original: string[], modified: string[], options: ILinesDiffComputerOptions, signal: AbortSignal, started: number, hints: AlignmentHints): Promise<LinesDiff> {
		const spans = hints.alignment ?? await this.match(original, modified, options, signal, started, hints.text, hints.edges);
		return this.builtin.computeDiffAsync(original, modified, options, signal, spans, started, hints.reuse);
	}

	async countMatchingLines(original: string[], modified: string[], options: ILinesDiffComputerOptions, signal: AbortSignal, started: number, text: readonly [string, string]): Promise<number | undefined> {
		const spans = await this.match(original, modified, options, signal, started, text);
		signal.throwIfAborted();
		if (options.maxComputationTimeMs && performance.now() - started >= options.maxComputationTimeMs) return undefined;
		// Rotating hunk boundaries cannot affect counts. Skip character and move analysis.
		return spans
			? original.length - spans.reduce((count, [a, b]) => count + b - a, 0)
			: this.builtin.countMatchingLines(original, modified, options, signal, started);
	}

	private async match(original: string[], modified: string[], options: ILinesDiffComputerOptions, signal: AbortSignal, started: number,
		text?: readonly [string, string], update?: MatchingEdges): Promise<Span[] | undefined> {
		// Larger inputs stay on the cooperatively cancellable path.
		if (original.length > 200_000 || modified.length > 200_000) return undefined;
		if (!this.external) return undefined;
		const trim = options.ignoreTrimWhitespace;
		let start = update?.prefix ?? 0;
		let end = original.length;
		let otherEnd = modified.length;
		let left = 0;
		let right = 0;
		let leftEnd = text?.[0].length ?? 0;
		let rightEnd = text?.[1].length ?? 0;
		// Follow Myers' prefix-before-suffix order even for duplicate lines. Only
		// encode the undecided window, preserving the full arrays for alignment.
		while (start < end && start < otherEnd && linesEqual(original[start]!, modified[start]!, trim)) {
			if (text) {
				left += original[start]!.length + 1;
				right += modified[start]!.length + 1;
			}
			start++;
		}
		// Prefix wins ties. It may have consumed some of the known suffix.
		if (update) {
			const skip = Math.min(update.suffix, end - start, otherEnd - start);
			end -= skip;
			otherEnd -= skip;
		}
		while (start < end && start < otherEnd && linesEqual(original[end - 1]!, modified[otherEnd - 1]!, trim)) {
			end--;
			otherEnd--;
			if (text) {
				leftEnd -= original[end]!.length + 1;
				rightEnd -= modified[otherEnd]!.length + 1;
			}
		}
		if (start === end && start === otherEnd) return [];
		if (start === end || start === otherEnd) return [[start, end, start, otherEnd]];
		// Avoid encoding and indexing the unchanged middle when there is
		// only one optimal alignment of the remaining rows.
		if (Math.min(end, otherEnd) - start >= 256) {
			const spans = end === otherEnd
				? independentReplacements(original, modified, start, end, trim)
				: oneSidedChanges(original, modified, start, end, otherEnd, trim);
			if (spans) return spans;
			const mixed = mixedChanges(original, modified, start, end, otherEnd, trim);
			if (mixed) return mixed;
		}
		// A delta already has indexed lines. Materialize only the unmatched window.
		const a = text ? text[0].slice(left, leftEnd) : joinLines(original, start, end);
		const b = text ? text[1].slice(right, rightEnd) : joinLines(modified, start, otherEnd);
		const packed = await this.external.compute(a, b, options, signal, started);
		return packed && readExternalSpans(packed, original, modified, trim, start, end, otherEnd);
	}
}
