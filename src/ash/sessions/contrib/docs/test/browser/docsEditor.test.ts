import { IDocsService } from '../../common/docsService.js';
import { IDocumentConnection, DocumentConnection, documentConnectorAction } from '../../browser/documentConnection.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { INativeHostService } from '../../../../../workbench/common/services.js';
import { IExtensionManagementService, type ExtensionsInstalledPackage } from '../../../../../platform/extensionManagement/common/extensionManagementService.js';
import { IConnectorService, type DocumentProviderRequest } from '../../../../../platform/connectors/common/connectorService.js';
import { createTestDocsService } from '../../../../test/common/testArtifactCatalogService.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IUserDataProfileService } from '../../../../../workbench/services/userDataProfile/common/userDataProfile.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { JSDOM } from 'jsdom';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Event } from '../../../../../base/common/event.js';
import { Disposable, DisposableStore } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { ICodeEditorService } from '../../../../../editor/browser/services/codeEditorService.js';
import { OpenerService } from '../../../../../editor/browser/services/openerService.js';
import { ContextKeyService, IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IEditorPart } from '../../../../../workbench/browser/parts/editor/editorPart.js';
import type { IResourceEditorInput } from '../../../../../workbench/common/editor.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { IFileDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IFileTextModelService } from '../../../../../workbench/services/textmodelResolver/common/textModelResourceService.js';
import type { ITextResourceEditorInput } from '../../../../../platform/editor/common/editor.js';
import { WorkbenchContributionsRegistry, WorkbenchPhase } from '../../../../../workbench/common/contributions.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IViewsService } from '../../../../../workbench/services/views/common/viewsService.js';
import { IAgentWindowService, type IAgentWindowEntry } from '../../../../services/agentWindow/common/agentWindowService.js';
import { TestConfigurationService } from '../../../../../workbench/services/configuration/test/common/testServices.js';
import { BrowserStorageService } from '../../../../../workbench/services/storage/browser/storageService.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { EditorPanes } from '../../../../../workbench/browser/editor.js';
import { DOCX_EDITOR_ID, DOCS_ARKDOWN_EDITOR_ID, DOCS_DEFAULT_MODE_SETTING } from '../../common/docs.js';
import { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ISessionsService } from '../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { readArtifactSessionBindings } from '../../../../common/artifactSessionBinding.js';
import { createDocsOpener, newDocsResource, restoredDocsResource } from '../../browser/documentActions.js';
import { createArkdownDocsInput } from '../../browser/docsEditorInput.js';
import { AgentWindowModeContext } from '../../../../common/contextkeys.js';
import { IArtifactCatalogService } from '../../../../../workbench/services/artifactCatalog/common/artifactCatalogService.js';
import { IWorkingCopyBackupService, InMemoryWorkingCopyBackupService } from '../../../../../workbench/services/workingCopy/common/workingCopyBackupService.js';
import { IWorkingCopyService } from '../../../../../workbench/services/workingCopy/common/workingCopyService.js';
import { IWorkingCopyEditorService, WorkingCopyEditorService } from '../../../../../workbench/services/workingCopy/common/workingCopyEditorService.js';
import { IWorkingCopyBackupRestorer, WorkingCopyBackupRestorer } from '../../../../../workbench/services/workingCopy/common/workingCopyBackupTracker.js';
import { TestUriIdentityServices } from '../../../../../platform/uriIdentity/test/common/uriIdentityTestServices.js';
import { ILifecycleService } from '../../../../../workbench/services/lifecycle/common/lifecycle.js';
import { ILogService, NullLoggerService } from '../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { isRetainedDocsInput } from '../../browser/docsArtifactCatalog.js';

const browser = new JSDOM('<!doctype html><body></body>', { url: 'https://docs.test' });
for (const [key, value] of Object.entries({ window: browser.window, document: browser.window.document, HTMLElement: browser.window.HTMLElement, Node: browser.window.Node })) {
	Object.defineProperty(globalThis, key, { configurable: true, value });
}
await import('../../browser/docs.contribution.js');


