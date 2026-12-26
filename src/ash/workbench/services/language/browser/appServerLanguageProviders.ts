import { exceedsLanguageDocumentBudget, languageDocumentDelay, largeDocumentLength } from './languageDocumentBudget.js';
import { raceCancellation, raceCancellationError, RunOnceScheduler, timeout } from '../../../../base/common/async.js';
import { throwIfCancelled, CancellationTokenSource, withAbortSignal, type CancellationToken } from '../../../../base/common/cancellation.js';
import { MarkdownString, MarkdownStringTextNewlineStyle } from '../../../../base/common/htmlContent.js';
import { noneDisposable, Disposable, MutableDisposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { StopWatch } from '../../../../base/common/stopwatch.js';
import { Position } from '../../../../editor/common/core/position.js';
import { Range, type IRange } from '../../../../editor/common/core/range.js';
import { type ITextModel } from '../../../../editor/common/model.js';
import { ILanguageFeaturesService } from '../../../../editor/common/services/languageFeatures.js';
import { type LanguageFeatureRegistry } from '../../../../editor/common/languageFeatureRegistry.js';
import * as languages from '../../../../editor/common/languages.js';
import { type LanguageServerFeatureDto, type LanguageCompletionItemKindDto, type LanguageHierarchyItemDto, type LanguageCodeActionDto, type LanguageCodeLensDto, type LanguageDirectoryEditDto, type LanguageDocumentDto, type LanguageDocumentLinkDto, type LanguageDocumentSymbolDto } from '../../../../../../.build/protocol/typescript/index.js';
import { type ILanguageApi } from '../../../../platform/language/common/languageApi.js';
import { workspaceResourceFromPath } from '../../../../platform/workspace/common/workspace.js';
import { workspaceRelativePath, IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IServerEventApi } from '../../../../platform/agentHost/common/appServerApi.js';
import { AppServerRemoteError } from '../../../../platform/agentHost/common/appServerError.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IWorkspaceTrustManagementService } from '../../../../platform/workspace/common/workspaceTrust.js';
import { ILanguageServerLifecycleService } from '../common/languageServerLifecycleService.js';
import { ILanguageDiagnosticsService } from '../common/languageDiagnosticsService.js';
import { AppServerLanguageSupport } from './appServerLanguageSupport.js';
import { languageWorkspaceDirId, resolveAppServerLanguageDirAccess } from './appServerLanguageWorkspace.js';

type LocationKind = 'declaration' | 'definition' | 'implementation' | 'typeDefinition' | 'references';
// Background providers share the quiet period for one revision. Explicit
// navigation, completion and formatting commands bypass this gate.
const pendingRevisions = new WeakMap<ITextModel, { version: number; ready: Promise<void>; document?: WeakRef<LanguageDocumentDto> }>();

function backgroundOptions(signal: AbortSignal, model: ITextModel, revision: number) {
	return {
		signal,
		getSyntaxDocumentId: () => !model.isDisposed() && model.getVersionId() === revision && model.getValueLength() >= largeDocumentLength
			? model.tokenization.syntaxTree?.getSharedDocumentId?.(revision) : undefined,
	};
}

// Large document symbols and semantic tokens can monopolize a server before
// it starts diagnostics. Only yield on a synchronized revision. Servers
// that don't publish on each change must not block the queue indefinitely.
async function afterDocumentDiagnostics(model: ITextModel, version: number, delay: number, diagnostics: ILanguageDiagnosticsService): Promise<void> {
	const elapsed = StopWatch.create();
	await timeout(delay);
	if (model.isDisposed() || model.getVersionId() !== version || !diagnostics.isAwaitingServerDiagnostics(model, version)) return;
	const maxWait = 2000;
	using listeners = new DisposableStore();
	await new Promise<void>(resolve => {
		const resume = listeners.add(new RunOnceScheduler(resolve, maxWait));
		resume.schedule();
		listeners.add(model.onDidChangeContent(() => resolve()));
		listeners.add(model.onWillDispose(() => resolve()));
		const publication = listeners.add(diagnostics.onDidChangeDiagnostics(resource => {
			if (resource.toString() !== model.uri.toString() || diagnostics.isAwaitingServerDiagnostics(model, version)) return;
			publication.dispose();
			// Serialization of a large response is not preemptible. Give actions
			// on fresh diagnostics one observed analysis interval before another
			// batch of full-document queries, bounded even for a slow server.
			resume.schedule(Math.min(maxWait, elapsed.elapsed()));
		}));
	});
}

async function backgroundRevisionReady(model: ITextModel, token: CancellationToken, diagnostics: ILanguageDiagnosticsService): Promise<boolean> {
	const length = model.getValueLength();
	const delay = languageDocumentDelay(length);
	if (!delay) return true;
	const version = model.getVersionId();
	let pending = pendingRevisions.get(model);
	if (pending?.version !== version) {
		pending = { version, ready: length >= largeDocumentLength ? afterDocumentDiagnostics(model, version, delay, diagnostics) : timeout(delay) };
		pendingRevisions.set(model, pending);
	}
	const ready = pending.ready;
	// A single multi-megabyte snapshot can occupy a frame. Let queued input
	// and paint run between serializations, even when many providers are ready at once.
	if (length >= largeDocumentLength) {
		pending.ready = ready.then(async () => {
			if (model.isDisposed() || model.getVersionId() !== version || token.isCancellationRequested) return;
			await timeout(0);
			await timeout(16);
		});
	}
	// Several providers can be waiting on the same revision. Wake them on
	// cancellation, but build their errors outside the synchronous edit stack.
	await raceCancellation(ready, token);
	throwIfCancelled(token);
	return !model.isDisposed() && model.getVersionId() === version;
}

interface LanguageWorkspaceRoot {
	readonly id: string;
	readonly uri: URI;
	readonly wireId?: string;
}

interface ServerCapabilities {
	readonly server: string;
	readonly features: ReadonlySet<LanguageServerFeatureDto>;
	readonly lifetime: CancellationTokenSource;
	readonly generation: number;
	readonly completion: readonly string[];
	readonly onType: readonly string[];
	readonly signature: readonly string[];
	readonly retrigger: readonly string[];
}

/** Registers App Server-backed cross-resource providers for Code languages. */
export class AppServerLanguageProviders extends Disposable {
	// A capability refresh replaces the adapter while existing action lists may still be live.
	private readonly actionRequests = new WeakMap<languages.CodeAction, languages.LanguageCodeActionRequest>();
	private readonly registrations = this._register(new MutableDisposable<DisposableStore>());
	private refreshQueued = false;
	private refreshGeneration = 0;
	private refreshQueue = Promise.resolve();
	private alive = true;
	private started = false;
	private nextCapabilityGeneration = 1;
	private readonly capabilities = new Map<string, ServerCapabilities>();
	private installed?: { readonly support: AppServerLanguageSupport; readonly capabilityGeneration: number; };

	constructor(
		private readonly api: ILanguageApi,
		private readonly options: AppServerLanguageProvidersOptions,
		@ILanguageFeaturesService private readonly languageFeatures: ILanguageFeaturesService,
		@IWorkspaceContextService private readonly workspace: IWorkspaceContextService,
		@IWorkspaceTrustManagementService private readonly workspaceTrust: IWorkspaceTrustManagementService,
		@IServerEventApi events: IServerEventApi,
		@IConfigurationService private readonly configuration: IConfigurationService,
		@ILanguageServerLifecycleService private readonly lifecycle: ILanguageServerLifecycleService,
		@ILanguageDiagnosticsService private readonly diagnostics: ILanguageDiagnosticsService,
	) {
		super();
		const subscription = events.subscribe(event => {
			if (event.method === 'language/serverCapabilities') {
				const folderId = event.params.dirId ?? this.workspace.getWorkspace().folders[0]?.id;
				let changed = false;
				if (folderId) for (const languageId of event.params.languageIds) {
					const key = `${folderId}:${languageId}`;
					const previous = this.capabilities.get(key);
					const next = { server: event.params.server, features: new Set(event.params.features), lifetime: new CancellationTokenSource(), generation: this.nextCapabilityGeneration, completion: event.params.completionTriggerCharacters, onType: event.params.onTypeFormattingTriggerCharacters, signature: event.params.signatureHelpTriggerCharacters, retrigger: event.params.signatureHelpRetriggerCharacters };
					if (previous && sameCapabilities(previous, next)) continue;
					this.nextCapabilityGeneration++;
					previous?.lifetime.dispose(true);
					this.capabilities.set(key, next);
					changed = true;
				}
				if (changed) this.queueRefresh();
			}
			if (event.method === 'language/serverState' && event.params.state.type !== 'ready' && event.params.state.type !== 'idle') {
				const folderId = event.params.dirId ?? this.workspace.getWorkspace().folders[0]?.id;
				let removed = false;
				for (const [key, value] of this.capabilities) {
					if (key.startsWith(`${folderId}:`) && value.server === event.params.server) { value.lifetime.dispose(true); this.capabilities.delete(key); removed = true; }
				}
				if (removed) { this.nextCapabilityGeneration++; this.queueRefresh(); }
			}
			// State transitions retire metadata only for sessions that actually stopped. A profile
			// update may concern another feature and leave these negotiated capabilities intact.
			if (event.method === 'extensions/changed' || event.method === 'config/changed') this.queueRefresh();
		});
		this._register(toDisposable(() => subscription.dispose()));
		this._register(configuration.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration('rust-analyzer')) this.queueRefresh();
		}));
		if (options.checkWorkspaceTrust) {
			this._register(workspaceTrust.onDidChangeTrustedFolders(() => this.queueRefresh()));
			this._register(workspaceTrust.addWorkspaceTrustTransitionParticipant({
				participate: async () => {
					this.queueRefresh();
					// queueRefresh coalesces requests in a microtask before replacing the owned queue.
					await Promise.resolve();
					await this.refreshQueue;
				}
			}));
		}
		this._register(workspace.onDidChangeWorkspace(() => { this.clearCapabilities(); this.queueRefresh(); }));
		this._register(toDisposable(() => { this.alive = false; this.clearCapabilities(); }));
	}

	/** The window starts executable providers only after its configuration layers are loaded. */
	start(): void {
		if (this.started || !this.alive) return;
		this.started = true;
		this.queueRefresh();
	}

	private clearCapabilities(): void {
		for (const capabilities of this.capabilities.values()) capabilities.lifetime.dispose(true);
		this.capabilities.clear();
		this.nextCapabilityGeneration++;
	}

	private clearRegistrations(): void {
		this.registrations.clear();
		this.installed = undefined;
	}

	private install(support: AppServerLanguageSupport): DisposableStore {
		const folders = this.workspace.getWorkspace().folders;
		const languageIds = support.languageIds;
		const completionLanguages = languageIds.filter(language => folders.some(folder => support.supports(folder.id, language) && this.capabilities.get(`${folder.id}:${language}`)?.features.has('completion')));
		const adapter = new AppServerLanguageProvider(this.api, this.workspace, completionLanguages, this.capabilities, this.lifecycle, this.diagnostics, this.actionRequests);
		const registrations = new DisposableStore();
		// Negotiated features control availability; exact resource guards also protect
		// retained adapters and completion's language-only provider catalog.
		const register = <T>(feature: LanguageServerFeatureDto, registry: LanguageFeatureRegistry<T>, provider: T) => {
			const selector = folders.flatMap(folder => languageIds
				.filter(language => support.supports(folder.id, language) && this.capabilities.get(`${folder.id}:${language}`)?.features.has(feature))
				.map(language => ({ language, scheme: folder.uri.scheme, pattern: { base: folder.uri.fsPath, pattern: '**' } })));
			if (selector.length) registrations.add(registry.register(selector, provider));
		};
		register('hover', this.languageFeatures.hoverProvider, adapter);
		register('declaration', this.languageFeatures.declarationProvider, adapter);
		register('definition', this.languageFeatures.definitionProvider, adapter);
		register('implementation', this.languageFeatures.implementationProvider, adapter);
		register('typeDefinition', this.languageFeatures.typeDefinitionProvider, adapter);
		register('references', this.languageFeatures.referenceProvider, adapter);
		register('callHierarchy', this.languageFeatures.callHierarchyProvider, adapter);
		register('typeHierarchy', this.languageFeatures.typeHierarchyProvider, adapter);
		register('rename', this.languageFeatures.renameProvider, adapter);
		register('codeActions', this.languageFeatures.codeActionProvider, adapter);
		register('documentFormatting', this.languageFeatures.documentFormattingEditProvider, adapter);
		register('rangeFormatting', this.languageFeatures.documentRangeFormattingEditProvider, adapter);
		for (const folder of folders) {
			for (const language of languageIds) {
				const capabilities = this.capabilities.get(`${folder.id}:${language}`);
				if (!support.supports(folder.id, language) || !capabilities?.features.has('onTypeFormatting') || !capabilities.onType.length) continue;
				registrations.add(this.languageFeatures.onTypeFormattingEditProvider.register({ language, scheme: folder.uri.scheme, pattern: { base: folder.uri.fsPath, pattern: '**' } }, {
					autoFormatTriggerCharacters: [...capabilities.onType],
					provideOnTypeFormattingEdits: (model, position, character, options, token) => adapter.provideOnTypeFormattingEdits(model, position, character, options, token),
				}));
			}
		}
		register('signatureHelp', this.languageFeatures.signatureHelpProvider, adapter);
		register('inlayHints', this.languageFeatures.inlayHintsProvider, adapter);
		register('linkedEditingRanges', this.languageFeatures.linkedEditingRangeProvider, adapter);
		register('semanticTokens', this.languageFeatures.documentSemanticTokensProvider, adapter);
		register('documentSymbols', this.languageFeatures.documentSymbolProvider, adapter);
		register('codeLens', this.languageFeatures.codeLensProvider, adapter);
		register('documentLinks', this.languageFeatures.linkProvider, adapter);
		register('documentColors', this.languageFeatures.colorProvider, adapter);
		register('foldingRanges', this.languageFeatures.foldingRangeProvider, adapter);
		if (completionLanguages.length) registrations.add(this.languageFeatures.completionProvider.register(adapter));
		if ([...this.capabilities.values()].some(value => value.features.has('workspaceSymbols'))) {
			registrations.add(this.languageFeatures.workspaceSymbolProvider.register('*', new AppServerWorkspaceSymbolProvider(this.api, this.workspace, support, this.capabilities, this.lifecycle)));
		}
		return registrations;
	}

	private queueRefresh(): void {
		if (!this.alive || !this.started) return;
		this.refreshGeneration += 1;
		if (this.refreshQueued) return;
		this.refreshQueued = true;
		queueMicrotask(() => {
			this.refreshQueued = false;
			const generation = this.refreshGeneration;
			this.refreshQueue = this.refreshQueue.catch(() => undefined).then(() => this.refresh(generation)).catch(error => {
				this.clearRegistrations();
				console.error('Directory access refresh for App Server language providers failed', error);
			});
		});
	}

	private async refresh(generation: number): Promise<void> {
		const access = await resolveAppServerLanguageDirAccess(this.workspace, this.workspaceTrust, this.options.checkWorkspaceTrust);
		if (!this.alive || generation !== this.refreshGeneration || this.workspace.getWorkspace().id !== access.workspaceId) return;
		if (access.allowed) {
			const support = await AppServerLanguageSupport.read(this.api, this.workspace, this.configuration);
			if (!this.alive || generation !== this.refreshGeneration) return;
			// A catalog change can leave the negotiated server running. Retire only
			// routes that disappeared or changed owner; lifecycle events retire restarts.
			for (const [key, capabilities] of this.capabilities) {
				const folder = this.workspace.getWorkspace().folders.find(folder => key.startsWith(`${folder.id}:`));
				if (folder && support.supports(folder.id, key.slice(folder.id.length + 1), capabilities.server)) continue;
				capabilities.lifetime.dispose(true);
				this.capabilities.delete(key);
				this.nextCapabilityGeneration++;
			}
			// Registry changes restart editor feature work, including semantic tokens and hints.
			// Discovery can reflect an unrelated profile edit; keep the negotiated providers then.
			if (this.installed?.capabilityGeneration === this.nextCapabilityGeneration && support.equals(this.installed.support)) return;
			this.clearRegistrations();
			if (support.languageIds.length > 0) this.registrations.value = this.install(support);
			this.installed = { support, capabilityGeneration: this.nextCapabilityGeneration };
		} else {
			this.clearRegistrations();
		}
	}
}

