import { createSession } from '../../../../../workbench/contrib/sessions/common/sessionModel.js';
import { openWordDocument } from '../../../../../../../extensions/office/browser/word/api.js';
import { docx } from './docsFixture.js';
import { IDocsService, DOCX_CONTENT_TYPE, DOCS_EDITOR_ID } from '../../common/docs.js';
import { IDocumentControlService, DocumentControlService, documentConnectorAction } from '../../../documentControl/browser/documentControlService.js';
import { IDialogService, IFileDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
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
import { DocsWorkingCopy } from '../../browser/docsWorkingCopy.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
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
import { IFileTextModelService } from '../../../../../workbench/services/textmodelResolver/common/textModelResourceService.js';
import type { ITextResourceEditorInput } from '../../../../../platform/editor/common/editor.js';
import { WorkbenchContributionsRegistry, WorkbenchPhase } from '../../../../../workbench/common/contributions.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IAgentWindowService, type IAgentWindowEntry } from '../../../../../workbench/services/sessions/common/agentWindowService.js';
import { BrowserStorageService } from '../../../../../workbench/services/storage/browser/storageService.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { EditorPanes } from '../../../../../workbench/browser/editor.js';
import { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ISessionsService } from '../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { OPEN_DOCS_ARTIFACT_COMMAND_ID } from '../../../../common/sessionCommands.js';
import { restoreArtifactEntry } from '../../../../common/artifactEditors.js';
import { openArtifactCommands } from '../../../artifact/common/artifactWorkspace.js';
import { ASH_CHAT_SELECTED_CONTEXT, SHOW_ASH_CHAT_COMMAND } from '../../../../../workbench/services/sessions/common/chatWorkspace.js';
import { getActiveArtifactBinding, readArtifactSessionBindings, saveArtifactSessionBinding } from '../../../../../workbench/contrib/sessions/common/artifactSessionBinding.js';
import { createDocsOpener, docsTitlePrefix, newDocsResource, restoredDocsResource } from '../../browser/documentActions.js';
import { createDocsInput } from '../../browser/docsEditorInput.js';
import { AgentWindowModeContext } from '../../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { IArtifactCatalogService } from '../../../../../workbench/services/artifactCatalog/common/artifactCatalogService.js';
import { IWorkingCopyBackupService, InMemoryWorkingCopyBackupService } from '../../../../../workbench/services/workingCopy/common/workingCopyBackupService.js';
import { IWorkingCopyService } from '../../../../../workbench/services/workingCopy/common/workingCopyService.js';
import { BrowserWorkingCopyService } from '../../../../../workbench/services/workingCopy/browser/browserWorkingCopyService.js';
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


function draftPersistence(services: InstantiationService, previous: Partial<IFileService> = {}, backups?: IWorkingCopyBackupService): Map<string, Uint8Array> {
	const contents = new Map<string, Uint8Array>();
	if (!services.has(IEditorPart)) {
		services.registerInstance(IEditorPart, { domNode: browser.window.document.body } as IEditorPart);
	}
	services.registerInstance(IUserDataProfileService, { currentProfile: { location: URI.file('/profile') } } as IUserDataProfileService);
	services.registerInstance(IWorkspaceContextService, { getWorkspace: () => ({ id: 'docs-test' }) } as IWorkspaceContextService);
	services.registerInstance(IWorkingCopyBackupService, backups ?? { resolve: async () => undefined, delete: async () => { } } as unknown as IWorkingCopyBackupService);
	services.registerInstance(IFileService, { watch: () => Disposable.None, onDidChangeFiles: Event.None, ...previous, createDirectory: async () => { }, writeFileBytes: async (resource: URI, content: Uint8Array) => { contents.set(resource.toString(), content); return { revision: '1' }; } } as unknown as IFileService);
	return contents;
}

async function documentText(bytes: Uint8Array): Promise<string> {
	return (await openWordDocument(bytes, browser.window.document, new AbortController().signal)).text;
}

test('Docs resource creation uses DOCX', () => {
	assert.ok(newDocsResource('Document').path.endsWith('.docx'));
	assert.equal(DOCS_EDITOR_ID, 'sessions.editor.docs');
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
			assert.equal(await documentText(persisted.get(entry.editorInput!.resource.toString())!), 'Recovered content');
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
	const resource = URI.parse('untitled:/draft/old.other');
	await backups.store({ resource, kind: 'structuredDocument', content: 'old recovery', updatedAt: 1 });
	draftPersistence(services, {}, backups);
	services.registerInstance(IStorageService, lifetime.add(new BrowserStorageService({ ownerWindow: browser.window as unknown as Window, workspaceId: 'retired-docs', flushInterval: 0 })));
	services.registerInstance(IAgentWindowService, { openEntry: async () => assert.fail('opened a retired document') } as unknown as IAgentWindowService);
	await assert.rejects(services.invokeFunction(createDocsOpener)(resource));
	assert.equal((await backups.resolve(resource))?.content, 'old recovery');
});

test('Docs catalog retains Word documents and leaves Markdown in Code', () => {
	const generated = { hasResource: () => false } as unknown as IArtifactCatalogService;
	assert.equal(isRetainedDocsInput({ resource: URI.file('/notes/UPPER.DOCX') }, generated, createTestDocsService()), true);
	assert.equal(isRetainedDocsInput({ resource: URI.file('/notes/UPPER.MD') }, generated, createTestDocsService()), false);
	assert.equal(isRetainedDocsInput({ resource: URI.parse('untitled:/draft'), contentType: 'text/markdown' }, generated, createTestDocsService()), false);
	assert.equal(isRetainedDocsInput({ resource: URI.file('/notes/plain.txt') }, generated, createTestDocsService()), false);
});

test('retired Docs identities are not registered or retained as Docs', () => {
	assert.equal(EditorPanes.getEditorPanes().filter(pane => pane.id === DOCS_EDITOR_ID).length, 1);
	for (const id of ['sessions.editor.docs.markdown', 'sessions.editor.docs.docx', 'ash.editor.document']) {
		assert.ok(!EditorPanes.getEditorPanes().some(pane => pane.id === id));
	}
	assert.equal(isRetainedDocsInput({ resource: URI.file('/legacy.other'), contentType: 'application/vnd.ash.document+json' }, { hasResource: () => false } as unknown as IArtifactCatalogService, createTestDocsService()), false);
});

for (const [createInput, editorId, contentType] of [
	[createDocsInput, DOCS_EDITOR_ID, 'text/markdown'],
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
		test(`generated DOCX uses ${finalMode} presentation after refreshing from ${initialMode}`, async () => {
			using lifetime = new DisposableStore();
			const services = lifetime.add(new InstantiationService());
			const contextKeys = lifetime.add(new ContextKeyService());
			const mode = AgentWindowModeContext.bindTo(contextKeys);
			mode.set(initialMode);
			const storage = lifetime.add(new BrowserStorageService({ ownerWindow: browser.window as unknown as Window, workspaceId: `${initialMode}-${finalMode}`, flushInterval: 0 }));
			const resource = URI.parse('ash-userdata:/user/Artifacts/documents/report.docx');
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
				files: [{ resource, title: 'Report', contentType: DOCX_CONTENT_TYPE }],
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
				assert.equal(entries[0].editorInput?.editorId, DOCS_EDITOR_ID);
				assert.equal(entries[0].editorInput?.resource.toString(), resource.toString());
			}
			assert.equal(contextKeys.getValue(AgentWindowModeContext.key), finalMode);
		});
	}
}

