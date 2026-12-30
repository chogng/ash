import { BulkEditTestServices } from '../../../../contrib/bulkEdit/test/browser/bulkEditTestServices.js';
import { TestWorkspaceTrustManagementService } from '../../../../test/common/workbenchTestServices.js';
import { ILanguageFeaturesService } from '../../../../../editor/common/services/languageFeatures.js';
import assert from 'node:assert/strict';
import { suite, test } from 'mocha';
import { readFile } from 'node:fs/promises';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { Extensions as ConfigurationExtensions, type IConfigurationRegistry } from '../../../../../platform/configuration/common/configurationRegistry.js';
import { parseExtensionManifest } from '../../../extensions/common/extensionManifest.js';
import { AppServerLanguageSupport } from '../../browser/appServerLanguageSupport.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { isCancellationError } from '../../../../../base/common/errors.js';
import { URI } from '../../../../../base/common/uri.js';
import { Position } from '../../../../../editor/common/core/position.js';
import { Range } from '../../../../../editor/common/core/range.js';
import { SignatureHelpTriggerKind, LanguageDiagnosticSeverity, createLanguageCompletionInvokeContext, createLanguageFeatureRequest } from '../../../../../editor/common/languages.js';
import { TextModel } from '../../../../../editor/common/model/textModel.js';
import { LanguageCompletionService } from '../../../../../editor/contrib/suggest/browser/suggest.js';
import { getWorkspaceSymbols } from '../../../../contrib/search/common/search.js';
import { TestLanguageFeaturesService as LanguageFeaturesService } from '../../../../../editor/test/common/testLanguageFeaturesService.js';
import { type ILanguageApi } from '../../../../../platform/language/common/languageApi.js';
import { IServerEventApi } from '../../../../../platform/agentHost/common/appServerApi.js';
import { AppServerRemoteError } from '../../../../../platform/agentHost/common/appServerError.js';
import { IWorkspaceTrustManagementService, type WorkspaceTrustPermission } from '../../../../../platform/workspace/common/workspaceTrust.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { type LanguageServerFeatureDto, type ServerNotification } from '../../../../../../../.build/protocol/typescript/index.js';
import { TestWorkspaceService } from '../../../configuration/test/common/testServices.js';
import { AppServerLanguageProviders } from '../../browser/appServerLanguageProviders.js';
import { ILanguageServerLifecycleService } from '../../common/languageServerLifecycleService.js';
import { ILanguageDiagnosticsService } from '../../common/languageDiagnosticsService.js';

suite('Rust configuration catalog forwarding', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	test('catalog defaults stay with the server while explicit settings and the memory default reach each directory', async () => {
		const source = await readFile('extensions/rust/package.json', 'utf8');
		const manifest = JSON.parse(source);
		const nodes = [...parseExtensionManifest(source, { id: 'ash.rust', name: 'rust', publisher: 'ash', version: manifest.version }).contributes.configuration];
		const registry = Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration);
		registry.updateConfigurations({ add: nodes, remove: [] });
		using registration = toDisposable(() => registry.updateConfigurations({ add: [], remove: nodes }));
		using workspace = new TestWorkspaceService({ id: 'rust', uri: URI.file('/project') });
		const api = new FakeLanguageApi();
		const requests: Parameters<ILanguageApi['servers']>[0][] = [];
		api.onServers = request => requests.push(request);
		await AppServerLanguageSupport.read(api, workspace, workspace);
		assert.deepEqual(requests.at(-1)?.settings, { 'rust-analyzer': { cachePriming: { enable: false } } });
		await workspace.write(JSON.stringify({ 'rust-analyzer.lru.capacity': 32, 'rust-analyzer.numThreads': 4, 'rust-analyzer.cargo.features': ['fast'], 'rust-analyzer.check.command': 'clippy' }));
		await AppServerLanguageSupport.read(api, workspace, workspace);
		assert.deepEqual(requests.at(-1)?.settings, { 'rust-analyzer': { cachePriming: { enable: false }, lru: { capacity: 32 }, numThreads: 4, cargo: { features: ['fast'] }, check: { command: 'clippy' } } });
		await workspace.write('{}');
		await AppServerLanguageSupport.read(api, workspace, workspace);
		assert.deepEqual(requests.at(-1)?.settings, { 'rust-analyzer': { cachePriming: { enable: false } } }, 'removal retires explicit overrides without forwarding 193 upstream defaults');
		const first = URI.file('/first');
		const second = URI.file('/second');
		const workspaceFile = URI.file('/folders.code-workspace');
		using folders = new TestWorkspaceService({ id: 'folders', configuration: workspaceFile, folders: [first, second].map((uri, index) => ({ uri, id: String(index), name: String(index), index })) });
		using fileProvider = new InMemoryFileSystemProvider();
		using fileRegistration = folders.fileService.registerProvider('file', fileProvider);
		await folders.fileService.createDirectory(URI.joinPath(first, '.vscode'));
		await folders.fileService.createDirectory(URI.joinPath(second, '.vscode'));
		await folders.fileService.writeFile({ resource: workspaceFile, content: '{ "settings": {} }' }, { create: true, overwrite: false });
		await folders.fileService.writeFile({ resource: URI.joinPath(first, '.vscode', 'settings.json'), content: '{ "rust-analyzer.lru.capacity": 16 }' }, { create: true, overwrite: false });
		await folders.initialize(folders.fileService);
		requests.length = 0;
		await AppServerLanguageSupport.read(api, folders, folders);
		assert.deepEqual(requests.map(request => ({ dirId: request.dirId, settings: request.settings })), [
			{ dirId: '0', settings: { 'rust-analyzer': { cachePriming: { enable: false }, lru: { capacity: 16 } } } },
			{ dirId: '1', settings: { 'rust-analyzer': { cachePriming: { enable: false } } } },
		], 'one folder override must not send another folder the registered null default');
	});
});

function notifyFeatures(events: FakeServerEvents, features: readonly LanguageServerFeatureDto[], dirId?: string): void {
	events.fire({
		method: 'language/serverCapabilities', params: {
			...(dirId ? { dirId } : {}), server: 'rust', languageIds: ['rust'], features: [...features],
			completionTriggerCharacters: [], onTypeFormattingTriggerCharacters: features.includes('onTypeFormatting') ? [';'] : [], signatureHelpTriggerCharacters: [], signatureHelpRetriggerCharacters: [],
		}
	});
}

test('large navigation uses the acknowledged document and restores only a live revision', async () => {
	using languages = new LanguageFeaturesService();
	using workspace = new TestWorkspaceService({ id: 'one', uri: URI.file('/project') });
	const api = new FakeLanguageApi();
	using providers = createProviders(languages, api, workspace, { isDocumentSynchronized: () => true });
	const text = 'value\n'.repeat(180_000);
	using model = new TextModel(text, { resource: URI.file('/project/main.rs'), languageId: 'rust' });
	await tick();
	const provider = languages.definitionProvider.ordered(model)[0]!;
	const jump = () => provider.provideDefinition(model, new Position(1, 2), CancellationToken.None);
	await jump();
	assert.equal(api.locationRequests[0]?.useSynchronizedDocument, true);
	assert.equal(api.locationRequests[0]?.document.text, '');
	const locations = api.locations.bind(api);
	let advance = false;
	api.locations = async params => {
		if (!params.useSynchronizedDocument) return locations(params);
		if (advance) model.applyEdits([{ range: new Range(1, 1, 1, 1), text: 'x' }]);
		throw new AppServerRemoteError(-32072, 'missing document', { kind: 'RevisionConflict' });
	};
	await jump();
	assert.equal(api.locationRequests[1]?.document.text, text);
	advance = true;
	await jump();
	assert.equal(api.locationRequests.length, 2);
});

test('large linked editing drops superseded cursor positions before sending the snapshot', async () => {
	using languages = new LanguageFeaturesService();
	using workspace = new TestWorkspaceService({ id: 'one', uri: URI.file('/project') });
	const api = new FakeLanguageApi();
	using providers = createProviders(languages, api, workspace);
	using model = new TextModel('value\n'.repeat(180_000), { resource: URI.file('/project/main.rs'), languageId: 'rust' });
	await tick();
	const positions: number[] = [];
	api.linkedEditingRanges = async ({ document, position }) => {
		positions.push(position.columnIndex);
		return { revision: document.revision, ranges: [], wordPattern: null };
	};
	const provider = languages.linkedEditingRangeProvider.ordered(model)[0]!;
	const request = (column: number, token: CancellationToken) => Promise.resolve(provider.provideLinkedEditingRanges(model, new Position(1, column), token));
	await request(1, CancellationToken.None);
	using source = new CancellationTokenSource();
	const cancelled = request(2, source.token);
	await tick();
	source.cancel();
	await assert.rejects(cancelled, isCancellationError);
	await request(3, CancellationToken.None);
	assert.deepEqual(positions, [0, 2]);
});

test('large symbol requests share pending work and cancel independently', async () => {
	using languages = new LanguageFeaturesService();
	using workspace = new TestWorkspaceService({ id: 'one', uri: URI.file('/project') });
	const api = new FakeLanguageApi();
	const opened = new DeferredPromise<void>();
	const finish = new DeferredPromise<void>();
	let calls = 0;
	api.documentSymbols = async ({ document }) => {
		calls++;
		await opened.complete();
		await finish.p;
		return { revision: document.revision, symbols: [] };
	};
	using providers = createProviders(languages, api, workspace);
	using model = new TextModel('value\n'.repeat(180_000), { resource: URI.file('/project/main.rs'), languageId: 'rust' });
	await tick();
	const provider = languages.documentSymbolProvider.ordered(model)[0]!;
	using source = new CancellationTokenSource();
	const a = Promise.resolve(provider.provideDocumentSymbols(model, CancellationToken.None));
	const b = Promise.resolve(provider.provideDocumentSymbols(model, source.token));
	await opened.p;
	// A third request can only arrive after the shared quiet period.
	const c = Promise.resolve(provider.provideDocumentSymbols(model, CancellationToken.None));
	source.cancel();
	await assert.rejects(b, isCancellationError);
	await finish.complete();
	await a;
	await c;
	assert.equal(calls, 1);
	await provider.provideDocumentSymbols(model, CancellationToken.None);
	assert.equal(calls, 2);
});

test('large background queries yield to diagnostics without blocking definition or sending obsolete symbols', async () => {
	using languages = new LanguageFeaturesService();
	using workspace = new TestWorkspaceService({ id: 'one', uri: URI.file('/project') });
	const api = new FakeLanguageApi();
	const waiting = new DeferredPromise<void>();
	using changes = new Emitter<URI>({ onDidAddFirstListener: () => { void waiting.complete(); } });
	using providers = createProviders(languages, api, workspace, {
		diagnosticChanges: changes.event,
		isAwaitingServerDiagnostics: () => true,
		isDocumentSynchronized: () => true,
	});
	const resource = URI.file('/project/main.rs');
	using model = new TextModel('value\n'.repeat(180_000), { resource, languageId: 'rust' });
	await tick();
	let calls = 0;
	api.documentSymbols = async ({ document }) => {
		calls++;
		return { revision: document.revision, symbols: [] };
	};
	const symbols = languages.documentSymbolProvider.ordered(model)[0]!.provideDocumentSymbols(model, CancellationToken.None);
	await waiting.p;
	changes.fire(URI.file('/project/other.rs'));
	await languages.definitionProvider.ordered(model)[0]!.provideDefinition(model, new Position(1, 2), CancellationToken.None);
	assert.equal(api.locationRequests[0]?.useSynchronizedDocument, true);
	model.applyEdits([{ range: new Range(1, 1, 1, 1), text: 'x' }]);
	assert.deepEqual(await symbols, []);
	assert.equal(calls, 0);
	assert.equal(changes.hasListeners(), false);
});

