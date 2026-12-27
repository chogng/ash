import { Emitter, type Event } from '../../base/common/event.js';
import { type IDisposable, toDisposable, Disposable } from '../../base/common/lifecycle.js';
import { type ITextModel, shouldSynchronizeModel } from './model.js';
import { type LanguageFilter, type LanguageSelector, score, selectLanguageIds } from './languageSelector.js';
import { type URI } from '../../base/common/uri.js';
import { isNonEmptyArray } from '../../base/common/arrays.js';
import { assertLanguageId } from './languages/language.js';
import { type CompletionItem, type CompletionItemProvider, type CompletionContext, type CompletionProviderRegistrationOptions, type LanguageCompletionProviderCatalog, type LanguageCompletionProviderCatalogSource, type RegisteredLanguageCompletionProvider, type LanguageCompletionProviderRegistration, languageCompletionProviderMatches, assertLanguageCompletionContext, assertLanguageProviderId, normalizeCompletionProvider, type SyntaxProvider, type RegisteredSyntaxProvider, normalizeSyntaxProvider } from './languages.js';

interface Entry<T> {
	readonly selector: LanguageSelector;
	readonly provider: T;
	_score: number;
	readonly _time: number;
}

function isExclusive(selector: LanguageSelector): boolean {
	if (typeof selector === 'string') {
		return false;
	} else if (Array.isArray(selector)) {
		return selector.every(isExclusive);
	} else {
		return !!(selector as LanguageFilter).exclusive;
	}
}

export interface NotebookInfo {
	readonly uri: URI;
	readonly type: string;
}

export interface NotebookInfoResolver {
	(uri: URI): NotebookInfo | undefined;
}

class MatchCandidate {
	constructor(
		readonly uri: URI,
		readonly languageId: string,
		readonly notebookUri: URI | undefined,
		readonly notebookType: string | undefined,
		readonly recursive: boolean,
	) { }

	equals(other: MatchCandidate): boolean {
		return this.notebookType === other.notebookType
			&& this.languageId === other.languageId
			&& this.uri.toString() === other.uri.toString()
			&& this.notebookUri?.toString() === other.notebookUri?.toString()
			&& this.recursive === other.recursive;
	}
}

export class LanguageFeatureRegistry<T> extends Disposable {
	private _clock = 0;
	private readonly _entries: Entry<T>[] = [];

	private readonly _onDidChange = this._register(new Emitter<number>());
	get onDidChange() { return this._onDidChange.event; }

	constructor(private readonly _notebookInfoResolver?: NotebookInfoResolver) { super(); }

	protected override disposeCore(): void {
		this._entries.length = 0;
		this._lastCandidate = undefined;
		super.disposeCore();
	}

	register(selector: LanguageSelector, provider: T): IDisposable {
		this.assertNotDisposed();
		let entry: Entry<T> | undefined = {
			selector,
			provider,
			_score: -1,
			_time: this._clock++,
		};

		this._entries.push(entry);
		this._lastCandidate = undefined;
		this._onDidChange.fire(this._entries.length);

		return toDisposable(() => {
			if (entry) {
				const index = this._entries.indexOf(entry);
				if (index >= 0) {
					this._entries.splice(index, 1);
					this._lastCandidate = undefined;
					this._onDidChange.fire(this._entries.length);
					entry = undefined;
				}
			}
		});
	}

	has(model: ITextModel): boolean {
		if (!model || !this._entries.length) return false;
		this._updateScores(model, false);
		return this._entries.some(entry => entry._score > 0);
	}

	all(model: ITextModel): T[] {
		if (!model) {
			return [];
		}

		this._updateScores(model, false);
		const result: T[] = [];
		for (const entry of this._entries) {
			if (entry._score > 0) {
				result.push(entry.provider);
			}
		}
		return result;
	}

	allNoModel(): T[] {
		return this._entries.map(entry => entry.provider);
	}

	get registeredLanguageIds(): ReadonlySet<string> {
		const result = new Set<string>();
		for (const entry of this._entries) {
			selectLanguageIds(entry.selector, result);
		}
		return result;
	}

	ordered(model: ITextModel, recursive = false): T[] {
		const result: T[] = [];
		this._orderedForEach(model, recursive, entry => result.push(entry.provider));
		return result;
	}