test('Chat creates DOCX directly without a Markdown mode picker', async () => {
	assert.equal(CommandsRegistry.hasCommand('sessions.docs.chooseEditor'), false);
	using lifetime = new DisposableStore();
	const services = lifetime.add(new InstantiationService());
	const storage = lifetime.add(new BrowserStorageService({ ownerWindow: browser.window as unknown as Window, workspaceId: 'new-docs', flushInterval: 0 }));
	services.registerInstance(IStorageService, storage);
	services.registerInstance(IEditorPart, { groups: [], domNode: browser.window.document.body } as unknown as IEditorPart);
	const entries: IAgentWindowEntry[] = [];
	services.registerInstance(IAgentWindowService, { openEntry: async (entry: IAgentWindowEntry) => { entries.push(entry); } } as unknown as IAgentWindowService);
	const persisted = draftPersistence(services);
	const keys = lifetime.add(new ContextKeyService());
	services.registerInstance(IContextKeyService, keys);
	const mode = AgentWindowModeContext.bindTo(keys);
	const create = () => services.invokeFunction(accessor => CommandsRegistry.getCommand('workbench.action.document.new')!(accessor));
	mode.set('code');
	await create();
	assert.equal(entries.length, 0);
	assert.equal(persisted.size, 0);
	mode.set('chat');
	await create();
	assert.equal(entries.length, 1);
	const input = entries[0].editorInput!;
	assert.ok(input.resource.path.endsWith('.docx'));
	assert.equal(input.resource.scheme, 'file');
	assert.ok(input.resource.path.startsWith('/profile/Artifacts/docs/'));
	assert.equal(persisted.size, 0);
	const signal = new AbortController().signal;
	using copy = await DocsWorkingCopy.open(input.resource, services.get(IFileService), browser.window.document, signal, true, storage);
	assert.equal(copy.isDirty, false);
	copy.model.setValue('  ');
	await copy.save(signal);
	assert.equal(persisted.size, 0);
	copy.model.setValue('Hello');
	assert.equal(copy.isDirty, true);
	await copy.revert(signal);
	assert.equal(copy.model.getValue(), '');
	assert.equal(persisted.size, 0);
	assert.equal(input.contentType, DOCX_CONTENT_TYPE);
	assert.equal(EditorPanes.getEditorPane(input)?.id, DOCS_EDITOR_ID);
	assert.equal(entries[0].activityContext, 'sessions.activity.artifactsSelected');
	assert.equal(entries[0].agentWindowMode, 'chat');
	assert.ok(!EditorPanes.getEditorPanesForInput({ resource: input.resource, languageId: 'markdown' }).some(pane => pane.id === DOCS_EDITOR_ID));
});