test('large background providers share one live document only for the same model revision', async () => {
	using languages = new LanguageFeaturesService();
	using workspace = new TestWorkspaceService({ id: 'one', uri: URI.file('/project') });
	const api = new FakeLanguageApi();
	const documents: Parameters<ILanguageApi['codeLenses']>[0]['document'][] = [];
	api.documentSymbols = async ({ document }) => {
		documents.push(document);
		return { revision: document.revision, symbols: [] };
	};
	api.codeLenses = async ({ document }) => {
		documents.push(document);
		return { revision: document.revision, lenses: [] };
	};
	using providers = createProviders(languages, api, workspace);
	using model = new TextModel('value\n'.repeat(180_000), { resource: URI.file('/project/main.rs'), languageId: 'rust' });
	await tick();
	const symbols = languages.documentSymbolProvider.ordered(model)[0]!;
	const lenses = languages.codeLensProvider.ordered(model)[0]!;
	await Promise.all([symbols.provideDocumentSymbols(model, CancellationToken.None), lenses.provideCodeLenses(model, CancellationToken.None)]);
	assert.equal(documents.length, 2);
	assert.equal(documents[0], documents[1]);
	assert.ok(Object.isFrozen(documents[0]));
	model.applyEdits([{ range: new Range(1, 1, 1, 1), text: 'x' }]);
	await lenses.provideCodeLenses(model, CancellationToken.None);
	assert.notEqual(documents[2], documents[0]);
	assert.equal(documents[2]!.text, model.getValue());
	assert.equal(documents[0]!.text[0], 'v');
});

test('large background requests discard stale revisions before sending full text', async () => {
	using languages = new LanguageFeaturesService();
	using workspace = new TestWorkspaceService({ id: 'one', uri: URI.file('/one') });
	const api = new FakeLanguageApi();
	api.negotiateCapabilities = false;
	const revisions: number[] = [];
	api.documentSymbols = async ({ document }) => {
		revisions.push(document.revision);
		return { revision: document.revision, symbols: [] };
	};
	const events = new FakeServerEvents();
	using providers = createProviders(languages, api, workspace, { events });
	using model = new TextModel('value\n'.repeat(180_000), { languageId: 'rust', resource: URI.file('/one/main.rs') });
	notifyFeatures(events, ['documentSymbols']);
	await tick();
	const symbols = languages.documentSymbolProvider.ordered(model)[0]!;
	const stale = symbols.provideDocumentSymbols(model, CancellationToken.None);
	model.applyEdits([{ range: new Range(1, 1, 1, 1), text: 'x' }]);
	using source = new CancellationTokenSource();
	const cancelled = Promise.resolve(symbols.provideDocumentSymbols(model, source.token));
	source.cancel();
	await assert.rejects(cancelled, isCancellationError);
	await Promise.all([stale, symbols.provideDocumentSymbols(model, CancellationToken.None)]);
	assert.deepEqual(revisions, [model.getVersionId()]);
});

test('every model provider requires its own negotiated capability in the owning directory', async () => {
	using languages = new LanguageFeaturesService();
	using workspace = new TestWorkspaceService({
		id: 'team', folders: [
			{ id: 'one', name: 'one', uri: URI.file('/one'), index: 0 },
			{ id: 'two', name: 'two', uri: URI.file('/two'), index: 1 },
		]
	});
	const api = new FakeLanguageApi();
	api.negotiateCapabilities = false;
	const events = new FakeServerEvents();
	using providers = createProviders(languages, api, workspace, { events });
	using first = new TextModel('value', { languageId: 'rust', resource: URI.file('/one/main.rs') });
	using second = new TextModel('value', { languageId: 'rust', resource: URI.file('/two/main.rs') });
	const registries = [
		['hover', languages.hoverProvider], ['declaration', languages.declarationProvider], ['definition', languages.definitionProvider],
		['implementation', languages.implementationProvider], ['typeDefinition', languages.typeDefinitionProvider], ['references', languages.referenceProvider],
		['callHierarchy', languages.callHierarchyProvider], ['typeHierarchy', languages.typeHierarchyProvider], ['rename', languages.renameProvider],
		['codeActions', languages.codeActionProvider], ['documentFormatting', languages.documentFormattingEditProvider], ['rangeFormatting', languages.documentRangeFormattingEditProvider],
		['onTypeFormatting', languages.onTypeFormattingEditProvider],
		['signatureHelp', languages.signatureHelpProvider], ['inlayHints', languages.inlayHintsProvider], ['linkedEditingRanges', languages.linkedEditingRangeProvider],
		['semanticTokens', languages.documentSemanticTokensProvider], ['documentSymbols', languages.documentSymbolProvider], ['codeLens', languages.codeLensProvider],
		['documentLinks', languages.linkProvider], ['documentColors', languages.colorProvider], ['foldingRanges', languages.foldingRangeProvider],
	] as const;
	await tick();
	for (const [, registry] of registries) assert.equal(registry.has(first), false);
	assert.equal(languages.completionProvider.getProvider('ash.appServer.completions'), undefined);
	assert.deepEqual(languages.workspaceSymbolProvider.allNoModel(), []);
	for (const [feature] of registries) {
		notifyFeatures(events, [feature], 'one');
		await tick();
		for (const [candidate, registry] of registries) {
			assert.equal(registry.has(first), candidate === feature, `${feature}: ${candidate}`);
			assert.equal(registry.has(second), false, `${candidate} must not leak into another root`);
		}
	}
});

test('retained adapters filter every request after capability revocation and across directories', async () => {
	using languages = new LanguageFeaturesService();
	using workspace = new TestWorkspaceService({
		id: 'team', folders: [
			{ id: 'one', name: 'one', uri: URI.file('/one'), index: 0 },
			{ id: 'two', name: 'two', uri: URI.file('/two'), index: 1 },
		]
	});
	const api = new FakeLanguageApi();
	api.negotiateCapabilities = false;
	const calls: PropertyKey[] = [];
	const traced = new Proxy(api, {
		get(target, key, receiver) {
			const value = Reflect.get(target, key, receiver);
			return typeof value === 'function' ? (...args: unknown[]) => { calls.push(key); return Reflect.apply(value, target, args); } : value;
		}
	});
	const events = new FakeServerEvents();
	using providers = createProviders(languages, traced, workspace, { events });
	notifyFeatures(events, [...baselineFeatures, 'documentColors', 'codeActions', 'codeActionResolve'], 'one');
	await tick();
	using first = new TextModel('value', { languageId: 'rust', resource: URI.file('/one/main.rs') });
	using second = new TextModel('value', { languageId: 'rust', resource: URI.file('/two/main.rs') });
	const signal = CancellationToken.None;
	const hover = languages.hoverProvider.ordered(first)[0]!;
	const completion = languages.completionProvider.getProvider('ash.appServer.completions')!;
	const declaration = languages.declarationProvider.ordered(first)[0]!;
	const definition = languages.definitionProvider.ordered(first)[0]!;
	const implementation = languages.implementationProvider.ordered(first)[0]!;
	const typeDefinition = languages.typeDefinitionProvider.ordered(first)[0]!;
	const references = languages.referenceProvider.ordered(first)[0]!;
	const callHierarchy = languages.callHierarchyProvider.ordered(first)[0]!;
	const typeHierarchy = languages.typeHierarchyProvider.ordered(first)[0]!;
	const rename = languages.renameProvider.ordered(first)[0]!;
	const formatting = languages.documentFormattingEditProvider.ordered(first)[0]!;
	const rangeFormatting = languages.documentRangeFormattingEditProvider.ordered(first)[0]!;
	const signature = languages.signatureHelpProvider.ordered(first)[0]!;
	const inlay = languages.inlayHintsProvider.ordered(first)[0]!;
	const linked = languages.linkedEditingRangeProvider.ordered(first)[0]!;
	const semantic = languages.documentSemanticTokensProvider.ordered(first)[0]!;
	const symbols = languages.documentSymbolProvider.ordered(first)[0]!;
	const lenses = languages.codeLensProvider.ordered(first)[0]!;
	const links = languages.linkProvider.ordered(first)[0]!;
	const colors = languages.colorProvider.ordered(first)[0]!;
	const folding = languages.foldingRangeProvider.ordered(first)[0]!;
	const workspaceSymbols = languages.workspaceSymbolProvider.allNoModel()[0]!;
	const invokeAll = async (model: TextModel) => {
		const request = { ...createLanguageFeatureRequest(model, 'rust', signal), requestId: 1, resource: model.uri, position: new Position(1, 2), range: model.getFullModelRange() };
		await hover.provideHover(request.model, request.position, signal);
		await completion.provideCompletionItems(model, request.position, createLanguageCompletionInvokeContext(), signal);
		await completion.executeCompletionCommand!({ ...request, command: { id: 'test.command', title: 'Test', arguments: [] } }, signal);
		await declaration.provideDeclaration(request.model, request.position, signal);
		await definition.provideDefinition(request.model, request.position, signal);
		await implementation.provideImplementation(request.model, request.position, signal);
		await typeDefinition.provideTypeDefinition(request.model, request.position, signal);
		await references.provideReferences(request.model, request.position, { includeDeclaration: true }, signal);
		await callHierarchy.prepareCallHierarchy(request.model, request.position, signal);
		await typeHierarchy.prepareTypeHierarchy(request.model, request.position, signal);
		await rename.resolveRenameLocation!(request.model, request.position, signal);
		await rename.provideRenameEdits(request.model, request.position, 'newValue', signal);
		await formatting.provideDocumentFormattingEdits(model, { tabSize: 4, insertSpaces: true }, CancellationToken.None);
		await rangeFormatting.provideDocumentRangeFormattingEdits(model, model.getFullModelRange(), { tabSize: 4, insertSpaces: true }, CancellationToken.None);
		await signature.provideSignatureHelp(request.model, request.position, signal, { triggerKind: SignatureHelpTriggerKind.Invoke, isRetrigger: false });
		await inlay.provideInlayHints(request.model, request.range, signal);
		await linked.provideLinkedEditingRanges(model, request.position, CancellationToken.None);
		await semantic.provideDocumentSemanticTokens(model, null, signal);
		await symbols.provideDocumentSymbols(request.model, signal);
		await lenses.provideCodeLenses(model, CancellationToken.None);
		await lenses.resolveCodeLens!(model, { range: model.getFullModelRange() }, CancellationToken.None);
		await links.provideLinks(request.model, signal);
		await colors.provideDocumentColors(request.model, signal);
		await colors.provideColorPresentations(request.model, { color: { red: 1, green: 0, blue: 0, alpha: 1 }, range: request.range }, signal);
		await folding.provideFoldingRanges(request.model, {}, signal);
		await workspaceSymbols.provideWorkspaceSymbols('value', signal);
	};
	calls.length = 0;
	await invokeAll(first);
	assert.equal(calls.filter(key => key !== 'servers').length, 26, 'each supported entry reaches its existing API');
	calls.length = 0;
	// Workspace symbols cover every root independently, so retire its supported root
	// before exercising the adapter with a document from an unsupported root.
	notifyFeatures(events, [], 'one');
	await invokeAll(second);
	await invokeAll(first);
	assert.deepEqual(calls.filter(key => key !== 'servers'), [], 'retained providers cannot bypass the live capability check');
});

