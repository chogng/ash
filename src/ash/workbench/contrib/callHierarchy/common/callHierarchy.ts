import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { type Position } from '../../../../editor/common/core/position.js';
import { Range } from '../../../../editor/common/core/range.js';
import { type TextModel } from '../../../../editor/common/model/textModel.js';
import { type LanguageFeatureRegistry } from '../../../../editor/common/languageFeatureRegistry.js';
import { createLanguageFeatureRequest, isLanguageFeatureRequestCurrent, type CallHierarchyItem, type LanguageHierarchyRequest, type CallHierarchyProvider } from '../../../../editor/common/languages.js';

interface ResolvedCall {
	readonly item: CallHierarchyItem;
	readonly fromRanges: readonly Range[];
}

export const enum CallHierarchyDirection {
	CallsTo = 'incomingCalls',
	CallsFrom = 'outgoingCalls',
}

/** Retains each item's provider and preparation snapshot through descendant queries. */
export class CallHierarchyModel extends Disposable {
	private readonly providers = new Map<CallHierarchyItem, { provider: CallHierarchyProvider; original: CallHierarchyItem; }>();

	private constructor(public readonly roots: readonly CallHierarchyItem[], private readonly request: LanguageHierarchyRequest) {
		super();
		this._register(toDisposable(() => this.providers.clear()));
	}

	public static async create(
		model: TextModel, position: Position, token: CancellationToken,
		registry: LanguageFeatureRegistry<CallHierarchyProvider>, onError: (error: unknown) => void,
	): Promise<CallHierarchyModel | undefined> {
		const request = Object.freeze({ ...createLanguageFeatureRequest(model, model.getLanguageId(), token), resource: model.uri, position });
		const roots: CallHierarchyItem[] = [];
		const result = new CallHierarchyModel(roots, request);
		for (const provider of registry.ordered(model)) {
			if (!isLanguageFeatureRequestCurrent(request)) {
				result.dispose();
				return undefined;
			}
			try {
				const session = await provider.prepareCallHierarchy(request.model, request.position, token);
				if (!session) continue;
				result._register(session);
				if (!isLanguageFeatureRequestCurrent(request)) {
					result.dispose();
					return undefined;
				}
				for (const item of session.roots) {
					const normalized = normalizeItem(item);
					result.providers.set(normalized, { provider, original: item });
					roots.push(normalized);
				}
			} catch (error) {
				if (!token.isCancellationRequested) { onError(error); }
			}
		}
		if (roots.length === 0) {
			result.dispose();
			return undefined;
		}
		Object.freeze(roots);
		return result;
	}

	public async resolveIncomingCalls(item: CallHierarchyItem): Promise<readonly ResolvedCall[]> {
		return this.query(item, 'incoming');
	}
	public async resolveOutgoingCalls(item: CallHierarchyItem): Promise<readonly ResolvedCall[]> {
		return this.query(item, 'outgoing');
	}
	private async query(item: CallHierarchyItem, direction: 'incoming' | 'outgoing'): Promise<readonly ResolvedCall[]> {
		if (this.isDisposed || !isLanguageFeatureRequestCurrent(this.request)) { return []; }
		const { provider, original } = this.providerFor(item);
		const request = this.request;
		const entries = direction === 'incoming'
			? await provider.provideIncomingCalls(original, request.token)
			: await provider.provideOutgoingCalls(original, request.token);
		if (this.isDisposed || !isLanguageFeatureRequestCurrent(request)) { return []; }
		return Object.freeze((entries ?? []).map(entry => {
			const original = 'from' in entry ? entry.from : entry.to;
			const child = normalizeItem(original);
			this.providers.set(child, { provider, original });
			return Object.freeze({ item: child, fromRanges: Object.freeze(entry.fromRanges.map(range => Range.lift(range))) });
		}));
	}

	private providerFor(item: CallHierarchyItem) {
		const provider = this.providers.get(item);
		if (!provider) { throw new Error('Hierarchy item does not belong to this session'); }
		return provider;
	}

}

function normalizeItem(item: CallHierarchyItem): CallHierarchyItem {
	const range = Range.lift(item.range);
	const selectionRange = Range.lift(item.selectionRange);
	if (!range.containsRange(selectionRange)) {
		throw new RangeError('Hierarchy selection range must be contained by its symbol range');
	}
	return Object.freeze({ ...item, range, selectionRange });
}