function draftPersistence(services: InstantiationService, previous: Partial<IFileService> = {}, backups?: IWorkingCopyBackupService): Map<string, string> {
	const contents = new Map<string, string>();
	services.registerInstance(IUserDataProfileService, { currentProfile: { location: URI.file('/profile') } } as IUserDataProfileService);
	services.registerInstance(IWorkspaceContextService, { getWorkspace: () => ({ id: 'docs-test' }) } as IWorkspaceContextService);
	services.registerInstance(IWorkingCopyBackupService, backups ?? { resolve: async () => undefined, delete: async () => { } } as unknown as IWorkingCopyBackupService);
	services.registerInstance(IFileService, { ...previous, createDirectory: async () => { }, writeFile: async ({ resource, content }: { resource: URI; content: string; }) => { contents.set(resource.toString(), content); return { revision: '1' }; } } as unknown as IFileService);
	return contents;
}

test('Docs resource creation always uses Markdown', () => {
	assert.ok(newDocsResource('Document').path.endsWith('.md'));
	assert.equal(DOCS_DEFAULT_MODE_SETTING, 'sessions.docs.editor');
	assert.equal(DOCS_ARKDOWN_EDITOR_ID, 'sessions.editor.docs.markdown');
});

for (const failOpen of [false, true]) test(`Docs recovers an untitled backup and retires it only after opening succeeds: ${!failOpen}`, async () => {
	using lifetime = new DisposableStore();
	const services = lifetime.add(new InstantiationService());
	const backups = lifetime.add(new InMemoryWorkingCopyBackupService('backup-docs'));
	const persisted = draftPersistence(services, {}, backups);
	services.registerInstance(IStorageService, lifetime.add(new BrowserStorageService({ ownerWindow: browser.window as unknown as Window, workspaceId: `backup-${failOpen}`, flushInterval: 0 })));
	const original = newDocsResource('Recovered');
	await backups.store({ resource: original, kind: 'text', content: 'Recovered content', updatedAt: 1 });
	services.registerInstance(IAgentWindowService, {
		openEntry: async (entry: IAgentWindowEntry) => {
			assert.equal(persisted.get(entry.editorInput!.resource.toString()), 'Recovered content');
			assert.ok(await backups.resolve(original));
			if (failOpen) throw new Error('Open failed');
		}
	} as IAgentWindowService);
	const open = services.invokeFunction(createDocsOpener);
	if (failOpen) await assert.rejects(open(original), /Open failed/);
	else await open(original);
	assert.equal(!!await backups.resolve(original), failOpen);
});

test('Docs refuses old files before opening or retiring their backups', async () => {
	using lifetime = new DisposableStore();
	const services = lifetime.add(new InstantiationService());
	const backups = lifetime.add(new InMemoryWorkingCopyBackupService('retired-docs'));
	const resource = URI.parse('untitled:/draft/old.ash-doc');
	await backups.store({ resource, kind: 'structuredDocument', content: 'old recovery', updatedAt: 1 });
	draftPersistence(services, {}, backups);
	services.registerInstance(IStorageService, lifetime.add(new BrowserStorageService({ ownerWindow: browser.window as unknown as Window, workspaceId: 'retired-docs', flushInterval: 0 })));
	services.registerInstance(IAgentWindowService, { openEntry: async () => assert.fail('opened a retired document') } as unknown as IAgentWindowService);
	await assert.rejects(services.invokeFunction(createDocsOpener)(resource));
	assert.equal((await backups.resolve(resource))?.content, 'old recovery');
});

test('Docs catalog retains Markdown inputs with uppercase extensions and explicit content types', () => {
	const generated = { hasResource: () => false } as unknown as IArtifactCatalogService;
	assert.equal(isRetainedDocsInput({ resource: URI.file('/notes/UPPER.MD') }, generated, createTestDocsService()), true);
	assert.equal(isRetainedDocsInput({ resource: URI.parse('untitled:/draft'), contentType: 'text/markdown' }, generated, createTestDocsService()), true);
	assert.equal(isRetainedDocsInput({ resource: URI.file('/notes/plain.txt') }, generated, createTestDocsService()), false);
});

test('retired Docs identities are not registered or retained as Docs', () => {
	for (const id of ['sessions.editor.docs', 'ash.editor.document']) {
		assert.ok(!EditorPanes.getEditorPanes().some(pane => pane.id === id));
	}
	assert.equal(isRetainedDocsInput({ resource: URI.file('/legacy.ash-doc'), contentType: 'application/vnd.ash.document+json' }, { hasResource: () => false } as unknown as IArtifactCatalogService, createTestDocsService()), false);
});