function createProviders(languages: LanguageFeaturesService, api: FakeLanguageApi, workspace: TestWorkspaceService, options: {
	workspaceTrust?: IWorkspaceTrustManagementService;
	events?: FakeServerEvents;
	getPendingDocumentClose?: ILanguageDiagnosticsService['getPendingDocumentClose'];
	diagnosticChanges?: Event<URI>;
	isAwaitingServerDiagnostics?: ILanguageDiagnosticsService['isAwaitingServerDiagnostics'];
	isDocumentSynchronized?: ILanguageDiagnosticsService['isDocumentSynchronized'];
} = {}): AppServerLanguageProviders {
	using services = new InstantiationService();
	using defaultTrust = new TestWorkspaceTrustManagementService();
	services.registerInstance(ILanguageFeaturesService, languages);
	services.registerInstance(IWorkspaceContextService, workspace);
	services.registerInstance(IConfigurationService, workspace);
	services.registerInstance(ILanguageServerLifecycleService, { _serviceBrand: undefined, start() { }, withActivity: (_document, _signal, operation) => operation() });
	services.registerInstance(ILanguageDiagnosticsService, {
		_serviceBrand: undefined,
		onDidChangeDiagnostics: options.diagnosticChanges ?? Event.None,
		isAwaitingServerDiagnostics: options.isAwaitingServerDiagnostics ?? (() => false),
		getDiagnostics: () => undefined,
		getAllDiagnostics: () => [],
		getPendingDocumentClose: options.getPendingDocumentClose ?? (() => undefined),
		isDocumentSynchronized: options.isDocumentSynchronized ?? (() => false),
		acquire: () => { throw new Error('Unexpected diagnostics acquisition'); },
		createPublisher: () => { throw new Error('Unexpected diagnostics publisher'); },
	});
	const events = options.events ?? new FakeServerEvents();
	services.registerInstance(IServerEventApi, events);
	services.registerInstance(IWorkspaceTrustManagementService, options.workspaceTrust ?? Object.assign(defaultTrust, {
		onDidChangeTrust: Event.None,
		getUriTrustInfo: async () => { throw new Error('Backend-authorized language requests must not inspect host grants'); },
		getWorkspaceTrustInfo: async () => undefined,
	} satisfies Partial<IWorkspaceTrustManagementService>));
	const service = services.createInstance(AppServerLanguageProviders, api, { checkWorkspaceTrust: !!options.workspaceTrust });
	api.onServers = params => {
		if (!api.negotiateCapabilities) return;
		const dirId = params.dirId ?? workspace.getWorkspace().folders[0]?.id;
		for (const server of api.availableServers) {
			const languageIds = server.languageIds.filter(language => !events.capabilityNotifications.some(value => (value.dirId ?? workspace.getWorkspace().folders[0]?.id) === dirId && value.languageIds.includes(language)));
			if (languageIds.length) events.fire({
				method: 'language/serverCapabilities', params: {
					...(dirId ? { dirId } : {}), server: server.id, languageIds, features: [...baselineFeatures], completionTriggerCharacters: [], onTypeFormattingTriggerCharacters: [], signatureHelpTriggerCharacters: [], signatureHelpRetriggerCharacters: [],
				}
			});
		}
	};
	service.start();
	return service;
}

test('optional prepare and resolve capabilities preserve direct rename, lens and link behavior', async () => {
	using languages = new LanguageFeaturesService();
	using workspace = new TestWorkspaceService({ id: 'one', uri: URI.file('/one') });
	const api = new FakeLanguageApi();
	api.negotiateCapabilities = false;
	let prepared = 0, resolvedLenses = 0, resolvedLinks = 0;
	api.prepareRename = async () => { prepared++; return { preparation: { range: DTO_RANGE, placeholder: 'prepared' } }; };
	api.resolveCodeLens = async request => { resolvedLenses++; return { revision: request.document.revision, lenses: [request.lens] }; };
	api.documentLinks = async request => ({ revision: request.document.revision, links: [{ range: DTO_RANGE, target: null, tooltip: null, providerData: 'unresolved' }] });
	api.resolveDocumentLink = async request => { resolvedLinks++; return { revision: request.document.revision, links: [{ ...request.link, target: 'https://example.com' }] }; };
	const events = new FakeServerEvents();
	using providers = createProviders(languages, api, workspace, { events });
	using model = new TextModel('value', { languageId: 'rust', resource: URI.file('/one/main.rs') });
	const signal = CancellationToken.None;
	const request = { ...createLanguageFeatureRequest(model, 'rust', signal), resource: model.uri, position: new Position(1, 2) };
	const lens = { range: model.getFullModelRange() };
	notifyFeatures(events, ['rename', 'codeLens', 'documentLinks']);
	await tick();
	assert.deepEqual(await languages.renameProvider.ordered(model)[0]!.resolveRenameLocation!(request.model, request.position, signal), { range: new Range(1, 1, 1, 6), text: 'value' });
	assert.equal(await languages.codeLensProvider.ordered(model)[0]!.resolveCodeLens!(model, lens, CancellationToken.None), lens);
	assert.deepEqual(await languages.linkProvider.ordered(model)[0]!.provideLinks(request.model, signal), { links: [] });
	assert.deepEqual([prepared, resolvedLenses, resolvedLinks], [0, 0, 0]);
	notifyFeatures(events, ['rename', 'renamePrepare', 'codeLens', 'codeLensResolve', 'documentLinks', 'documentLinkResolve']);
	await tick();
	assert.equal((await languages.renameProvider.ordered(model)[0]!.resolveRenameLocation!(request.model, request.position, signal))?.text, 'prepared');
	await languages.codeLensProvider.ordered(model)[0]!.resolveCodeLens!(model, lens, CancellationToken.None);
	const links = await languages.linkProvider.ordered(model)[0]!.provideLinks(request.model, signal);
	assert.equal(links?.links[0]?.url, 'https://example.com');
	assert.deepEqual([prepared, resolvedLenses, resolvedLinks], [1, 1, 1]);
});

test('capability retirement aborts backend operations, ignores late replies and preserves real errors', async () => {
	using languages = new LanguageFeaturesService();
	using workspace = new TestWorkspaceService({ id: 'one', uri: URI.file('/one') });
	const api = new FakeLanguageApi();
	api.negotiateCapabilities = false;
	let complete!: (value: Awaited<ReturnType<ILanguageApi['hover']>>) => void;
	let requestSignal: AbortSignal | undefined;
	api.hover = (_request, options) => { requestSignal = options?.signal; return new Promise(resolve => { complete = resolve; }); };
	const events = new FakeServerEvents();
	using providers = createProviders(languages, api, workspace, { events });
	using model = new TextModel('value', { languageId: 'rust', resource: URI.file('/one/main.rs') });
	const signal = CancellationToken.None;
	const request = { ...createLanguageFeatureRequest(model, 'rust', signal), resource: model.uri, position: new Position(1, 2) };
	notifyFeatures(events, ['hover']);
	await tick();
	const provider = languages.hoverProvider.ordered(model)[0]!;
	const pending = provider.provideHover(request.model, request.position, signal);
	notifyFeatures(events, []);
	assert.equal(requestSignal?.aborted, true);
	complete({ revision: 1, contents: 'late', range: DTO_RANGE });
	assert.equal(await pending, undefined);
	notifyFeatures(events, ['hover', 'workspaceSymbols']);
	await tick();
	const error = new Error('real language failure');
	api.hover = async () => { throw error; };
	api.directorySymbols = async () => { throw error; };
	await assert.rejects(async () => languages.hoverProvider.ordered(model)[0]!.provideHover(request.model, request.position, signal), candidate => candidate === error);
	await assert.rejects(async () => languages.workspaceSymbolProvider.allNoModel()[0]!.provideWorkspaceSymbols('value', signal), candidate => candidate === error);
});

test('language features wait for the previous document close and can cancel while waiting', async () => {
	using workspace = new TestWorkspaceService({ id: 'workspace', uri: URI.file('/project') });
	using languages = new LanguageFeaturesService();
	const api = new FakeLanguageApi();
	const resource = URI.file('/project/main.rs');
	const close = new DeferredPromise<void>();
	using providers = createProviders(languages, api, workspace, {
		getPendingDocumentClose: requested => requested.toString() === resource.toString() && !close.isSettled ? close.p : undefined,
	});
	const opened: string[] = [];
	api.hover = async ({ document }) => {
		opened.push(document.path);
		return { revision: document.revision, contents: 'reopened', range: DTO_RANGE };
	};
	using model = new TextModel('fn main() {}', { resource, languageId: 'rust' });
	await tick();
	const provider = languages.hoverProvider.ordered(model)[0]!;
	const request = (signal: CancellationToken) => ({ ...createLanguageFeatureRequest(model, 'rust', signal), resource, position: new Position(1, 4) });
	const controller = new CancellationTokenSource();
	const cancelled = Promise.resolve(provider.provideHover(request(controller.token).model, request(controller.token).position, controller.token));
	controller.cancel();
	await assert.rejects(cancelled, isCancellationError);
	const signal = CancellationToken.None;
	const hover = provider.provideHover(request(signal).model, request(signal).position, signal);
	await tick();
	assert.deepEqual(opened, []);
	await close.complete();
	assert.ok(await hover);
	assert.deepEqual(opened, ['main.rs']);
});

test('language providers require the scoped trust registration even when the backend authorizes Web requests', () => {
	using services = new InstantiationService();
	using workspace = new TestWorkspaceService({ id: 'empty' });
	using languages = new LanguageFeaturesService();
	services.registerInstance(IWorkspaceContextService, workspace);
	services.registerInstance(ILanguageFeaturesService, languages);
	services.registerInstance(IServerEventApi, new FakeServerEvents());
	assert.throws(() => services.createInstance(AppServerLanguageProviders, {} as ILanguageApi, { checkWorkspaceTrust: false }), /Unknown service: workspaceTrustManagementService/);
});

const baselineFeatures: readonly LanguageServerFeatureDto[] = ['hover', 'completion', 'completionResolve', 'executeCommand', 'declaration', 'definition', 'implementation', 'typeDefinition', 'references', 'callHierarchy', 'typeHierarchy', 'workspaceSymbols', 'rename', 'renamePrepare', 'documentFormatting', 'rangeFormatting', 'signatureHelp', 'inlayHints', 'linkedEditingRanges', 'semanticTokens', 'documentSymbols', 'codeLens', 'codeLensResolve', 'documentLinks', 'documentLinkResolve', 'foldingRanges'];