test('Chat creation binds a real DOCX draft and opens that same document', async () => {
	using lifetime = new DisposableStore();
	const services = lifetime.add(new InstantiationService());
	const storage = lifetime.add(new BrowserStorageService({ ownerWindow: browser.window as unknown as Window, workspaceId: 'docs-creation', flushInterval: 0 }));
	services.registerInstance(IStorageService, storage);
	const entries: IAgentWindowEntry[] = [];
	services.registerInstance(IAgentWindowService, { openEntry: async (entry: IAgentWindowEntry) => { entries.push(entry); } } as unknown as IAgentWindowService);
	const persisted = draftPersistence(services);
	using chat = CommandsRegistry.register(SHOW_ASH_CHAT_COMMAND, () => undefined);
	const selected: string[][] = [];
	services.registerInstance(ISessionsManagementService, {
		readCatalog: async () => createSession({ sessionId: 'session', title: 'Session', nextApprovalMode: 'manual', status: 'active', chats: [{ origin: { type: 'root' }, threadId: 'thread', status: 'active' }] }),
		prepareThread: async () => undefined,
	} as unknown as ISessionsManagementService);
	services.registerInstance(ISessionsService, {
		chatSelection: { get: () => selected.length ? { kind: 'thread', sessionId: 'session', threadId: 'thread' } : undefined },
		selectChatThread: (sessionId: string, threadId: string) => selected.push([sessionId, threadId]),
	} as unknown as ISessionsService);
	const resource = await services.invokeFunction(accessor => CommandsRegistry.getCommand('sessions.docs.createArtifactDraft')!(accessor)) as URI;
	assert.ok(resource.path.endsWith('/document.docx'));
	assert.equal(persisted.size, 0);
	await saveArtifactSessionBinding(storage, { kind: 'docs', resource, sessionId: 'session', threadId: 'thread' });
	await services.invokeFunction(accessor => CommandsRegistry.getCommand(OPEN_DOCS_ARTIFACT_COMMAND_ID)!(accessor, resource.toString(), 'Draft', 'chat'));
	assert.equal(entries[0].editorInput?.resource.toString(), resource.toString());
	assert.equal(entries[0].editorInput?.editorId, DOCS_EDITOR_ID);
	assert.equal(entries[0].editorInput?.label, 'Draft');
	await services.invokeFunction(accessor => CommandsRegistry.getCommand(OPEN_DOCS_ARTIFACT_COMMAND_ID)!(accessor, resource.toString(), 'Library title'));
	assert.equal(entries[1].sessionsVisibility, 'optional');
	assert.equal(entries[1].prepareSession, undefined);
	assert.deepEqual(selected, []);
	await entries[1].openDocumentConversation!(resource, new AbortController().signal);
	assert.deepEqual(selected, [['session', 'thread']]);
	assert.equal(await entries[0].prepareSession?.(), ASH_CHAT_SELECTED_CONTEXT);
	const other = URI.parse('ash-artifacts:/sheet/second');
	await saveArtifactSessionBinding(storage, { resource: other, kind: 'sheet', sessionId: 'session', threadId: 'thread' });
	assert.equal(await entries[0].prepareSession?.(), ASH_CHAT_SELECTED_CONTEXT);
	assert.deepEqual(getActiveArtifactBinding(storage, 'session', 'thread')?.resource, resource);
	assert.equal(readArtifactSessionBindings(storage).length, 2);
	assert.deepEqual(selected, [['session', 'thread']]);
	assert.equal(persisted.size, 0);
});