for (const [createInput, editorId, contentType] of [
	[createArkdownDocsInput, DOCS_ARKDOWN_EDITOR_ID, 'text/markdown'],
] as const) test(`Docs input adapter owns ${editorId} identity and rename`, () => {
	const source = { resource: URI.parse('untitled:/initial'), editorId: 'test.source', rename: (resource: URI) => ({ resource }) };
	const input = createInput(source);
	assert.equal(input.editorId, editorId);
	assert.equal(input.contentType, contentType);
	assert.equal(createInput(input), input);
	const renamed = input.rename!(URI.parse('file:///renamed'));
	assert.equal(renamed.editorId, editorId);
	assert.equal(renamed.contentType, contentType);
});

for (const initialMode of ['chat', 'code'] as const) {
	for (const finalMode of ['chat', 'code'] as const) {
		test(`generated Markdown uses ${finalMode} presentation after refreshing from ${initialMode}`, async () => {
			using lifetime = new DisposableStore();
			const services = lifetime.add(new InstantiationService());
			const contextKeys = lifetime.add(new ContextKeyService());
			const mode = AgentWindowModeContext.bindTo(contextKeys);
			mode.set(initialMode);
			const storage = lifetime.add(new BrowserStorageService({ ownerWindow: browser.window as unknown as Window, workspaceId: `${initialMode}-${finalMode}`, flushInterval: 0 }));
			const resource = URI.parse('file:///generated/report.md');
			const refreshed = new DeferredPromise<void>();
			const opened: ITextResourceEditorInput[] = [];
			const entries: IAgentWindowEntry[] = [];
			services.registerInstance(IContextKeyService, contextKeys);
			services.registerInstance(IStorageService, storage);
			services.registerInstance(IEditorPart, { groups: [] } as unknown as IEditorPart);
			services.registerInstance(ICodeEditorService, {
				getFocusedCodeEditor: () => null,
				openCodeEditor: async (input: ITextResourceEditorInput) => { opened.push(input); return {}; },
			} as unknown as ICodeEditorService);
			services.registerInstance(ICommandService, {} as ICommandService);
			services.registerInstance(IAgentWindowService, {
				openEntry: async (entry: IAgentWindowEntry) => { entries.push(entry); },
			} as unknown as IAgentWindowService);
			services.registerInstance(IArtifactCatalogService, {
				refresh: () => refreshed.p,
				files: [{ resource, title: 'Report', contentType: 'text/markdown' }],
			} as unknown as IArtifactCatalogService);
			const opener = lifetime.add(services.createInstance(OpenerService));
			services.registerInstance(IOpenerService, opener);
			services.registerInstance(IDocsService, { ...createTestDocsService(), isProfileDocumentPath: () => true });
			using host = WorkbenchContributionsRegistry.createHost(services, error => { throw error; }, ['sessions.docs.resourceOpener']);
			host.advance(WorkbenchPhase.BlockRestore);
			const pending = opener.open(resource);
			mode.set(finalMode);
			await refreshed.complete();
			assert.equal(await pending, true);
			if (finalMode === 'code') {
				assert.equal(entries.length, 0);
				assert.deepEqual(opened, [{ resource, options: { selection: undefined } }]);
			} else {
				assert.equal(opened.length, 0);
				assert.equal(entries.length, 1);
				assert.equal(entries[0].agentWindowMode, 'chat');
				assert.equal(entries[0].editorInput?.editorId, DOCS_ARKDOWN_EDITOR_ID);
				assert.equal(entries[0].editorInput?.resource.toString(), resource.toString());
			}
			assert.equal(contextKeys.getValue(AgentWindowModeContext.key), finalMode);
		});
	}
}