	orderedGroups(model: ITextModel): T[][] {
		const result: T[][] = [];
		let lastBucket: T[];
		let lastBucketScore: number;

		this._orderedForEach(model, false, entry => {
			if (lastBucket && lastBucketScore === entry._score) {
				lastBucket.push(entry.provider);
			} else {
				lastBucketScore = entry._score;
				lastBucket = [entry.provider];
				result.push(lastBucket);
			}
		});

		return result;
	}

	private _orderedForEach(model: ITextModel, recursive: boolean, callback: (provider: Entry<T>) => void): void {
		this._updateScores(model, recursive);
		for (const entry of this._entries) {
			if (entry._score > 0) {
				callback(entry);
			}
		}
	}

	private _lastCandidate: MatchCandidate | undefined;

	private _updateScores(model: ITextModel, recursive: boolean): void {
		const notebookInfo = this._notebookInfoResolver?.(model.uri);
		const candidate = notebookInfo
			? new MatchCandidate(model.uri, model.getLanguageId(), notebookInfo.uri, notebookInfo.type, recursive)
			: new MatchCandidate(model.uri, model.getLanguageId(), undefined, undefined, recursive);

		if (this._lastCandidate?.equals(candidate)) {
			return;
		}

		this._lastCandidate = candidate;

		for (const entry of this._entries) {
			entry._score = score(entry.selector, candidate.uri, candidate.languageId, shouldSynchronizeModel(model), candidate.notebookUri, candidate.notebookType);

			if (isExclusive(entry.selector) && entry._score > 0) {
				if (recursive) {
					entry._score = 0;
				} else {
					for (const entry of this._entries) {
						entry._score = 0;
					}
					entry._score = 1000;
					break;
				}
			}
		}

		this._entries.sort(LanguageFeatureRegistry._compareByScoreAndTime);
	}

	private static _compareByScoreAndTime(a: Entry<unknown>, b: Entry<unknown>): number {
		if (a._score < b._score) {
			return 1;
		} else if (a._score > b._score) {
			return -1;
		}

		if (isBuiltinSelector(a.selector) && !isBuiltinSelector(b.selector)) {
			return 1;
		} else if (!isBuiltinSelector(a.selector) && isBuiltinSelector(b.selector)) {
			return -1;
		}

		if (a._time < b._time) {
			return 1;
		} else if (a._time > b._time) {
			return -1;
		}
		return 0;
	}
}

function isBuiltinSelector(selector: LanguageSelector): boolean {
	if (typeof selector === 'string') {
		return false;
	}
	if (Array.isArray(selector)) {
		return selector.some(isBuiltinSelector);
	}
	return Boolean((selector as LanguageFilter).isBuiltin);
}

interface OwnedLanguageCompletionProvider {
	readonly owner: object;
	readonly provider: RegisteredLanguageCompletionProvider;
}

let completionProviderId = 0;

/** Caller-owned registry with deterministic registration-order provider lookup. */
export class LanguageCompletionProviderRegistry extends Disposable implements LanguageCompletionProviderCatalogSource {
	private readonly catalogEmitter = this._register(new Emitter<LanguageCompletionProviderCatalog>());
	private readonly providers = new Map<string, OwnedLanguageCompletionProvider>();
	private catalog: LanguageCompletionProviderCatalog = EMPTY_PROVIDER_CATALOG;

	readonly onDidChangeProviderCatalog: Event<LanguageCompletionProviderCatalog> = this.catalogEmitter.event;
	readonly providerCatalogReady = true;

	constructor(private readonly parent?: LanguageCompletionProviderRegistry) {
		super();
		if (parent) {
			this._register(parent.onDidChangeProviderCatalog(() => this.updateCatalog()));
			this.updateCatalog();
		}
		this._register(toDisposable(() => {
			this.providers.clear();
		}));
	}