for (const route of ['opening a link', 'restoring a tab'] as const) test(`Docs uses the creation card title when ${route} and follows renames`, async () => {
	using lifetime = new DisposableStore();
	const services = lifetime.add(new InstantiationService());
	const storage = lifetime.add(new BrowserStorageService({ ownerWindow: browser.window as unknown as Window, workspaceId: 'docs-title-' + route, flushInterval: 0 }));
	const id = '43d59e88-1f98-4d8e-88c5-f8cdba920622';
	const resource = URI.parse(`ash-userdata:/user/Artifacts/docs/${id}/document.docx`);
	services.registerInstance(IStorageService, storage);
	services.registerInstance(ISessionsManagementService, {} as ISessionsManagementService);
	services.registerInstance(ISessionsService, {} as ISessionsService);
	services.registerInstance(IDocsService, { ...createTestDocsService(), drafts: [resource] });
	const creation = { id: 'artifact', title: 'Preserving edits', turnId: 'turn' };
	await saveArtifactSessionBinding(storage, { kind: 'docs', resource, sessionId: 'session', threadId: 'thread', creation });
	let entry: IAgentWindowEntry | undefined;
	if (route === 'opening a link') {
		services.registerInstance(IAgentWindowService, { openEntry: async (opened: IAgentWindowEntry) => { entry = opened; } } as IAgentWindowService);
		await services.invokeFunction(accessor => CommandsRegistry.getCommand(openArtifactCommands.docs)!(accessor, id));
	} else {
		services.registerInstance(IFileService, { stat: async () => ({ sizeBytes: 1 }) } as unknown as IFileService);
		entry = await restoreArtifactEntry(services, { resource, editorId: DOCS_EDITOR_ID, label: 'document.docx' });
	}
	const input = entry?.editorInput;
	assert.ok(input);
	assert.equal(input.resource.toString(), resource.toString());
	assert.equal(input.label, creation.title);
	let changes = 0;
	lifetime.add(input.onDidChangeLabel!(() => changes++));
	storage.store(docsTitlePrefix + resource.toString(), 'Edited report', StorageScope.WORKSPACE, StorageTarget.MACHINE);
	assert.equal(changes, 1);
	assert.equal(input.label, 'Edited report');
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
		openEntry: async (entry: IAgentWindowEntry) => {
			assert.equal(entry.editorTool, 'artifacts');
			entry.onDidActivateEditor!(entry.editorInput!);
			entries.push(entry);
		},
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
	assert.equal(EditorPanes.getEditorPane(entries[0].editorInput!)?.id, DOCS_EDITOR_ID);
	assert.equal(entries[1].editorInput?.label, 'My report.docx');
	assert.notEqual(EditorPanes.getEditorPane({ resource })?.id, DOCS_EDITOR_ID);
});

