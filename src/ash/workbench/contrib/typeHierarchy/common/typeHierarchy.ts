import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { type Position } from '../../../../editor/common/core/position.js';
import { Range } from '../../../../editor/common/core/range.js';
import { type TextModel } from '../../../../editor/common/model/textModel.js';
import { type LanguageFeatureRegistry } from '../../../../editor/common/languageFeatureRegistry.js';
import { createLanguageFeatureRequest, isLanguageFeatureRequestCurrent, type TypeHierarchyItem, type LanguageHierarchyRequest, type TypeHierarchyProvider } from '../../../../editor/common/languages.js';

export const enum TypeHierarchyDirection {
	Subtypes = 'subtypes',
	Supertypes = 'supertypes',
}

/** Retains each item's provider and preparation snapshot through descendant queries. */
export class TypeHierarchyModel extends Disposable {
	private readonly providers = new Map<TypeHierarchyItem, { provider: TypeHierarchyProvider; original: TypeHierarchyItem; }>();

	private constructor(public readonly roots: readonly TypeHierarchyItem[], private readonly request: LanguageHierarchyRequest) {
		super();
		this._register(toDisposable(() => this.providers.clear()));
	}

	public static async create(
		model: TextModel, position: Position, token: CancellationToken,
		registry: LanguageFeatureRegistry<TypeHierarchyProvider>, onError: (error: unknown) => void,
	): Promise<TypeHierarchyModel | undefined> {
		const request = Object.freeze({ ...createLanguageFeatureRequest(model, model.getLanguageId(), token), resource: model.uri, position });
		const roots: TypeHierarchyItem[] = [];
		const result = new TypeHierarchyModel(roots, request);
		for (const provider of registry.ordered(model)) {
			if (!isLanguageFeatureRequestCurrent(request)) {
				result.dispose();
				return undefined;
			}
			try {
				const session = await provider.prepareTypeHierarchy(request.model, request.position, token);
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

	public async provideSupertypes(item: TypeHierarchyItem): Promise<readonly TypeHierarchyItem[]> {
		return this.query(item, 'supertypes');
	}
	public async provideSubtypes(item: TypeHierarchyItem): Promise<readonly TypeHierarchyItem[]> {
		return this.query(item, 'subtypes');
	}
	private async query(item: TypeHierarchyItem, direction: 'supertypes' | 'subtypes'): Promise<readonly TypeHierarchyItem[]> {
		if (this.isDisposed || !isLanguageFeatureRequestCurrent(this.request)) { return []; }
		const { provider, original } = this.providerFor(item);
		const request = this.request;
		const items = direction === 'supertypes'
			? await provider.provideSupertypes(original, request.token)
			: await provider.provideSubtypes(original, request.token);
		if (this.isDisposed || !isLanguageFeatureRequestCurrent(request)) { return []; }
		return Object.freeze((items ?? []).map(item => {
			const child = normalizeItem(item);
			this.providers.set(child, { provider, original: item });
			return child;
		}));
	}

	private providerFor(item: TypeHierarchyItem) {
		const provider = this.providers.get(item);
		if (!provider) { throw new Error('Hierarchy item does not belong to this session'); }
		return provider;
	}

}

function normalizeItem(item: TypeHierarchyItem): TypeHierarchyItem {
	const range = Range.lift(item.range);
	const selectionRange = Range.lift(item.selectionRange);
	if (!range.containsRange(selectionRange)) {
		throw new RangeError('Hierarchy selection range must be contained by its symbol range');
	}
	return Object.freeze({ ...item, range, selectionRange });
}