const DTO_RANGE = Object.freeze({ start: Object.freeze({ lineIndex: 0, columnIndex: 0 }), end: Object.freeze({ lineIndex: 0, columnIndex: 5 }) });

async function definition(languages: LanguageFeaturesService, model: TextModel, resource: URI, position: Position) {
	const signal = CancellationToken.None;
	const request = { ...createLanguageFeatureRequest(model, model.getLanguageId(), signal), resource, position };
	const result = await languages.definitionProvider.ordered(model)[0]!.provideDefinition(request.model, request.position, signal);
	assert.ok(Array.isArray(result));
	return result;
}

test('App Server folding requests carry the accepted result ID and return only the replacement window', async () => {
	using languages = new LanguageFeaturesService();
	using workspace = new TestWorkspaceService({ id: 'workspace', uri: URI.file('C:/project') });
	const api = new FakeLanguageApi();
	const seen: (string | undefined)[] = [];
	api.foldingRanges = async params => {
		seen.push(params.previousResultId);
		return {
			revision: params.document.revision, resultId: 'new',
			splice: { start: 0, deleteCount: 1, suffixShift: 1 },
			ranges: [{ startLineIndex: 0, endLineIndex: 2, kind: null, collapsedText: null }],
		};
	};
	using providers = createProviders(languages, api, workspace);
	await tick();
	using model = new TextModel('a\nb\nc\nd\ne', { languageId: 'typescript', resource: URI.file('C:/project/main.ts') });
	const provider = languages.foldingRangeProvider.ordered(model)[0]!;
	const result = await provider.provideFoldingRangeEdits!(model, { resultId: 'old', ranges: [{ start: 1, end: 2 }, { start: 3, end: 4 }] }, CancellationToken.None);
	assert.deepEqual(seen, ['old']);
	assert.deepEqual(result, { resultId: 'new', splice: { start: 0, deleteCount: 1, suffixShift: 1 }, ranges: [{ start: 1, end: 3 }] });
});

test('App Server language providers map cross-resource locations without double-encoding paths', async () => {
	using languages = new LanguageFeaturesService();
	using workspace = new TestWorkspaceService({ id: 'workspace', uri: URI.file('C:/project') });
	const api = new FakeLanguageApi();
	using providers = createProviders(languages, api, workspace);
	await tick();
	const source = URI.file('C:/project/main file.ts');
	using model = new TextModel('value', { languageId: 'typescript', resource: source });

	const locations = await definition(languages, model, source, new Position((0) + 1, (2) + 1));

	assert.equal(api.locationRequests.length, 1);
	assert.equal(api.locationRequests[0]!.document.path, 'main file.ts');
	assert.equal(api.locationRequests[0]!.document.text, 'value');
	assert.deepEqual(api.locationRequests[0]!.position, { lineIndex: 0, columnIndex: 2 });
	assert.equal(locations[0]!.uri.toString(), 'file:///C:/project/src/with%20space.ts');
	assert.equal(locations[0]!.targetSelectionRange!.endColumn, 6);
});

test('App Server Shell registration uses the editor grammar language identity', async () => {
	using languages = new LanguageFeaturesService();
	using workspace = new TestWorkspaceService({ id: 'workspace', uri: URI.file('/project') });
	const api = new FakeLanguageApi();
	using providers = createProviders(languages, api, workspace);
	await tick();
	using model = new TextModel('value', { languageId: 'shellscript', resource: URI.file('/project/main.sh') });
	await definition(languages, model, URI.file('/project/main.sh'), new Position(1, 2));
	assert.equal(api.locationRequests[0]!.document.languageId, 'shellscript');
	assert.equal(languages.completionProvider.getProvider('ash.appServer.completions')!.languageIds.includes('shellscript'), true);
});

test('App Server language providers route resources through their owning Workspace folder', async () => {
	using languages = new LanguageFeaturesService();
	using workspace = new TestWorkspaceService({
		id: 'multi-root',
		folders: [
			{ id: 'frontend', uri: URI.file('C:/frontend'), name: 'frontend', index: 0 },
			{ id: 'backend', uri: URI.file('C:/backend'), name: 'backend', index: 1 },
		],
		configuration: URI.file('C:/project.code-workspace'),
	});
	const api = new FakeLanguageApi();
	using providers = createProviders(languages, api, workspace);
	await tick();
	const source = URI.file('C:/backend/main.ts');
	using model = new TextModel('value', { languageId: 'typescript', resource: source });

	const locations = await definition(languages, model, source, new Position((0) + 1, (2) + 1));

	assert.equal(api.locationRequests[0]!.document.dirId, 'backend');
	assert.equal(api.locationRequests[0]!.document.path, 'main.ts');
	assert.equal(locations[0]!.uri.toString(), 'file:///C:/backend/src/with%20space.ts');
});

test('App Server workspace symbols query every supported Code language and deduplicate results', async () => {
	using languages = new LanguageFeaturesService();
	using workspace = new TestWorkspaceService({ id: 'workspace', uri: URI.file('C:/project') });
	const api = new FakeLanguageApi();
	using providers = createProviders(languages, api, workspace);
	await tick();

	const result = await getWorkspaceSymbols(languages.workspaceSymbolProvider.allNoModel(), 'answer');

	assert.deepEqual(api.workspaceSymbolLanguages.sort(), ['json', 'rust', 'shellscript', 'typescript']);
	assert.equal(result.length, 1);
	assert.equal(result[0]!.location.uri.toString(), 'file:///C:/project/src/with%20space.ts');
});

test('App Server hover and completion providers keep revision, resource, and insertion semantics', async () => {
	using languages = new LanguageFeaturesService();
	using workspace = new TestWorkspaceService({ id: 'workspace', uri: URI.file('C:/project') });
	const api = new FakeLanguageApi();
	const events = new FakeServerEvents();
	using providers = createProviders(languages, api, workspace, { events });
	await tick();
	events.fire({ method: 'language/serverCapabilities', params: { server: 'rust', languageIds: ['rust'], features: [...baselineFeatures], completionTriggerCharacters: ['.'], onTypeFormattingTriggerCharacters: [], signatureHelpTriggerCharacters: ['('], signatureHelpRetriggerCharacters: [','] } });
	await tick();
	const resource = URI.file('C:/project/main.rs');
	using model = new TextModel('pri', { languageId: 'rust', resource });
	using completions = new LanguageCompletionService(model, languages.completionProvider, { resource });

	const hoverSignal = CancellationToken.None;
	const hoverResult = await languages.hoverProvider.ordered(model)[0]!.provideHover(model, new Position(1, 2), hoverSignal);
	await completions.request('rust', new Position((0) + 1, (3) + 1), createLanguageCompletionInvokeContext());
	const completionResult = completions.results.result!;
	const completionItem = completionResult.value.suggestions[0]!;
	const resolved = await completions.resolveCompletionItem({ completionRequestId: completionResult.requestId, modelVersion: completionResult.modelVersion, providerId: completionItem.providerId, itemId: completionItem.id }, CancellationToken.None);
	await completions.executeCompletionCommand('rust', completionItem, CancellationToken.None);
	const signal = CancellationToken.None;
	const hints = await languages.signatureHelpProvider.ordered(model)[0]!.provideSignatureHelp(model, new Position(1, 4), signal, { triggerKind: SignatureHelpTriggerKind.TriggerCharacter, isRetrigger: false, triggerCharacter: '(' });
	const inlays = await languages.inlayHintsProvider.ordered(model)[0]!.provideInlayHints(model, model.getFullModelRange(), signal);
	const linkedEditing = languages.linkedEditingRangeProvider.ordered(model)[0]!;
	const linked = await linkedEditing.provideLinkedEditingRanges(model, new Position((0) + 1, (1) + 1), CancellationToken.None);

	assert.equal(hoverResult?.contents[0]?.value, 'hover&nbsp;docs');
	assert.equal(api.hoverRequests[0]!.document.path, 'main.rs');
	assert.equal(api.completionRequests[0]!.document.text, 'pri');
	assert.equal(completions.results.result?.value.suggestions[0]!.insertText, 'println!($0)');
	assert.equal(completions.results.result?.value.suggestions[0]!.range.getEndPosition().column, 4);
	assert.equal(completionItem.hasDeferredDetails, true);
	assert.equal(completionItem.command?.id, 'rust-analyzer.runSingle');
	assert.equal(resolved.documentation, 'Resolved completion docs');
	assert.equal(api.executeCommandRequests[0]!.document.text, 'pri');
	assert.equal(hints?.value.signatures[0]!.parameters[1]!.label, 'value');
	assert.equal(api.signatureHelpRequests[0]!.triggerCharacter, '(');
	assert.ok(inlays);
	assert.equal(inlays.hints[0]!.label, ': &str');
	assert.equal(Range.lift(linked?.ranges[1]!).getStartPosition().column, 9);
	assert.equal(linked?.wordPattern?.test('value'), true);
});

test('App Server rename and code actions preserve ordered workspace file operations', async () => {
	using languages = new LanguageFeaturesService();
	using workspace = new TestWorkspaceService({ id: 'workspace', uri: URI.file('C:/project') });
	const api = new FakeLanguageApi();
	const events = new FakeServerEvents();
	using providers = createProviders(languages, api, workspace, { events });
	notifyCodeActions(events, 'typescript', true, true);
	await tick();
	const resource = URI.file('C:/project/main.ts');
	using model = new TextModel('value', { languageId: 'typescript', resource });
	const signal = CancellationToken.None;
	const request = {
		...createLanguageFeatureRequest(model, model.getLanguageId(), signal),
		resource,
		position: new Position(1, 3),
	};
	const rename = languages.renameProvider.ordered(model)[0]!;
	const preparation = await rename.resolveRenameLocation!(request.model, request.position, signal);
	const edit = await rename.provideRenameEdits(request.model, request.position, 'renamed', signal);
	const available = await languages.codeActionProvider.ordered(model)[0]!.provideCodeActions(model, model.getFullModelRange(), {
		diagnostics: [{ range: model.getFullModelRange(), severity: LanguageDiagnosticSeverity.Warning, message: 'demo', source: 'test' }],
	}, signal);

	assert.equal(preparation?.text, 'value');
	assert.ok(edit);
	assert.ok('newResource' in edit.edits[0]!);
	assert.ok('textEdit' in edit.edits[1]!);
	assert.ok(available);
	const renameEdit = available.actions[0]!.edit!.edits[0]!;
	assert.ok('oldResource' in renameEdit && renameEdit.newResource);
	assert.equal(api.codeActionRequests[0]!.diagnostics[0]!.severity, 'warning');
});

function notifyCodeActions(events: FakeServerEvents, language: string, codeActions: boolean, codeActionResolve: boolean, dirId?: string): void {
	events.fire({
		method: 'language/serverCapabilities', params: {
			...(dirId ? { dirId } : {}), server: language, languageIds: [language], features: [...baselineFeatures, ...(codeActions ? ['codeActions' as const] : []), ...(codeActionResolve ? ['codeActionResolve' as const] : [])],
			completionTriggerCharacters: [], onTypeFormattingTriggerCharacters: [], signatureHelpTriggerCharacters: [], signatureHelpRetriggerCharacters: [],
		}
	});
}