export interface AppServerLanguageProvidersOptions {
	/** Desktop inspects exact grants; Web retains backend authorization for its authenticated workspace. */
	readonly checkWorkspaceTrust: boolean;
}

class AppServerLanguageProvider implements languages.CompletionProviderRegistrationOptions, languages.HoverProvider, languages.DeclarationProvider, languages.DefinitionProvider, languages.ImplementationProvider, languages.TypeDefinitionProvider, languages.ReferenceProvider, languages.CallHierarchyProvider, languages.TypeHierarchyProvider, languages.RenameProvider, languages.CodeActionProvider, languages.DocumentFormattingEditProvider, languages.DocumentRangeFormattingEditProvider, languages.SignatureHelpProvider, languages.InlayHintsProvider, languages.LinkedEditingRangeProvider, languages.DocumentSemanticTokensProvider, languages.DocumentSymbolProvider, languages.CodeLensProvider, languages.LinkProvider, languages.DocumentColorProvider, languages.FoldingRangeProvider {
	readonly signatureHelpTriggerCharacters: readonly string[];
	readonly signatureHelpRetriggerCharacters: readonly string[];
	readonly id = 'ash.appServer.completions';
	readonly triggerCharacters: readonly string[];

	constructor(
		private readonly api: ILanguageApi,
		private readonly workspace: IWorkspaceContextService,
		readonly languageIds: readonly string[],
		private readonly capabilities: ReadonlyMap<string, ServerCapabilities>,
		private readonly lifecycle: ILanguageServerLifecycleService,
		private readonly diagnostics: ILanguageDiagnosticsService,
		private readonly actionRequests: WeakMap<languages.CodeAction, languages.LanguageCodeActionRequest>,
	) {
		const all = [...this.capabilities.values()];
		this.triggerCharacters = Object.freeze([...new Set(all.flatMap(value => value.completion))]);
		this.signatureHelpTriggerCharacters = Object.freeze([...new Set(all.flatMap(value => value.signature))]);
		this.signatureHelpRetriggerCharacters = Object.freeze([...new Set(all.flatMap(value => value.retrigger))]);
	}