for (const [preference, extension] of [
	[undefined, '.md'], ['automatic', '.md'], ['rich', '.md'], ['markdown', '.md'],
] as const) test(`Docs routes ${preference ?? 'default'} creation to ${extension}`, async () => {
	using lifetime = new DisposableStore();
	const services = lifetime.add(new InstantiationService());
	const configuration = lifetime.add(new TestConfigurationService({ source: JSON.stringify({ [DOCS_DEFAULT_MODE_SETTING]: preference }) }));
	assert.equal(configuration.getValue(DOCS_DEFAULT_MODE_SETTING), preference === 'markdown' ? 'markdown' : 'rich');
	const storage = lifetime.add(new BrowserStorageService({ ownerWindow: browser.window as unknown as Window, workspaceId: `${preference}`, flushInterval: 0 }));
	services.registerInstance(IConfigurationService, configuration);
	services.registerInstance(IStorageService, storage);
	services.registerInstance(IEditorPart, { groups: [] } as unknown as IEditorPart);
	services.registerInstance(IViewsService, { getVisibleViewContainer: () => null } as unknown as IViewsService);
	const entries: IAgentWindowEntry[] = [];
	services.registerInstance(IAgentWindowService, { openEntry: async (entry: IAgentWindowEntry) => { entries.push(entry); } } as unknown as IAgentWindowService);
	const persisted = draftPersistence(services);
	await services.invokeFunction(accessor => CommandsRegistry.getCommand('sessions.docs.newDocument')!(accessor));
	assert.equal(entries.length, 1);
	const input = entries[0].editorInput!;
	assert.ok(input.resource.path.endsWith(extension));
	assert.equal(input.resource.scheme, 'file');
	assert.ok(input.resource.path.startsWith('/profile/creator/docs-test/docs/'));
	assert.equal(persisted.get(input.resource.toString()), '');
	assert.equal(input.contentType, 'text/markdown');
	assert.equal(EditorPanes.getEditorPane(input)?.id, DOCS_ARKDOWN_EDITOR_ID);
	assert.equal(entries[0].activityContext, 'sessions.activity.artifactsSelected');
	assert.equal(entries[0].agentWindowMode, 'chat');
	assert.ok(!EditorPanes.getEditorPanesForInput({ resource: input.resource, languageId: 'markdown' }).some(pane => pane.id === DOCS_ARKDOWN_EDITOR_ID));
});

test('Connect Local Word Document reuses one Chat, restores the original path and never takes over Code', async () => {
	using lifetime = new DisposableStore();
	const services = lifetime.add(new InstantiationService());
	const keys = lifetime.add(new ContextKeyService());
	const mode = AgentWindowModeContext.bindTo(keys);
	const storage = lifetime.add(new BrowserStorageService({ ownerWindow: browser.window as unknown as Window, workspaceId: 'docx-connect', flushInterval: 0 }));
	const entries: IAgentWindowEntry[] = [];
	const resource = URI.file('/reports/My report.docx');
	let starts = 0, picks = 0;
	services.registerInstance(IStorageService, storage);
	services.registerInstance(IContextKeyService, keys);
	services.registerInstance(ISessionsService, {} as ISessionsService);
	services.registerInstance(ISessionsManagementService, {
		startNewSession: async () => { starts++; return { session: { sessionId: 'docs' }, threadId: 'thread' }; },
	} as unknown as ISessionsManagementService);
	services.registerInstance(IAgentWindowService, {
		openEntry: async (entry: IAgentWindowEntry, prepare: () => void) => { prepare(); entries.push(entry); },
	} as unknown as IAgentWindowService);
	services.registerInstance(IFileDialogService, { showOpenDialog: async () => { picks++; return [resource]; } } as unknown as IFileDialogService);
	const connect = () => services.invokeFunction(accessor => CommandsRegistry.getCommand('sessions.docs.connectLocal')!(accessor));
	mode.set('code');
	await connect();
	assert.equal(picks, 0);
	mode.set('chat');
	await connect();
	await connect();
	assert.equal(starts, 1);
	assert.equal(entries.length, 2);
	assert.equal(readArtifactSessionBindings(storage).length, 1);
	assert.equal(restoredDocsResource(storage)?.toString(), resource.toString());
	assert.equal(EditorPanes.getEditorPane(entries[0].editorInput!)?.id, DOCX_EDITOR_ID);
	assert.equal(entries[1].editorInput?.label, 'My report.docx');
	assert.notEqual(EditorPanes.getEditorPane({ resource })?.id, DOCX_EDITOR_ID);
});