test('code actions and resolve follow negotiated capabilities and directory lifecycle', async () => {
	using languages = new LanguageFeaturesService();
	using workspace = new TestWorkspaceService({
		id: 'actions', folders: [
			{ id: 'one', name: 'one', uri: URI.file('/one'), index: 0 },
			{ id: 'two', name: 'two', uri: URI.file('/two'), index: 1 },
		]
	});
	const api = new FakeLanguageApi();
	const events = new FakeServerEvents();
	using providers = createProviders(languages, api, workspace, { events });
	using first = new TextModel('value', { resource: URI.file('/one/main.ts'), languageId: 'typescript' });
	using second = new TextModel('value', { resource: URI.file('/two/main.ts'), languageId: 'typescript' });
	const signal = CancellationToken.None;
	const context = { diagnostics: [] };
	await tick();
	assert.equal(languages.codeActionProvider.has(first), false);
	notifyCodeActions(events, 'typescript', true, false, 'one');
	notifyCodeActions(events, 'typescript', false, false, 'two');
	await tick();
	assert.equal(languages.codeActionProvider.has(first), true);
	assert.equal(languages.codeActionProvider.has(second), false);
	const provider = languages.codeActionProvider.ordered(first)[0]!;
	const actions = await provider.provideCodeActions(first, first.getFullModelRange(), context, signal);
	assert.ok(actions);
	const action = actions.actions[0]!;
	assert.equal(await provider.resolveCodeAction!(action, signal), action);
	assert.equal(api.resolvedCodeActions, 0);
	assert.deepEqual((await provider.provideCodeActions(second, second.getFullModelRange(), context, signal))?.actions, []);
	assert.equal(api.codeActionRequests.length, 1);
	notifyCodeActions(events, 'typescript', true, true, 'one');
	await tick();
	await languages.codeActionProvider.ordered(first)[0]!.resolveCodeAction!(action, signal);
	assert.equal(api.resolvedCodeActions, 1);
	actions.dispose();
	assert.equal(await provider.resolveCodeAction!(action, signal), action);
	assert.equal(api.resolvedCodeActions, 1);
	notifyCodeActions(events, 'typescript', false, false, 'one');
	assert.deepEqual((await provider.provideCodeActions(first, first.getFullModelRange(), context, signal))?.actions, []);
	assert.equal(await provider.resolveCodeAction!(action, signal), action);
	await tick();
	assert.equal(languages.codeActionProvider.has(first), false);
	assert.equal(api.codeActionRequests.length, 1);
	notifyCodeActions(events, 'typescript', true, true, 'one');
	await tick();
	events.fire({ method: 'language/serverState', params: { dirId: 'one', server: 'typescript', state: { type: 'starting' } } });
	await tick();
	assert.equal(languages.codeActionProvider.has(first), false);
});

test('code actions discard responses from retired capabilities and still report real failures', async () => {
	using languages = new LanguageFeaturesService();
	using workspace = new TestWorkspaceService({ id: 'actions', uri: URI.file('/project') });
	const api = new FakeLanguageApi();
	const events = new FakeServerEvents();
	using providers = createProviders(languages, api, workspace, { events });
	notifyCodeActions(events, 'typescript', true, true);
	await tick();
	using model = new TextModel('value', { resource: URI.file('/project/main.ts'), languageId: 'typescript' });
	const signal = CancellationToken.None;
	const request = { ...createLanguageFeatureRequest(model, model.getLanguageId(), signal), resource: model.uri, range: model.getFullModelRange(), diagnostics: [] };
	const provider = languages.codeActionProvider.ordered(model)[0]!;
	let release!: () => void;
	const blocked = new Promise<void>(resolve => { release = resolve; });
	const codeActions = api.codeActions.bind(api);
	api.codeActions = async params => { await blocked; return codeActions(params); };
	const pending = provider.provideCodeActions(request.model, request.range, request, signal);
	notifyCodeActions(events, 'typescript', false, false);
	release();
	assert.deepEqual((await pending)?.actions, []);
	notifyCodeActions(events, 'typescript', true, true);
	const error = new Error('real code action failure');
	api.codeActions = async () => { throw error; };
	await assert.rejects(async () => provider.provideCodeActions(request.model, request.range, request, signal), candidate => candidate === error);
});

test('App Server formatting providers preserve snapshot, options, range, and edits', async () => {
	using languages = new LanguageFeaturesService();
	using workspace = new TestWorkspaceService({ id: 'workspace', uri: URI.file('C:/project') });
	const api = new FakeLanguageApi();
	using providers = createProviders(languages, api, workspace);
	await tick();
	using model = new TextModel('value', { languageId: 'typescript', resource: URI.file('C:/project/main.ts') });
	const options = { tabSize: 4, insertSpaces: false, trimTrailingWhitespace: true };
	assert.deepEqual(languages.onTypeFormattingEditProvider.ordered(model), []);

	const documentEdits = await languages.documentFormattingEditProvider.ordered(model)[0]!.provideDocumentFormattingEdits(model, { tabSize: 2, insertSpaces: true }, CancellationToken.None);
	const rangeEdits = await languages.documentRangeFormattingEditProvider.ordered(model)[0]!.provideDocumentRangeFormattingEdits(model, new Range(1, 1, 1, 6), options, CancellationToken.None);

	assert.equal(api.documentFormattingRequests[0]!.document.path, 'main.ts');
	assert.deepEqual(api.documentFormattingRequests[0]!.options, { tabSize: 2, insertSpaces: true, trimTrailingWhitespace: null });
	assert.deepEqual(api.rangeFormattingRequests[0]!.range, DTO_RANGE);
	assert.deepEqual(api.rangeFormattingRequests[0]!.options, options);
	assert.equal(documentEdits?.[0]!.text, 'formatted');
	assert.equal(Range.lift(rangeEdits![0]!.range).getEndPosition().column, 6);
});

function notifyOnTypeFormatting(events: FakeServerEvents, characters: string[], dirId?: string): void {
	events.fire({
		method: 'language/serverCapabilities', params: {
			...(dirId ? { dirId } : {}), server: 'typescript', languageIds: ['typescript'], features: characters.length ? ['onTypeFormatting'] : [],
			completionTriggerCharacters: [], onTypeFormattingTriggerCharacters: characters, signatureHelpTriggerCharacters: [], signatureHelpRetriggerCharacters: [],
		}
	});
}

test('App Server on-type formatting forwards only negotiated characters, snapshot, UTF-16 position and options', async () => {
	using languages = new LanguageFeaturesService();
	using workspace = new TestWorkspaceService({ id: 'workspace', uri: URI.file('/project') });
	const api = new FakeLanguageApi();
	const events = new FakeServerEvents();
	using providers = createProviders(languages, api, workspace, { events });
	using model = new TextModel('🦀value;', { languageId: 'typescript', resource: URI.file('/project/main.ts') });
	await tick();
	assert.equal(languages.onTypeFormattingEditProvider.has(model), false);
	notifyOnTypeFormatting(events, [';', '\n']);
	await tick();
	const provider = languages.onTypeFormattingEditProvider.ordered(model)[0]!;
	assert.deepEqual(provider.autoFormatTriggerCharacters, [';', '\n']);
	const options = { tabSize: 2, insertSpaces: true, trimTrailingWhitespace: false };
	const result = await provider.provideOnTypeFormattingEdits(model, new Position(1, 9), ';', options, CancellationToken.None);
	assert.equal(result?.[0]?.text, 'formatted on type');
	assert.deepEqual(api.onTypeFormattingRequests[0], {
		document: { path: 'main.ts', languageId: 'typescript', revision: model.getVersionId(), text: '🦀value;' },
		position: { lineIndex: 0, columnIndex: 8 }, character: ';', options,
	});
	assert.deepEqual(await provider.provideOnTypeFormattingEdits(model, new Position(1, 9), '}', options, CancellationToken.None), []);
	assert.equal(api.onTypeFormattingRequests.length, 1);
	await provider.provideOnTypeFormattingEdits(model, new Position(1, 9), '\n', options, CancellationToken.None);
	assert.equal(api.onTypeFormattingRequests[1]!.character, '\n');
});

for (const invalidation of ['version', 'response revision', 'cancel', 'triggers', 'revoke', 'dispose'] as const) {
	test(`App Server on-type formatting discards late edits after ${invalidation}`, async () => {
		using languages = new LanguageFeaturesService();
		using workspace = new TestWorkspaceService({ id: 'workspace', uri: URI.file('/project') });
		const api = new FakeLanguageApi();
		const events = new FakeServerEvents();
		using providers = createProviders(languages, api, workspace, { events });
		using model = new TextModel('value', { languageId: 'typescript', resource: URI.file('/project/main.ts') });
		using cancellation = new CancellationTokenSource();
		notifyOnTypeFormatting(events, [';']);
		await tick();
		const provider = languages.onTypeFormattingEditProvider.ordered(model)[0]!;
		let release!: () => void;
		let signal: AbortSignal | undefined;
		const blocked = new Promise<void>(resolve => { release = resolve; });
		api.formatOnType = async (params, options) => {
			signal = options?.signal;
			await blocked;
			return { revision: params.document.revision + (invalidation === 'response revision' ? 1 : 0), edits: [{ range: DTO_RANGE, newText: 'late' }] };
		};
		const pending = provider.provideOnTypeFormattingEdits(model, new Position(1, 6), ';', { tabSize: 4, insertSpaces: true }, cancellation.token);
		assert.ok(signal);
		switch (invalidation) {
			case 'version': model.setValue('new input'); break;
			case 'response revision': break;
			case 'cancel': cancellation.cancel(); break;
			case 'triggers': notifyOnTypeFormatting(events, ['\n']); break;
			case 'revoke': notifyOnTypeFormatting(events, []); break;
			case 'dispose': model.dispose(); break;
		}
		if (['cancel', 'triggers', 'revoke'].includes(invalidation)) assert.equal(signal.aborted, true);
		release();
		assert.deepEqual(await pending, []);
		if (invalidation === 'revoke') {
			await tick();
			assert.equal(languages.onTypeFormattingEditProvider.has(model), false);
			assert.deepEqual(await provider.provideOnTypeFormattingEdits(model, new Position(1, 6), ';', { tabSize: 4, insertSpaces: true }, CancellationToken.None), []);
		}
	});
}

test('App Server on-type formatting keeps trigger characters local to each directory', async () => {
	using languages = new LanguageFeaturesService();
	using workspace = new TestWorkspaceService({
		id: 'team', folders: [
			{ id: 'one', name: 'one', uri: URI.file('/one'), index: 0 },
			{ id: 'two', name: 'two', uri: URI.file('/two'), index: 1 },
		]
	});
	const api = new FakeLanguageApi();
	const events = new FakeServerEvents();
	using providers = createProviders(languages, api, workspace, { events });
	notifyOnTypeFormatting(events, [';'], 'one');
	notifyOnTypeFormatting(events, ['\n'], 'two');
	await tick();
	using first = new TextModel('value', { languageId: 'typescript', resource: URI.file('/one/main.ts') });
	using second = new TextModel('value', { languageId: 'typescript', resource: URI.file('/two/main.ts') });
	const provider = languages.onTypeFormattingEditProvider.ordered(first)[0]!;
	assert.deepEqual(provider.autoFormatTriggerCharacters, [';']);
	assert.deepEqual(languages.onTypeFormattingEditProvider.ordered(second)[0]!.autoFormatTriggerCharacters, ['\n']);
	assert.deepEqual(await provider.provideOnTypeFormattingEdits(second, new Position(1, 6), ';', { tabSize: 4, insertSpaces: true }, CancellationToken.None), []);
	assert.equal(api.onTypeFormattingRequests.length, 0);
});

