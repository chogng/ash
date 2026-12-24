import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { type URI } from '../../../../base/common/uri.js';
import { createLanguageFeatureRequest, isLanguageFeatureRequestCurrent, type FoldingRange, type LanguageFoldingRangeRequest, type FoldingRangeProvider } from '../../../common/languages.js';
import { LanguageFeatureRegistry } from '../../../common/languageFeatureRegistry.js';
import { type TextModel } from '../../../common/model/textModel.js';

/** Owns versioned language-server folding requests independently of browser projection state. */
export class FoldingRangeService extends Disposable {
	constructor(private readonly model: TextModel, private readonly providers: LanguageFeatureRegistry<FoldingRangeProvider>, private readonly resource?: URI) {
		super();
	}

	async provideFoldingRanges(languageId: string, token: CancellationToken = CancellationToken.None, providers: readonly FoldingRangeProvider[] = this.providers.ordered(this.model)): Promise<readonly FoldingRange[]> {
		const request: LanguageFoldingRangeRequest = Object.freeze({ ...createLanguageFeatureRequest(this.model, languageId, token), ...(this.resource ? { resource: this.resource } : {}) });
		const result: FoldingRange[] = [];
		for (const provider of providers) {
			if (!isLanguageFeatureRequestCurrent(request)) return Object.freeze([]);
			const ranges = await provider.provideFoldingRanges(request.model, {}, token) ?? [];
			if (!isLanguageFeatureRequestCurrent(request)) return Object.freeze([]);
			result.push(...ranges.map(normalizeLanguageFoldingRange));
		}
		return Object.freeze(result);
	}
}

function normalizeLanguageFoldingRange(range: FoldingRange): FoldingRange {
	if (!Number.isSafeInteger(range.start) || !Number.isSafeInteger(range.end) || range.start < 1 || range.end <= range.start) throw new RangeError('Language folding range is invalid');
	return Object.freeze({ start: range.start, end: range.end, ...(range.kind ? { kind: range.kind } : {}) });
}