	async provideHover(model: ITextModel, position: Position, token: CancellationToken) {
		const request = { ...languages.createLanguageFeatureRequest(model, model.getLanguageId(), token), resource: model.uri, position };
		const root = workspaceRootForResource(this.workspace, request.resource);
		const document = languageSnapshotDocument(root, request);
		if (!document) return undefined;
		const result = await this.requestFeature('hover', document, token, signal => this.api.hover({ document, position: dtoPosition(request.position) }, { signal }));
		if (!result || result.revision !== request.snapshot.version || !result.contents) return undefined;
		const content = result.contentFormat === 'markdown'
			? new MarkdownString(result.contents)
			: new MarkdownString().appendText(result.contents, MarkdownStringTextNewlineStyle.Break);
		return Object.freeze({ ...(result.range ? { range: range(result.range) } : {}), contents: Object.freeze([content]) });
	}

	async provideCompletionItems(model: ITextModel, position: Position, context: languages.CompletionContext, token: CancellationToken) {
		const request = languages.createCompletionRequest(model, position, context);
		const root = workspaceRootForResource(this.workspace, request.resource);
		if (request.context.triggerKind === languages.CompletionTriggerKind.TriggerCharacter && !this.capabilities.get(`${root.id}:${request.languageId}`)?.completion.includes(request.context.triggerCharacter)) return undefined;
		const document = languageCompletionDocument(root, request);
		if (!document) return undefined;
		const result = await this.requestFeature('completion', document, token, signal => this.api.completions({
			document,
			position: dtoPosition(request.position),
			triggerKind: request.context.triggerKind === languages.CompletionTriggerKind.Invoke ? 'invoke' : request.context.triggerKind === languages.CompletionTriggerKind.TriggerCharacter ? 'triggerCharacter' : 'incompleteRefresh',
			triggerCharacter: request.context.triggerKind === languages.CompletionTriggerKind.TriggerCharacter ? request.context.triggerCharacter : null,
		}, { signal }));
		if (!result || result.revision !== request.snapshot.version) return undefined;
		return Object.freeze({
			incomplete: result.isIncomplete,
			suggestions: Object.freeze(result.items.map((item, index) => Object.freeze({
				id: `${request.requestId}:${index}:${item.label}`,
				label: item.label,
				kind: completionKind(item.kind),
				range: range(item.range),
				insertText: item.insertText,
				...(item.insertTextFormat === 'snippet' ? { insertTextRules: languages.CompletionItemInsertTextRule.InsertAsSnippet } : {}),
				...(item.detail ? { detail: item.detail } : {}),
				...(item.documentation ? { documentation: item.documentation } : {}),
				...(item.filterText ? { filterText: item.filterText } : {}),
				...(item.sortText ? { sortText: item.sortText } : {}),
				...(item.preselect === null ? {} : { preselect: item.preselect }),
				...(item.commitCharacters.length === 0 ? {} : { commitCharacters: Object.freeze(item.commitCharacters) }),
				...(item.additionalTextEdits.length === 0 ? {} : { additionalTextEdits: Object.freeze(item.additionalTextEdits.map(edit => Object.freeze({ range: range(edit.range), text: edit.newText }))) }),
				...(item.command === null ? {} : { command: Object.freeze({ id: item.command.id, title: item.command.title, arguments: Object.freeze(item.command.arguments) }) }),
				...(result.canResolve ? { resolveData: Object.freeze({ document, providerData: item.providerData, generation: this.capabilities.get(`${root.id}:${request.languageId}`)?.generation }) } : {}),
			}))),
		});
	}

	async resolveCompletionItem(item: languages.CompletionCandidate, token: CancellationToken) {
		const data = appServerCompletionResolveData(item.resolveData);
		if (data.generation !== this.capabilities.get(`${data.document.dirId ?? this.workspace.getWorkspace().folders[0]?.id}:${data.document.languageId}`)?.generation) return undefined;
		const result = await this.requestFeature('completionResolve', data.document, token, signal => this.api.resolveCompletion({ document: data.document, providerData: data.providerData }, { signal }));
		return Object.freeze({ ...(result?.detail ? { detail: result.detail } : {}), ...(result?.documentation ? { documentation: result.documentation } : {}) });
	}

	async executeCompletionCommand(request: languages.LanguageCompletionProviderCommandRequest, token: CancellationToken): Promise<void> {
		const document = languageSnapshotDocument(workspaceRootForResource(this.workspace, request.resource), request);
		if (!document) return;
		await this.requestFeature('executeCommand', document, token, () => this.api.executeCommand({ document, command: { id: request.command.id, title: request.command.title, arguments: [...request.command.arguments] } }));
	}