test('App Server range formatting discards a response after the model changes', async () => {
	using languages = new LanguageFeaturesService();
	using workspace = new TestWorkspaceService({ id: 'workspace', uri: URI.file('/project') });
	const api = new FakeLanguageApi();
	let release!: () => void;
	const pending = new Promise<void>(resolve => { release = resolve; });
	api.formatRange = async params => {
		await pending;
		return { revision: params.document.revision, edits: [{ range: DTO_RANGE, newText: 'formatted' }] };
	};
	using providers = createProviders(languages, api, workspace);
	await tick();
	using model = new TextModel('value', { languageId: 'typescript', resource: URI.file('/project/main.ts') });
	const result = languages.documentRangeFormattingEditProvider.ordered(model)[0]!.provideDocumentRangeFormattingEdits(model, new Range(1, 1, 1, 6), { tabSize: 4, insertSpaces: true }, CancellationToken.None);
	model.setValue('changed');
	release();
	assert.deepEqual(await result, []);
});

test('App Server language providers do not send documents above their transport limit', async () => {
	using languages = new LanguageFeaturesService();
	using workspace = new TestWorkspaceService({ id: 'workspace', uri: URI.file('C:/project') });
	const api = new FakeLanguageApi();
	using providers = createProviders(languages, api, workspace);
	await tick();
	const source = URI.file('C:/project/large.ts');
	using model = new TextModel('界'.repeat(Math.ceil((10 * 1024 * 1024 + 1) / 3)), { languageId: 'typescript', resource: source });

	assert.deepEqual(await definition(languages, model, source, new Position((0) + 1, (0) + 1)), []);
	assert.equal(api.locationRequests.length, 0);
});

test('App Server language providers register only while directory permissions allow execution', async () => {
	using languages = new LanguageFeaturesService();
	using workspace = new TestWorkspaceService({ id: 'workspace', uri: URI.file('C:/project') });
	const api = new FakeLanguageApi();
	const events = new FakeServerEvents();
	using permissions = new FakeWorkspaceTrustService([]);
	using providers = createProviders(languages, api, workspace, { workspaceTrust: permissions, events });
	await tick();
	const source = URI.file('C:/project/main.ts');
	using model = new TextModel('value', { languageId: 'typescript', resource: source });

	await tick();
	assert.deepEqual(languages.definitionProvider.ordered(model), []);
	assert.equal(api.locationRequests.length, 0);

	permissions.value = ['executeCommands', 'useLanguageServices'];
	permissions.notify();
	await tick();
	assert.equal((await definition(languages, model, source, new Position((0) + 1, (2) + 1))).length, 1);
	assert.equal(api.locationRequests.length, 1);

	permissions.value = [];
	permissions.notify();
	await tick();
	assert.deepEqual(languages.definitionProvider.ordered(model), []);
	assert.equal(api.locationRequests.length, 1);
});

class FakeServerEvents implements IServerEventApi {
	declare readonly _serviceBrand: undefined;
	readonly capabilityNotifications: Extract<ServerNotification, { method: 'language/serverCapabilities'; }>['params'][] = [];
	private listener: ((event: ServerNotification) => void) | undefined;
	subscribe(listener: (event: ServerNotification) => void) { this.listener = listener; return { dispose: () => { this.listener = undefined; } }; }
	fire(event: ServerNotification): void { if (event.method === 'language/serverCapabilities') this.capabilityNotifications.push(event.params); this.listener?.(event); }
}

test('duplicate capability notifications do not rediscover servers or invalidate editor features', async () => {
	using languages = new LanguageFeaturesService();
	using workspace = new TestWorkspaceService({ id: 'workspace', uri: URI.file('/project') });
	const api = new FakeLanguageApi();
	const events = new FakeServerEvents();
	using providers = createProviders(languages, api, workspace, { events });
	using model = new TextModel('fn main() {}', { languageId: 'rust', resource: URI.file('/project/main.rs') });
	await tick();
	const provider = languages.hoverProvider.ordered(model)[0]!;
	const capabilities = events.capabilityNotifications.find(value => value.languageIds.includes('rust'))!;
	let discoveries = 0, invalidations = 0;
	api.onServers = () => { discoveries++; };
	using registration = languages.inlayHintsProvider.onDidChange(() => { invalidations++; });
	for (let index = 0; index < 5; index++) {
		events.fire({ method: 'language/serverCapabilities', params: structuredClone(capabilities) });
		await tick();
	}
	assert.equal(discoveries, 0, 'identical capabilities do not require another server discovery');
	assert.equal(invalidations, 0, 'unchanged capabilities must not restart editor feature requests');
	assert.equal(languages.hoverProvider.ordered(model)[0], provider);
});

test('unrelated profile changes preserve language provider registrations', async () => {
	using languages = new LanguageFeaturesService();
	using workspace = new TestWorkspaceService({ id: 'workspace', uri: URI.file('/project') });
	const api = new FakeLanguageApi();
	const events = new FakeServerEvents();
	using providers = createProviders(languages, api, workspace, { events });
	using model = new TextModel('fn main() {}', { languageId: 'rust', resource: URI.file('/project/main.rs') });
	await tick();
	const provider = languages.hoverProvider.ordered(model)[0]!;
	let discoveries = 0, invalidations = 0;
	api.onServers = () => { discoveries++; };
	using registration = languages.inlayHintsProvider.onDidChange(() => { invalidations++; });
	for (let revision = 1; revision <= 5; revision++) {
		events.fire({ method: 'config/changed', params: { revision, generation: revision } });
		await tick();
	}
	assert.equal(discoveries, 5, 'profile updates still discover changed server routes');
	assert.equal(invalidations, 0, 'unchanged routes and capabilities retain editor registrations');
	assert.equal(languages.hoverProvider.ordered(model)[0], provider);
	const signal = CancellationToken.None;
	const hover = await provider.provideHover(model, new Position(1, 4), signal);
	assert.ok(hover);
	assert.equal(api.hoverRequests.length, 1, 'the retained provider still executes semantic requests');
});

test('extension directory changes retain negotiated providers for unchanged language servers', async () => {
	using languages = new LanguageFeaturesService();
	using workspace = new TestWorkspaceService({ id: 'workspace', uri: URI.file('/project') });
	const api = new FakeLanguageApi();
	const events = new FakeServerEvents();
	using providers = createProviders(languages, api, workspace, { events });
	using model = new TextModel('value', { languageId: 'rust', resource: URI.file('/project/main.rs') });
	await tick();
	const provider = languages.definitionProvider.ordered(model)[0]!;
	api.negotiateCapabilities = false;
	for (let generation = 2; generation <= 4; generation++) {
		events.fire({ method: 'extensions/changed', params: { instanceId: 'catalog', generation } });
		await tick();
		assert.strictEqual(languages.definitionProvider.ordered(model)[0], provider);
	}
	assert.equal((await definition(languages, model, model.uri, new Position(1, 2))).length, 1);
	assert.equal(api.locationRequests.length, 1, 'a running server needs no second capability handshake');
});

for (const change of ['removed', 'replaced'] as const) {
	test(`extension directory changes retire a ${change} server and its retained adapters`, async () => {
		using languages = new LanguageFeaturesService();
		using workspace = new TestWorkspaceService({ id: 'workspace', uri: URI.file('/project') });
		const api = new FakeLanguageApi();
		const events = new FakeServerEvents();
		using providers = createProviders(languages, api, workspace, { events });
		using model = new TextModel('value', { languageId: 'rust', resource: URI.file('/project/main.rs') });
		await tick();
		const provider = languages.hoverProvider.ordered(model)[0]!;
		api.negotiateCapabilities = false;
		api.availableServers = change === 'removed' ? [] : [{ id: 'replacement', languageIds: ['rust'] }];
		events.fire({ method: 'extensions/changed', params: { instanceId: 'catalog', generation: 2 } });
		await tick();
		assert.equal(languages.definitionProvider.has(model), false);
		const signal = CancellationToken.None;
		assert.equal(await provider.provideHover(model, new Position(1, 2), signal), undefined);
		assert.equal(api.hoverRequests.length, 0);
	});
}

test('a restarted server replaces its providers even when its capabilities are unchanged', async () => {
	using languages = new LanguageFeaturesService();
	using workspace = new TestWorkspaceService({ id: 'workspace', uri: URI.file('/project') });
	const api = new FakeLanguageApi();
	const events = new FakeServerEvents();
	using providers = createProviders(languages, api, workspace, { events });
	using model = new TextModel('fn main() {}', { languageId: 'rust', resource: URI.file('/project/main.rs') });
	await tick();
	const provider = languages.hoverProvider.ordered(model)[0]!;
	const capabilities = events.capabilityNotifications.find(value => value.languageIds.includes('rust'))!;
	events.fire({ method: 'language/serverState', params: { server: capabilities.server, state: { type: 'starting' } } });
	await tick();
	assert.equal(languages.hoverProvider.has(model), false, 'the old incarnation is withdrawn');
	events.fire({ method: 'language/serverCapabilities', params: structuredClone(capabilities) });
	await tick();
	assert.ok(languages.hoverProvider.has(model));
	assert.notEqual(languages.hoverProvider.ordered(model)[0], provider, 'equal capabilities cannot revive the retired registration');
});

test('idle release keeps demand providers available while explicit stop withdraws them', async () => {
	using languages = new LanguageFeaturesService();
	using workspace = new TestWorkspaceService({ id: 'workspace', uri: URI.file('/project') });
	const api = new FakeLanguageApi();
	const events = new FakeServerEvents();
	using providers = createProviders(languages, api, workspace, { events });
	using model = new TextModel('fn main() {}', { languageId: 'rust', resource: URI.file('/project/main.rs') });
	await tick();
	assert.equal(languages.hoverProvider.has(model), true);
	api.negotiateCapabilities = false;
	events.fire({ method: 'language/serverState', params: { server: 'rust', state: { type: 'idle' } } });
	await tick();
	assert.equal(languages.hoverProvider.has(model), true);
	events.fire({ method: 'language/serverState', params: { server: 'rust', state: { type: 'stopped' } } });
	await tick();
	assert.equal(languages.hoverProvider.has(model), false);
});

test('Desktop providers discover custom routes and retire disabled routes after a profile change', async () => {
	using languages = new LanguageFeaturesService();
	using workspace = new TestWorkspaceService({ id: 'workspace', uri: URI.file('/project') });
	using trust = new FakeWorkspaceTrustService(['executeCommands', 'useLanguageServices']);
	const api = new FakeLanguageApi();
	api.availableServers = [];
	const events = new FakeServerEvents();
	using providers = createProviders(languages, api, workspace, { workspaceTrust: trust, events });
	using model = new TextModel('value', { languageId: 'python', resource: URI.file('/project/main.py') });
	await tick();
	assert.equal(languages.hoverProvider.ordered(model).length, 0);
	api.availableServers = [{ id: 'custom-python', languageIds: ['python'] }];
	events.fire({ method: 'config/changed', params: { revision: 1, generation: 1 } });
	await tick();
	assert.equal(languages.hoverProvider.ordered(model).length, 1);
	api.availableServers = [];
	events.fire({ method: 'config/changed', params: { revision: 2, generation: 2 } });
	await tick();
	assert.equal(languages.hoverProvider.ordered(model).length, 0);
});