test('reviewed applications require consent before binding local chats', () => exerciseDocumentProvider('marketplace.writer@test', true));
test('a provider cannot self-authorize application scope', () => exerciseDocumentProvider('ash.docs@ash', true, false));
test('an installed document provider binds unsaved text to one Chat without a native application API', () => exerciseDocumentProvider('marketplace.writer@test'));

test('application permission cannot be used as a document preview', () => exerciseDocumentProvider('marketplace.writer@test', false, false, true));

async function exerciseDocumentProvider(packageId: string, targeted = false, granted = true, scope = targeted && granted) {
	const service = packageId === 'ash.docs@ash' ? 'word-live' : 'writer-live';
	using lifetime = new DisposableStore();
	const services = lifetime.add(new InstantiationService());
	const keys = lifetime.add(new ContextKeyService());
	const mode = AgentWindowModeContext.bindTo(keys);
	const storage = lifetime.add(new BrowserStorageService({ ownerWindow: browser.window as unknown as Window, workspaceId: packageId, flushInterval: 0 }));
	const installation: ExtensionsInstalledPackage = {
		package: { id: packageId, version: '0.11.0', digest: 'a'.repeat(64) },
		state: 'installed', installationId: 'docs-install',
		capabilities: [
			{ kind: 'connector', id: 'document-provider', contractVersion: '1', reference: { id: 'app' }, authenticationProvider: null, permissions: [] },
			{ kind: 'mcp', id: service, contractVersion: '1', reference: { id: 'server' }, authenticationProvider: null, permissions: scope ? ['desktop:Example.App'] : [] },
		],
	};
	const caller = { sessionId: 'word-session', threadId: 'word-thread' };
	let releases = 0, acquisitions = 0, calls = 0, consent = false, server = 'server', disconnected = 0;
	let documentRequests = 0, prompts = 0, grant = '';
	const application = 'Example Writer';
	const changes = lifetime.add(new Emitter<void>());
	const extensions = {
		onDidChangeInstalled: changes.event,
		listInstalled: async () => [installation],
		listEditorExtensions: async () => ({ extensions: [{ installationId: installation.installationId, enabled: false }] }),
		acquireCapability: async () => ({
			lease: { id: String(++acquisitions), capability: { id: 'app' }, installationId: 'docs-install' },
			spec: { kind: 'connector', contractVersion: '1', authenticationProvider: null, mcp: { id: server } },
		}),
		releaseCapability: async () => { releases++; },
	} as unknown as IExtensionManagementService;
	services.registerInstance(IExtensionManagementService, extensions);
	services.registerInstance(IStorageService, storage);
	services.registerInstance(IContextKeyService, keys);
	services.registerInstance(IDialogService, {
		confirm: async (options: { message: string; }) => {
			if (scope) assert.ok(options.message.includes('Example.App'));
			prompts++;
			return { confirmed: consent };
		}
	} as unknown as IDialogService);
	services.registerInstance(ICommandService, { executeCommand: async (id: string) => { assert.equal(id, 'sessions.show.ashChat'); } } as unknown as ICommandService);
	services.registerInstance(ISessionsService, { selectChatThread: (sessionId: string, threadId: string) => assert.deepEqual({ sessionId, threadId }, caller) } as unknown as ISessionsService);
	services.registerInstance(ISessionsManagementService, {
		startNewSession: async () => ({ session: { sessionId: caller.sessionId }, threadId: caller.threadId }),
		prepareThread: async () => { },
	} as unknown as ISessionsManagementService);
	const action = () => services.invokeFunction(documentConnectorAction, installation, 'document-provider');
	mode.set('code');
	assert.equal(await action(), undefined);
	mode.set('chat');
	assert.equal(await action(), undefined);
	const handle = 'd'.repeat(64);
	const bindingId = 'd'.repeat(32);
	services.registerInstance(INativeHostService, {} as import('../../../../../platform/native/common/nativeHost.js').INativeHostApi);
	services.registerInstance(IConnectorService, {
		requestChatSession: async (target: { serverId: string; }, digest: string, request: DocumentProviderRequest) => {
			assert.equal(target.serverId, `marketplace:${installation.package.id}:mcp:${service}`);
			assert.equal(digest, installation.package.digest);
			if (request.action === 'describe') return { kind: 'provider', name: application, available: true, version: 1, scope: targeted ? 'application' : 'document' };
			if (request.action === 'authorize') {
				assert.equal(request.application, 'Example.App');
				assert.ok(consent);
				assert.match(request.id, /^[a-f0-9]{64}$/);
				grant = request.id;
				return { kind: 'authorized' };
			}
			if (request.action === 'checkAccess') return { kind: 'access', enabled: request.id === grant };
			if (request.action === 'revoke') {
				assert.equal(request.id, grant);
				grant = '';
				return { kind: 'revoked' };
			}
			if (request.action === 'connect') {
				documentRequests++;
				return targeted ? { kind: 'application', id: String(documentRequests).repeat(64) } : { kind: 'document', name: 'Document1', id: handle };
			}
			assert.ok('id' in request);
			if (!targeted) assert.equal(request.id, handle);
			if (request.action === 'disconnect') { disconnected++; return { kind: 'disconnected' }; }
			calls++;
			assert.deepEqual(request, { action: 'bind', ...caller, ...(targeted && { grant, threadId: 'thread' + calls }), id: targeted ? String(calls).repeat(64) : handle });
			return { kind: 'bound', bindingId };
		},
	} as unknown as IConnectorService);
	const connection = lifetime.add(services.createInstance(DocumentControlService));
	services.registerInstance(IDocumentControlService, connection);
	assert.equal(await services.invokeFunction(documentConnectorAction, installation, 'excel'), undefined);
	const mismatched = { ...installation, capabilities: installation.capabilities.map(item => item.kind === 'connector' ? { ...item, id: 'word' } : item) };
	assert.equal(await services.invokeFunction(documentConnectorAction, mismatched, 'word'), undefined);
	const connect = (await action())!;
	if (scope && !targeted) assert.match(connect.name, /Example\.App/);
	else assert.equal(connect.name, scope ? 'Example.App' : application);
	assert.equal(connect.serverId, `marketplace:${installation.package.id}:mcp:${service}`);
	if (!granted) {
		assert.equal(connect.status, 'unavailable');
		await connect.run(() => true);
		await connection.prepareChat(caller.sessionId, 'untrusted');
		assert.equal(documentRequests, 0);
		assert.equal(prompts, 0);
		return;
	}
	assert.equal(connect.status, 'disconnected');
	await connect.run(() => true);
	if (targeted) {
		assert.equal((await action())!.status, 'disconnected');
		assert.equal(prompts, 1);
		await connection.prepareChat(caller.sessionId, 'denied');
		consent = true;
		await connect.run(() => true);
		assert.equal((await action())!.status, 'connected');
		assert.equal(documentRequests, 0);
		const prepare = (thread: string) => connection.prepareChat(caller.sessionId, thread);
		await Promise.all([prepare('thread1'), prepare('thread1')]);
		await prepare('thread2');
		assert.equal(calls, 2);
		assert.equal(documentRequests, calls);
		assert.equal(prompts, 2);
		assert.equal(readArtifactSessionBindings(storage).length, 0);
		await (await action())!.run(() => true);
		assert.equal(disconnected, calls);
		await prepare('thread3');
		assert.equal(documentRequests, calls);
		assert.equal((await action())!.status, 'disconnected');
		await connect.run(() => true);
		await prepare('thread3');
		changes.fire();
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.equal((await action())!.status, 'disconnected');
		assert.equal(disconnected, 3);
		assert.equal(releases, acquisitions);
		return;
	}
	assert.equal(disconnected, 1);
	assert.equal(prompts, 1);
	assert.equal((await action())!.status, 'disconnected');
	assert.equal(calls, 0);
	assert.equal(readArtifactSessionBindings(storage).length, 0);
	consent = true;
	await connect.run(() => true);
	assert.equal((await action())!.status, 'connected');
	assert.ok(!readArtifactSessionBindings(storage)[0].resource.toString().includes(handle));
	assert.equal(calls, 1);
	assert.deepEqual(readArtifactSessionBindings(storage)[0].bindingId, bindingId);
	assert.ok(!JSON.stringify(readArtifactSessionBindings(storage)).includes(handle));
	server = 'substituted';
	assert.equal(await action(), undefined);
	server = 'server';
	await (await action())!.run(() => true);
	assert.equal(disconnected, 2);
	await (await action())!.run(() => true);
	changes.fire();
	await new Promise(resolve => setTimeout(resolve, 0));
	assert.equal(disconnected, 3);
	assert.equal((await action())!.status, 'disconnected');
	assert.equal(releases, acquisitions);
}