	provideDeclaration(model: ITextModel, position: Position, token: CancellationToken): Promise<readonly languages.LocationLink[]> {
		const request = { ...languages.createLanguageFeatureRequest(model, model.getLanguageId(), token), resource: model.uri, position };
		return this.request('declaration', request, true, token);
	}
	provideDefinition(model: ITextModel, position: Position, token: CancellationToken): Promise<readonly languages.LocationLink[]> {
		const request = { ...languages.createLanguageFeatureRequest(model, model.getLanguageId(), token), resource: model.uri, position };
		return this.request('definition', request, true, token);
	}
	provideImplementation(model: ITextModel, position: Position, token: CancellationToken): Promise<readonly languages.LocationLink[]> {
		const request = { ...languages.createLanguageFeatureRequest(model, model.getLanguageId(), token), resource: model.uri, position };
		return this.request('implementation', request, true, token);
	}
	provideTypeDefinition(model: ITextModel, position: Position, token: CancellationToken): Promise<readonly languages.LocationLink[]> {
		const request = { ...languages.createLanguageFeatureRequest(model, model.getLanguageId(), token), resource: model.uri, position };
		return this.request('typeDefinition', request, true, token);
	}
	provideReferences(model: ITextModel, position: Position, context: languages.ReferenceContext, token: CancellationToken): Promise<readonly languages.LocationLink[]> {
		const request = { ...languages.createLanguageFeatureRequest(model, model.getLanguageId(), token), resource: model.uri, position, includeDeclaration: context.includeDeclaration };
		return this.request('references', request, request.includeDeclaration, token);
	}
	prepareCallHierarchy(model: ITextModel, position: Position, token: CancellationToken): Promise<languages.CallHierarchySession | undefined> {
		const request = { ...languages.createLanguageFeatureRequest(model, model.getLanguageId(), token), resource: model.uri, position };
		return this.prepareHierarchy('prepareCall', request, token);
	}
	prepareTypeHierarchy(model: ITextModel, position: Position, token: CancellationToken): Promise<languages.TypeHierarchySession | undefined> {
		const request = { ...languages.createLanguageFeatureRequest(model, model.getLanguageId(), token), resource: model.uri, position };
		return this.prepareHierarchy('prepareType', request, token);
	}
	provideIncomingCalls(item: languages.CallHierarchyItem, token: CancellationToken): Promise<readonly languages.IncomingCall[]> {
		return this.followCallHierarchy('incomingCalls', item, token).then(entries => entries.map(({ item: from, fromRanges }) => ({ from, fromRanges })));
	}
	provideOutgoingCalls(item: languages.CallHierarchyItem, token: CancellationToken): Promise<readonly languages.OutgoingCall[]> {
		return this.followCallHierarchy('outgoingCalls', item, token).then(entries => entries.map(({ item: to, fromRanges }) => ({ to, fromRanges })));
	}
	provideSupertypes(item: languages.TypeHierarchyItem, token: CancellationToken): Promise<readonly languages.TypeHierarchyItem[]> {
		return this.followTypeHierarchy('supertypes', item, token);
	}
	provideSubtypes(item: languages.TypeHierarchyItem, token: CancellationToken): Promise<readonly languages.TypeHierarchyItem[]> {
		return this.followTypeHierarchy('subtypes', item, token);
	}
	async resolveRenameLocation(model: ITextModel, position: Position, token: CancellationToken): Promise<{ readonly range: Range; readonly text: string; } | undefined> {
		const request = { ...languages.createLanguageFeatureRequest(model, model.getLanguageId(), token), resource: model.uri, position };
		const root = workspaceRootForResource(this.workspace, request.resource);
		const document = languageDocument(root, request);
		if (!document) return undefined;
		if (!this.capabilities.get(`${root.id}:${request.languageId}`)?.features.has('rename')) return undefined;
		if (!this.capabilities.get(`${root.id}:${request.languageId}`)?.features.has('renamePrepare')) {
			const word = request.model.getWordAtPosition(request.position);
			return word ? { range: new Range(request.position.lineNumber, word.startColumn, request.position.lineNumber, word.endColumn), text: word.word } : undefined;
		}
		const result = await this.requestFeature('renamePrepare', document, token, signal => this.api.prepareRename({ document, position: dtoPosition(request.position) }, { signal }));
		return result?.preparation ? Object.freeze({ range: range(result.preparation.range), text: result.preparation.placeholder }) : undefined;
	}
	async provideRenameEdits(model: ITextModel, position: Position, newName: string, token: CancellationToken) {
		const request = { ...languages.createLanguageFeatureRequest(model, model.getLanguageId(), token), resource: model.uri, position, newName };
		if (!request.newName) throw new Error('Rename request requires a new name');
		const root = workspaceRootForResource(this.workspace, request.resource);
		const document = languageDocument(root, request);
		if (!document) throw new Error('Rename is unavailable because this file is too large for App Server language synchronization');
		const result = await this.requestFeature('rename', document, token, signal => this.api.rename({ document, position: dtoPosition(request.position), newName: request.newName! }, { signal }));
		return result ? workspaceEdit(root, result) : Object.freeze({ edits: Object.freeze([]) });
	}

	async provideCodeActions(model: ITextModel, range: Range, context: languages.CodeActionContext, token: CancellationToken): Promise<languages.CodeActionList> {
		const request = { ...languages.createLanguageFeatureRequest(model, model.getLanguageId(), token), resource: model.uri, range, diagnostics: context.diagnostics, only: context.only };
		const actions = await this.fetchCodeActions(request, token);
		for (const action of actions) this.actionRequests.set(action, request);
		return { actions, ...toDisposable(() => { for (const action of actions) this.actionRequests.delete(action); }) };
	}

	private async fetchCodeActions(request: languages.LanguageCodeActionRequest, token: CancellationToken) {
		const root = workspaceRootForResource(this.workspace, request.resource);
		const key = `${root.id}:${request.languageId}`;
		const capabilities = this.capabilities.get(key);
		if (!capabilities?.features.has('codeActions')) return Object.freeze([]);
		const document = languageDocument(root, request);
		if (!document) return Object.freeze([]);
		const result = await this.requestFeature('codeActions', document, token, signal => this.api.codeActions({
			document,
			range: dtoRange(request.range),
			diagnostics: request.diagnostics.map(diagnostic => ({ range: dtoRange(diagnostic.range), severity: diagnosticSeverity(diagnostic.severity), message: diagnostic.message, code: diagnostic.code ?? null, source: diagnostic.source ?? null })),
			only: [...(request.only ?? [])],
		}, backgroundOptions(signal, request.model, document.revision)));
		if (!result || token.isCancellationRequested || this.capabilities.get(key) !== capabilities) return Object.freeze([]);
		return Object.freeze(result.actions.map(action => codeAction(root, action)));
	}
	async resolveCodeAction(action: languages.CodeAction, token: CancellationToken): Promise<languages.CodeAction> {
		const request = this.actionRequests.get(action);
		if (!request) return action;
		const root = workspaceRootForResource(this.workspace, request.resource);
		const capabilities = this.capabilities.get(`${root.id}:${request.languageId}`);
		if (!capabilities?.features.has('codeActions') || !capabilities.features.has('codeActionResolve')) return action;
		const document = languageDocument(root, request);
		if (!document) return action;
		const result = await this.requestFeature('codeActionResolve', document, token, signal => this.api.resolveCodeAction({ document, providerData: action.data }, { signal }));
		return result && !token.isCancellationRequested && this.capabilities.get(`${root.id}:${request.languageId}`) === capabilities ? codeAction(root, result) : action;
	}
	async provideDocumentFormattingEdits(model: ITextModel, options: languages.FormattingOptions, token: CancellationToken): Promise<languages.TextEdit[]> {
		const document = this.documentForModel(model);
		if (!document) return [];
		const result = await this.requestFeature('documentFormatting', document, token, signal => this.api.formatDocument({ document, options: { tabSize: options.tabSize, insertSpaces: options.insertSpaces, trimTrailingWhitespace: options.trimTrailingWhitespace ?? null } }, { signal }));
		return !model.isDisposed() && result?.revision === document.revision && model.getVersionId() === document.revision ? [...formattingEdits(result.edits)] : [];
	}
	async provideDocumentRangeFormattingEdits(model: ITextModel, range: Range, options: languages.FormattingOptions, token: CancellationToken): Promise<languages.TextEdit[]> {
		const document = this.documentForModel(model);
		if (!document) return [];
		const result = await this.requestFeature('rangeFormatting', document, token, signal => this.api.formatRange({ document, range: dtoRange(range), options: { tabSize: options.tabSize, insertSpaces: options.insertSpaces, trimTrailingWhitespace: options.trimTrailingWhitespace ?? null } }, { signal }));
		return !model.isDisposed() && result?.revision === document.revision && model.getVersionId() === document.revision ? [...formattingEdits(result.edits)] : [];
	}
	async provideOnTypeFormattingEdits(model: ITextModel, position: Position, character: string, options: languages.FormattingOptions, token: CancellationToken): Promise<languages.TextEdit[]> {
		const document = this.documentForModel(model);
		if (!document || !this.capabilities.get(`${document.dirId ?? this.workspace.getWorkspace().folders[0]?.id}:${document.languageId}`)?.onType.includes(character)) return [];
		const result = await this.requestFeature('onTypeFormatting', document, token, signal => this.api.formatOnType({ document, position: dtoPosition(position), character, options: { tabSize: options.tabSize, insertSpaces: options.insertSpaces, trimTrailingWhitespace: options.trimTrailingWhitespace ?? null } }, { signal }));
		return !model.isDisposed() && result?.revision === document.revision && model.getVersionId() === document.revision ? [...formattingEdits(result.edits)] : [];
	}
	async provideSignatureHelp(model: ITextModel, position: Position, token: CancellationToken, context: languages.SignatureHelpContext) {
		const request = { ...languages.createLanguageFeatureRequest(model, model.getLanguageId(), token), resource: model.uri, position, context };
		const root = workspaceRootForResource(this.workspace, request.resource);
		const triggers = this.capabilities.get(`${root.id}:${request.languageId}`);
		if (request.context.triggerKind === languages.SignatureHelpTriggerKind.TriggerCharacter && request.context.triggerCharacter !== undefined && !triggers?.signature.includes(request.context.triggerCharacter) && !(request.context.isRetrigger && triggers?.retrigger.includes(request.context.triggerCharacter))) return undefined;
		const document = languageParameterHintsDocument(root, request);
		if (!document) return undefined;
		const result = await this.requestFeature('signatureHelp', document, token, signal => this.api.signatureHelp({
			document,
			position: dtoPosition(request.position),
			triggerKind: context.triggerKind === languages.SignatureHelpTriggerKind.TriggerCharacter ? 'triggerCharacter' : context.triggerKind === languages.SignatureHelpTriggerKind.ContentChange ? 'contentChange' : 'invoke',
			isRetrigger: request.context.isRetrigger ?? false,
			triggerCharacter: request.context.triggerKind === languages.SignatureHelpTriggerKind.TriggerCharacter && request.context.triggerCharacter !== undefined ? request.context.triggerCharacter : null,
		}, { signal }));
		if (!result || result.revision !== request.snapshot.version || result.signatures.length === 0) return undefined;
		return {
			value: Object.freeze({
				signatures: Object.freeze(result.signatures.map(signature => Object.freeze({
					label: signature.label,
					...(signature.documentation ? { documentation: signature.documentation } : {}),
					parameters: Object.freeze(signature.parameters.map(parameter => Object.freeze({ label: parameter.label, ...(parameter.documentation ? { documentation: parameter.documentation } : {}) }))),
					...(signature.activeParameter === null ? {} : { activeParameter: signature.activeParameter }),
				}))),
				activeSignature: result.activeSignature ?? 0,
				activeParameter: result.signatures[result.activeSignature ?? 0]?.activeParameter ?? 0,
			}), ...noneDisposable
		};
	}
	async provideInlayHints(model: ITextModel, range: Range, token: CancellationToken) {
		if (!await backgroundRevisionReady(model, token, this.diagnostics)) return { hints: Object.freeze([]), ...noneDisposable };
		const request = { ...languages.createLanguageFeatureRequest(model, model.getLanguageId(), token), resource: model.uri, range };
		const root = workspaceRootForResource(this.workspace, request.resource);
		const document = languageInlayHintsDocument(root, request);
		if (!document) return { hints: Object.freeze([]), ...noneDisposable };
		const result = await this.requestFeature('inlayHints', document, token, signal => this.api.inlayHints({ document, range: dtoRange(request.range) }, backgroundOptions(signal, model, document.revision)));
		if (!result || result.revision !== request.snapshot.version) return { hints: Object.freeze([]), ...noneDisposable };
		return {
			hints: Object.freeze(result.hints.map(hint => Object.freeze({
				position: new Position((hint.position.lineIndex) + 1, (hint.position.columnIndex) + 1),
				label: hint.label,
				kind: hint.kind === 'type' ? languages.InlayHintKind.Type : hint.kind === 'parameter' ? languages.InlayHintKind.Parameter : undefined,
				...(hint.tooltip ? { tooltip: hint.tooltip } : {}),
				paddingLeft: hint.paddingLeft,
				paddingRight: hint.paddingRight,
			}))), ...noneDisposable
		};
	}
	async provideLinkedEditingRanges(model: ITextModel, position: Position, token: CancellationToken): Promise<languages.LinkedEditingRanges | undefined> {
		// Moving the cursor does not change the revision. Wait for a stable
		// position before materializing a large document for this query.
		if (model.getValueLength() >= largeDocumentLength) {
			const version = model.getVersionId();
			const quiet = timeout(75);
			try {
				await raceCancellationError(quiet, token);
			} finally {
				quiet.cancel();
			}
			if (model.isDisposed() || model.getVersionId() !== version) return undefined;
		}
		if (!await backgroundRevisionReady(model, token, this.diagnostics)) return undefined;
		const document = this.documentForModel(model);
		if (!document) return undefined;
		const result = await this.requestFeature('linkedEditingRanges', document, token, signal => this.api.linkedEditingRanges({ document, position: dtoPosition(position) }, backgroundOptions(signal, model, document.revision)));
		if (!result || result.revision !== model.getVersionId() || result.ranges.length < 2) return undefined;
		let wordPattern: RegExp | undefined;
		if (result.wordPattern) {
			try { wordPattern = new RegExp(result.wordPattern, 'u'); } catch { wordPattern = undefined; }
		}
		return Object.freeze({ ranges: result.ranges.map(value => range(value)), ...(wordPattern ? { wordPattern } : {}) });
	}