class FakeWorkspaceTrustService extends TestWorkspaceTrustManagementService {
	private readonly change = this._register(new Emitter<void>());
	override readonly onDidChangeTrustedFolders = this.change.event;
	constructor(public value: readonly WorkspaceTrustPermission[]) { super(); }
	override async getUriTrustInfo(uri: URI) { return { uri, trusted: false, permissions: this.value }; }
	override async getWorkspaceTrustInfo() { return undefined; }
	notify() { this.change.fire(); }
}

async function tick(): Promise<void> { await new Promise(resolve => setTimeout(resolve, 0)); }

class FakeLanguageApi implements ILanguageApi {
	negotiateCapabilities = true;
	onServers: (params: Parameters<ILanguageApi['servers']>[0]) => void = () => { };
	async save(_params: Parameters<ILanguageApi['save']>[0]): Promise<void> { }

	availableServers = [
		{ id: 'typescript', languageIds: ['typescript', 'typescriptreact', 'javascript', 'javascriptreact'] },
		{ id: 'rust', languageIds: ['rust'] },
		{ id: 'json', languageIds: ['json', 'jsonc'] },
		{ id: 'shell', languageIds: ['shellscript'] },
	];
	async servers(params: Parameters<ILanguageApi['servers']>[0]): ReturnType<ILanguageApi['servers']> { this.onServers(params); return { servers: this.availableServers }; }

	readonly locationRequests: Parameters<ILanguageApi['locations']>[0][] = [];
	readonly codeActionRequests: Parameters<ILanguageApi['codeActions']>[0][] = [];
	resolvedCodeActions = 0;
	readonly workspaceSymbolLanguages: string[] = [];
	readonly hoverRequests: Parameters<ILanguageApi['hover']>[0][] = [];
	readonly completionRequests: Parameters<ILanguageApi['completions']>[0][] = [];
	readonly executeCommandRequests: Parameters<ILanguageApi['executeCommand']>[0][] = [];
	readonly documentFormattingRequests: Parameters<ILanguageApi['formatDocument']>[0][] = [];
	readonly onTypeFormattingRequests: Parameters<ILanguageApi['formatOnType']>[0][] = [];
	readonly rangeFormattingRequests: Parameters<ILanguageApi['formatRange']>[0][] = [];
	readonly signatureHelpRequests: Parameters<ILanguageApi['signatureHelp']>[0][] = [];
	readonly documentColorRequests: Parameters<ILanguageApi['documentColors']>[0][] = [];
	readonly colorPresentationRequests: Parameters<ILanguageApi['colorPresentations']>[0][] = [];
	documentColorsError: Error | undefined;

	async synchronizeEdits(_params: Parameters<ILanguageApi['synchronizeEdits']>[0]) { return { applied: false }; }
	async synchronize(): Promise<void> { }
	async close(): Promise<void> { }

	async hover(params: Parameters<ILanguageApi['hover']>[0], _options?: Parameters<ILanguageApi['hover']>[1]): ReturnType<ILanguageApi['hover']> {
		this.hoverRequests.push(params);
		return { revision: params.document.revision, contents: 'hover docs', range: DTO_RANGE };
	}

	async completions(params: Parameters<ILanguageApi['completions']>[0]): ReturnType<ILanguageApi['completions']> {
		this.completionRequests.push(params);
		return { revision: params.document.revision, isIncomplete: false, canResolve: true, items: [{ label: 'println!', kind: 'function', detail: 'macro', documentation: 'Prints text', filterText: null, sortText: '0', preselect: true, commitCharacters: ['('], insertTextFormat: 'snippet', range: { start: { lineIndex: 0, columnIndex: 0 }, end: { lineIndex: 0, columnIndex: 3 } }, insertText: 'println!($0)', additionalTextEdits: [], command: { id: 'rust-analyzer.runSingle', title: 'Run', arguments: [{ runnable: 1 }] }, providerData: { label: 'println!' } }] };
	}

	async resolveCompletion(params: Parameters<ILanguageApi['resolveCompletion']>[0]): ReturnType<ILanguageApi['resolveCompletion']> { return { revision: params.document.revision, detail: 'resolved macro', documentation: 'Resolved completion docs' }; }
	async executeCommand(params: Parameters<ILanguageApi['executeCommand']>[0]): Promise<void> { this.executeCommandRequests.push(params); }
	async documentDiagnostics(params: Parameters<ILanguageApi['documentDiagnostics']>[0]): ReturnType<ILanguageApi['documentDiagnostics']> { return { revision: params.document.revision, kind: 'unchanged', diagnostics: [] }; }
	async directoryDiagnostics(): ReturnType<ILanguageApi['directoryDiagnostics']> { return { supported: false, snapshots: [] }; }

	async formatDocument(params: Parameters<ILanguageApi['formatDocument']>[0]): ReturnType<ILanguageApi['formatDocument']> {
		this.documentFormattingRequests.push(params);
		return { revision: params.document.revision, edits: [{ range: DTO_RANGE, newText: 'formatted' }] };
	}

	async formatOnType(params: Parameters<ILanguageApi['formatOnType']>[0], _options?: Parameters<ILanguageApi['formatOnType']>[1]): ReturnType<ILanguageApi['formatOnType']> {
		this.onTypeFormattingRequests.push(params);
		return { revision: params.document.revision, edits: [{ range: DTO_RANGE, newText: 'formatted on type' }] };
	}

	async formatRange(params: Parameters<ILanguageApi['formatRange']>[0]): ReturnType<ILanguageApi['formatRange']> {
		this.rangeFormattingRequests.push(params);
		return { revision: params.document.revision, edits: [{ range: DTO_RANGE, newText: 'formatted range' }] };
	}

	async signatureHelp(params: Parameters<ILanguageApi['signatureHelp']>[0]): ReturnType<ILanguageApi['signatureHelp']> {
		this.signatureHelpRequests.push(params);
		return { revision: params.document.revision, activeSignature: 0, signatures: [{ label: 'call(name, value)', documentation: 'Calls it', activeParameter: 1, parameters: [{ label: 'name', documentation: null }, { label: 'value', documentation: 'The value' }] }] };
	}

	async inlayHints(params: Parameters<ILanguageApi['inlayHints']>[0]): ReturnType<ILanguageApi['inlayHints']> {
		return { revision: params.document.revision, hints: [{ position: { lineIndex: 0, columnIndex: 3 }, label: ': &str', kind: 'type', tooltip: 'inferred', paddingLeft: true, paddingRight: false }] };
	}
	async linkedEditingRanges(params: Parameters<ILanguageApi['linkedEditingRanges']>[0]): ReturnType<ILanguageApi['linkedEditingRanges']> {
		return { revision: params.document.revision, ranges: [DTO_RANGE, { start: { lineIndex: 0, columnIndex: 8 }, end: { lineIndex: 0, columnIndex: 13 } }], wordPattern: '[A-Za-z]+' };
	}
	async semanticTokens(params: Parameters<ILanguageApi['semanticTokens']>[0]): ReturnType<ILanguageApi['semanticTokens']> {
		return { revision: params.document.revision, resultId: '1', tokens: [] };
	}
	async documentSymbols(params: Parameters<ILanguageApi['documentSymbols']>[0]): ReturnType<ILanguageApi['documentSymbols']> { return { revision: params.document.revision, symbols: [] }; }
	async codeLenses(params: Parameters<ILanguageApi['codeLenses']>[0]): ReturnType<ILanguageApi['codeLenses']> { return { revision: params.document.revision, lenses: [] }; }
	async resolveCodeLens(params: Parameters<ILanguageApi['resolveCodeLens']>[0]): ReturnType<ILanguageApi['resolveCodeLens']> { return { revision: params.document.revision, lenses: [params.lens] }; }
	async documentLinks(params: Parameters<ILanguageApi['documentLinks']>[0]): ReturnType<ILanguageApi['documentLinks']> { return { revision: params.document.revision, links: [] }; }
	async resolveDocumentLink(params: Parameters<ILanguageApi['resolveDocumentLink']>[0]): ReturnType<ILanguageApi['resolveDocumentLink']> { return { revision: params.document.revision, links: [params.link] }; }
	async documentColors(params: Parameters<ILanguageApi['documentColors']>[0]): ReturnType<ILanguageApi['documentColors']> {
		this.documentColorRequests.push(params);
		if (this.documentColorsError) throw this.documentColorsError;
		return { revision: params.document.revision, colors: [{ range: DTO_RANGE, color: { red: 255, green: 128, blue: 0, alpha: 255 } }] };
	}
	async colorPresentations(params: Parameters<ILanguageApi['colorPresentations']>[0]): ReturnType<ILanguageApi['colorPresentations']> {
		this.colorPresentationRequests.push(params);
		return { revision: params.document.revision, presentations: [] };
	}
	async foldingRanges(params: Parameters<ILanguageApi['foldingRanges']>[0]): ReturnType<ILanguageApi['foldingRanges']> { return { revision: params.document.revision, ranges: [] }; }

	async locations(params: Parameters<ILanguageApi['locations']>[0]): ReturnType<ILanguageApi['locations']> {
		this.locationRequests.push(params);
		return { revision: params.document.revision, locations: [{ path: 'src/with space.ts', range: DTO_RANGE, selectionRange: DTO_RANGE }] };
	}

	async hierarchy(params: Parameters<ILanguageApi['hierarchy']>[0]): ReturnType<ILanguageApi['hierarchy']> {
		return { revision: params.document.revision, entries: [] };
	}

	async directorySymbols(params: Parameters<ILanguageApi['directorySymbols']>[0]): ReturnType<ILanguageApi['directorySymbols']> {
		this.workspaceSymbolLanguages.push(params.languageId);
		return { symbols: [{ name: 'answer', symbolKind: 12, containerName: 'demo', path: 'src/with space.ts', range: DTO_RANGE }] };
	}

	async prepareRename(): ReturnType<ILanguageApi['prepareRename']> {
		return { preparation: { range: DTO_RANGE, placeholder: 'value' } };
	}

	async rename(): ReturnType<ILanguageApi['rename']> {
		return {
			entries: [
				{ kind: 'create', path: 'created.ts', existing: 'error' },
				{ kind: 'textDocument', document: { path: 'main.ts', expectedText: 'value', edits: [{ range: DTO_RANGE, newText: 'renamed' }] } },
			]
		};
	}

	async codeActions(params: Parameters<ILanguageApi['codeActions']>[0]): ReturnType<ILanguageApi['codeActions']> {
		this.codeActionRequests.push(params);
		return { actions: [{ title: 'Move file', kind: 'refactor.move', isPreferred: true, disabledReason: null, edit: { entries: [{ kind: 'rename', source: 'main.ts', target: 'moved.ts', existing: 'error' }] }, providerData: { id: 1 } }] };
	}