test('Docs restores Markdown and rejects retired formats', () => {
	using storage = new BrowserStorageService({ ownerWindow: browser.window as unknown as Window, workspaceId: 'docs-state', flushInterval: 0 });
	storage.store('sessions.artifacts.activeDocument', 'file:///tmp/old.md', StorageScope.WORKSPACE, StorageTarget.MACHINE);
	assert.equal(restoredDocsResource(storage), undefined);
	storage.store('sessions.docs.activeDocument', 'file:///tmp/readme.md', StorageScope.WORKSPACE, StorageTarget.MACHINE);
	assert.equal(restoredDocsResource(storage)?.toString(), 'file:///tmp/readme.md');
	storage.store('sessions.docs.activeDocument', 'file:///tmp/old.other', StorageScope.WORKSPACE, StorageTarget.MACHINE);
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
	assert.equal(entries[0].editorInput?.editorId, DOCS_EDITOR_ID);
	assert.ok(entries[0].editorInput?.resource.path.endsWith('.docx'));
	assert.equal(await documentText(persisted.get(entries[0].editorInput!.resource.toString())!), 'Unsaved title\nDraft body');
});

test('an explicit Markdown import preserves the source without claiming ordinary Code files', async () => {
	using lifetime = new DisposableStore();
	const services = lifetime.add(new InstantiationService());
	const storage = lifetime.add(new BrowserStorageService({ ownerWindow: browser.window as unknown as Window, workspaceId: 'import-markdown', flushInterval: 0 }));
	const entries: IAgentWindowEntry[] = [];
	const bytes = new TextEncoder().encode('# Review\r\n\r\nNotes');
	services.registerInstance(IStorageService, storage);
	services.registerInstance(IFileDialogService, { showOpenDialog: async () => [URI.file('/review.md')] } as unknown as IFileDialogService);
	const persisted = draftPersistence(services, { stat: async () => ({ sizeBytes: bytes.length }), readFileBytes: async () => ({ bytes }) } as unknown as Partial<IFileService>);
	services.registerInstance(IAgentWindowService, { openEntry: async (entry: IAgentWindowEntry) => { entries.push(entry); } } as IAgentWindowService);
	const { importDocumentArtifact } = await import('../../browser/docsImportExport.js');
	await services.invokeFunction(importDocumentArtifact);
	const input = entries[0].editorInput!;
	assert.equal(input.editorId, DOCS_EDITOR_ID);
	assert.ok(input.resource.path.endsWith('/review.md'));
	assert.deepEqual(persisted.get(input.resource.toString()), bytes);
});