	private readonly legend = { tokenTypes: [] as string[], tokenModifiers: [] as string[] };

	getLegend(): languages.SemanticTokensLegend { return this.legend; }

	releaseDocumentSemanticTokens(): void {
		// The server returns complete snapshots and holds no editor-side result handles.
	}

	async provideDocumentSemanticTokens(model: ITextModel, _lastResultId: string | null, token: CancellationToken) {
		if (!await backgroundRevisionReady(model, token, this.diagnostics)) return undefined;
		if (model.isTooLargeForTokenization() || model.isTooLargeForSyncing()) return undefined;
		const request = { ...languages.createLanguageFeatureRequest(model, model.getLanguageId(), token), resource: model.uri };
		const root = workspaceRootForResource(this.workspace, request.resource);
		const document = languageSnapshotDocument(root, request);
		if (!document) return undefined;
		throwIfCancelled(token);
		const result = await this.requestFeature('semanticTokens', document, token, signal => this.api.semanticTokens({ document }, backgroundOptions(signal, model, document.revision)));
		throwIfCancelled(token);
		if (!result || result.revision !== request.snapshot.version) return undefined;
		const data: number[] = [];
		let line = 0, column = 0;
		const index = (values: string[], name: string) => {
			const existing = values.indexOf(name);
			return existing < 0 ? values.push(name) - 1 : existing;
		};
		for (const item of result.tokens) {
			const { start, end } = item.range;
			const delta = start.lineIndex - line;
			if (start.lineIndex !== end.lineIndex || delta < 0 || (!delta && start.columnIndex < column) || end.columnIndex <= start.columnIndex) throw new RangeError('Invalid semantic token range');
			let mask = 0;
			for (const modifier of item.modifiers) {
				const bit = index(this.legend.tokenModifiers, modifier);
				if (bit >= 32) throw new RangeError('Too many semantic token modifiers');
				mask |= 1 << bit;
			}
			data.push(delta, delta ? start.columnIndex : start.columnIndex - column, end.columnIndex - start.columnIndex, index(this.legend.tokenTypes, item.tokenType), mask);
			line = start.lineIndex;
			column = start.columnIndex;
		}
		return { resultId: result.resultId ?? undefined, data: Uint32Array.from(data) };
	}

	private readonly symbolRequests = new WeakMap<ITextModel, {
		readonly version: number;
		readonly source: CancellationTokenSource;
		readonly result: Promise<readonly languages.DocumentSymbol[]>;
		readers: number;
	}>();

	async provideDocumentSymbols(model: ITextModel, token: CancellationToken): Promise<readonly languages.DocumentSymbol[]> {
		throwIfCancelled(token);
		if (model.getValueLength() < largeDocumentLength) return this.readDocumentSymbols(model, token);
		// Outline and breadcrumbs can ask for the same tree concurrently.
		// Share only live work in this provider, never a previous result.
		const version = model.getVersionId();
		let pending = this.symbolRequests.get(model);
		if (!pending || pending.version !== version) {
			const source = new CancellationTokenSource();
			pending = { version, source, readers: 0, result: this.readDocumentSymbols(model, source.token) };
			this.symbolRequests.set(model, pending);
		}
		pending.readers++;
		try {
			return await raceCancellationError(pending.result, token);
		} finally {
			if (--pending.readers === 0) {
				if (this.symbolRequests.get(model) === pending) this.symbolRequests.delete(model);
				pending.source.dispose(true);
			}
		}
	}

	private async readDocumentSymbols(model: ITextModel, token: CancellationToken): Promise<readonly languages.DocumentSymbol[]> {
		if (!await backgroundRevisionReady(model, token, this.diagnostics)) return Object.freeze([]);
		const request = { ...languages.createLanguageFeatureRequest(model, model.getLanguageId(), token), resource: model.uri };
		const document = this.documentForRequest(request);
		if (!document) return Object.freeze([]);
		throwIfCancelled(token);
		const result = await this.requestFeature('documentSymbols', document, token, signal => this.api.documentSymbols({ document }, backgroundOptions(signal, model, document.revision)));
		throwIfCancelled(token);
		return result && result.revision === request.snapshot.version ? Object.freeze(result.symbols.map(documentSymbol)) : Object.freeze([]);
	}

	async provideCodeLenses(model: ITextModel, token: CancellationToken): Promise<languages.CodeLensList> {
		if (!await backgroundRevisionReady(model, token, this.diagnostics)) return Object.freeze({ lenses: Object.freeze([]) });
		const document = this.documentForModel(model);
		if (!document) return Object.freeze({ lenses: Object.freeze([]) });
		const result = await this.requestFeature('codeLens', document, token, signal => this.api.codeLenses({ document }, backgroundOptions(signal, model, document.revision)));
		return Object.freeze({
			lenses: result && result.revision === model.getVersionId() ? Object.freeze(result.lenses.map(codeLens)) : Object.freeze([]),
		});
	}