test('an installed document provider binds unsaved text to one Chat without a native application API', async () => {
	using lifetime = new DisposableStore();
	const services = lifetime.add(new InstantiationService());
	const keys = lifetime.add(new ContextKeyService());
	const mode = AgentWindowModeContext.bindTo(keys);
	const storage = lifetime.add(new BrowserStorageService({ ownerWindow: browser.window as unknown as Window, workspaceId: 'document-provider', flushInterval: 0 }));
	const installation: ExtensionsInstalledPackage = {
		package: { id: 'marketplace.writer@test', version: '1.2.3', digest: 'a'.repeat(64) },
		state: 'installed', installationId: 'docs-install',
		capabilities: [
			{ kind: 'connector', id: 'document-provider', contractVersion: '1', reference: { id: 'app' }, authenticationProvider: null, permissions: [] },
			{ kind: 'mcp', id: 'document-provider', contractVersion: '1', reference: { id: 'server' }, authenticationProvider: null, permissions: [] },
		],
	};
	const caller = { sessionId: 'word-session', threadId: 'word-thread' };
	let releases = 0, acquisitions = 0, calls = 0, consent = false, server = 'server', disconnected = 0;
	let text = 'Unsaved text';
	const extensions = {
		onDidChangeInstalled: Event.None,
		acquireCapability: async () => ({
			lease: { id: String(++acquisitions), capability: { id: 'app' }, installationId: 'docs-install' },
			spec: { kind: 'connector', contractVersion: '1', authenticationProvider: null, mcp: { id: server } },
		}),
		releaseCapability: async () => { releases++; },
	} as unknown as IExtensionManagementService;
	services.registerInstance(IExtensionManagementService, extensions);
	services.registerInstance(IStorageService, storage);
	services.registerInstance(IContextKeyService, keys);
	services.registerInstance(IDialogService, { confirm: async () => ({ confirmed: consent }) } as unknown as IDialogService);
	services.registerInstance(ICommandService, { executeCommand: async (id: string) => { assert.equal(id, 'sessions.show.ashChat'); } } as unknown as ICommandService);
	services.registerInstance(ISessionsService, { selectChatThread: (sessionId: string, threadId: string) => assert.deepEqual({ sessionId, threadId }, caller) } as unknown as ISessionsService);
	services.registerInstance(ISessionsManagementService, {
		startNewSession: async () => ({ session: { sessionId: caller.sessionId }, threadId: caller.threadId }),
		prepareThread: async () => { },
	} as unknown as ISessionsManagementService);
	const action = () => services.invokeFunction(documentConnectorAction, installation);
	mode.set('code');
	assert.equal(await action(), undefined);
	mode.set('chat');
	assert.equal(await action(), undefined);
	const handle = 'd'.repeat(64), revision = 'e'.repeat(64);
	services.registerInstance(INativeHostService, {} as import('../../../../../platform/native/common/nativeHost.js').INativeHostApi);
	services.registerInstance(IConnectorService, {
		requestChatSession: async (target: { serverId: string; }, digest: string, request: DocumentProviderRequest) => {
			assert.equal(target.serverId, 'marketplace:marketplace.writer@test:mcp:document-provider');
			assert.equal(digest, installation.package.digest);
			if (request.action === 'describe') return { kind: 'provider', name: 'Example Writer', available: true, version: 1 };
			if (request.action === 'connect') return { kind: 'document', name: 'Document1', id: handle };
			assert.ok('id' in request);
			assert.equal(request.id, handle);
			if (request.action === 'disconnect') { disconnected++; return { kind: 'disconnected' }; }
			calls++;
			if (request.action === 'edit') {
				assert.equal(request.revision, revision);
				assert.deepEqual(request.changes, [{ start: 0, end: 7, text: 'Changed' }]);
				text = 'Changed text';
				return { kind: 'applied', saved: false };
			}
			assert.equal(request.revision, request.offset ? revision : undefined);
			return { kind: 'text', content: request.offset ? text.slice(5) : text.slice(0, 5), more: !request.offset, revision, instructions: 'Sample instructions' };
		},
	} as unknown as IConnectorService);
	const connection = lifetime.add(services.createInstance(DocumentConnection));
	services.registerInstance(IDocumentConnection, connection);
	const connect = (await action())!;
	assert.ok(connect.label.includes('Example Writer'));
	assert.equal(connect.name, 'Example Writer');
	assert.equal(connect.serverId, 'marketplace:marketplace.writer@test:mcp:document-provider');
	assert.match(connect.status, /Ready to connect/);
	await connect.run(() => true);
	assert.equal(disconnected, 1);
	assert.equal(readArtifactSessionBindings(storage).length, 0);
	consent = true;
	await connect.run(() => true);
	assert.ok((await action())!.status.includes('Document1'));
	assert.ok(!readArtifactSessionBindings(storage)[0].resource.toString().includes(handle));
	assert.equal(calls, 0);
	const { ArtifactTools } = await import('../../../artifact/browser/artifactTools.js');
	const { IArtifactTableService } = await import('../../../artifact/common/artifactTableService.js');
	const { IArtifactCanvasEditorService } = await import('../../../artifact/browser/artifactCanvasEditorService.js');
	services.registerInstance(IArtifactTableService, {} as import('../../../artifact/common/artifactTableService.js').IArtifactTableService);
	services.registerInstance(IArtifactCanvasEditorService, {} as import('../../../artifact/browser/artifactCanvasEditorService.js').IArtifactCanvasEditorService);
	services.registerInstance(IFileTextModelService, {} as IFileTextModelService);
	services.registerInstance(IUserDataProfileService, {} as IUserDataProfileService);
	services.registerInstance(IWorkingCopyService, {} as IWorkingCopyService);
	const tools = services.createInstance(ArtifactTools);
	const signal = new AbortController().signal;
	const read = async () => await tools.execute(caller, { type: 'readBoundArtifact' }, signal) as { format: string; revision: string; content: string; };
	const first = await read();
	assert.equal(first.content, 'Unsaved text');
	assert.equal(first.format, 'external-document');
	const edit = () => tools.execute(caller, { type: 'editBoundDocument', revision: first.revision, edits: [{ type: 'replace', old: 'Unsaved', text: 'Changed' }] }, signal);
	assert.deepEqual(await edit(), { applied: true, saved: false });
	assert.equal((await read()).content, 'Changed text');
	await assert.rejects(edit(), /changed/);
	await assert.rejects(tools.execute({ ...caller, threadId: 'other' }, { type: 'readBoundArtifact' }, signal));
	server = 'substituted';
	await assert.rejects(read());
	server = 'server';
	await (await action())!.run(() => true);
	assert.equal(disconnected, 2);
	await assert.rejects(read());
	assert.equal(releases, acquisitions);
});

