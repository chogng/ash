import { throwIfCancelled, CancellationToken } from '../../../../base/common/cancellation.js';
import * as languages from '../../../common/languages.js';
import { URI } from '../../../../base/common/uri.js';
import { Emitter, type Event } from '../../../../base/common/event.js';
import { Disposable, DisposableStore, MutableDisposable, type IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { LanguageRequestCoordinator, type LanguageRequestOptions, type LanguageRequestOutcome, type LanguageWorkerRequest } from '../../../common/model/languageRequestCoordinator.js';
import { LanguageResultAcceptance, VersionedLanguageResultStore } from '../../../common/model/languageResultStore.js';
import { LanguageCompletionProviderRegistry } from '../../../common/languageFeatureRegistry.js';
import { assertLanguageId } from '../../../common/languages/language.js';
import { Position } from '../../../common/core/position.js';
import { type TextModel } from '../../../common/model/textModel.js';
import { raceCancellationError } from '../../../../base/common/async.js';
import { Range } from '../../../common/core/range.js';
import { parseSnippet } from '../../snippet/common/snippetParser.js';

export type LanguageCompletionProviderErrorHandler = (providerId: string, error: unknown) => void;

export interface LanguageCompletionServiceOptions {
	readonly onProviderError?: LanguageCompletionProviderErrorHandler;
	readonly resource?: URI;
	readonly workerFactory?: languages.LanguageCompletionWorkerFactory;
	readonly providers?: readonly languages.CompletionProviderRegistrationOptions[];
}

/**
 * Connects completion providers to the versioned request/result boundary.
 *
 * The service owns its coordinator, provider host instances, and result store.
 * It observes but does not own the provider registry or text model.
 */
export class LanguageCompletionService extends Disposable implements languages.LanguageCompletionItemResolver {
	private readonly catalogEmitter = this._register(new Emitter<languages.LanguageCompletionProviderCatalog>());
	private readonly catalogSubscription = this._register(new MutableDisposable<IDisposable>());
	readonly results: ReturnType<typeof createLanguageCompletionStore>;
	private readonly coordinator: LanguageRequestCoordinator<languages.LanguageCompletionLane, languages.LanguageCompletionRequest, languages.LanguageCompletionResult>;
	private readonly registry: LanguageCompletionProviderRegistry;
	private catalogSource: languages.LanguageCompletionProviderCatalogSource;
	private catalog: languages.LanguageCompletionProviderCatalog;
	private currentResolver: languages.LanguageCompletionItemResolver | undefined;

	readonly onDidChangeProviderCatalog: Event<languages.LanguageCompletionProviderCatalog> = this.catalogEmitter.event;

	constructor(
		private readonly model: TextModel,
		registry: LanguageCompletionProviderRegistry,
		options: LanguageCompletionServiceOptions = {},
	) {
		super();
		if (options.providers?.length) {
			registry = this._register(new LanguageCompletionProviderRegistry(registry));
			this._register(registry.registerMany(options.providers));
		}
		this.registry = registry;
		this.catalogSource = registry;
		this.catalog = registry.providerCatalog;
		if (options.onProviderError !== undefined && typeof options.onProviderError !== 'function') {
			this.dispose();
			throw new TypeError('Language completion provider error handler must be a function');
		}
		if (options.workerFactory !== undefined && typeof options.workerFactory !== 'function') {
			this.dispose();
			throw new TypeError('Language completion worker factory must be a function');
		}
		if (options.resource !== undefined && !(options.resource instanceof URI)) {
			this.dispose();
			throw new TypeError('Language completion resource must be a URI');
		}
		if (options.workerFactory && options.onProviderError) {
			this.dispose();
			throw new TypeError('A custom language completion worker owns its provider error policy');
		}
		this.results = this._register(createLanguageCompletionStore(model));
		this.resource = options.resource;
		const createWorker = (): languages.LanguageCompletionWorker => {
			const worker = options.workerFactory
				? options.workerFactory()
				: new LanguageCompletionProviderWorker(model, this.registry, options.onProviderError);
			try {
				if (options.workerFactory) {
					if (isCatalogSource(worker)) this.bindCatalogSource(worker);
					else this.bindCatalogSource(this.registry);
				}
				this.currentResolver = isCompletionItemResolver(worker) ? worker : undefined;
				return worker;
			} catch (error) {
				worker.dispose();
				throw error;
			}
		};
		this.coordinator = this._register(new LanguageRequestCoordinator(
			model,
			createWorker,
		));
		this.bindCatalogSource(registry);
		if (options.workerFactory) {
			try {
				this.coordinator.startWorker();
			} catch (error) {
				this.dispose();
				throw error;
			}
		}
		this._register(toDisposable(() => {
			this.currentResolver = undefined;
		}));
	}

	private readonly resource: URI | undefined;

	get textModel(): TextModel {
		return this.model;
	}

	get providerCatalog(): languages.LanguageCompletionProviderCatalog {
		return this.catalog;
	}

	get providerCatalogReady(): boolean {
		return this.catalogSource.providerCatalogReady;
	}

	supportsTriggerCharacter(languageId: string, triggerCharacter: string): boolean {
		const context = languages.createLanguageCompletionTriggerCharacterContext(triggerCharacter);
		return this.catalog.providers.some(provider => provider.triggerCharacters.includes(triggerCharacter)
			&& languages.languageCompletionProviderMatches(provider, languageId, context, this.model));
	}

	async requestTriggerCharacter(languageId: string, position: Position, triggerCharacter: string, options: LanguageRequestOptions = {}): Promise<LanguageRequestOutcome | undefined> {
		const context = languages.createLanguageCompletionTriggerCharacterContext(triggerCharacter);
		const modelVersion = this.model.version;
		this.model.offsetAt(position);
		if (options.token) throwIfCancelled(options.token);
		this.coordinator.startWorker();
		let catalog: languages.LanguageCompletionProviderCatalog;
		try {
			catalog = await waitForCatalog(this.catalogSource, options.token);
		} catch (error) {
			if (!options.token?.isCancellationRequested) this.restartFailedCatalogWorker(error);
			throw error;
		}
		if (this.model.version !== modelVersion) return undefined;
		if (!catalog.providers.some(provider => languages.languageCompletionProviderMatches(provider, languageId, context, this.model))) {
			return undefined;
		}
		return this.request(languageId, position, context, options);
	}

	request(languageId: string, position: Position, context: languages.LanguageCompletionRequest['context'], options: LanguageRequestOptions = {}): Promise<LanguageRequestOutcome> {
		const request = Object.freeze({ languageId, ...(this.resource ? { resource: this.resource } : {}), position, context });
		languages.assertLanguageCompletionRequest(request);
		this.model.offsetAt(position);
		return this.coordinator.runLatest(
			languages.LANGUAGE_COMPLETION_LANE,
			request,
			result => {
				const acceptance = this.results.accept(result);
				if (acceptance !== LanguageResultAcceptance.Applied) {
					throw new Error(`Completion result store rejected current result as '${acceptance}'`);
				}
			},
			options,
		);
	}

	async resolveCompletionItem(request: languages.LanguageCompletionResolveRequest, token: CancellationToken): Promise<languages.LanguageCompletionItemDetails> {
		this.assertNotDisposed();
		throwIfCancelled(token);
		const normalized = languages.normalizeLanguageCompletionResolveRequest(request);
		this.assertCurrentResolveRequest(normalized);
		this.coordinator.startWorker();
		const resolver = this.currentResolver;
		if (!resolver) {
			throw new ReferenceError('The current language completion Worker does not support item resolution');
		}
		const details = await resolver.resolveCompletionItem(normalized, token);
		throwIfCancelled(token);
		this.assertNotDisposed();
		this.assertCurrentResolveRequest(normalized);
		return languages.normalizeLanguageCompletionItemDetails(details);
	}

	async executeCompletionCommand(languageId: string, item: languages.LanguageCompletionItem, token: CancellationToken): Promise<void> {
		this.assertNotDisposed();
		assertLanguageId(languageId);
		throwIfCancelled(token);
		if (!item.command) return;
		const provider = this.registry.getProvider(item.providerId);
		if (!provider?.executeCompletionCommand) throw new ReferenceError(`Language completion provider '${item.providerId}' cannot execute completion commands`);
		await provider.executeCompletionCommand(Object.freeze({ languageId, ...(this.resource ? { resource: this.resource } : {}), snapshot: this.model.createVersionedSnapshot(), command: item.command }), token);
		throwIfCancelled(token);
		this.assertNotDisposed();
	}

	private bindCatalogSource(source: languages.LanguageCompletionProviderCatalogSource): void {
		this.catalogSource = source;
		this.catalog = source.providerCatalog;
		this.catalogSubscription.value = source.onDidChangeProviderCatalog(catalog => {
			this.catalog = catalog;
			this.catalogEmitter.fire(catalog);
		});
		this.catalogEmitter.fire(this.catalog);
	}

	private restartFailedCatalogWorker(catalogError: unknown): void {
		try {
			this.coordinator.restartWorker();
		} catch (disposalError) {
			throw new AggregateError(
				[catalogError, disposalError],
				'Completion provider catalog and Worker disposal both failed',
			);
		}
	}

	private assertCurrentResolveRequest(request: languages.LanguageCompletionResolveRequest): void {
		const result = this.results.result;
		const item = result?.value.suggestions.find(candidate => candidate.providerId === request.providerId && candidate.id === request.itemId);
		if (!result || result.requestId !== request.completionRequestId || result.modelVersion !== request.modelVersion || !item?.hasDeferredDetails) {
			throw new ReferenceError('Language completion resolve request is not the current deferred item');
		}
	}

}

/** Coordinator-compatible host that runs matching providers concurrently. */
export class LanguageCompletionProviderWorker implements languages.LanguageCompletionWorker, languages.LanguageCompletionItemResolver {
	private resolutionCache: CompletionResolutionCache | undefined;
	private readonly lists = new MutableDisposable<DisposableStore>();
	private disposed = false;

	constructor(
		private readonly model: TextModel,
		private readonly registry: LanguageCompletionProviderRegistry,
		private readonly onProviderError: LanguageCompletionProviderErrorHandler = reportProviderError,
	) {
		if (typeof onProviderError !== 'function') {
			throw new TypeError('Language completion provider error handler must be a function');
		}
	}

	async run(request: LanguageWorkerRequest<languages.LanguageCompletionLane, languages.LanguageCompletionRequest>, token: CancellationToken): Promise<languages.LanguageCompletionResult> {
		this.ensureAlive();
		throwIfCancelled(token);
		languages.assertLanguageCompletionRequest(request.payload);
		const providers = this.registry.getProviders(
			request.payload.languageId,
			request.payload.context,
			this.model,
		);
		const lists = new DisposableStore();
		this.resolutionCache = undefined;
		this.lists.value = lists;
		using cancellation = token.onCancellationRequested(() => lists.dispose());
		try {
			const normalizeResult = languages.createLanguageCompletionSnapshotNormalizer(request.snapshot);
			const batches = await Promise.all(providers.map(provider => this.runProvider(provider, request, token, normalizeResult, lists)));
			throwIfCancelled(token);
			if (this.lists.value !== lists) throw new ReferenceError('Completion request is no longer active');
			const result = mergeProviderResults(request.payload.position, batches.map(batch => batch?.result));
			this.resolutionCache = createResolutionCache(request, batches);
			return result;
		} catch (error) {
			lists.dispose();
			throw error;
		}
	}

	dispose(): void {
		this.disposed = true;
		this.lists.dispose();
		this.resolutionCache = undefined;
	}

	[Symbol.dispose](): void {
		this.dispose();
	}

	async resolveCompletionItem(request: languages.LanguageCompletionResolveRequest, token: CancellationToken): Promise<languages.LanguageCompletionItemDetails> {
		this.ensureAlive();
		throwIfCancelled(token);
		const normalized = languages.normalizeLanguageCompletionResolveRequest(request);
		const cache = this.resolutionCache;
		if (!cache || cache.completionRequestId !== normalized.completionRequestId || cache.modelVersion !== normalized.modelVersion) {
			throw new ReferenceError('Language completion resolve request no longer has a provider result');
		}
		const entry = cache.items.get(completionIdentity(normalized.providerId, normalized.itemId));
		if (!entry || this.registry.getProvider(normalized.providerId) !== entry.provider || !entry.provider.resolveCompletionItem) {
			throw new ReferenceError(`Language completion item '${normalized.providerId}/${normalized.itemId}' cannot be resolved`);
		}
		let details: languages.LanguageCompletionItemDetails;
		try {
			const value = await entry.provider.resolveCompletionItem(entry.item, token);
			throwIfCancelled(token);
			details = languages.normalizeLanguageCompletionItemDetails(value);
		} catch (error) {
			if (!token.isCancellationRequested) this.reportProviderError(entry.provider.id, error);
			throw error;
		}
		if (this.resolutionCache !== cache || this.registry.getProvider(normalized.providerId) !== entry.provider) {
			throw new ReferenceError('Language completion resolve result became stale');
		}
		return details;
	}

	private async runProvider(
		provider: languages.RegisteredLanguageCompletionProvider,
		request: LanguageWorkerRequest<languages.LanguageCompletionLane, languages.LanguageCompletionRequest>,
		token: CancellationToken,
		normalizeResult: languages.LanguageCompletionResultNormalizer,
		lists: DisposableStore,
	): Promise<ResolvedProviderBatch | undefined> {
		let list: languages.CompletionCandidateList | null | undefined;
		try {
			const value = list = await provider.provideCompletionItems(this.model, request.payload.position, { ...request.payload.context, requestId: request.requestId }, token);
			throwIfCancelled(token);
			if (lists.isDisposed || value == null) return undefined;
			assertProviderResult(value);
			const result = normalizeResult(validateCompletionSnippets({
				position: request.payload.position,
				suggestions: value.suggestions.map(item => createCompletionResultItem(provider, item)),
				incomplete: value.incomplete ?? false,
			}));
			const resolutions = provider.resolveCompletionItem === undefined
				? Object.freeze([])
				: Object.freeze(result.suggestions.flatMap((item, index) => value.suggestions[index]!.resolveData === undefined ? [] : [Object.freeze({
					provider,
					item: createProviderResolveItem(item, value.suggestions[index]!.resolveData),
				})]));
			if (value.dispose) lists.add(toDisposable(() => value.dispose!()));
			list = undefined;
			return Object.freeze({ result, resolutions });
		} catch (error) {
			if (token.isCancellationRequested) throw error;
			this.reportProviderError(provider.id, error);
			return undefined;
		} finally {
			list?.dispose?.();
		}
	}

	private reportProviderError(providerId: string, error: unknown): void {
		try {
			this.onProviderError(providerId, error);
		} catch (reportingError) {
			reportProviderError(providerId, new AggregateError(
				[error, reportingError],
				'Completion provider and error reporter both failed',
			));
		}
	}

	private ensureAlive(): void {
		if (this.disposed) {
			throw new ReferenceError('LanguageCompletionProviderWorker is already disposed');
		}
	}
}

interface ProviderBatch {
	readonly suggestions: readonly languages.LanguageCompletionItem[];
	readonly incomplete: boolean;
}

interface ResolvedProviderBatch {
	readonly result: languages.LanguageCompletionResult;
	readonly resolutions: readonly CompletionResolutionEntry[];
}

interface CompletionResolutionEntry {
	readonly provider: languages.RegisteredLanguageCompletionProvider;
	readonly item: languages.CompletionCandidate;
}

interface CompletionResolutionCache {
	readonly completionRequestId: number;
	readonly modelVersion: number;
	readonly items: ReadonlyMap<string, CompletionResolutionEntry>;
}

function mergeProviderResults(position: Position, batches: readonly (ProviderBatch | undefined)[]): languages.LanguageCompletionResult {
	const items: languages.LanguageCompletionItem[] = [];
	let hasPreselection = false;
	let incomplete = false;
	for (const batch of batches) {
		if (!batch) continue;
		incomplete ||= batch.incomplete;
		for (const item of batch.suggestions) {
			const { preselect, ...rest } = item;
			const keepPreselection: boolean = preselect === true && !hasPreselection;
			if (keepPreselection) hasPreselection = true;
			items.push(Object.freeze({
				...rest,
				...(keepPreselection ? { preselect: true } : preselect === false ? { preselect: false } : {}),
			}));
		}
	}
	return Object.freeze({
		position,
		suggestions: Object.freeze(items),
		incomplete,
	});
}

function createResolutionCache(request: LanguageWorkerRequest<languages.LanguageCompletionLane, languages.LanguageCompletionRequest>, batches: readonly (ResolvedProviderBatch | undefined)[]): CompletionResolutionCache {
	const items = new Map<string, CompletionResolutionEntry>();
	for (const batch of batches) {
		for (const entry of batch?.resolutions ?? []) {
			items.set(completionIdentity(entry.provider.id, entry.item.id), entry);
		}
	}
	return Object.freeze({
		completionRequestId: request.requestId,
		modelVersion: request.snapshot.version,
		items,
	});
}

function createProviderResolveItem(item: languages.LanguageCompletionItem, resolveData: unknown): languages.CompletionCandidate {
	return Object.freeze({
		id: item.id,
		label: item.label,
		...(item.iconId === undefined ? {} : { iconId: item.iconId }),
		kind: item.kind,
		range: item.range,
		insertText: item.insertText,
		...(item.insertTextRules === undefined ? {} : { insertTextRules: item.insertTextRules }),
		...(item.detail === undefined ? {} : { detail: item.detail }),
		...(item.labelMatchIndices === undefined ? {} : { labelMatchIndices: item.labelMatchIndices }),
		...(item.detailMatchIndices === undefined ? {} : { detailMatchIndices: item.detailMatchIndices }),
		...(item.documentation === undefined ? {} : { documentation: item.documentation }),
		...(item.filterText === undefined ? {} : { filterText: item.filterText }),
		...(item.sortText === undefined ? {} : { sortText: item.sortText }),
		...(item.group === undefined ? {} : { group: item.group }),
		...(item.preselect === undefined ? {} : { preselect: item.preselect }),
		...(item.commitCharacters === undefined ? {} : { commitCharacters: item.commitCharacters }),
		...(item.additionalTextEdits === undefined ? {} : { additionalTextEdits: item.additionalTextEdits }),
		...(item.command === undefined ? {} : { command: item.command }),
		...(resolveData === undefined ? {} : { resolveData: structuredClone(resolveData) }),
	});
}

function createCompletionResultItem(provider: languages.RegisteredLanguageCompletionProvider, item: languages.CompletionCandidate): languages.LanguageCompletionItem {
	return {
		providerId: provider.id,
		id: item.id,
		label: item.label,
		...(item.iconId === undefined ? {} : { iconId: item.iconId }),
		kind: item.kind,
		range: item.range,
		insertText: item.insertText,
		...(item.insertTextRules === undefined ? {} : { insertTextRules: item.insertTextRules }),
		...(item.detail === undefined ? {} : { detail: item.detail }),
		...(item.labelMatchIndices === undefined ? {} : { labelMatchIndices: item.labelMatchIndices }),
		...(item.detailMatchIndices === undefined ? {} : { detailMatchIndices: item.detailMatchIndices }),
		...(item.documentation === undefined ? {} : { documentation: item.documentation }),
		...(item.filterText === undefined ? {} : { filterText: item.filterText }),
		...(item.sortText === undefined ? {} : { sortText: item.sortText }),
		...(item.group === undefined ? {} : { group: item.group }),
		...(item.preselect === undefined ? {} : { preselect: item.preselect }),
		...(item.commitCharacters === undefined ? {} : { commitCharacters: item.commitCharacters }),
		...(item.additionalTextEdits === undefined ? {} : { additionalTextEdits: item.additionalTextEdits }),
		...(item.command === undefined ? {} : { command: item.command }),
		...(provider.resolveCompletionItem === undefined || item.resolveData === undefined ? {} : { hasDeferredDetails: true }),
	};
}

function completionIdentity(providerId: string, itemId: string): string {
	return `${providerId}\0${itemId}`;
}

function assertProviderResult(result: languages.CompletionCandidateList): void {
	if (
		typeof result !== 'object' ||
		result === null ||
		!Array.isArray(result.suggestions) ||
		(result.incomplete !== undefined && typeof result.incomplete !== 'boolean')
	) {
		throw new TypeError('Language completion provider result must contain suggestions and an optional incomplete flag');
	}
}

function reportProviderError(providerId: string, error: unknown): void {
	console.error(`Language completion provider '${providerId}' failed`, error);
}

function isCatalogSource(value: languages.LanguageCompletionWorker): value is languages.LanguageCompletionWorker & languages.LanguageCompletionProviderCatalogSource {
	const candidate = value as Partial<languages.LanguageCompletionProviderCatalogSource>;
	return typeof candidate.onDidChangeProviderCatalog === 'function' &&
		typeof candidate.waitForProviderCatalog === 'function' &&
		typeof candidate.providerCatalogReady === 'boolean' &&
		typeof candidate.providerCatalog === 'object';
}

function isCompletionItemResolver(value: languages.LanguageCompletionWorker): value is languages.LanguageCompletionWorker & languages.LanguageCompletionItemResolver {
	return typeof (value as Partial<languages.LanguageCompletionItemResolver>).resolveCompletionItem === 'function';
}

function waitForCatalog(source: languages.LanguageCompletionProviderCatalogSource, token: CancellationToken | undefined): Promise<languages.LanguageCompletionProviderCatalog> {
	if (!token) return source.waitForProviderCatalog();
	return raceCancellationError(source.waitForProviderCatalog(), token, 'Completion provider catalog wait was cancelled');
}

export function createLanguageCompletionStore(model: TextModel): VersionedLanguageResultStore<languages.LanguageCompletionResult> {
	return new VersionedLanguageResultStore(model, (value) => languages.normalizeLanguageCompletionResult(
		validateCompletionSnippets(value),
		position => model.offsetAt(position),
		(position, range) => assertModelCompletionRange(model, position, range),
		range => assertModelTextEditRange(model, range),
	));
}

function assertModelCompletionRange(model: TextModel, position: Position, range: Range): void {
	if (!(range instanceof Range)) {
		throw new TypeError('Language completion item range must be a Range');
	}
	model.offsetAt(range.getStartPosition());
	model.offsetAt(range.getEndPosition());
	if (
		range.getStartPosition().lineNumber !== position.lineNumber ||
		range.getEndPosition().lineNumber !== position.lineNumber
	) {
		throw new RangeError('Language completion item range must stay on the trigger line');
	}
	if (Position.compare(range.getStartPosition(), position) > 0 || Position.compare(range.getEndPosition(), position) < 0) {
		throw new RangeError('Language completion item range must contain the trigger position');
	}
}

function assertModelTextEditRange(model: TextModel, range: Range): void {
	if (!(range instanceof Range)) {
		throw new TypeError('Language completion additional edit range must be a Range');
	}
	model.offsetAt(range.getStartPosition());
	model.offsetAt(range.getEndPosition());
}

function validateCompletionSnippets(result: languages.LanguageCompletionResult): languages.LanguageCompletionResult {
	for (const item of result.suggestions) {
		if (((item.insertTextRules ?? 0) & languages.CompletionItemInsertTextRule.InsertAsSnippet) !== 0) {
			parseSnippet(item.insertText, { allowUnresolvedVariables: true });
		}
	}
	return result;
}