	async resolveCodeLens(model: ITextModel, lens: languages.CodeLens, token: CancellationToken): Promise<languages.CodeLens> {
		const document = this.documentForModel(model);
		if (!document) return lens;
		const result = await this.requestFeature('codeLensResolve', document, token, signal => this.api.resolveCodeLens({ document, lens: codeLensDto(lens) }, { signal }));
		return result && result.revision === model.getVersionId() && result.lenses[0] ? codeLens(result.lenses[0]) : lens;
	}

	async provideLinks(model: ITextModel, token: CancellationToken): Promise<languages.ILinksList> {
		if (!await backgroundRevisionReady(model, token, this.diagnostics)) return { links: Object.freeze([]) };
		const request = { ...languages.createLanguageFeatureRequest(model, model.getLanguageId(), token), resource: model.uri };
		const document = this.documentForRequest(request);
		if (!document) return { links: Object.freeze([]) };
		const key = `${workspaceRootForResource(this.workspace, request.resource).id}:${request.languageId}`;
		const capabilities = this.capabilities.get(key);
		throwIfCancelled(token);
		const result = await this.requestFeature('documentLinks', document, token, signal => this.api.documentLinks({ document }, backgroundOptions(signal, model, document.revision)));
		throwIfCancelled(token);
		if (!result || result.revision !== request.snapshot.version) return { links: Object.freeze([]) };
		const resolved = await Promise.all(result.links.map(async link => link.target ? link : this.resolveDocumentLink(document, link, token)));
		throwIfCancelled(token);
		if (this.capabilities.get(key) !== capabilities) return { links: Object.freeze([]) };
		return { links: Object.freeze(resolved.flatMap(link => link.target ? [Object.freeze({ range: range(link.range), url: link.target, ...(link.tooltip ? { tooltip: link.tooltip } : {}) })] : [])) };
	}

	async provideDocumentColors(model: ITextModel, token: CancellationToken) {
		if (!await backgroundRevisionReady(model, token, this.diagnostics)) return Object.freeze([]);
		const request = { ...languages.createLanguageFeatureRequest(model, model.getLanguageId(), token), resource: model.uri };
		const document = this.documentForRequest(request);
		if (!document || !this.capabilities.get(`${workspaceRootForResource(this.workspace, request.resource).id}:${request.languageId}`)?.features.has('documentColors')) return Object.freeze([]);
		throwIfCancelled(token);
		const result = await this.requestFeature('documentColors', document, token, signal => this.api.documentColors({ document }, backgroundOptions(signal, model, document.revision)));
		throwIfCancelled(token);
		return result && result.revision === request.snapshot.version ? Object.freeze(result.colors.map(item => Object.freeze({ range: range(item.range), color: Object.freeze({ red: item.color.red / 255, green: item.color.green / 255, blue: item.color.blue / 255, alpha: item.color.alpha / 255 }) }))) : Object.freeze([]);
	}

	async provideColorPresentations(model: ITextModel, colorInfo: languages.IColorInformation, token: CancellationToken) {
		const request = { ...languages.createLanguageFeatureRequest(model, model.getLanguageId(), token), resource: model.uri, range: Range.lift(colorInfo.range), color: colorInfo.color };
		const document = this.documentForRequest(request);
		if (!document || !this.capabilities.get(`${workspaceRootForResource(this.workspace, request.resource).id}:${request.languageId}`)?.features.has('documentColors')) return Object.freeze([]);
		throwIfCancelled(token);
		const result = await this.requestFeature('documentColors', document, token, signal => this.api.colorPresentations({ document, range: dtoRange(request.range), color: { red: Math.round(request.color.red * 255), green: Math.round(request.color.green * 255), blue: Math.round(request.color.blue * 255), alpha: Math.round(request.color.alpha * 255) } }, { signal }));
		throwIfCancelled(token);
		if (!result || result.revision !== request.snapshot.version) return Object.freeze([]);
		return Object.freeze(result.presentations.map(item => ({ label: item.label, ...(item.textEdit ? { textEdit: { range: range(item.textEdit.range), text: item.textEdit.newText } } : {}), ...(item.additionalTextEdits.length > 0 ? { additionalTextEdits: item.additionalTextEdits.map(edit => ({ range: range(edit.range), text: edit.newText })) } : {}) })));
	}

	async provideFoldingRanges(model: ITextModel, context: languages.FoldingContext, token: CancellationToken) {
		return (await this.provideFoldingRangeEdits(model, undefined, token))?.ranges;
	}

	async provideFoldingRangeEdits(model: ITextModel, previous: languages.FoldingRangeSnapshot | undefined, token: CancellationToken): Promise<languages.FoldingRangeUpdate | undefined> {
		if (!await backgroundRevisionReady(model, token, this.diagnostics)) return undefined;
		const request = { ...languages.createLanguageFeatureRequest(model, model.getLanguageId(), token), resource: model.uri };
		const document = this.documentForRequest(request);
		if (!document) return undefined;
		throwIfCancelled(token);
		const result = await this.requestFeature('foldingRanges', document, token, signal => this.api.foldingRanges({ document, ...(previous?.resultId ? { previousResultId: previous.resultId } : {}) }, backgroundOptions(signal, model, document.revision)));
		throwIfCancelled(token);
		if (!result || result.revision !== request.snapshot.version) return undefined;
		const ranges = Object.freeze(result.ranges.map(item => Object.freeze({ start: item.startLineIndex + 1, end: item.endLineIndex + 1, ...(item.kind ? { kind: languages.FoldingRangeKind.fromValue(item.kind) } : {}) })));
		return { ranges, resultId: result.resultId, splice: result.splice };
	}

	private requestFeature<T>(feature: LanguageServerFeatureDto, document: { readonly dirId?: string; readonly languageId: string; readonly path: string; }, token: CancellationToken, invoke: (signal: AbortSignal) => Promise<T>): Promise<T | undefined> {
		return this.lifecycle.withActivity(document, token, () => requestWithCapability(this.capabilities, this.workspace, feature, document, token, async requestSignal => {
			// Feature RPCs can open the backend document themselves, just like diagnostics synchronization.
			const folders = this.workspace.getWorkspace().folders;
			const folder = document.dirId ? folders.find(folder => folder.id === document.dirId) : folders[0];
			const resource = folder && workspaceResourceFromPath(folder.uri, document.path);
			if (resource) {
				let close = this.diagnostics.getPendingDocumentClose(resource);
				while (close) {
					await raceCancellationError(close, requestSignal);
					close = this.diagnostics.getPendingDocumentClose(resource);
				}
			}
			requestSignal.throwIfAborted();
			return invoke(requestSignal);
		}));
	}

	private documentForRequest(request: { readonly resource?: URI; readonly languageId: string; readonly snapshot: { readonly version: number; getText(): string; }; readonly model: ITextModel; }) {
		if (request.model.isTooLargeForSyncing()) return undefined;
		return languageSnapshotDocument(workspaceRootForResource(this.workspace, request.resource), request);
	}

	private documentForModel(model: ITextModel) {
		if (model.isTooLargeForSyncing()) return undefined;
		return languageSnapshotDocument(workspaceRootForResource(this.workspace, model.uri), {
			model,
			resource: model.uri,
			languageId: model.getLanguageId(),
			snapshot: { version: model.getVersionId(), getText: () => model.getValue() },
		});
	}

	private async resolveDocumentLink(document: NonNullable<ReturnType<AppServerLanguageProvider['documentForRequest']>>, link: LanguageDocumentLinkDto, token: CancellationToken): Promise<LanguageDocumentLinkDto> {
		throwIfCancelled(token);
		const result = await this.requestFeature('documentLinkResolve', document, token, signal => this.api.resolveDocumentLink({ document, link }, { signal }));
		throwIfCancelled(token);
		return result && result.revision === document.revision && result.links[0] ? result.links[0] : link;
	}

	private async request(kind: LocationKind, request: languages.LanguageLocationRequest, includeDeclaration: boolean, token: CancellationToken): Promise<readonly languages.LocationLink[]> {
		const root = workspaceRootForResource(this.workspace, request.resource);
		const shared = request.snapshot.length >= largeDocumentLength && this.diagnostics.isDocumentSynchronized(request);
		const document = languageDocument(root, request, shared);
		if (!document) return Object.freeze([]);
		const result = await this.requestFeature(kind, document, token, async signal => {
			const params = { document, position: dtoPosition(request.position), kind, includeDeclaration };
			if (!shared) return this.api.locations(params, backgroundOptions(signal, request.model, document.revision));
			try {
				return await this.api.locations({ ...params, useSynchronizedDocument: true }, { signal });
			} catch (error) {
				if (!(error instanceof AppServerRemoteError) || error.errorName !== 'RevisionConflict') throw error;
				// A restarted service may have lost the acknowledged baseline.
				// Only the same live revision may restore it.
				signal.throwIfAborted();
				if (!languages.isLanguageFeatureRequestCurrent(request)) return undefined;
				const snapshot = languageDocument(root, request);
				return snapshot && this.api.locations({ ...params, document: snapshot }, { signal });
			}
		});
		if (!result || result.revision !== request.snapshot.version) return Object.freeze([]);
		return Object.freeze(result.locations.map(location => {
			const resource = workspaceResource(root, location.path);
			return Object.freeze({
				uri: resource,
				range: range(location.range),
				targetSelectionRange: range(location.selectionRange),
			});
		}));
	}

