import { CancellationToken } from '../../../../base/common/cancellation.js';
import { onUnexpectedExternalError } from '../../../../base/common/errors.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { type URI } from '../../../../base/common/uri.js';
import { createLanguageFeatureRequest, isLanguageFeatureRequestCurrent, type FoldingRange, type LanguageFoldingRangeRequest, type FoldingRangeProvider, type FoldingRangeSnapshot, type FoldingRangeUpdate } from '../../../common/languages.js';
import { LanguageFeatureRegistry } from '../../../common/languageFeatureRegistry.js';
import { type TextModel } from '../../../common/model/textModel.js';

/** Owns versioned language-server folding requests independently of browser projection state. */
export class FoldingRangeService extends Disposable {
	private snapshots = new WeakMap<FoldingRangeProvider, FoldingRangeSnapshot>();
	private generation = 0;
	private last?: { batches: readonly (readonly FoldingRange[] | undefined)[]; ranges: readonly FoldingRange[]; };
	constructor(private readonly model: TextModel, private readonly providers: LanguageFeatureRegistry<FoldingRangeProvider>, private readonly resource?: URI) {
		super();
		this._register(model.onDidChangeLanguage(() => {
			this.generation++;
			this.last = undefined;
			this.snapshots = new WeakMap();
		}));
	}

	async provideFoldingRanges(languageId: string, token: CancellationToken = CancellationToken.None, providers: readonly FoldingRangeProvider[] = this.providers.ordered(this.model), onError: (error: unknown) => void = onUnexpectedExternalError): Promise<readonly FoldingRange[] | undefined> {
		const request: LanguageFoldingRangeRequest = Object.freeze({ ...createLanguageFeatureRequest(this.model, languageId, token), ...(this.resource ? { resource: this.resource } : {}) });
		if (!isLanguageFeatureRequestCurrent(request)) return undefined;
		const generation = ++this.generation;
		const current = () => this.generation === generation && isLanguageFeatureRequestCurrent(request);
		const results = await Promise.all(providers.map(async provider => {
			try {
				const previous = this.snapshots.get(provider);
				if (provider.provideFoldingRangeEdits) {
					const update = await provider.provideFoldingRangeEdits(this.model, previous, token);
					if (!update || !current()) return undefined;
					const snapshot = applyUpdate(previous, update, this.model.lineCount);
					if (snapshot) return snapshot;
					// Invalid edits must never be applied to a different baseline.
				}
				const ranges = await provider.provideFoldingRanges(request.model, {}, token);
				if (!Array.isArray(ranges) || !current()) return undefined;
				return { ranges: Object.freeze(ranges.filter(range => valid(range, this.model.lineCount))) };
			} catch (error) {
				if (current()) onError(error);
				return undefined;
			}
		}));
		if (!current()) return undefined;
		const batches = results.map((result, i) => {
			if (result && providers[i].provideFoldingRangeEdits) this.snapshots.set(providers[i], result);
			else this.snapshots.delete(providers[i]);
			return result?.ranges;
		});
		if (batches.every(batch => batch === undefined)) return undefined;
		if (this.last && this.last.batches.length === batches.length && batches.every((batch, i) => batch === this.last!.batches[i])) return this.last.ranges;
		const ranges = batches.length === 1 ? batches[0]! : Object.freeze(batches.flatMap(batch => batch ?? []));
		this.last = { batches, ranges };
		return ranges;
	}

	override dispose(): void {
		this.generation++;
		this.snapshots = new WeakMap();
		this.last = undefined;
		super.dispose();
	}
}

function valid(range: FoldingRange, lines: number): boolean {
	return !!range && Number.isSafeInteger(range.start) && Number.isSafeInteger(range.end)
		&& range.start >= 1 && range.start < range.end && range.end <= lines;
}

function applyUpdate(previous: FoldingRangeSnapshot | undefined, update: FoldingRangeUpdate, lines: number): FoldingRangeSnapshot | undefined {
	const { splice, resultId, ranges } = update;
	if (!Array.isArray(ranges) || !ranges.every(range => valid(range, lines))) return undefined;
	if (!splice) return { resultId, ranges: Object.freeze(ranges.slice()) };
	if (!previous) return undefined;
	const { start, deleteCount, suffixShift } = splice;
	const base = previous.ranges;
	if (![start, deleteCount, suffixShift].every(Number.isSafeInteger) || start < 0 || deleteCount < 0 || start + deleteCount > base.length) return undefined;
	if (!deleteCount && !suffixShift && !ranges.length) {
		return base.every(range => range.end <= lines) ? { resultId, ranges: base } : undefined;
	}
	const tail = base.slice(start + deleteCount);
	const next = base.slice(0, start).concat(ranges, suffixShift ? tail.map(range => ({
		...range, start: range.start + suffixShift, end: range.end + suffixShift,
	})) : tail);
	return next.every(range => valid(range, lines)) ? { resultId, ranges: Object.freeze(next) } : undefined;
}

/** Project only the changed middle of a provider's ordered source ranges. */
export function foldingRangeUpdate<T>(previous: FoldingRangeSnapshot | undefined, items: readonly T[],
	matches: (item: T, range: FoldingRange, shift: number) => boolean, startLine: (item: T) => number,
	project: (item: T) => FoldingRange): FoldingRangeUpdate {
	if (!previous) return { ranges: items.map(project) };
	const old = previous.ranges;
	const limit = Math.min(old.length, items.length);
	let start = 0;
	while (start < limit && matches(items[start], old[start], 0)) start++;
	const shift = start < limit ? startLine(items[items.length - 1]) - old[old.length - 1].start : 0;
	let tail = 0;
	while (tail < limit - start && matches(items[items.length - 1 - tail], old[old.length - 1 - tail], shift)) tail++;
	return {
		ranges: items.slice(start, items.length - tail).map(project),
		splice: { start, deleteCount: old.length - start - tail, suffixShift: tail ? shift : 0 },
	};
}