test('Docs imports a Word document as an independent byte-preserving copy', async () => {
	const bytes = docx();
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
	assert.equal(entries[0].editorInput?.editorId, DOCS_EDITOR_ID);
	assert.ok(entries[0].editorInput?.resource.path.endsWith('/import.docx'));
	assert.deepEqual(persisted.get(entries[0].editorInput!.resource.toString()), bytes);
});

test('Docs recovery checks the account catalog and retains document titles and Code source presentation', async () => {
	using lifetime = new DisposableStore();
	const services = lifetime.add(new TestUriIdentityServices());
	const storage = lifetime.add(new BrowserStorageService({ ownerWindow: browser.window as unknown as Window, workspaceId: 'docs-recovery', flushInterval: 0 }));
	services.registerInstance(IStorageService, storage);
	const backups = lifetime.add(new InMemoryWorkingCopyBackupService('sessions-docs'));
	const generatedResource = URI.file('/generated/previous-account.md');
	const localResource = URI.file('/notes/local-docs.md');
	const codeResource = URI.file('/notes/source.md');
	const createdResource = URI.parse('ash-userdata:/user/Artifacts/docs/43d59e88-1f98-4d8e-88c5-f8cdba920622/document.docx');
	await saveArtifactSessionBinding(storage, {
		resource: createdResource, kind: 'docs', sessionId: 'session', threadId: 'thread',
		creation: { id: 'artifact', title: 'Saved report', turnId: 'turn' },
	});
	await backups.store({ resource: generatedResource, kind: 'text', content: 'Previous account draft', contentType: 'text/markdown', updatedAt: 1 });
	await backups.store({ resource: localResource, kind: 'text', content: 'Local Docs draft', contentType: 'text/markdown', updatedAt: 2 });
	await backups.store({ resource: codeResource, kind: 'text', content: 'Code source draft', updatedAt: 3 });
	await backups.store({ resource: createdResource, kind: 'structuredDocument', typeId: DOCS_EDITOR_ID, content: 'Recovered edit', updatedAt: 4 });
	let currentCatalog = [generatedResource];
	const opened: { input: IResourceEditorInput; groupId: number; }[] = [];
	const restored = new Map<string, string>();
	services.registerInstance(IWorkingCopyBackupService, backups);
	services.registerSingleton(IWorkingCopyService, () => services.createInstance(BrowserWorkingCopyService));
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
		domNode: browser.window.document.body, activeGroup: { id: 2 },
		openEditor: async (input: IResourceEditorInput, options: unknown, target: { groupId: number; }) => {
			assert.deepEqual(options, { pinned: true, inactive: true, preserveFocus: true });
			opened.push({ input, groupId: target.groupId });
			const word = input.contentType === DOCX_CONTENT_TYPE;
			return {
				workingCopy: {
					typeId: word ? DOCS_EDITOR_ID : 'textFile', backupKind: word ? 'structuredDocument' : 'text',
					isDirty: false, restoreBackup: (content: string) => restored.set(input.resource.toString(), content),
				}
			};
		},
	} as unknown as IEditorPart);
	const { createDocsBackupContribution } = await import('../../browser/docsBackupContribution.js');
	using contribution = services.invokeFunction(createDocsBackupContribution);
	await contribution.onWorkspaceRestored!();
	assert.deepEqual(opened.map(entry => entry.input.resource.toString()), [localResource.toString(), codeResource.toString(), createdResource.toString()]);
	assert.equal(opened[0].input.editorId, DOCS_EDITOR_ID);
	assert.equal(opened[0].groupId, 2);
	assert.equal(opened[1].input.editorId, undefined);
	assert.equal(opened[1].groupId, 2);
	assert.equal(opened[2].input.label, 'Saved report');
	assert.equal(restored.get(createdResource.toString()), 'Recovered edit');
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