test('Docs restores Markdown and rejects retired formats', () => {
	using storage = new BrowserStorageService({ ownerWindow: browser.window as unknown as Window, workspaceId: 'docs-state', flushInterval: 0 });
	storage.store('sessions.artifacts.activeDocument', 'file:///tmp/old.md', StorageScope.WORKSPACE, StorageTarget.MACHINE);
	assert.equal(restoredDocsResource(storage), undefined);
	storage.store('sessions.docs.activeDocument', 'file:///tmp/readme.md', StorageScope.WORKSPACE, StorageTarget.MACHINE);
	assert.equal(restoredDocsResource(storage)?.toString(), 'file:///tmp/readme.md');
	storage.store('sessions.docs.activeDocument', 'file:///tmp/old.ash-doc', StorageScope.WORKSPACE, StorageTarget.MACHINE);
	assert.equal(restoredDocsResource(storage), undefined);
});

test('Docs imports sanitized HTML directly into Markdown', async () => {
	const { importDocsHtml } = await import('../../browser/docsImportExport.js');
	const markdown = importDocsHtml('<h1>Editable document</h1><p>Body text</p><script>alert(1)</script>', browser.window.document);
	assert.ok(markdown);
	assert.match(markdown, /Editable document[\s\S]*Body text/u);
	assert.doesNotMatch(markdown, /alert\(1\)/u);
});