	private hierarchySessionId = 0;
	private readonly hierarchySessions = new WeakMap<languages.CallHierarchyItem | languages.TypeHierarchyItem, {
		session: { id: string; next: number; request?: languages.LanguageHierarchyRequest; };
		dto: LanguageHierarchyItemDto;
	}>();

	private hierarchyItem(root: LanguageWorkspaceRoot, dto: LanguageHierarchyItemDto, session: { id: string; next: number; request?: languages.LanguageHierarchyRequest; }) {
		const item = Object.freeze({
			_sessionId: session.id, _itemId: String(session.next++),
			name: dto.name, kind: dto.symbolKind - 1, detail: dto.detail ?? undefined,
			uri: workspaceResource(root, dto.path), range: range(dto.range), selectionRange: range(dto.selectionRange),
		});
		this.hierarchySessions.set(item, { session, dto });
		return item;
	}

	private async prepareHierarchy(kind: 'prepareCall' | 'prepareType', request: languages.LanguageHierarchyRequest, token: CancellationToken): Promise<languages.CallHierarchySession | languages.TypeHierarchySession | undefined> {
		const root = workspaceRootForResource(this.workspace, request.resource);
		const document = languageDocument(root, request);
		if (!document) return undefined;
		const result = await this.requestFeature(kind === 'prepareCall' ? 'callHierarchy' : 'typeHierarchy', document, token, signal => this.api.hierarchy({ document, kind, position: dtoPosition(request.position), item: null }, { signal }));
		if (!result || result.revision !== request.snapshot.version) return undefined;
		const session: { id: string; next: number; request?: languages.LanguageHierarchyRequest; } = { id: String(++this.hierarchySessionId), next: 0, request };
		const roots = Object.freeze(result.entries.map(entry => this.hierarchyItem(root, entry.item, session)));
		return { roots, ...toDisposable(() => { session.request = undefined; }) };
	}

	private async followCallHierarchy(kind: 'incomingCalls' | 'outgoingCalls', item: languages.CallHierarchyItem, token: CancellationToken): Promise<readonly { item: languages.CallHierarchyItem; fromRanges: readonly Range[]; }[]> {
		const state = this.hierarchySessions.get(item);
		const session = state?.session;
		const request = session?.request;
		if (!session || !request) return [];
		const root = workspaceRootForResource(this.workspace, request.resource);
		const document = languageDocument(root, request);
		if (!document) return Object.freeze([]);
		const result = await this.requestFeature('callHierarchy', document, token, signal => this.api.hierarchy({ document, kind, position: null, item: state.dto }, { signal }));
		if (!session.request || !result || result.revision !== request.snapshot.version) return Object.freeze([]);
		const children = Object.freeze(result.entries.map(entry => Object.freeze({ item: this.hierarchyItem(root, entry.item, session), fromRanges: Object.freeze(entry.fromRanges.map(range)) })));
		return children;
	}

	private async followTypeHierarchy(kind: 'supertypes' | 'subtypes', item: languages.TypeHierarchyItem, token: CancellationToken): Promise<readonly languages.TypeHierarchyItem[]> {
		const state = this.hierarchySessions.get(item);
		const session = state?.session;
		const request = session?.request;
		if (!session || !request) return [];
		const root = workspaceRootForResource(this.workspace, request.resource);
		const document = languageDocument(root, request);
		if (!document) return Object.freeze([]);
		const result = await this.requestFeature('typeHierarchy', document, token, signal => this.api.hierarchy({ document, kind, position: null, item: state.dto }, { signal }));
		if (!session.request || !result || result.revision !== request.snapshot.version) return Object.freeze([]);
		const children = Object.freeze(result.entries.map(entry => this.hierarchyItem(root, entry.item, session)));
		return children;
	}
}

class AppServerWorkspaceSymbolProvider implements languages.IWorkspaceSymbolProvider {
	constructor(private readonly api: ILanguageApi, private readonly workspace: IWorkspaceContextService, private readonly support: AppServerLanguageSupport, private readonly capabilities: ReadonlyMap<string, ServerCapabilities>, private readonly lifecycle: ILanguageServerLifecycleService) { }

	async provideWorkspaceSymbols(query: string, token: CancellationToken): Promise<readonly languages.IWorkspaceSymbol[]> {
		const folders = this.workspace.getWorkspace().folders;
		const roots = folders.map(folder => ({ id: folder.id, uri: folder.uri, wireId: languageWorkspaceDirId(folder.id, folders.length) }));
		const responses = await Promise.all(roots.flatMap(root => this.support.workspaceLanguageIds(root.id).map(async languageId => {
			const document = { ...(root.wireId ? { dirId: root.wireId } : {}), languageId };
			const result = await this.lifecycle.withActivity(document, token, () => requestWithCapability(this.capabilities, this.workspace, 'workspaceSymbols', document, token, signal => this.api.directorySymbols({ ...document, query }, { signal })));
			return result?.symbols.map(symbol => ({ root, symbol })) ?? [];
		})));
		if (token.isCancellationRequested) return Object.freeze([]);
		const seen = new Set<string>();
		return Object.freeze(responses.flat().flatMap(({ root, symbol }) => {
			const resource = workspaceResource(root, symbol.path);
			const symbolRange = range(symbol.range);
			const key = `${resource.toString()}\0${symbol.name}\0${symbolRange.getStartPosition().lineNumber}:${symbolRange.getStartPosition().column}`;
			if (seen.has(key)) return [];
			seen.add(key);
			return [Object.freeze({ name: symbol.name, kind: symbol.symbolKind - 1, location: { uri: resource, range: symbolRange }, ...(symbol.containerName ? { containerName: symbol.containerName } : {}) })];
		}));
	}
}

function sameCapabilities(left: ServerCapabilities, right: ServerCapabilities): boolean {
	const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((value, index) => value === b[index]);
	return left.server === right.server && left.features.size === right.features.size && [...left.features].every(feature => right.features.has(feature)) && same(left.completion, right.completion) && same(left.onType, right.onType) && same(left.signature, right.signature) && same(left.retrigger, right.retrigger);
}

async function requestWithCapability<T>(capabilities: ReadonlyMap<string, ServerCapabilities>, workspace: IWorkspaceContextService, feature: LanguageServerFeatureDto, document: { readonly dirId?: string; readonly languageId: string; }, token: CancellationToken, invoke: (signal: AbortSignal) => Promise<T>): Promise<T | undefined> {
	const key = `${document.dirId ?? workspace.getWorkspace().folders[0]?.id}:${document.languageId}`;
	const current = capabilities.get(key);
	if (!current?.features.has(feature)) return undefined;
	throwIfCancelled(token);
	using combined = new CancellationTokenSource(token);
	using listener = current.lifetime.token.onCancellationRequested(() => combined.cancel());
	if (current.lifetime.token.isCancellationRequested) return undefined;
	try {
		throwIfCancelled(combined.token);
		const result = await withAbortSignal(combined.token, invoke);
		return !combined.token.isCancellationRequested && capabilities.get(key) === current ? result : undefined;
	} catch (error) {
		if (current.lifetime.token.isCancellationRequested) return undefined;
		throw error;
	}
}

function languageDocument(root: LanguageWorkspaceRoot, request: languages.LanguageLocationRequest | languages.LanguageHierarchyRequest | languages.LanguageRenameRequest | languages.LanguageCodeActionRequest, shared = false) {
	if (request.model.isTooLargeForSyncing()) return undefined;
	const text = shared ? '' : request.snapshot.getText();
	if (exceedsLanguageDocumentBudget(text)) return undefined;
	return { ...(root.wireId ? { dirId: root.wireId } : {}), path: workspaceRelativePath(root.uri, request.resource), languageId: request.languageId, revision: request.snapshot.version, text };
}

function languageCompletionDocument(root: LanguageWorkspaceRoot, request: languages.LanguageCompletionProviderRequest) {
	if (!request.resource) return undefined;
	return languageSnapshotDocument(root, { resource: request.resource, languageId: request.languageId, snapshot: request.snapshot });
}