	register(...args: [selector: LanguageSelector, provider: CompletionItemProvider] | [provider: CompletionProviderRegistrationOptions]): IDisposable {
		if (args.length === 1) return this.registerMany(args);
		const [selector, provider] = args;
		const languageIds = new Set<string>();
		selectLanguageIds(selector, languageIds);
		const originals = new Map<string, CompletionItem>();
		let nextId = 0;
		return this.registerMany([{
			id: `editor.completion.${++completionProviderId}`,
			selector,
			languageIds: languageIds.size ? [...languageIds] : ['*'],
			triggerCharacters: provider.triggerCharacters,
			async provideCompletionItems(model, position, context, token) {
				const list = await provider.provideCompletionItems(model, position, context, token);
				if (!list) return undefined;
				const ids: string[] = [];
				const dispose = () => {
					for (const id of ids) originals.delete(id);
					list.dispose?.();
				};
				try {
					return {
						suggestions: list.suggestions.map(item => {
							const id = String(++nextId);
							if (!provider.resolveCompletionItem) return { ...item, id };
							ids.push(id);
							originals.set(id, item);
							return { ...item, id, resolveData: id };
						}),
						incomplete: list.incomplete,
						dispose,
					};
				} catch (error) {
					dispose();
					throw error;
				}
			},
			resolveCompletionItem: provider.resolveCompletionItem ? async (candidate, token) => {
				const original = originals.get(candidate.id);
				if (!original) return undefined;
				const item = await provider.resolveCompletionItem!(original, token);
				return item && { detail: item.detail, documentation: item.documentation };
			} : undefined,
		}]);
	}

	registerMany(providers: readonly CompletionProviderRegistrationOptions[]): IDisposable {
		this.assertNotDisposed();
		if (!isNonEmptyArray(providers)) {
			throw new TypeError('Language completion provider batch must not be empty');
		}
		return this.registerGroup(providers);
	}

	registerGroup(providers: readonly CompletionProviderRegistrationOptions[]): LanguageCompletionProviderRegistration {
		this.assertNotDisposed();
		const owner = Object.freeze({});
		this.replace(owner, providers);
		let disposed = false;
		const registration = toDisposable(() => {
			if (disposed) return;
			disposed = true;
			if (this.deleteOwner(owner) && !this.isDisposed) this.updateCatalog();
		}) as LanguageCompletionProviderRegistration;
		registration.replace = replacement => {
			if (disposed) throw new ReferenceError('Language completion provider registration is already disposed');
			this.assertNotDisposed();
			this.replace(owner, replacement);
		};
		return registration;
	}

	get providerCatalog(): LanguageCompletionProviderCatalog {
		this.assertNotDisposed();
		return this.catalog;
	}

	waitForProviderCatalog(): Promise<LanguageCompletionProviderCatalog> {
		return Promise.resolve(this.providerCatalog);
	}

	getProviders(languageId: string, context: CompletionContext, model?: ITextModel): readonly RegisteredLanguageCompletionProvider[] {
		this.assertNotDisposed();
		assertLanguageId(languageId);
		assertLanguageCompletionContext(context);
		const result = [...this.providers.values()].map(entry => entry.provider).filter(provider => languageCompletionProviderMatches(provider, languageId, context, model));
		return Object.freeze([...result, ...(this.parent?.getProviders(languageId, context, model).filter(provider => !this.providers.has(provider.id)) ?? [])]);
	}

	getProvider(providerId: string): RegisteredLanguageCompletionProvider | undefined {
		this.assertNotDisposed();
		assertLanguageProviderId(providerId, 'Language completion provider ID');
		return this.providers.get(providerId)?.provider ?? this.parent?.getProvider(providerId);
	}

	private updateCatalog(): void {
		const providers = Object.freeze([...this.providers.values()].map(entry => entry.provider).map(provider => Object.freeze({
			id: provider.id,
			languageIds: provider.languageIds,
			...(provider.selector !== undefined ? { selector: provider.selector } : {}),
			triggerCharacters: provider.triggerCharacters,
		})));
		this.catalog = Object.freeze({
			revision: this.catalog.revision + 1,
			providers: Object.freeze([...providers, ...(this.parent?.providerCatalog.providers.filter(provider => !this.providers.has(provider.id)) ?? [])]),
		});
		this.catalogEmitter.fire(this.catalog);
	}

	private replace(owner: object, providers: readonly CompletionProviderRegistrationOptions[]): void {
		if (!Array.isArray(providers)) throw new TypeError('Language completion providers must be an array');
		const registered = providers.map(normalizeCompletionProvider);
		const identities = new Set<string>();
		for (const provider of registered) {
			const existing = this.providers.get(provider.id);
			if (identities.has(provider.id) || existing && existing.owner !== owner) throw new RangeError(`Language completion provider '${provider.id}' is already registered`);
			identities.add(provider.id);
		}
		this.deleteOwner(owner);
		for (const provider of registered) this.providers.set(provider.id, { owner, provider });
		this.updateCatalog();
	}