	async resolveCodeAction(): ReturnType<ILanguageApi['resolveCodeAction']> {
		this.resolvedCodeActions += 1;
		return { title: 'Resolved', kind: null, isPreferred: false, disabledReason: null, edit: null, providerData: null };
	}
}

test('installed language servers register new languages and uninstall removes their providers', async () => {
	using languages = new LanguageFeaturesService();
	using workspace = new TestWorkspaceService({ id: 'workspace', uri: URI.file('/project') });
	const api = new FakeLanguageApi();
	api.availableServers = [];
	const events = new FakeServerEvents();
	using providers = createProviders(languages, api, workspace, { events });
	const resource = URI.file('/project/main.py');
	using model = new TextModel('value', { languageId: 'python', resource });
	await tick();
	assert.deepEqual(languages.definitionProvider.ordered(model), []);

	api.availableServers = [{ id: 'pyright', languageIds: ['python'] }];
	events.fire({ method: 'extensions/changed', params: { instanceId: 'test', generation: 2 } });
	await tick();
	assert.equal((await definition(languages, model, resource, new Position(1, 2))).length, 1);
	assert.equal(api.locationRequests[0]!.document.languageId, 'python');

	api.availableServers = [];
	events.fire({ method: 'extensions/changed', params: { instanceId: 'test', generation: 3 } });
	await tick();
	assert.deepEqual(languages.definitionProvider.ordered(model), []);
	assert.equal(api.locationRequests.length, 1);
});


test('Workspace language providers leave committed Git snapshots to editor providers', async () => {
	using languages = new LanguageFeaturesService();
	using workspace = new TestWorkspaceService({ id: 'workspace', uri: URI.file('/project') });
	const api = new FakeLanguageApi();
	using providers = createProviders(languages, api, workspace);
	await tick();
	using working = new TextModel('value', { languageId: 'rust', resource: URI.file('/project/main.rs') });
	using history = new TextModel('committed value', { languageId: 'rust', resource: URI.parse('git:/repo/commit/main.rs') });
	for (const registry of [languages.definitionProvider, languages.hoverProvider, languages.inlayHintsProvider, languages.documentSemanticTokensProvider, languages.codeLensProvider, languages.linkProvider, languages.foldingRangeProvider]) {
		assert.equal(registry.has(working), true);
		assert.equal(registry.has(history), false);
	}
	await definition(languages, working, working.uri, new Position(1, 1));
	assert.equal(api.locationRequests.length, 1);
	assert.equal(api.locationRequests[0]!.document.path, 'main.rs');
});

test('negotiated triggers replace registrations and dynamic removal drops obsolete characters', async () => {
	using languages = new LanguageFeaturesService();
	using workspace = new TestWorkspaceService({ id: 'triggers', uri: URI.file('/project') });
	const events = new FakeServerEvents();
	using providers = createProviders(languages, new FakeLanguageApi(), workspace, { events });
	await tick();
	const notify = (completionTriggerCharacters: string[], signatureHelpTriggerCharacters: string[], signatureHelpRetriggerCharacters: string[]) => events.fire({
		method: 'language/serverCapabilities', params: { server: 'rust', languageIds: ['rust'], features: [...baselineFeatures], completionTriggerCharacters, onTypeFormattingTriggerCharacters: [], signatureHelpTriggerCharacters, signatureHelpRetriggerCharacters },
	});
	notify(['\\', '='], ['['], [']']);
	await tick();
	assert.deepEqual(languages.completionProvider.getProvider('ash.appServer.completions')!.triggerCharacters, ['\\', '=']);
	using model = new TextModel('value', { languageId: 'rust', resource: URI.file('/project/main.rs') });
	const signature = languages.signatureHelpProvider.ordered(model)[0]!;
	assert.deepEqual(signature.signatureHelpTriggerCharacters, ['[']);
	assert.deepEqual(signature.signatureHelpRetriggerCharacters, [']']);
	events.fire({ method: 'config/changed', params: { revision: 2, generation: 2 } });
	await tick();
	assert.deepEqual(languages.completionProvider.getProvider('ash.appServer.completions')!.triggerCharacters, ['\\', '=']);
	notify(['='], [], []);
	await tick();
	assert.deepEqual(languages.completionProvider.getProvider('ash.appServer.completions')!.triggerCharacters, ['=']);
	assert.deepEqual(languages.signatureHelpProvider.ordered(model)[0]!.signatureHelpTriggerCharacters, []);
	events.fire({ method: 'language/serverState', params: { server: 'rust', state: { type: 'backingOff', attempt: 1, retryAfterMillis: 10 } } });
	await tick();
	assert.deepEqual(languages.completionProvider.getProvider('ash.appServer.completions')!.triggerCharacters, []);
});

test('document colors require negotiated support in the exact directory and retire with the server', async () => {
	using languages = new LanguageFeaturesService();
	using workspace = new TestWorkspaceService({
		id: 'colors', folders: [
			{ id: 'first', name: 'first', uri: URI.file('/first'), index: 0 },
			{ id: 'second', name: 'second', uri: URI.file('/second'), index: 1 },
		]
	});
	const events = new FakeServerEvents();
	const api = new FakeLanguageApi();
	using providers = createProviders(languages, api, workspace, { events });
	using first = new TextModel('paint', { languageId: 'rust', resource: URI.file('/first/main.rs') });
	using second = new TextModel('paint', { languageId: 'rust', resource: URI.file('/second/main.rs') });
	using history = new TextModel('paint', { languageId: 'rust', resource: URI.parse('git:/first/main.rs') });
	const signal = CancellationToken.None;
	const request = (model: TextModel) => ({ ...createLanguageFeatureRequest(model, model.getLanguageId(), signal), resource: model.uri });
	const notify = (dirId: string, documentColors: boolean) => events.fire({
		method: 'language/serverCapabilities', params: {
			dirId, server: 'rust', languageIds: ['rust'], features: documentColors ? ['documentColors'] : [],
			completionTriggerCharacters: [], onTypeFormattingTriggerCharacters: [], signatureHelpTriggerCharacters: [], signatureHelpRetriggerCharacters: [],
		}
	});
	await tick();
	assert.equal(languages.colorProvider.has(first), false, 'configuration is not a negotiated capability');
	notify('second', false);
	notify('first', true);
	await tick();
	assert.equal(languages.colorProvider.has(first), true);
	assert.equal(languages.colorProvider.has(second), false);
	assert.equal(languages.colorProvider.has(history), false);
	const provider = languages.colorProvider.ordered(first)[0]!;
	const colors = await provider.provideDocumentColors(request(first).model, signal);
	assert.deepEqual(colors, [{ range: new Range(1, 1, 1, 6), color: { red: 1, green: 128 / 255, blue: 0, alpha: 1 } }]);
	await provider.provideColorPresentations(request(first).model, { color: colors![0]!.color, range: new Range(1, 1, 1, 2) }, signal);
	assert.equal(api.documentColorRequests[0]!.document.dirId, 'first');
	assert.equal(api.colorPresentationRequests.length, 1);
	assert.deepEqual(await provider.provideDocumentColors(request(second).model, signal), []);
	assert.equal(api.documentColorRequests.length, 1, 'another directory must not reach the RPC');
	notify('first', false);
	assert.deepEqual(await provider.provideDocumentColors(request(first).model, signal), [], 'revocation also applies to retained adapters before refresh');
	assert.deepEqual(await provider.provideColorPresentations(request(first).model, { color: colors![0]!.color, range: new Range(1, 1, 1, 2) }, signal), []);
	await tick();
	assert.equal(languages.colorProvider.has(first), false);
	notify('first', true);
	await tick();
	events.fire({ method: 'language/serverState', params: { dirId: 'first', server: 'rust', state: { type: 'backingOff', attempt: 1, retryAfterMillis: 10 } } });
	await tick();
	assert.equal(languages.colorProvider.has(first), false);
	events.fire({ method: 'language/serverState', params: { dirId: 'first', server: 'rust', state: { type: 'ready' } } });
	await tick();
	assert.equal(languages.colorProvider.has(first), false, 'restart needs a fresh capability snapshot');
	notify('first', true);
	await tick();
	assert.equal(languages.colorProvider.has(first), true);
	providers.dispose();
	assert.equal(languages.colorProvider.has(first), false);
	assert.deepEqual(await provider.provideDocumentColors(request(first).model, signal), []);
	assert.equal(api.documentColorRequests.length, 1);
	assert.equal(api.colorPresentationRequests.length, 1);
});

test('a negotiated color provider preserves real language request errors', async () => {
	using languages = new LanguageFeaturesService();
	using workspace = new TestWorkspaceService({ id: 'colors', uri: URI.file('/project') });
	const events = new FakeServerEvents();
	const api = new FakeLanguageApi();
	using providers = createProviders(languages, api, workspace, { events });
	events.fire({ method: 'language/serverCapabilities', params: { server: 'rust', languageIds: ['rust'], features: ['documentColors'], completionTriggerCharacters: [], onTypeFormattingTriggerCharacters: [], signatureHelpTriggerCharacters: [], signatureHelpRetriggerCharacters: [] } });
	await tick();
	using model = new TextModel('paint', { languageId: 'rust', resource: URI.file('/project/main.rs') });
	const signal = CancellationToken.None;
	api.documentColorsError = new Error('LanguageRequestFailed');
	await assert.rejects(async () => languages.colorProvider.ordered(model)[0]!.provideDocumentColors(model, signal), api.documentColorsError);
});


test('cross-file rename preserves its request baseline so bulk edit rejects a newer dirty target', async () => {
	using languages = new LanguageFeaturesService();
	using workspace = new TestWorkspaceService({ id: 'workspace', uri: URI.file('/workspace') });
	const api = new FakeLanguageApi();
	const events = new FakeServerEvents();
	using providers = createProviders(languages, api, workspace, { events });
	notifyFeatures(events, ['rename']);
	await tick();
	const source = URI.file('/workspace/main.ts');
	const target = URI.file('/workspace/target.ts');
	const original = '/*🦀*/ fn target() {}';
	const changed = `xxx ${original}`;
	using fixture = new BulkEditTestServices([[source, 'target()'], [target, original]]);
	using reference = await fixture.models.acquire({ resource: target }, new AbortController().signal);
	reference.model.setValue(changed);
	using model = new TextModel('target()', { languageId: 'typescript', resource: source });
	api.rename = async () => ({
		entries: [{
			kind: 'textDocument', document: {
				path: 'target.ts', expectedText: original,
				edits: [{ range: { start: { lineIndex: 0, columnIndex: 10 }, end: { lineIndex: 0, columnIndex: 16 } }, newText: 'renamed' }]
			}
		}]
	});
	const signal = CancellationToken.None;
	const provider = languages.renameProvider.ordered(model)[0]!;
	const edit = await provider.provideRenameEdits(model, new Position(1, 1), 'renamed', signal);
	assert.ok(edit);
	assert.ok('textEdit' in edit.edits[0]!);
	assert.ok(edit);
	assert.equal(edit.edits[0]!.expectedText, original);
	await assert.rejects(fixture.service.apply(edit), /stale/u);
	assert.equal(reference.model.getText(), changed);
	assert.equal(model.getText(), 'target()');
	assert.deepEqual(fixture.store.saved, []);
});