function languageSnapshotDocument(root: LanguageWorkspaceRoot, request: { readonly model?: ITextModel; readonly resource?: URI; readonly languageId: string; readonly snapshot: { readonly version: number; getText(): string; }; }) {
	if (!request.resource) return undefined;
	const path = workspaceRelativePath(root.uri, request.resource);
	const { languageId, snapshot: { version: revision } } = request;
	// Concurrent providers can outlive the edit and otherwise each retain
	// a flattened copy. Share only while another request still owns the DTO.
	const pending = request.model && pendingRevisions.get(request.model);
	const cached = pending?.version === revision ? pending.document?.deref() : undefined;
	if (cached && cached.path === path && cached.dirId === root.wireId && cached.languageId === languageId) return cached;
	const text = request.snapshot.getText();
	if (exceedsLanguageDocumentBudget(text)) return undefined;
	const document = { ...(root.wireId ? { dirId: root.wireId } : {}), path, languageId, revision, text };
	if (pending?.version === revision && text.length >= largeDocumentLength) {
		pending.document = new WeakRef(Object.freeze(document));
	}
	return document;
}

function languageParameterHintsDocument(root: LanguageWorkspaceRoot, request: languages.LanguageParameterHintsRequest) {
	if (!request.resource || request.model.isTooLargeForSyncing()) return undefined;
	return languageSnapshotDocument(root, request);
}

function languageInlayHintsDocument(root: LanguageWorkspaceRoot, request: languages.LanguageInlayHintsRequest) {
	if (!request.resource || request.model.isTooLargeForSyncing()) return undefined;
	return languageSnapshotDocument(root, request);
}

function appServerCompletionResolveData(value: unknown): { readonly document: NonNullable<ReturnType<typeof languageCompletionDocument>>; readonly providerData: unknown; readonly generation?: number; } {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new TypeError('App Server completion resolve data must be an object');
	const data = value as { readonly document?: unknown; readonly providerData?: unknown; };
	if (typeof data.document !== 'object' || data.document === null) throw new TypeError('App Server completion resolve data must include its document snapshot');
	return data as { readonly document: NonNullable<ReturnType<typeof languageCompletionDocument>>; readonly providerData: unknown; readonly generation?: number; };
}

function formattingEdits(edits: readonly { readonly range: { readonly start: { readonly lineIndex: number; readonly columnIndex: number; }; readonly end: { readonly lineIndex: number; readonly columnIndex: number; }; }; readonly newText: string; }[]) {
	return Object.freeze(edits.map(edit => Object.freeze({ range: range(edit.range), text: edit.newText })));
}

function completionKind(kind: LanguageCompletionItemKindDto): languages.CompletionItemKind {
	switch (kind) {
		case 'method': return languages.CompletionItemKind.Method;
		case 'function': return languages.CompletionItemKind.Function;
		case 'constructor': return languages.CompletionItemKind.Constructor;
		case 'field': return languages.CompletionItemKind.Field;
		case 'variable': return languages.CompletionItemKind.Variable;
		case 'class': return languages.CompletionItemKind.Class;
		case 'interface': return languages.CompletionItemKind.Interface;
		case 'module': return languages.CompletionItemKind.Module;
		case 'property': return languages.CompletionItemKind.Property;
		case 'unit': return languages.CompletionItemKind.Unit;
		case 'value': return languages.CompletionItemKind.Value;
		case 'enum': return languages.CompletionItemKind.Enum;
		case 'keyword': return languages.CompletionItemKind.Keyword;
		case 'snippet': return languages.CompletionItemKind.Snippet;
		case 'file': return languages.CompletionItemKind.File;
		case 'folder': return languages.CompletionItemKind.Folder;
		case 'reference': return languages.CompletionItemKind.Reference;
		case 'typeParameter': return languages.CompletionItemKind.TypeParameter;
		case 'text': return languages.CompletionItemKind.Text;
	}
}

function dtoPosition(position: Position): { readonly lineIndex: number; readonly columnIndex: number; } { return { lineIndex: position.lineNumber - 1, columnIndex: position.column - 1 }; }

function dtoRange(value: IRange) {
	const range = Range.lift(value);
	return { start: dtoPosition(range.getStartPosition()), end: dtoPosition(range.getEndPosition()) };
}

function workspaceEdit(root: LanguageWorkspaceRoot, edit: LanguageDirectoryEditDto): languages.WorkspaceEdit {
	return {
		edits: edit.entries.flatMap<languages.WorkspaceEditEntry>(entry => {
			switch (entry.kind) {
				case 'textDocument': {
					const resource = workspaceResource(root, entry.document.path);
					return entry.document.edits.map(change => ({
						resource, expectedText: entry.document.expectedText,
						textEdit: { range: range(change.range), text: change.newText },
					}));
				}
				case 'create': return [{ newResource: workspaceResource(root, entry.path), options: { overwrite: entry.existing === 'overwrite', ignoreIfExists: entry.existing === 'ignore' } }];
				case 'rename': return [{ oldResource: workspaceResource(root, entry.source), newResource: workspaceResource(root, entry.target), options: { overwrite: entry.existing === 'overwrite', ignoreIfExists: entry.existing === 'ignore' } }];
				case 'delete': return [{ oldResource: workspaceResource(root, entry.path), options: { ignoreIfNotExists: entry.missing === 'ignore', recursive: entry.mode === 'recursive' } }];
			}
		})
	};
}

function codeAction(root: LanguageWorkspaceRoot, action: LanguageCodeActionDto): languages.CodeAction {
	return Object.freeze({ title: action.title, ...(action.kind ? { kind: action.kind } : {}), isPreferred: action.isPreferred, ...(action.disabledReason ? { disabledReason: action.disabledReason } : {}), ...(action.edit ? { edit: workspaceEdit(root, action.edit) } : {}), data: action.providerData });
}

function documentSymbol(value: LanguageDocumentSymbolDto): languages.DocumentSymbol {
	return Object.freeze({ name: value.name, ...(value.detail ? { detail: value.detail } : {}), kind: value.symbolKind - 1, range: range(value.range), selectionRange: range(value.selectionRange), ...(value.children.length > 0 ? { children: Object.freeze(value.children.map(documentSymbol)) } : {}) });
}

type AppServerCodeLens = languages.CodeLens & { readonly providerData?: unknown; };

function codeLens(value: LanguageCodeLensDto): languages.CodeLens {
	return Object.freeze({ range: range(value.range), ...(value.command ? { command: Object.freeze({ id: value.command.id, title: value.command.title, arguments: [...value.command.arguments] }) } : {}), ...(value.providerData === undefined ? {} : { providerData: value.providerData }) });
}

function codeLensDto(value: languages.CodeLens): LanguageCodeLensDto {
	return { range: dtoRange(value.range), command: value.command ? { id: value.command.id, title: value.command.title, arguments: [...(value.command.arguments ?? [])] } : null, providerData: (value as AppServerCodeLens).providerData };
}

function diagnosticSeverity(severity: languages.LanguageDiagnosticSeverity): 'error' | 'warning' | 'information' | 'hint' {
	return severity;
}

function workspaceRootForResource(workspace: IWorkspaceContextService, resource: URI | undefined): LanguageWorkspaceRoot {
	const folders = workspace.getWorkspace().folders;
	if (!resource && folders.length === 1) {
		const folder = folders[0]!;
		return { id: folder.id, uri: folder.uri, wireId: languageWorkspaceDirId(folder.id, folders.length) };
	}
	let match: LanguageWorkspaceRoot | undefined;
	for (const folder of folders) {
		if (!resource) continue;
		try {
			workspaceRelativePath(folder.uri, resource);
			if (!match || folder.uri.toEncodedComponents().path.length > match.uri.toEncodedComponents().path.length) match = { id: folder.id, uri: folder.uri, wireId: languageWorkspaceDirId(folder.id, folders.length) };
		} catch {
			// Resource belongs to a different Workspace folder.
		}
	}
	if (!match) throw new Error('Language service resource is outside the current workspace');
	return match;
}

function workspaceResource(root: LanguageWorkspaceRoot, relativePath: string): URI {
	const resource = workspaceResourceFromPath(root.uri, relativePath);
	if (!resource) throw new Error('Language service returned an invalid workspace path');
	return resource;
}

function range(value: { readonly start: { readonly lineIndex: number; readonly columnIndex: number; }; readonly end: { readonly lineIndex: number; readonly columnIndex: number; }; }): Range {
	return Range.fromPositions(new Position((value.start.lineIndex) + 1, (value.start.columnIndex) + 1), new Position((value.end.lineIndex) + 1, (value.end.columnIndex) + 1));
}