test('Docs text conversion captures unsaved Markdown before awaiting draft creation', async () => {
	using lifetime = new DisposableStore();
	const services = lifetime.add(new InstantiationService());
	const storage = lifetime.add(new BrowserStorageService({ ownerWindow: browser.window as unknown as Window, workspaceId: 'convert-docs', flushInterval: 0 }));
	const resource = URI.file('/source/notes.md');
	let text = '# Unsaved title\n\nDraft body\n';
	const reads: string[] = [];
	const entries: IAgentWindowEntry[] = [];
	services.registerInstance(IStorageService, storage);
	services.registerInstance(IEditorPart, { activeInput: { resource }, domNode: browser.window.document.body } as IEditorPart);
	services.registerInstance(IFileTextModelService, { getModel: () => ({ getValue: () => text }) } as unknown as IFileTextModelService);
	const persisted = draftPersistence(services, { readFileBytes: async (resource: URI) => { reads.push(resource.toString()); return { bytes: new Uint8Array([0, 127, 255]) }; } } as Partial<IFileService>);
	services.registerInstance(IAgentWindowService, { openEntry: async (entry: IAgentWindowEntry) => { entries.push(entry); } } as IAgentWindowService);
	const { convertActiveTextToDocument } = await import('../../browser/docsImportExport.js');
	const pending = services.invokeFunction(accessor => convertActiveTextToDocument(accessor, 'markdown'));
	text = 'Edited while conversion awaits';
	await pending;
	assert.deepEqual(reads, []);
	assert.equal(entries.length, 1);
	assert.equal(entries[0].editorInput?.editorId, DOCS_ARKDOWN_EDITOR_ID);
	assert.ok(entries[0].editorInput?.resource.path.endsWith('.md'));
	assert.equal(persisted.get(entries[0].editorInput!.resource.toString()), '# Unsaved title\n\nDraft body\n');
	assert.doesNotMatch(persisted.get(entries[0].editorInput!.resource.toString())!, /Edited while conversion awaits/u);
});

test('Docs imports a general DOCX directly into an Arkdown Markdown draft', async () => {
	const { createZip } = await import('../../../../../base/common/zip.js');
	const { VSBuffer } = await import('../../../../../base/common/buffer.js');
	const bytes = createZip([
		{ path: '_rels/.rels', contents: VSBuffer.fromString('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>') },
		{ path: 'word/document.xml', contents: VSBuffer.fromString('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Imported Word document</w:t></w:r></w:p></w:body></w:document>') },
	]).buffer;
	using lifetime = new DisposableStore();
	const services = lifetime.add(new InstantiationService());
	const storage = lifetime.add(new BrowserStorageService({ ownerWindow: browser.window as unknown as Window, workspaceId: 'import-docx', flushInterval: 0 }));
	const entries: IAgentWindowEntry[] = [];
	services.registerInstance(IStorageService, storage);
	services.registerInstance(IEditorPart, { domNode: browser.window.document.body } as IEditorPart);
	services.registerInstance(IFileDialogService, { showOpenDialog: async () => [URI.file('/import.docx')] } as unknown as IFileDialogService);
	const persisted = draftPersistence(services, { stat: async () => ({ sizeBytes: bytes.length }), readFileBytes: async () => ({ bytes }) } as unknown as Partial<IFileService>);
	services.registerInstance(IAgentWindowService, { openEntry: async (entry: IAgentWindowEntry) => { entries.push(entry); } } as IAgentWindowService);
	const { importDocumentArtifact } = await import('../../browser/docsImportExport.js');
	await services.invokeFunction(importDocumentArtifact);
	assert.equal(entries[0].editorInput?.editorId, DOCS_ARKDOWN_EDITOR_ID);
	assert.ok(entries[0].editorInput?.resource.path.endsWith('/import.md'));
	assert.equal(persisted.get(entries[0].editorInput!.resource.toString())?.trim(), 'Imported Word document');
});