	private deleteOwner(owner: object): boolean {
		let changed = false;
		for (const [id, entry] of this.providers) {
			if (entry.owner !== owner) continue;
			this.providers.delete(id);
			changed = true;
		}
		return changed;
	}
}

const EMPTY_PROVIDER_CATALOG: LanguageCompletionProviderCatalog = Object.freeze({
	revision: 0,
	providers: Object.freeze([]),
});

/** Caller-owned registry for snapshot tokenization and diagnostic providers. */
export class SyntaxProviderRegistry extends Disposable {
	private readonly providers = new Map<string, RegisteredSyntaxProvider>();
	private readonly changeEmitter = this._register(new Emitter<void>());
	readonly onDidChange: Event<void> = this.changeEmitter.event;

	constructor() {
		super();
		this._register(toDisposable(() => {
			this.providers.clear();
		}));
	}

	register(provider: SyntaxProvider): IDisposable {
		return this.registerMany([provider]);
	}

	registerMany(providers: readonly SyntaxProvider[]): IDisposable {
		if (!isNonEmptyArray(providers)) throw new TypeError('Syntax provider batch must not be empty');
		return this.registerGroup(providers);
	}

	/** Replaces one extension's providers without exposing a partially retired generation. */
	registerGroup(providers: readonly SyntaxProvider[]): IDisposable & { replace(providers: readonly SyntaxProvider[]): void; } {
		let current: readonly RegisteredSyntaxProvider[] = [];
		let disposed = false;
		const replace = (values: readonly SyntaxProvider[]): void => {
			this.assertNotDisposed();
			if (disposed) throw new ReferenceError('Syntax provider group is disposed');
			const next = values.map(normalizeSyntaxProvider);
			const identities = new Set<string>();
			for (const provider of next) {
				const existing = this.providers.get(provider.id);
				if (identities.has(provider.id) || existing && !current.includes(existing)) {
					throw new RangeError(`Syntax provider '${provider.id}' is already registered`);
				}
				identities.add(provider.id);
			}
			for (const provider of current) this.providers.delete(provider.id);
			for (const provider of next) this.providers.set(provider.id, provider);
			current = next;
			this.changeEmitter.fire();
		};
		replace(providers);
		const registration = toDisposable(() => {
			disposed = true;
			for (const provider of current) {
				if (this.providers.get(provider.id) === provider) this.providers.delete(provider.id);
			}
			current = [];
			this.changeEmitter.fire();
		}) as IDisposable & { replace(providers: readonly SyntaxProvider[]): void; };
		registration.replace = replace;
		return registration;
	}

	getTokenProvider(languageId: string): RegisteredSyntaxProvider | undefined {
		return this.getTokenProviders(languageId)[0];
	}

	getTokenProviders(languageId: string): readonly RegisteredSyntaxProvider[] {
		this.assertNotDisposed();
		assertLanguageId(languageId);
		const selected: RegisteredSyntaxProvider[] = [];
		for (const provider of this.providers.values()) {
			if (!provider.provideTokens || !matchesLanguage(provider, languageId)) continue;
			const index = selected.findIndex(candidate => provider.tokenPriority > candidate.tokenPriority);
			if (index < 0) selected.push(provider);
			else selected.splice(index, 0, provider);
		}
		return Object.freeze(selected);
	}

	getDiagnosticProviders(languageId: string): readonly RegisteredSyntaxProvider[] {
		this.assertNotDisposed();
		assertLanguageId(languageId);
		const selected = [...this.providers.values()]
			.filter(provider => provider.provideDiagnostics && matchesLanguage(provider, languageId))
			.sort((left, right) => right.diagnosticPriority - left.diagnosticPriority);
		if (selected.length === 0) return Object.freeze([]);
		const priority = selected[0]!.diagnosticPriority;
		return Object.freeze(selected.filter(provider => provider.diagnosticPriority === priority));
	}

	getDocumentSynchronizers(): readonly RegisteredSyntaxProvider[] {
		this.assertNotDisposed();
		return Object.freeze([...this.providers.values()].filter(provider => provider.synchronizeDocument));
	}

}



function matchesLanguage(provider: RegisteredSyntaxProvider, languageId: string): boolean {
	return provider.languageIds.includes('*') || provider.languageIds.includes(languageId);
}