test('Docs recovery checks the refreshed account catalog and retains Code source presentation', async () => {
	using lifetime = new DisposableStore();
	const services = lifetime.add(new TestUriIdentityServices());
	const backups = lifetime.add(new InMemoryWorkingCopyBackupService('sessions-docs'));
	const generatedResource = URI.file('/generated/previous-account.md');
	const localResource = URI.file('/notes/local-docs.md');
	const codeResource = URI.file('/notes/source.md');
	await backups.store({ resource: generatedResource, kind: 'text', content: 'Previous account draft', contentType: 'text/markdown', updatedAt: 1 });
	await backups.store({ resource: localResource, kind: 'text', content: 'Local Docs draft', contentType: 'text/markdown', updatedAt: 2 });
	await backups.store({ resource: codeResource, kind: 'text', content: 'Code source draft', updatedAt: 3 });
	let currentCatalog = [generatedResource];
	const opened: { input: IResourceEditorInput; groupId: number; }[] = [];
	const restored = new Map<string, string>();
	services.registerInstance(IWorkingCopyBackupService, backups);
	services.registerInstance(IWorkingCopyService, { get: () => [], getAll: () => [], onDidRegister: Event.None, onDidUnregister: Event.None } as unknown as IWorkingCopyService);
	services.registerSingleton(IWorkingCopyEditorService, () => services.createInstance(WorkingCopyEditorService));
	services.registerSingleton(IWorkingCopyBackupRestorer, () => services.createInstance(WorkingCopyBackupRestorer));
	services.registerInstance(IFileTextModelService, { addSaveCompletionParticipant: () => Disposable.None, hasPendingSaveRecovery: () => false } as unknown as IFileTextModelService);
	services.registerInstance(ILifecycleService, { onWillShutdown: Event.None, onDidShutdown: Event.None, onDidShutdownError: Event.None, onBeforeShutdownError: Event.None } as unknown as ILifecycleService);
	services.registerInstance(ILogService, new NullLoggerService());
	services.registerInstance(INotificationService, { error: (error: unknown) => assert.fail(String(error)) } as unknown as INotificationService);
	services.registerInstance(IDocsService, { ...createTestDocsService(), recoverImports: async () => { await services.get(IArtifactCatalogService).refresh(); } });
	services.registerInstance(IArtifactCatalogService, {
		hasResource: (resource: URI) => currentCatalog.some(file => file.toString() === resource.toString()),
		refresh: async () => { currentCatalog = []; },
		get files() { return []; },
	} as unknown as IArtifactCatalogService);
	services.registerInstance(IEditorPart, {
		domNode: browser.window.document.body, pageGroupId: 1, groups: [{ id: 0 }, { id: 1 }],
		openEditor: async (input: IResourceEditorInput, options: unknown, target: { groupId: number; }) => {
			assert.deepEqual(options, { pinned: true, inactive: true, preserveFocus: true });
			opened.push({ input, groupId: target.groupId });
			return { workingCopy: { typeId: 'textFile', backupKind: 'text', isDirty: false, restoreBackup: (content: string) => restored.set(input.resource.toString(), content) } };
		},
	} as unknown as IEditorPart);
	const { createDocsBackupContribution } = await import('../../browser/docsBackupContribution.js');
	using contribution = services.invokeFunction(createDocsBackupContribution);
	await contribution.onWorkspaceRestored!();
	assert.deepEqual(opened.map(entry => entry.input.resource.toString()), [localResource.toString(), codeResource.toString()]);
	assert.equal(opened[0].input.editorId, DOCS_ARKDOWN_EDITOR_ID);
	assert.equal(opened[0].groupId, 1);
	assert.equal(opened[1].input.editorId, undefined);
	assert.equal(opened[1].groupId, 0);
	assert.equal(restored.get(codeResource.toString()), 'Code source draft');
	assert.equal((await backups.resolve(generatedResource))?.content, 'Previous account draft');
});

for (const outcome of ['save', 'cancel', 'switch', 'source'] as const) test(`Docs export owns async service access and protects its source: ${outcome}`, async () => {
	using lifetime = new DisposableStore();
	const services = lifetime.add(new InstantiationService());
	const resource = URI.file('/notes/source.md');
	const written: { resource: URI; bytes: Uint8Array; }[] = [];
	let current = true, dialogs = 0;
	services.registerInstance(IFileService, { writeFileBytes: async (resource: URI, bytes: Uint8Array) => { written.push({ resource, bytes }); } } as unknown as IFileService);
	services.registerInstance(IFileDialogService, {
		showSaveDialog: async () => {
			dialogs++;
			await Promise.resolve();
			if (outcome === 'switch') current = false;
			return outcome === 'cancel' ? undefined : outcome === 'source' ? resource : URI.file('/export/copy.md');
		},
	} as unknown as IFileDialogService);
	const { exportDocsFile } = await import('../../browser/docsImportExport.js');
	const exporting = services.invokeFunction(exportDocsFile, '# Unsaved version', resource, 'markdown', browser.window.document, () => current);
	if (outcome === 'source') await assert.rejects(exporting, /separate output file/u);
	else await exporting;
	assert.equal(dialogs, 1);
	assert.equal(written.length, outcome === 'save' ? 1 : 0);
	if (outcome === 'save') {
		assert.equal(written[0].resource.path, '/export/copy.md');
		assert.equal(new TextDecoder().decode(written[0].bytes), '# Unsaved version');
	}
});
