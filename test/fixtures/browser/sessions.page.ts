import '../../../src/ash/workbench/contrib/modernUI/browser/media/windowMaterial.css';
import { IDialogService, IFileDialogService } from '../../../src/ash/platform/dialogs/common/dialogs.js';
import { HTMLFileSystemProvider } from '../../../src/ash/platform/files/browser/htmlFileSystemProvider.js';
import { InMemoryFileSystemProvider } from '../../../src/ash/platform/files/common/inMemoryFilesystemProvider.js';
import { ChannelServiceFixture } from './channelServiceFixture.js';
import type { CallState, ICallService, MeetingInfo, ScreenFrame } from '../../../src/ash/platform/call/common/callService.js';
import { IDocsService } from '../../../src/ash/sessions/contrib/docs/common/docs.js';
import { IAgentHostConnectionsService } from '../../../src/ash/platform/agentHost/common/agentHostConnectionsService.js';
import { ILayoutService } from '../../../src/ash/platform/layout/browser/layoutService.js';
import { CommandsRegistry, ICommandService } from '../../../src/ash/platform/commands/common/commands.js';
import { ContextKeyExpr } from '../../../src/ash/platform/contextkey/common/contextkey.js';
import { KeybindingsRegistry } from '../../../src/ash/platform/keybinding/common/keybindingsRegistry.js';
import { Keybinding, logicalKey } from '../../../src/ash/base/common/keybindings.js';
import { DisposableStore, toDisposable } from '../../../src/ash/base/common/lifecycle.js';
import { IContextKeyService } from '../../../src/ash/platform/contextkey/browser/contextKeyService.js';
import { FileNotFoundError, IFileService } from '../../../src/ash/platform/files/common/files.js';
import { IArtifactDraftService } from '../../../src/ash/sessions/contrib/artifact/common/artifactDraftService.js';
import { INotificationService } from '../../../src/ash/platform/notification/common/notification.js';
import { IWorkspacesService } from '../../../src/ash/platform/workspaces/common/workspaces.js';
import { type BrandedService, createServiceIdentifier } from '../../../src/ash/platform/instantiation/common/instantiation.js';
import { installWorkbenchServiceContributions, registerWorkbenchServiceContribution } from '../../../src/ash/workbench/test/browser/workbenchServiceContributions.js';
import { WorkspaceFolderCountContext } from '../../../src/ash/workbench/common/contextkeys.js';
import { IEditorPart } from '../../../src/ash/workbench/browser/parts/editor/editorPart.js';
import { EditorParts } from '../../../src/ash/sessions/browser/parts/editorParts.js';
import { TerminalEditorInput } from '../../../src/ash/workbench/contrib/terminal/browser/terminalEditorInput.js';
import type { IAgentWorkbenchLayoutService } from '../../../src/ash/sessions/browser/workbench.js';
import { ISpeechService, SpeechToTextStatus, type ISpeechToTextEvent } from '../../../src/ash/workbench/contrib/speech/common/speechService.js';
import { ExtensionIdentifier } from '../../../src/ash/platform/extensions/common/extensions.js';
import { IRemoteAgentHostService, isSSHAgentHost, NullRemoteAgentHostService, remoteAgentHostRoot, type RemoteAgentHostConnection } from '../../../src/ash/platform/agentHost/common/remoteAgentHostService.js';
import { IRemoteConnectionService, UnavailableRemoteConnectionApi } from '../../../src/ash/platform/remote/common/remoteConnectionService.js';
import { sessionIdentity } from '../../../src/ash/workbench/services/sessions/common/session.js';
import { installMultiHostSessionsFixture } from './multiHostSessionsFixture.js';
import { errorHandler } from '../../../src/ash/base/common/errors.js';
import { Emitter, Event } from '../../../src/ash/base/common/event.js';
import { constObservable, derived, observableValue } from '../../../src/ash/base/common/observable.js';
import { Lxicon } from '../../../src/ash/base/common/lxicons.js';
import { URI } from '../../../src/ash/base/common/uri.js';
import type { Project, ProjectScope } from '../../../src/ash/platform/projects/common/projectService.js';
import type { SymphonyConversation } from '../../../src/ash/platform/symphony/common/symphonyService.js';
import type { ChatListSnapshot, ChatListSource } from '../../../src/ash/workbench/contrib/sessions/browser/chat/chatListModel.js';
import { IUpdateService, type UpdateCheckResult, type UpdateReadyResult, type UpdateState } from '../../../src/ash/platform/update/common/updateService.js';
import { DeferredPromise } from '../../../src/ash/base/common/async.js';
import { getSingletonServiceDescriptors } from '../../../src/ash/platform/instantiation/common/extensions.js';
import { SyncDescriptor } from '../../../src/ash/platform/instantiation/common/descriptors.js';
import { createDisconnectedRendererApi } from '../../../src/ash/workbench/browser/rendererApi.js';
import type { ArtifactResource } from '../../../src/ash/platform/artifactCatalog/common/artifactCatalog.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../../src/ash/workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { IArtifactCatalogService } from '../../../src/ash/workbench/services/artifactCatalog/common/artifactCatalogService.js';
import type { } from '../../../src/ash/workbench/browser/web.api.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../src/ash/platform/storage/common/storage.js';
import { codeSessionsProfile } from '../../../src/ash/code/common/codeSessionsProfile.js';
import { setNlsMessages } from '../../../src/ash/nls.js';
import { productLanguagePackCatalogs } from '../../../src/ash/workbench/services/localization/common/localizationCatalogs.js';
import { WorkbenchThemesRegistry } from '../../../src/ash/workbench/common/theme.js';
import { darkColorTheme, lightColorTheme, highContrastDarkColorTheme, highContrastLightColorTheme } from '../../../src/ash/platform/theme/common/colorTheme.js';
import { installDebugClientFixture } from '../../../src/ash/workbench/contrib/debug/test/common/debugClientFixture.js';
import type { ArtifactCanvasEdit, ArtifactHostOperation, DesignSystemOperation, SkillDescriptor } from '../../../src/ash/platform/agentHost/common/appServerApi.js';
import type { ThreadUpdateEnvelope } from '../../../src/ash/platform/agentHost/common/agent.js';
import type { ServerNotification } from '../../../.build/protocol/typescript/index.js';

if (new URL(location.href).searchParams.get('locale') === 'zh-CN') {
	document.documentElement.lang = 'zh-CN';
	setNlsMessages('zh-CN', productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!.bundles);
}
await import('../../../src/ash/sessions/sessions.web.main.js');
if (new URL(location.href).searchParams.has('compactChat')) {
	const { ChatWorkspaceContribution, registerChatWorkspaceNavigation } = await import('../../../src/ash/sessions/contrib/chat/electron-browser/chatWorkspace.contribution.js');
	const navigation = registerChatWorkspaceNavigation();
	window.addEventListener('pagehide', () => navigation.dispose(), { once: true });
	registerWorkbenchServiceContribution({
		service: createServiceIdentifier<BrandedService>('test.compactChat'),
		dependencies: [ICommandService],
		install: ({ container, register }) => {
			register(CommandsRegistry.register('sessions.open.new', (accessor, origin) => accessor.get(ICommandService).executeCommand('sessions.chat.newAshChat', origin)));
			register(container.createInstance(ChatWorkspaceContribution, constObservable([])));
			return { _serviceBrand: undefined };
		},
	});
}
if (new URL(location.href).searchParams.has('dialogMessages')) {
	registerWorkbenchServiceContribution({
		service: createServiceIdentifier<BrandedService>('test.dialogMessages'),
		dependencies: [IDialogService],
		install: ({ container }) => {
			const dialogs = container.get(IDialogService);
			void dialogs.info('Saved.');
			void dialogs.warn('Check the destination.', 'The folder is read-only.');
			void dialogs.error('Could not save.', 'Permission denied.');
			return { _serviceBrand: undefined };
		},
	});
}
if (new URL(location.href).searchParams.has('customizeSection')) {
	await import('../../../src/ash/sessions/contrib/customize/test/browser/fixtures/customizeSection.contribution.js');
}
if (new URL(location.href).searchParams.has('artifactExamples')) {
	await import('../../../src/ash/sessions/test/browser/fixtures/artifactExamples.contribution.js');
}
if (new URL(location.href).searchParams.has('sheetActions')) {
	const { MenuRegistry } = await import('../../../src/ash/platform/actions/common/actions.js');
	const { Menus } = await import('../../../src/ash/workbench/contrib/sessions/browser/menus.js');
	const { ArtifactKindContext } = await import('../../../src/ash/workbench/contrib/sessions/common/sessionContextKeys.js');
	const { SheetEditorWidget } = await import('../../../src/ash/sessions/contrib/sheets/browser/sheetEditorWidget.js');
	const registrations = new DisposableStore();
	const command = { id: 'fixture.sheet.inspect', title: 'Inspect selection' };
	registrations.add(CommandsRegistry.register(command.id, (_accessor, editor) => {
		if (!(editor instanceof SheetEditorWidget)) throw new Error('Missing originating sheet editor');
		const { top, left, bottom, right } = editor.range;
		editor.domNode.dataset.fixtureSelection = [top, left, bottom, right].join(',');
	}));
	registrations.add(MenuRegistry.appendMenuItems([Menus.ArtifactFloatingToolbar, Menus.SheetGridContext].map(id => ({
		id, item: { command, group: 'navigation', when: ArtifactKindContext.isEqualTo('sheet') },
	}))));
	window.addEventListener('pagehide', () => registrations.dispose(), { once: true });
}
let showEmptyEditorArea: ((conversationVisible?: boolean) => void) | undefined;
let openTerminalTab: ((title?: string) => Promise<void>) | undefined;
if (new URL(location.href).searchParams.has('emptyEditorArea')) {
	registerWorkbenchServiceContribution({
		service: createServiceIdentifier<BrandedService>('test.emptyEditorArea'),
		dependencies: [ILayoutService, IEditorPart],
		install: ({ container }) => {
			const layout = container.get(ILayoutService) as IAgentWorkbenchLayoutService;
			const editor = container.get(IEditorPart);
			if (!(editor instanceof EditorParts)) throw new Error('The fixture requires the Sessions editor area');
			openTerminalTab = async (title = 'Fixture Terminal') => {
				// Restored terminal tabs have a label before a shell process is available.
				await editor.openEditor(new TerminalEditorInput(URI.parse('vscode-terminal:/fixture/1').with({ fragment: title })), { pinned: true });
			};
			showEmptyEditorArea = (conversationVisible?: boolean) => {
				if (conversationVisible !== undefined) layout.setPartAvailable('sessions', conversationVisible);
				editor.showEmptyGroup();
				layout.showPart('editor');
			};
			return { _serviceBrand: undefined };
		},
	});
}
const meetingSpeech = new URL(location.href).searchParams.has('meetingSpeech') ? new Emitter<ISpeechToTextEvent>() : undefined;
if (meetingSpeech || new URL(location.href).searchParams.has('speechProvider')) {
	registerWorkbenchServiceContribution({
		service: createServiceIdentifier<BrandedService>('test.speechProvider'),
		dependencies: [ISpeechService],
		install: context => {
			if (meetingSpeech) context.register(meetingSpeech);
			context.register(context.container.get(ISpeechService).registerSpeechProvider('test', {
				metadata: { extension: new ExtensionIdentifier('test.speech'), displayName: 'Test speech provider' },
				createSpeechToTextSession: () => {
					if (!meetingSpeech) throw new Error('Unexpected dictation start');
					return { onDidChange: meetingSpeech.event };
				},
				createTextToSpeechSession: () => { throw new Error('Unexpected speech synthesis'); },
				createKeywordRecognitionSession: () => { throw new Error('Unexpected keyword recognition'); },
			}));
			return { _serviceBrand: undefined };
		},
	});
}
const updateChanges = new Emitter<UpdateState>();
let updateState: UpdateState = new URL(location.href).searchParams.get('update') === 'ready' ? 'ready' : 'idle';
let updateInstallCount = 0;
let updateInstallation: DeferredPromise<void> | undefined;
window.addEventListener('pagehide', () => updateChanges.dispose(), { once: true });
if (new URL(location.href).searchParams.has('update')) {
	// Select the fixture provider before the real SidebarPart resolves its service.
	getSingletonServiceDescriptors().find(([id]) => id === IUpdateService)![1] = new SyncDescriptor(class implements IUpdateService {
		declare readonly _serviceBrand: undefined;
		get state(): UpdateState { return updateState; }
		readonly onDidChangeState = updateChanges.event;
		async checkForUpdates(): Promise<UpdateCheckResult> { return { status: 'current' }; }
		async checkAutomatically(): Promise<undefined> { return undefined; }
		async downloadUpdate(): Promise<UpdateReadyResult> { throw new Error('Unexpected fixture download'); }
		async installUpdate(): Promise<void> {
			updateInstallCount++;
			updateState = 'installing';
			updateChanges.fire(updateState);
			updateInstallation = new DeferredPromise<void>();
			try {
				await updateInstallation.p;
			} catch (error) {
				updateState = 'ready';
				updateChanges.fire(updateState);
				throw error;
			}
		}
	});
}
const { SessionsBrowserMain } = await import('../../../src/ash/sessions/browser/web.main.js');

// Mount the renderer's real Parts, settings and canvas without a product process or backend.
// A disconnected host that advertises automation still owns its saved management entry.
const disconnectedApi = createDisconnectedRendererApi();
const generatedEntries = new Map<string, ArtifactResource>();
const generatedChanges = new Emitter<void>();
window.addEventListener('pagehide', () => generatedChanges.dispose(), { once: true });
let publishArtifactResource: (itemId: string, title: string) => Promise<void>;
let openArtifactLink: (link: string) => Promise<boolean>;
let refreshArtifactCatalog: () => Promise<void>;
let updateArtifactResource: (itemId: string, markdown: string) => Promise<number>;
let searchArtifactAssets: (text: string, scope?: 'pinnedSlides' | 'docs', selection?: string) => Promise<{ title: string; preview?: string; text?: string }[]>;
let readSavedDraft: (kind: 'data' | 'sheet') => Promise<string>;
let editSelectedSlideExit: (edit: Omit<Extract<ArtifactCanvasEdit, { type: 'slideExit' }>, 'id' | 'type'>) => Promise<string>;
let chooseImportFile: (content: string | number[] | undefined, extension: 'ash' | 'csv' | 'xls' | 'xlsx' | 'xlsm' | 'mp4' | 'webm' | 'json' | 'css' | 'zip', expected: readonly string[], name?: string) => Promise<void>;
type DesignTool = DesignSystemOperation | Extract<ArtifactHostOperation, { type: 'createArtifact' | 'readBoundArtifact' | 'editBoundCanvas' }>;
let designSystemTool: (operation: DesignTool, turnId?: string, useChoice?: boolean) => Promise<unknown>;
let openCanvasArtifact: (documentId: string) => Promise<boolean>;
let designSystemReview: AbortController | undefined;
let chooseExportFile: (extension: 'pptx' | 'pdf' | 'mp4' | 'gif' | 'png' | 'svg' | 'html' | 'ash' | 'zip') => Promise<void>;
let bindChatSheet: (bound: boolean, host?: 'Host A' | 'Host B') => Promise<void>;
let setArtifactSheetCell: (row: number, column: number, value: string) => void;
registerWorkbenchServiceContribution({
	service: createServiceIdentifier<BrandedService>('test.artifactCatalog'),
	dependencies: [IDocsService, IFileService, IArtifactDraftService, IFileDialogService, IArtifactCatalogService],
	install: context => {
		const files = context.container.get(IDocsService);
		if (new URL(location.href).searchParams.has('legacyArtifactFolder')) {
			const storage = context.container.get(IStorageService);
			storage.store('sessions.artifacts.folders', JSON.stringify([{ name: 'Planning', items: [] }]), StorageScope.WORKSPACE, StorageTarget.MACHINE);
		}
		searchArtifactAssets = async (text, scope, selection) => {
			const { IArtifactAssetContextService } = await import('../../../src/ash/sessions/contrib/assets/browser/artifactAssetContextService.js');
			const { searchArtifactAssets: search } = await import('../../../src/ash/sessions/contrib/assets/browser/artifactAssetSearch.js');
			const service = context.container.get(IArtifactAssetContextService);
			const target = { sessionId: 'fixture', threadId: 'artifact' };
			const signal = new AbortController().signal;
			const { IAssetLibraryService } = await import('../../../src/ash/sessions/contrib/assets/browser/assetLibraryService.js');
			const { pins, assets, collections } = await context.container.get(IAssetLibraryService).snapshot();
			const selected = collections.find(item => item.name === selection) ?? assets.find(item => item.title === selection);
			if (selection && !selected) throw new Error('Missing fixture asset');
			const ids = selected ? [selected.id] : [];
			if (scope === 'pinnedSlides') {
				const [documentId] = pins.keys();
				if (pins.size !== 1 || !documentId) throw new Error('Expected one pinned presentation');
				const bindingId = 'fixture-slides';
				const assetGrant = await service.prepare({ ...target, kind: 'slides', documentId, bindingId }, text, signal, ids);
				if (!assetGrant) return [];
				const page = await search(service, { ...target, turnId: 'edit', artifact: { type: 'bound', origin: 'chat', kind: 'slides', bindingId, assetGrant } }, '', 0, signal);
				return page.items;
			}
			const assetGrant = await service.prepare({ ...target, kind: 'docs' }, text, signal, ids);
			if (!assetGrant) return [];
			const page = await search(service, { ...target, turnId: 'new', artifact: { type: 'create', kind: 'docs', assetGrant } }, '', 0, signal);
			return page.items;
		};
		openCanvasArtifact = async documentId => {
			const { openArtifactCommands } = await import('../../../src/ash/sessions/contrib/artifact/common/artifactWorkspace.js');
			return context.container.get(ICommandService).executeCommand<boolean>(openArtifactCommands.canvas, documentId);
		};
		designSystemTool = async (operation, turnId = 'proposal', useChoice = false) => {
			const { IArtifactHost } = await import('../../../src/ash/sessions/services/artifact/common/artifactHost.js');
			const host = context.container.get(IArtifactHost);
			const sessionId = 'extraction', threadId = 'design';
			const controller = new AbortController();
			const { signal } = controller;
			let designSystemGrant: string | undefined;
			if (useChoice) {
				const { IDesignSystemContextService } = await import('../../../src/ash/sessions/contrib/designSystem/common/designSystem.js');
				const capture = context.container.get(IDesignSystemContextService).capture({ sessionId, threadId, kind: 'design' });
				designSystemGrant = await capture(sessionId, threadId, signal);
			}
			const caller = { sessionId, threadId, turnId, artifact: { type: 'create', kind: 'design', designSystemGrant } } as const;
			if (operation.type === 'draftDesignSystem') {
				designSystemReview = controller;
				try { return await host.designSystems!(caller, operation, signal); }
				finally { if (designSystemReview === controller) designSystemReview = undefined; }
			}
			if (operation.type === 'listDesignSystems') return host.designSystems!(caller, operation, signal);
			if (operation.type === 'createArtifact') {
				const { writePendingCreationKind } = await import('../../../src/ash/workbench/contrib/sessions/common/newChatDraftState.js');
				writePendingCreationKind(context.container.get(IStorageService), { session: caller, threadId: caller.threadId }, 'design');
			}
			return host.execute(caller, operation, signal);
		};
		// The disconnected host has no model. Use the composer's real selection and the revision-checked artifact tool.
		editSelectedSlideExit = async edit => {
			const { IChatWidgetService } = await import('../../../src/ash/workbench/contrib/chat/browser/chat.js');
			const { ISessionsManagementService } = await import('../../../src/ash/workbench/contrib/sessions/common/sessionsManagement.js');
			const { ICanvasWorkingCopyService } = await import('../../../src/ash/sessions/contrib/canvasEditor/browser/workingCopy/canvasWorkingCopyService.js');
			const { saveArtifactSessionBinding, removeArtifactSessionBindings } = await import('../../../src/ash/workbench/contrib/sessions/common/artifactSessionBinding.js');
			const { IArtifactHost } = await import('../../../src/ash/sessions/services/artifact/common/artifactHost.js');
			const widget = context.container.get(IChatWidgetService).lastFocusedWidget;
			const composer = context.container.get(ISessionsManagementService).untitledSessions.find(value => value.untitledSessionId === widget?.untitledSessionId);
			if (!widget || composer?.creationKind !== 'slides' || !composer.creationDocumentId) throw new Error('Expected the presentation draft');
			const document = await context.container.get(ICanvasWorkingCopyService).resolveArtifact(composer.creationDocumentId);
			const draft = await widget.input.captureDraft();
			const attachment = draft?.draft.contexts?.find(item => item.kind === 'slideSelection');
			if (!document || !attachment) throw new Error('Missing the selected slide object');
			const { selection } = JSON.parse(attachment.content);
			if (selection.length !== 1) throw new Error('Expected one slide object');
			const id = selection[0].id;
			const storage = context.container.get(IStorageService);
			const target = { sessionId: 'fixture-exit', threadId: 'slides' };
			const caller = { ...target, turnId: 'exit', artifact: { type: 'bound', kind: 'slides', origin: 'chat', bindingId: 'deck' } as const };
			const host = context.container.get(IArtifactHost);
			const signal = new AbortController().signal;
			await saveArtifactSessionBinding(storage, { ...target, resource: document.resource, kind: 'slides', bindingId: 'deck' });
			try {
				const read = await host.execute(caller, { type: 'readBoundArtifact' }, signal);
				if (!read.revision) throw new Error('Missing the presentation revision');
				await host.execute(caller, { type: 'editBoundCanvas', revision: read.revision, edits: [{ ...edit, type: 'slideExit', id }] }, signal);
				return id;
			} finally {
				removeArtifactSessionBindings(storage, target.sessionId);
			}
		};
		readSavedDraft = async kind => {
			const service = context.container.get(IArtifactDraftService);
			const draft = [...service.forKind(kind).drafts.get().values()].find(item => item.kind === kind)!;
			return (await context.container.get(IFileService).readFile(service.resource(draft))).content;
		};
		let fixtureFolder: URI | undefined;
		const fixtureFile = async (name: string) => {
			if (!fixtureFolder) {
				const provider = context.register(new HTMLFileSystemProvider(indexedDB, window));
				const root = await navigator.storage.getDirectory();
				fixtureFolder = await provider.registerDirectoryHandle(await root.getDirectoryHandle('inputs', { create: true }));
			}
			return fixtureFolder.joinPathSegment(name);
		};
		chooseExportFile = async extension => {
			const resource = await fixtureFile('export.' + extension);
			const dialog = context.container.get(IFileDialogService);
			const original = dialog.showSaveDialog;
			dialog.showSaveDialog = async options => {
				dialog.showSaveDialog = original;
				if (!options.filters?.[0]?.extensions.includes(extension)) throw new Error('Unexpected export for ' + extension);
				return resource;
			};
		};
		chooseImportFile = async (content, extension, expected, name = content === undefined ? 'export' : 'sample') => {
			const resource = await fixtureFile(name + '.' + extension);
			const files = context.container.get(IFileService);
			if (typeof content === 'string') await files.writeFile({ resource, content });
			else if (content) await files.writeFileBytes(resource, new Uint8Array(content), { create: true, overwrite: true });
			const dialog = context.container.get(IFileDialogService);
			const original = dialog.showOpenDialog;
			dialog.showOpenDialog = async options => {
				dialog.showOpenDialog = original;
				const allowed = options.filters?.[0]?.extensions;
				if (allowed?.length !== expected.length || !expected.every(value => allowed.includes(value))) {
					throw new Error('Unexpected file picker for ' + extension);
				}
				return [resource];
			};
		};
		bindChatSheet = async (bound, host = 'Host A') => {
			const { saveArtifactSessionBinding, removeArtifactSessionBindings } = await import('../../../src/ash/workbench/contrib/sessions/common/artifactSessionBinding.js');
			const storage = context.container.get(IStorageService);
			const target = multiHost ? sessionIdentity(host, 'same', 'local-agent-host') : undefined;
			if (!bound) return removeArtifactSessionBindings(storage, target ?? 'layout');
			const drafts = context.container.get(IArtifactDraftService);
			const draft = [...drafts.forKind('sheet').drafts.get().values()].find(value => value.kind === 'sheet')!;
			await saveArtifactSessionBinding(storage, { sessionId: target ?? 'layout', threadId: target ?? 'thread', resource: drafts.resource(draft), kind: 'sheet' });
		};
		setArtifactSheetCell = (row, column, value) => {
			const drafts = context.container.get(IArtifactDraftService).forKind('sheet').drafts.get();
			const sheet = [...drafts.values()].find(draft => draft.kind === 'sheet');
			if (!sheet) throw new Error('Missing sheet fixture');
			sheet.setCell(row, column, value);
		};
		openArtifactLink = async link => {
			const { openLinkedArtifactCommand } = await import('../../../src/ash/sessions/contrib/artifact/common/artifactWorkspace.js');
			return context.container.get(ICommandService).executeCommand<boolean>(openLinkedArtifactCommand, link);
		};
		refreshArtifactCatalog = () => context.container.get(IArtifactCatalogService).refresh();
		publishArtifactResource = async (itemId, title) => {
			await files.importMarkdown({ providerId: LOCAL_AGENT_HOST_PROVIDER_ID, accountId: null, sessionId: 'layout', threadId: 'thread', itemId, partId: 'markdown' }, `# ${title}`, title);
		};
		updateArtifactResource = async (itemId, markdown) => {
			const entry = [...generatedEntries.values()].find(file => file.source.itemId === itemId);
			if (!entry) throw new Error('Missing published artifact');
			const { createDocsPackage } = await import('../../../src/ash/sessions/contrib/docs/browser/docsWriter.js');
			const bytes = createDocsPackage(markdown, document);
			await context.container.get(IFileService).writeFileBytes(entry.resource, bytes, { create: false, overwrite: true });
			return bytes.byteLength;
		};
		return { _serviceBrand: undefined };
	},
});
globalThis.ashWebWorkbenchHost = {
	api: {
		...disconnectedApi,
		artifactCatalog: {
			onDidChange: generatedChanges.event,
			list: async () => [...generatedEntries.values()],
			removeDocument: async (sessionId, id) => {
				if (generatedEntries.get(id)?.source.sessionId !== sessionId) return false;
				generatedEntries.delete(id);
				generatedChanges.fire();
				return true;
			},
			register: async (_clientId, registration) => {
				const existing = generatedEntries.get(registration.id);
				if (existing) return existing;
				const file = { ...registration, createdAt: Date.now() };
				generatedEntries.set(file.id, file);
				generatedChanges.fire();
				return file;
			},
		},
		// Policy startup reads account order even when no account is signed in.
		github: { ...disconnectedApi.github, listAccounts: async () => [] },
	}
};
const usageUpdates = new Emitter<ThreadUpdateEnvelope>();
const usageReads: number[] = [];
let extraCalls = 0;
if (new URL(location.href).searchParams.has('profileUsage')) {
	globalThis.ashWebWorkbenchHost = { api: {
		...globalThis.ashWebWorkbenchHost.api,
		appServer: { ...disconnectedApi.appServer, getConnectionState: async () => 'ready' },
		thread: { ...disconnectedApi.thread, onDidUpdateThread: usageUpdates.event },
		session: {
			...disconnectedApi.session,
			list: async () => ({ sessions: [] }),
			subscribeCatalog: async () => ({ sessions: [] }),
			unsubscribeCatalog: async () => { },
			readDailyUsage: async boundaries => {
				const count = boundaries.length - 1;
				usageReads.push(count);
				if (new Date(boundaries[count - 1]).getFullYear() < new Date().getFullYear() - 1) {
					return Array.from({ length: count }, () => []);
				}
				const rolling = new Date(boundaries[count - 1]).getFullYear() === new Date().getFullYear();
				return boundaries.slice(0, -1).map((_, index) => {
					const day = rolling ? 365 - count + index : index;
					const missing = day === 0 && rolling;
					const calls = (day % 5 === 0 ? 0 : 1 + day * 13 % 16) + (rolling && day === 364 ? extraCalls : 0);
					const tokens = (reported: number) => ({ reported, complete: !missing });
					if (!missing && !calls) return [];
					const provider = missing ? null : day % 3 ? 'openai' : 'anthropic';
					const model = missing ? null : day % 3 ? 'gpt-5.6' : 'claude-sonnet-4-6';
					const purpose = (['conversation', 'activityTitle', 'threadTitle', 'threadRecap'] as const)[day % 4];
					return [{ provider, model, purpose, usage: {
						modelInvocations: missing ? 2 : calls, inputTokens: tokens(calls * 1000), outputTokens: tokens(calls * 100),
						cachedInputTokens: tokens(calls * 200), cacheWriteInputTokens: tokens(calls * 50), reasoningTokens: tokens(calls * 10),
					} }];
				});
			},
		},
	} };
}
if (new URL(location.href).searchParams.has('environmentSetup')) {
	registerWorkbenchServiceContribution({
		service: createServiceIdentifier<BrandedService>('test.environmentSetup'),
		dependencies: [IWorkspacesService],
		install: context => {
			context.blockRestorationUntil(context.container.get(IWorkspacesService).addRecentlyOpened([
				{ folderUri: URI.file('/workspace/host-a'), label: 'host-a' },
				{ folderUri: URI.file('/workspace/docs'), label: 'docs' },
			]));
			return { _serviceBrand: undefined };
		},
	});
	globalThis.ashWebWorkbenchHost = { api: {
		...globalThis.ashWebWorkbenchHost.api,
		appServer: { ...disconnectedApi.appServer, getConnectionState: async () => 'ready' },
		workspaceTrust: { ...disconnectedApi.workspaceTrust, readWorkspaceDirectory: async () => undefined },
		localGit: {
			...disconnectedApi.localGit,
			readWorktreeChanges: async (path, query, signal) => query === 'summary' && URI.file(path).path === '/workspace/host-a'
				? { kind: 'summary', files: 1 }
				: disconnectedApi.localGit.readWorktreeChanges(path, query, signal),
		},
		session: {
			...disconnectedApi.session,
			list: async () => ({ sessions: [] }),
			subscribeCatalog: async () => ({ sessions: [] }),
			unsubscribeCatalog: async () => { },
			listAgents: async () => ({ agents: [] }),
		},
	} };
}
if (new URL(location.href).searchParams.has('remoteManagement')) {
	const { SSHAgentHostContribution } = await import('../../../src/ash/workbench/contrib/sessions/providers/remoteAgentHost/browser/sshAgentHost.contribution.js');
	const { WSLAgentHostContribution } = await import('../../../src/ash/workbench/contrib/sessions/providers/remoteAgentHost/browser/wslAgentHost.contribution.js');
	const { TunnelAgentHostContribution } = await import('../../../src/ash/workbench/contrib/sessions/providers/remoteAgentHost/browser/tunnelAgentHost.contribution.js');
	registerWorkbenchServiceContribution({
		service: createServiceIdentifier<BrandedService>('test.remoteManagement'),
		dependencies: [IRemoteAgentHostService, IAgentHostConnectionsService, IRemoteConnectionService, ICommandService, ILayoutService, INotificationService],
		install: context => {
			context.register(context.container.createInstance(WSLAgentHostContribution));
			context.register(context.container.createInstance(TunnelAgentHostContribution));
			context.register(context.container.createInstance(SSHAgentHostContribution));
			return { _serviceBrand: undefined };
		},
	});
	const saved = [{ name: 'build-server', host: 'build.example', workspace: '/srv/project' }];
	globalThis.ashWebWorkbenchHost = { api: {
		...globalThis.ashWebWorkbenchHost.api,
		agentHosts: Object.assign(new NullRemoteAgentHostService(), {
			isAvailable: true,
			listWSLDistros: async () => new URL(location.href).searchParams.has('wsl') ? ['Ubuntu'] : [],
			connect: async (target: RemoteAgentHostConnection, _signal: AbortSignal, ticket?: string) => {
				if (isSSHAgentHost(target) || target.type !== 'tunnel' || !ticket) throw new Error('Expected authenticated Tunnel fixture');
				const id = 'test-tunnel';
				return {
					id, connection: target, api: disconnectedApi,
					directory: { uri: remoteAgentHostRoot(target, id), target: { type: 'environment' as const, dirId: id } },
					dispose() { }, [Symbol.dispose]() { },
				};
			},
		}),
		remoteConnections: {
			...UnavailableRemoteConnectionApi,
			available: true,
			list: async () => [...saved],
			save: async target => { saved.push(target); return target; },
		},
	} };
}
if (new URL(location.href).searchParams.has('artifacts') || new URL(location.href).searchParams.has('catalog')) {
	// Layout scenarios need a successful catalog, rather than transient errors
	// from an intentionally disconnected host changing the notice lane's height.
	const model = { provider: 'fixture', model: 'layout-model' };
	globalThis.ashWebWorkbenchHost = { api: {
		...globalThis.ashWebWorkbenchHost.api,
		hooks: { ...disconnectedApi.hooks, list: async () => [] },
		accounts: { ...disconnectedApi.accounts, read: async () => ({ revision: '1', accounts: [] }) },
		model: {
			...disconnectedApi.model,
			listModels: async () => ({ models: [{
				model, displayName: 'Layout fixture', longContext: false, usableContextWindow: 266900,
				defaultReasoningEffort: 'low',
				supportedReasoningEfforts: [{ effort: 'low' }, { effort: 'high' }],
			}] }),
			listProviders: async () => ({ providers: [] }),
			readDefaults: async () => ({ revision: 1, model, reasoningEffort: null, commitMessageModel: null, commitMessageEnabled: false, codeReviewModel: null }),
		},
	} };
}
const subscriptionLogouts: string[] = [];
let removeWorkSubscription: (() => void) | undefined;
if (new URL(location.href).searchParams.has('subscriptionLogout')) {
	const { api } = globalThis.ashWebWorkbenchHost;
	const mode = new URL(location.href).searchParams.get('subscriptionLogout');
	let reusable = mode === 'desktop' || mode === 'mixed';
	const events = new Emitter<ServerNotification>();
	window.addEventListener('pagehide', () => events.dispose(), { once: true });
	const accounts = [
		...(mode === 'desktop' || mode === 'work' ? [] : [['chatgpt-subscription', 'personal']]),
		...(mode === 'desktop' || mode === 'mixed' ? [] : [['chatgpt-subscription', 'work']]),
		['kimi-subscription', 'expired'], ['github', 'github'],
	].map(([provider, accountId]) => ({
		provider, accountId, email: accountId + '@example.com', displayName: null, organization: null, plan: null,
		credentialRevision: '1', status: accountId === 'expired' ? 'reauthenticationRequired' as const : 'ready' as const,
	}));
	let revision = 1;
	const snapshot = () => ({ revision: String(revision), accounts: [...accounts] });
	const removeAccount = (index: number) => {
		accounts.splice(index, 1);
		revision++;
		events.fire({ method: 'account/updated', params: { account: snapshot() } });
	};
	removeWorkSubscription = () => removeAccount(accounts.findIndex(account => account.accountId === 'work'));
	let failWorkLogout = true;
	globalThis.ashWebWorkbenchHost = { api: {
		...api,
		events: { _serviceBrand: undefined, subscribe: listener => events.event(listener) },
		session: {
			...api.session, list: async () => ({ sessions: [] }),
			subscribeCatalog: async () => ({ sessions: [] }), unsubscribeCatalog: async () => { },
		},
		accounts: {
			...api.accounts,
			read: async () => snapshot(),
			logout: async ({ provider, accountId }) => {
				subscriptionLogouts.push(provider + '/' + accountId);
				if (accountId === 'work' && failWorkLogout) {
					failWorkLogout = false;
					throw new Error('Temporary failure');
				}
				const index = accounts.findIndex(account => account.provider === provider && account.accountId === accountId);
				if (index < 0) throw new Error('Unknown account');
				removeAccount(index);
				return { status: 'loggedOut' };
			},
		},
		model: {
			...api.model,
			listProviders: async () => ({ providers: [
				{ provider: 'openai', connection: 'chatgpt-subscription', displayName: 'ChatGPT Subscription', ready: accounts.some(account => account.provider === 'chatgpt-subscription') },
				{ provider: 'kimi', connection: 'kimi-subscription', displayName: 'Kimi', ready: false },
				{ provider: 'kimi', connection: 'kimi-desktop', displayName: 'Kimi Desktop', ready: reusable },
			].map(item => ({ ...item, access: 'subscription' as const, active: item.ready, configured: item.ready, apiKeyPolicy: 'unsupported' as const, apiKeyConfigured: false })) }),
			setProviderSubscriptionReuse: async (provider, enabled) => {
				subscriptionLogouts.push(provider + '/' + enabled);
				reusable = enabled;
			},
		},
	} };
}
if (new URL(location.href).searchParams.has('apiKeys')) {
	const { api } = globalThis.ashWebWorkbenchHost;
	globalThis.ashWebWorkbenchHost = { api: {
		...api,
		secretStorage: { ...api.secretStorage, readState: async () => ({ status: 'available' }) },
		model: { ...api.model, listProviders: async () => ({ providers: [] }), listCustomProviders: async () => [] },
	} };
}
const projectChanges = new Emitter<void>();
window.addEventListener('pagehide', () => projectChanges.dispose(), { once: true });
const pinnedProjects = new URL(location.href).searchParams.getAll('pinnedProject');
if (pinnedProjects.length) {
	registerWorkbenchServiceContribution({
		service: createServiceIdentifier<BrandedService>('test.pinnedProjects'),
		dependencies: [IStorageService],
		install: ({ container }) => {
			const storage = container.get(IStorageService);
			for (const id of pinnedProjects) storage.store(`sessions.projects.pinned.${id}`, true, StorageScope.PROFILE, StorageTarget.USER);
			return { _serviceBrand: undefined };
		},
	});
}
if (new URL(location.href).searchParams.has('projectCreation')) {
	const { ChatListCatalog, IChatListCatalog, NativeChatCatalogSource } = await import('../../../src/ash/workbench/contrib/sessions/browser/chat/chatListModel.js');
	const { sessionManagementLabel } = await import('../../../src/ash/workbench/contrib/sessions/browser/views/sessionsListHelpers.js');
	const review = { status: 'readyForReview', statusChangedAtUnixMs: Date.now() } as const;
	const question = { status: 'needsInput', statusChangedAtUnixMs: Date.now() } as const;
	const projectPdfPreview = new URL(location.href).searchParams.has('projectPdfPreview');
	const missingProjectPdf = new URL(location.href).searchParams.has('missingProjectPdf');
	const projectRecents = new URL(location.href).searchParams.get('projectRecents');
	const projectSidebarTree = new URL(location.href).searchParams.has('projectSidebarTree');
	const remote = new SyncDescriptor(class implements ChatListSource {
		private readonly loaded = observableValue(this, false);
		private readonly member = observableValue(this, true);
		readonly snapshot = derived<ChatListSnapshot>(reader => {
			const loaded = this.loaded.read(reader);
			return {
				entries: projectRecents ? [{
					id: 'older', externalConversationId: 'older', title: 'Older chat', updatedAt: Date.now() - 3600000,
					...(projectRecents === 'groups' && { sessionId: sessionIdentity('Host A', 'same', 'local-agent-host') }),
					status: { state: 'needsInput', label: sessionManagementLabel(question) },
					selected: false, defaultIcon: Lxicon.chatSession, open: async () => {},
				}, {
					id: 'recent', externalConversationId: 'recent', projectId: projectRecents === 'remote' && this.member.read(reader) ? 'g-p-research' : undefined,
					title: projectRecents === 'artifacts' ? 'Create a spreadsheet with multiple worksheets, formulas and a monthly summary' : 'Recent chat',
					...(projectRecents === 'artifacts' && { sessionId: 'layout', rootThreadId: 'thread' }),
					...(projectRecents === 'groups' && { sessionId: sessionIdentity('Host B', 'same', 'local-agent-host') }),
					status: { state: 'idle', label: sessionManagementLabel(review) },
					selected: false, defaultIcon: Lxicon.chatSession, updatedAt: Date.now(), pinned: true,
					rename: async () => {}, setPinned: () => {},
					project: { current: 'g-p-research', destinations: [], move: async () => { this.member.set(false); } },
					open: async () => { document.body.dataset.openedConversation = 'recent'; },
				}] : loaded ? [{
					id: 'research-conversation', projectId: 'g-p-research', title: 'Research conversation', selected: false, defaultIcon: Lxicon.chatSession,
					open: async () => { document.body.dataset.openedConversation = 'research-conversation'; },
				}] : [],
				projects: [{ id: 'g-p-research', title: 'Remote research', history: projectSidebarTree && !loaded
					? { state: 'idle', load: () => this.loaded.set(true, undefined) } : { state: 'complete' } }],
			};
		});
	});
	getSingletonServiceDescriptors().find(([id]) => id === IChatListCatalog)![1] = new SyncDescriptor(ChatListCatalog, [
		projectRecents === 'groups' ? [new SyncDescriptor(NativeChatCatalogSource), remote] : [remote],
	]);
	const projects = new Map<string, Project & { scope?: ProjectScope; }>();
	if (new URL(location.href).searchParams.has('chatProject')) {
		projects.set('chat-project', { id: 'chat-project', name: 'Chat project', scope: 'chat', description: '', materials: [], revision: 1, archived: false, sessionCount: 0, sessionIds: [] });
	}
	if (projectRecents === 'local') {
		projects.set('local-research', {
			id: 'local-research', name: 'Local research', description: '', revision: 1, archived: false,
			sessionCount: 2, sessionIds: [], externalConversationIds: ['older', 'recent'], materials: [],
		});
	}
	if (projectPdfPreview || projectSidebarTree) {
		const { registerChatWorkspaceNavigation } = await import('../../../src/ash/sessions/contrib/chat/electron-browser/chatWorkspace.contribution.js');
		const { CHAT_WORKSPACE_ENTRY_REQUEST, CHAT_WORKSPACE_NAVIGATION_ID, SHOW_CHAT_WORKSPACE_COMMAND } = await import('../../../src/ash/workbench/services/sessions/common/chatWorkspace.js');
		const { IAgentWindowService } = await import('../../../src/ash/workbench/services/sessions/common/agentWindowService.js');
		const registrations = new DisposableStore();
		registrations.add(registerChatWorkspaceNavigation());
		const entry = {
			id: 'chat', agentWindowMode: 'chat', content: 'conversation', sidebarContainerId: CHAT_WORKSPACE_NAVIGATION_ID,
			restoreCommand: SHOW_CHAT_WORKSPACE_COMMAND, conversationKind: 'chat', activityContext: 'sessions.activity.chatSelected', focus: 'conversation',
		} as const;
		registrations.add(CommandsRegistry.register(SHOW_CHAT_WORKSPACE_COMMAND, (accessor, source) => source === CHAT_WORKSPACE_ENTRY_REQUEST
			? entry : accessor.get(IAgentWindowService).openEntry(entry)));
		registrations.add(CommandsRegistry.register('sessions.open.new', accessor => accessor.get(IAgentWindowService).openEntry(entry)));
		window.addEventListener('pagehide', () => registrations.dispose(), { once: true });
	}
	if (projectPdfPreview) {
		const { createBuiltinExtensionFixture } = await import('./builtinExtensionsFixture.js');
		const { projectMaterialFilesScheme } = await import('../../../src/ash/platform/projects/common/projectMaterialFiles.js');
		const resource = URI.parse('fixture-project:/report.pdf');
		const content = new TextEncoder().encode('Fixture PDF');
		const image = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DQAAAEgQGALFXOsAAAAABJRU5ErkJggg=='), character => character.charCodeAt(0));
		const id = 'pdf-project';
		projects.set(id, {
			id, name: 'PDF project', description: '', revision: 1, archived: false, sessionCount: 0, sessionIds: [],
			materials: [{ kind: 'file', name: 'report.pdf', resource, sizeBytes: content.length }],
		});
		registerWorkbenchServiceContribution({
			service: createServiceIdentifier<BrandedService>('test.projectPdf'), dependencies: [IFileService],
			install: ({ container, register, blockRestorationUntil }) => {
				const provider = register(new InMemoryFileSystemProvider());
				const files = container.get(IFileService);
				register(files.registerProvider(resource.scheme, provider));
				if (missingProjectPdf) register(files.registerProvider(projectMaterialFilesScheme, provider));
				else blockRestorationUntil(provider.writeFile(resource, content, { create: true, overwrite: false, unlock: false }).then(() => undefined));
				return { _serviceBrand: undefined };
			},
		});
		globalThis.ashWebWorkbenchHost = { api: {
			...globalThis.ashWebWorkbenchHost.api,
			extensions: createBuiltinExtensionFixture('ash.pdf-preview'),
			...(missingProjectPdf ? { userDataHome: URI.file('/fixture-profile') } : {}),
			pdf: {
				_serviceBrand: undefined,
				open: async () => ({
					page: async page => ({
						page, pageCount: 1, revision: 0, sha256: '', width: 1, height: 1, widthPoints: 1, heightPoints: 1,
						text: 'Fixture PDF', textTruncated: false, characters: [], annotations: [], annotationsTruncated: false,
						imageSize: image.length, imageSha256: '', fileSize: content.length,
					}),
					image: async () => image,
					export: async () => { throw new Error('Unexpected export of the preview fixture'); },
					dispose() { }, [Symbol.dispose]() { },
				}),
			},
		} };
	}
	const defaultProjectFolders = new URL(location.href).searchParams.has('defaultProjectFolders');
	if (defaultProjectFolders) {
		const { IProjectFolderService } = await import('../../../src/ash/platform/storage/common/profileStorageService.js');
		const allocated = new Set<string>();
		const path = (name: string, index: number) => {
			let candidate: string;
			do {
				candidate = '/Documents/Ash/' + name + (index === 1 ? '' : ' ' + index);
				index++;
			} while (allocated.has(candidate));
			return candidate;
		};
		registerWorkbenchServiceContribution({
			service: IProjectFolderService, dependencies: [],
			install: () => ({
				preview: async (name, start) => path(name, start),
				ensure: async (_id, name, start) => {
					const folder = path(name, start);
					allocated.add(folder);
					document.body.dataset.allocatedFolder = folder;
					return folder;
				},
			}),
		});
	}
	const codeProjectCreation = new URL(location.href).searchParams.has('codeProjectCreation');
	const projectThreads = new URL(location.href).searchParams.has('projectThreads');
	const codeProjectEdit = new URL(location.href).searchParams.has('codeProjectEdit');
	const codeProjectPrimary = new URL(location.href).searchParams.has('codeProjectPrimary');
	let failCodeSave = codeProjectCreation;
	let failColorSave = codeProjectEdit;
	if (codeProjectEdit || codeProjectPrimary || projectThreads) {
		const id = 'code-project';
		const materials = codeProjectPrimary
			? ['first', 'second'].map(name => ({ kind: 'folder' as const, name, resource: URI.file(`/workspace/${name}`) }))
			: [];
		const sessionIds = projectThreads ? [sessionIdentity('Host A', 'same', 'local-agent-host')] : [];
		projects.set(id, { id, name: 'Code project', scope: 'code', description: '', materials, primaryFolder: materials[0]?.resource, revision: 1, archived: false, sessionCount: sessionIds.length, sessionIds,
			...(projectThreads && { description: 'Check the release before publishing.', repositoryUrls: ['https://github.com/example/research'] }),
		});
		if (projectThreads) projects.set('second', { id: 'second', name: 'Another project', scope: 'code', description: '', materials: [], revision: 1, archived: false, sessionCount: 0, sessionIds: [] });
	}
	const catalogCreation = new URL(location.href).searchParams.has('catalogCreation');
	if (codeProjectCreation || catalogCreation) {
		const { FileDialogService } = await import('../../../src/ash/workbench/services/dialogs/browser/fileDialogService.js');
		let folder = 0;
		const title = new URL(location.href).searchParams.get('locale') === 'zh-CN' ? '选择文件夹' : 'Choose a folder';
		FileDialogService.prototype.showOpenDialog = async options => {
			if (options.title !== title || options.canSelectFiles || !options.canSelectFolders || options.availableFileSystems?.join() !== 'file') {
				throw new Error('Expected a local folder picker');
			}
			const name = ['first', 'second'][folder] ?? `folder-${folder + 1}`;
			folder++;
			return [URI.file(`/workspace/${name}`)];
		};
	}
	const scheduled = new Set<string>(projectThreads ? ['code-project'] : []);
	const completed = {
		status: 'completed', workflowId: 'fixture', labels: [], issueUrl: undefined, issueState: undefined, priority: undefined,
		sessionId: undefined, threadId: undefined, tokens: 0, tokensComplete: true, durationMs: 0, error: undefined,
	} as const;
	const issues: SymphonyConversation[] = projectThreads ? [
		{ ...completed, id: 'task', projectId: 'code-project', title: 'Verify release notes', identifier: 'DEV-1', stage: 'inReview' },
		{ ...completed, id: 'foreign', projectId: 'second', title: 'Unrelated issue', identifier: 'DEV-2', stage: 'done' },
	] : [];
	globalThis.ashWebWorkbenchHost = { api: {
		...globalThis.ashWebWorkbenchHost.api,
		...((catalogCreation || projectThreads) && { symphony: {
			isAvailable: true,
			onDidChange: projectChanges.event,
			read: async () => ({ workflows: [], conversations: issues }),
			messages: async (id: string) => ({ conversation: issues.find(issue => issue.id === id), description: '', messages: [] }),
			projects: {
				list: async () => [...projects.values()].filter(project => scheduled.has(project.id)).map(project => ({
					...project, createdAtMs: 1, updatedAtMs: 1, sourceFolders: [], repositoryUrls: project.repositoryUrls ?? [],
				})),
				setIncluded: async ({ id }: Pick<Project, 'id'>, included: boolean) => {
					if (included) scheduled.add(id); else scheduled.delete(id);
					projectChanges.fire();
				},
			},
		} as unknown as import('../../../src/ash/platform/symphony/common/symphonyService.js').ISymphonyBackend }),
		projects: {
			...disconnectedApi.projects,
			onDidChange: projectChanges.event,
			list: async scope => [...projects.values()].filter(project => !scope || (project.scope ?? 'chat') === scope),
			read: async (id, scope) => {
				const project = projects.get(id);
				if (!project || scope && (project.scope ?? 'chat') !== scope) throw new Error('Project not found');
				return project;
			},
			create: async (id, name, description, materials, scope = 'chat', appearance, repositoryUrls) => {
				if (defaultProjectFolders) {
					const folder = materials[0];
					if (materials.length !== 1 || folder?.kind !== 'folder' || folder.resource.path !== document.body.dataset.allocatedFolder) {
						throw new Error('Expected the allocated folder to be saved with the project');
					}
					document.body.dataset.savedProject = [scope, name, folder.resource.path].join('|');
				}
				if (catalogCreation && (scope !== 'code' || materials[0]?.kind !== 'folder' || repositoryUrls?.[0] !== 'https://github.com/example/research')) {
					throw new Error('Expected shared project folders and repository URLs');
				}
				if (codeProjectCreation) {
					if (scope !== 'code' || description || materials.length !== 1 || materials[0]?.kind !== 'folder' || materials[0].resource.path !== '/workspace/second') {
						throw new Error('Expected only the remaining source folder in the Code project');
					}
					if (failCodeSave) {
						failCodeSave = false;
						throw new Error('Synthetic save failure');
					}
				}
				const now = Date.now();
				const project: Project = { id, name, description, materials, repositoryUrls, ...appearance, revision: 1, archived: false, createdAtMs: now, updatedAtMs: now, sessionCount: 0, sessionIds: [] };
				projects.set(id, { ...project, scope });
				projectChanges.fire();
				return project;
			},
			update: async (project, name, description, materials, primaryFolder) => {
				if (projects.get(project.id)?.revision !== project.revision) throw new Error('Unexpected project revision');
				const saved = { ...project, name, description, materials, primaryFolder: primaryFolder ?? project.primaryFolder, revision: project.revision + 1 };
				projects.set(saved.id, saved);
				projectChanges.fire();
				return saved;
			},
			archive: async project => {
				const current = projects.get(project.id);
				if (!current || current.revision !== project.revision) throw new Error('Unexpected project revision');
				const archived = { ...current, archived: true, revision: current.revision + 1 };
				projects.set(project.id, archived);
				projectChanges.fire();
				return archived;
			},
			remove: async project => {
				if (projects.get(project.id)?.revision !== project.revision) throw new Error('Unexpected project revision');
				projects.delete(project.id);
				projectChanges.fire();
			},
			setAppearance: async (project, field, value) => {
				const current = projects.get(project.id);
				if (!current || current.revision !== project.revision) throw new Error('Unexpected project revision');
				if (current[field] === value) throw new Error('Appearance field is already saved');
				if (field === 'color' && failColorSave) {
					failColorSave = false;
					throw new Error('Synthetic color save failure');
				}
				const saved = { ...current, [field]: value, revision: current.revision + 1 };
				projects.set(saved.id, saved);
				projectChanges.fire();
				return saved;
			},
		},
	} };
}
let testMods: ReturnType<typeof import('./modsFixture.js').createModsFixture> | undefined;
if (new URL(location.href).searchParams.has('search') || new URL(location.href).searchParams.has('sidebarGroups')) {
	const params = new URL(location.href).searchParams;
	const updatedAt = Number(params.get('projectUpdatedAt') ?? Date.now());
	const createdAt = Number(params.get('projectCreatedAt') ?? updatedAt);
	const sessionIds = params.has('sidebarGroups')
		? ['same', ...params.getAll('projectSession')].map(id => sessionIdentity('Host A', id, 'local-agent-host')) : [];
	const project = {
		id: 'search-project', revision: 1, name: 'Search project fixture', archived: false, sessionCount: sessionIds.length,
		description: 'Synthetic project for Search navigation',
		materials: params.has('projectPicker')
			? [{ kind: 'folder' as const, name: 'source', resource: URI.file('/workspace/host-a') }] : [],
		sessionIds,
		updatedAtMs: updatedAt, createdAtMs: createdAt,
	};
	const unexpectedAutomation = async (): Promise<never> => { throw new Error('Search must not mutate or run the fixture schedule'); };
	globalThis.ashWebWorkbenchHost = {
		api: {
			...globalThis.ashWebWorkbenchHost!.api,
			projects: {
				...disconnectedApi.projects,
				onDidChange: projectChanges.event,
				list: async scope => {
					if (testMods) await testMods.beforeList();
					if (!new URL(location.href).searchParams.has('scopedProjects') || scope !== 'chat') return [project];
					return [
						{ ...project, id: 'chat-project', sessionIds: [] },
						{ ...project, id: 'chat-only', name: 'Chat only', sessionIds: [] },
					];
				},
				read: async id => {
					if (project.id !== id) throw new Error('Project not found');
					return project;
				},
			},
			automation: {
				onDidChange: Event.None,
				list: async () => [{
					id: 'search-schedule', revision: 1, status: 'enabled', createdAt: 1, updatedAt: 1, nextRunAt: null,
					definition: { title: 'Daily search fixture', prompt: 'Synthetic schedule for Search navigation', directory: '/tmp/search-fixture', session: { type: 'new' }, schedule: { type: 'interval', anchor: 1, minutes: 1440 } },
				}],
				runs: async () => [], preview: async () => [],
				save: unexpectedAutomation, delete: unexpectedAutomation, run: unexpectedAutomation,
				getRun: unexpectedAutomation, stop: unexpectedAutomation, readResult: async () => ({ output: '', files: [] }),
			},
		},
	};
}
let completeCustomizeDetails = (): void => { };
let setNativeGitHubEnabled: (enabled: boolean) => void;
type CustomizeReadMode = 'ready' | 'hold' | 'fail' | 'offline';
let customizeDetailsRead: CustomizeReadMode = 'ready';
window.addEventListener('pagehide', () => completeCustomizeDetails(), { once: true });
// Synthetic catalogs exercise the real Sessions composition without using a personal profile.
if (new URL(location.href).searchParams.has('customize')) {
	const skillNames = ['research-notes', 'writing-guide'];
	const catalog = { generation: 1, skills: skillNames.map((name): SkillDescriptor => ({
		id: { source: 'fixture', name }, sourceKind: 'user',
		firstInstalledAt: name === 'research-notes' ? 300 : 100,
		description: name === 'writing-guide' ? 'Reusable writing instructions.' : 'Reusable research instructions.',
		metadata: { author: 'Ash', verified: 'true' },
		contentDigest: 'a'.repeat(64), enabled: true, compatible: true,
	})) };
	catalog.skills.push({
		id: { source: 'extension_packages-ash.pr-review@ash:skill-source:pr-review', name: 'pr-review' }, sourceKind: 'extensions',
		package: { id: 'ash.pr-review@ash', loadRelease: async () => ({ developer: { name: 'Ash', verified: true }, version: '1.0.0', updatedAt: '2026-10-22' }) },
		description: 'Reusable pr-review instructions with a deliberately long description to verify card wrapping without pushing actions outside the page.',
		contentDigest: 'b'.repeat(64), enabled: true, compatible: true,
	});
	for (const name of ['code-review', 'skill-creator']) {
		catalog.skills.push({
			id: { source: 'builtin:skill-source:ash-release', name }, sourceKind: 'builtIn',
			description: 'Bundled instructions.', contentDigest: 'c'.repeat(64), enabled: name === 'code-review', compatible: true,
		});
	}
	const nativeGitHub = new URL(location.href).searchParams.get('nativeGitHub');
	let providerEnabled = nativeGitHub === 'enabled';
	let providerRevision = 1;
	const wordTool = {
		name: 'mcp_ash_word_read_file', definitionDigest: 'd'.repeat(64), title: 'Read document',
		description: 'Read the saved Word document.', readOnly: true, permission: 'ask' as 'allow' | 'ask' | 'deny',
	};
	const builtInProviders = () => ({
		revision: providerRevision, canChangeEnablement: true,
		installedTools: installed.some(item => item.installationId === 'new-docs') ? { 'new-docs': [wordTool] } : undefined,
		providers: nativeGitHub ? [{ id: 'ash.github', enabled: providerEnabled, running: providerEnabled, tools: [] }] : [],
	});
	const withArtwork = new URL(location.href).searchParams.has('registryArtwork');
	const artwork = new Set(withArtwork ? ['ash.github@ash', 'ash.linear@ash', 'fixture.package-0', 'fixture.skill@ash'] : []);
	const withPluginSkills = new URL(location.href).searchParams.has('pluginSkills');
	if (withPluginSkills) {
		for (const [source, name, sourceKind, id] of [
			['plugin-fixture.local:skill-source:local-notes', 'local-notes', 'plugin', 'fixture.local'],
			['extension_packages-ash.github@ash:skill-source:code-review', 'code-review', 'extensions', 'ash.github@ash'],
			['extension_packages-fixture.skill@ash:skill-source:standalone', 'standalone', 'extensions', 'fixture.skill@ash'],
		] as const) {
			catalog.skills.push({
				...catalog.skills[0]!, id: { source, name }, sourceKind, description: source, enabled: false, firstInstalledAt: name === 'standalone' ? 500 : 400,
				package: { id, loadRelease: async () => ({ developer: { name: 'Ash', verified: id === 'ash.github@ash' }, version: '1.0.0', installedSizeBytes: 512 }) },
			});
		}
	}
	const standaloneMcp = new URL(location.href).searchParams.has('standaloneMcp');
	const summaries = ['Data explorer', 'Document studio', 'Team knowledge', 'Writing companion'].map((displayName, index) => ({
		id: `fixture.package-${index}`, version: '1.0.0', packageType: standaloneMcp && index === 0 ? 'mcp' : 'plugin', displayName, description: `Tools and reusable instructions for ${displayName.toLowerCase()}.`,
	}));
	if (withPluginSkills) {
		const packages = [
			['ash.github@ash', 'GitHub', 'Work with repositories, issues, pull requests and workflow checks.'],
			['ash.linear@ash', 'Linear', 'Track issues, projects and cycles with your team.'],
			['ash.chatgpt-web@ash', 'ChatGPT Web', 'Use ChatGPT conversations and models in Agent Window Chat.'],
			['fixture.skill@ash', 'Standalone', 'Reusable instructions for the current workspace.'],
		] as const;
		summaries.splice(0, summaries.length, ...packages.map(([id, displayName, description]) => ({
			hasIcon: artwork.has(id),
			recommendationRank: ['ash.chatgpt-web@ash', 'ash.github@ash', 'ash.linear@ash', 'fixture.skill@ash'].indexOf(id) + 1,
			updatedAt: id === 'fixture.skill@ash' ? '2026-12-13' : '2026-12-12',
			...(id === 'ash.chatgpt-web@ash' && { localizedDescriptions: { en: 'Continue ChatGPT conversations.', 'zh-CN': '继续 ChatGPT 对话。' } }),
			id, version: nativeGitHub && id === 'ash.github@ash' ? '1.1.1' : '1.0.0', packageType: id === 'fixture.skill@ash' ? 'skill' : 'plugin', displayName, description,
		})));
	}
	if (new URL(location.href).searchParams.has('builtInSkillListing')) {
		summaries.unshift({ id: 'ash.code-review@ash', version: '1.0.3', packageType: 'skill', displayName: 'Code Review', description: 'Review a code change.' });
		catalog.skills.push({ ...catalog.skills[0]!, id: { source: 'fixture', name: 'code-review' }, description: 'My own review checklist.' });
	}
	const githubIdentity = { name: 'github', publisher: 'ash', version: '0.1.0', displayName: 'GitHub' };
	const manifestJson = JSON.stringify({
		...githubIdentity, author: 'Ash', description: 'Native GitHub tools', ashUiTargets: ['agents'], ashRuntime: { kind: 'rust' },
		ashAgentPlugin: {
			icon: 'github', updatedAt: '2026-12-12', overview: 'Native GitHub overview',
			skills: ['code-review'],
			connector: { accountProvider: 'github', apiUrl: 'https://api.github.com', toolSet: 'core.github',
				mcp: { connectorId: 'builtin:ash.github:connector:github', url: 'https://api.githubcopilot.com/mcp/' } },
		},
	});
	const digest = nativeGitHub ? await crypto.subtle.digest('SHA-256', new TextEncoder().encode(manifestJson)) : undefined;
	if (nativeGitHub) {
		if (!withPluginSkills) {
			summaries.push({ ...(withArtwork && { hasIcon: true }), id: 'ash.github@ash', version: '1.1.1', packageType: 'plugin', displayName: 'GitHub', description: 'GitHub via MCP' });
		}
		summaries.push({ id: 'ash.github@other', version: '1.0.0', packageType: 'plugin', displayName: 'GitHub', description: 'Another source' });
	}
	const packageConnector = new URL(location.href).searchParams.get('packageConnector');
	const withPackageConnector = packageConnector !== null;
	const nativeAccount = packageConnector === 'native';
	const packageIssue = packageConnector === 'broken';
	const packageIssues: Awaited<ReturnType<typeof disconnectedApi.connectors.list>>['packageIssues'] = packageIssue ? { 'fixture.package-0': 'missingService' } : {};
	const installed: Awaited<ReturnType<typeof disconnectedApi.extensionManagement.install>>[] = withPackageConnector ? [{
		installationId: 'installed:fixture.package-0', firstInstalledAt: 400, package: { id: 'fixture.package-0', version: '1.0.0', digest: 'a'.repeat(64) }, state: 'installed',
		...(withArtwork && { summary: { id: 'fixture.package-0', version: '1.0.0', packageType: 'plugin', displayName: 'Data explorer', description: 'Data tools', hasIcon: true } }),
		capabilities: [
			{ reference: { id: 'connector:library' }, kind: 'connector', id: 'library', contractVersion: '1', permissions: [], authenticationProvider: 'library' },
			...nativeAccount ? [] : [{ reference: { id: 'mcp:fixture.mcp' }, kind: 'mcp' as const, id: 'fixture.mcp', contractVersion: '1', permissions: [], authenticationProvider: null }],
		],
	}] : [];
	const upgradeDocs = new URL(location.href).searchParams.has('upgradeDocs');
	const docsCapabilities = ([
		['connector', 'document-provider'], ['mcp', 'word-files'], ['mcp', 'word-live'], ['skill', 'word'],
	] as const).map(([kind, id]) => ({ reference: { id: kind + ':' + id }, kind, id, contractVersion: '1', permissions: [], authenticationProvider: null }));
	if (upgradeDocs) {
		summaries.unshift({ id: 'ash.docs@ash', version: '0.9.0', packageType: 'plugin', displayName: 'Word', description: 'Edit documents' });
		installed.push({
			installationId: 'old-docs', firstInstalledAt: 150, package: { id: 'marketplace.docs@ash', version: '0.2.0', digest: 'a'.repeat(64) },
			summary: { id: 'marketplace.docs@ash', version: '0.2.0', displayName: 'Docs', packageType: 'plugin', description: 'Old Docs' },
			successorId: 'ash.docs@ash', state: 'installed', capabilities: [],
		});
	}
	const docsPlugin = new URL(location.href).searchParams.has('docsPlugin');
	if (docsPlugin) {
		const { FileDialogService } = await import('../../../src/ash/workbench/services/dialogs/browser/fileDialogService.js');
		FileDialogService.prototype.showOpenDialog = async options => {
			if (options.canSelectFiles && !options.canSelectMany && options.filters?.[0]?.extensions.join() === 'docx') {
				document.body.dataset.docsPicked = 'true';
			}
			return undefined;
		};
		for (const id of ['marketplace.docs@ash', 'marketplace.docs@other']) {
			summaries.push({ id, version: '0.2.0', packageType: 'plugin', displayName: 'Docs', description: 'Edit Word files.' });
			installed.push({
				installationId: 'installed:' + id, package: { id, version: '0.2.0', digest: 'a'.repeat(64) }, state: 'installed',
				capabilities: [
					{ reference: { id: 'picker:' + id }, kind: 'connector', id: 'word-app', contractVersion: '1', permissions: [], authenticationProvider: null },
					{ reference: { id: 'mcp:' + id }, kind: 'mcp', id: 'docs', contractVersion: '1', permissions: [], authenticationProvider: null },
				],
			});
		}
	}
	if (withPluginSkills) {
		for (const [id, name] of [['ash.github@ash', 'code-review'], ['fixture.skill@ash', 'standalone']] as const) {
			installed.push({
				installationId: 'installed:' + id, package: { id, version: '1.0.0', digest: 'a'.repeat(64) }, state: 'installed',
				firstInstalledAt: name === 'standalone' ? 500 : 400,
				...(name !== 'standalone' && { summary: { ...summaries.find(item => item.id === id)!, version: '1.0.0' } }),
				capabilities: [{ reference: { id: 'skill:' + name }, kind: 'skill', id: name, contractVersion: '1', permissions: [], authenticationProvider: null }],
			});
		}
	}
	const policy = {
		revision: 1,
		extensions: installed.filter(item => item.package.id.startsWith('marketplace.docs@')).map(({ installationId, package: pkg }) =>
			({ installationId, package: pkg, enabled: true, granted: false, entrypoint: null })),
	};
	const extensionChanges = new Emitter<ServerNotification>();
	let generation = providerRevision + installed.length;
	const notifyExtensionsChanged = () => extensionChanges.fire({ method: 'extensions/changed', params: { instanceId: 'fixture', generation: ++generation } });
	setNativeGitHubEnabled = enabled => {
		providerEnabled = enabled;
		providerRevision++;
		notifyExtensionsChanged();
	};
	window.addEventListener('pagehide', () => extensionChanges.dispose(), { once: true });
	const serverEvents = globalThis.ashWebWorkbenchHost!.api.events;
	globalThis.ashWebWorkbenchHost = { api: {
		...globalThis.ashWebWorkbenchHost!.api,
		userDataHome: URI.file('/fixture-profile'),
		events: {
			_serviceBrand: undefined,
			subscribe(listener) {
				const server = serverEvents.subscribe(listener);
				const changes = extensionChanges.event(listener);
				return { dispose() { server.dispose(); changes.dispose(); } };
			},
		},
		skills: {
			...disconnectedApi.skills, list: async () => catalog,
			read: async () => {
				const mode = customizeDetailsRead;
				if (mode === 'offline') throw new Error('Skill inventory unavailable');
				customizeDetailsRead = 'ready';
				if (mode === 'fail') throw new Error('Synthetic detail failure');
				if (mode === 'hold') await new Promise<void>(resolve => { completeCustomizeDetails = resolve; });
				return { revision: 1, catalog, diagnostics: [] };
			},
		},
		plugins: { ...disconnectedApi.plugins, list: async () => ({ revision: 1, activationGeneration: 1, packages: [{
			id: 'fixture.local', firstInstalledAt: 200, version: '1.0.0', digest: 'a'.repeat(64), displayName: 'Local productivity', permissions: [],
			hasEditorExtensions: true, enabled: true, granted: withPluginSkills, effective: withPluginSkills, revoked: false,
		}] }) },
		connectors: { ...disconnectedApi.connectors, list: async () => ({
			generation: 1,
			packageIssues,
			connectors: packageIssue ? [] : [{
				id: withPackageConnector ? 'marketplace:fixture.package-0:connector:library' : 'fixture.connector', displayName: 'Team library', description: 'Search shared project documents.',
				runtimeServerId: nativeAccount ? null : withPackageConnector ? 'marketplace:fixture.package-0:mcp:fixture.mcp' : 'fixture.mcp', mcpServerId: null,
				definitionDigest: 'a'.repeat(64), connectionGeneration: 1, enabled: false, state: { status: 'disconnected' },
				availableActions: packageConnector === 'choice' ? ['connectOAuth', 'connectApiToken'] : [],
				oauthMethods: packageConnector === 'choice' ? ['browser'] : [], credentialCleanupPending: false,
			}],
		}) },
		extensions: digest ? {
			...disconnectedApi.extensions,
			list: async () => ({ generation: 1, diagnostics: [], extensions: [{
				...githubIdentity, id: 'ash.github', sourceKind: 'builtIn', manifestJson,
				manifestSha256: 'sha256:' + [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join(''),
				packageSha256: 'sha256:' + 'b'.repeat(64),
			}] }),
		} : disconnectedApi.extensions,
		extensionManagement: {
			...disconnectedApi.extensionManagement,
			icon: async ({ packageId, version }) => (artwork.has(packageId)
				&& summaries.some(item => item.id === packageId && item.version === version))
				|| (upgradeDocs && withArtwork && packageId === 'ash.docs@ash' && version === '0.9.0') ? {
				mediaType: 'image/svg+xml', dataBase64: btoa('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><circle cx="16" cy="16" r="14" fill="#3080ED"/></svg>'),
			} : null,
			builtInProviders: async () => builtInProviders(),
			setToolPermission: async params => {
				if (params.id !== 'new-docs' || params.expectedRevision !== providerRevision || params.tools[wordTool.name] !== wordTool.definitionDigest) {
					throw new Error('Unexpected installation, revision or tool definition');
				}
				wordTool.permission = params.permission;
				providerRevision++;
				notifyExtensionsChanged();
				return builtInProviders();
			},
			setBuiltInProviderEnablement: async params => {
				if (params.id !== 'ash.github' || params.expectedRevision !== providerRevision) { throw new Error('Unexpected provider or revision'); }
				setNativeGitHubEnabled(params.enabled);
				return builtInProviders();
			},
			listInstalled: async () => ({ instanceId: 'fixture', generation, packages: installed }),
			acquireCapability: async ({ capability }) => {
				if (withPackageConnector && capability.id === 'mcp:fixture.mcp') {
					return {
						lease: { id: 'library', capability, installationId: 'installed:fixture.package-0' },
						spec: { kind: 'mcp', contractVersion: '1', transport: { type: 'streamableHttp', url: 'https://library.example.test/mcp' }, networkHosts: ['library.example.test'] },
					};
				}
				if (!docsPlugin || capability.id !== 'picker:marketplace.docs@ash') throw new Error('Unknown fixture connector');
				return {
					lease: { id: 'docs-picker', capability, installationId: 'installed:marketplace.docs@ash' },
					spec: { kind: 'connector', contractVersion: '1', authenticationProvider: null, mcp: null },
				};
			},
			releaseCapability: async ({ leaseId }) => {
				if (leaseId === 'library') { document.body.dataset.libraryReleased = 'true'; }
				if (leaseId === 'docs-picker') document.body.dataset.docsReleased = 'true';
			},
			update: async ({ installationId, version }) => {
				if (nativeGitHub && installationId === 'installed:ash.github@ash' && version === '1.1.1') {
					const index = installed.findIndex(item => item.installationId === installationId);
					const current = installed[index]!;
					const result = { ...current, package: { ...current.package, version, digest: 'b'.repeat(64) } };
					installed[index] = result;
					notifyExtensionsChanged();
					return result;
				}
				if (!upgradeDocs || installationId !== 'old-docs' || version !== '0.9.0') throw new Error('Unexpected upgrade');
				const result = {
					installationId: 'new-docs', firstInstalledAt: installed[0]!.firstInstalledAt, package: { id: 'ash.docs@ash', version, digest: 'b'.repeat(64) },
					summary: summaries[0], state: 'installed' as const, capabilities: docsCapabilities,
				};
				installed.splice(0, 1, result);
				notifyExtensionsChanged();
				return result;
			},
			install: async ({ packageId, version }) => {
				if (new URL(location.href).searchParams.has('installFails')) throw new Error('Synthetic installation failure');
				if (installed.some(item => item.package.id === packageId)) throw new Error('Duplicate installation');
				const result = {
					firstInstalledAt: Date.now(), installedSizeBytes: 25165824, installationId: `installed:${packageId}`, package: { id: packageId, version: version!, digest: 'a'.repeat(64) }, state: 'installed' as const,
					summary: summaries.find(item => item.id === packageId && item.version === version),
					capabilities: standaloneMcp && packageId === 'fixture.package-0'
						? [{ reference: { id: 'mcp:data' }, kind: 'mcp' as const, id: 'data', contractVersion: '1', permissions: [], authenticationProvider: null }]
						: [{ reference: { id: `skill:${packageId}` }, kind: 'skill' as const, id: 'fixture-skill', contractVersion: '1', permissions: [], authenticationProvider: null }],
				};
				installed.push(result);
				notifyExtensionsChanged();
				return result;
			},
			editorExtensions: async () => policy,
			setEditorExtensionPolicy: async ({ installationId, expectedRevision, action }) => {
				const item = policy.extensions.find(value => value.installationId === installationId);
				if (!item || expectedRevision !== policy.revision) throw new Error('Stale policy');
				item.enabled = action === 'enable';
				policy.revision++;
				return policy;
			},
			sources: async () => ({ revision: 1, sources: [{ id: 'Ash fixtures', kind: 'ash', enabled: true, productOwned: true }] }),
			lookup: async ({ packageIds }) => ({ unavailableSources: [], packages: summaries.filter(item => packageIds.includes(item.id)) }),
			search: async ({ query, packageType }) => ({ unavailableSources: [], packages: summaries.filter(item =>
				(!packageType || item.packageType === packageType) && item.displayName.toLowerCase().includes(query.toLowerCase())) }),
			searchPage: async ({ query, cursor, packageType }) => {
				if (query === 'error') throw new Error('Synthetic catalog failure');
				const matches = summaries.filter(item => (!packageType || item.packageType === packageType) && item.displayName.toLowerCase().includes(query.toLowerCase()));
				return { packages: cursor ? matches.slice(2) : matches.slice(0, 2), total: BigInt(matches.length), nextCursor: !cursor && matches.length > 2 ? 'page-two' : null };
			},
			get: async ({ packageId }) => {
				const summary = summaries.find(item => item.id === packageId);
				if (!summary) throw new Error('Release unavailable');
				const word = upgradeDocs && packageId === 'ash.docs@ash';
				const release = installed.find(entry => entry.package.id === packageId && entry.package.version === summary.version);
				const local = { hosting: 'local', apiUrl: null, mcpUrl: null };
				const previews: Record<string, { hosting: string; apiUrl: string | null; mcpUrl: string | null; label: Record<string, string>; description: Record<string, string>; tools: string[]; connectors: Record<string, string> }> = word ? {
					'word-files': {
						...local, label: { en: 'Word file editing' }, description: { en: 'Read local DOCX files, create files and edit copies' },
						tools: ['read_file', 'create_document', 'edit_copy'], connectors: {},
					},
					'word-live': {
						...local, label: { en: 'Word live editing' }, description: { en: 'Read and edit the document open in Microsoft Word on Windows' },
						tools: ['add_comment', 'accept_revision'], connectors: { 'document-provider': 'Microsoft Word' },
					},
				} : docsPlugin ? {
					docs: { ...local, label: {}, description: {}, tools: ['docs_read'], connectors: { 'word-app': 'Word' } },
				} : withPackageConnector ? {
					'fixture.mcp': { apiUrl: null, mcpUrl: null, hosting: 'fixture.mcp_hosted', label: {}, description: {}, tools: [], connectors: { library: 'Team library' } },
				} : {
					data: { ...local, label: { en: 'Data service' }, description: { en: 'Search records' }, tools: ['find', 'read'], connectors: {} },
				};
				return { ...summary,
					...(packageId === 'ash.github@other' && { developer: { name: 'Orion', verified: false }, archiveSizeBytes: 2048 }),
					...(packageId === 'ash.chatgpt-web@ash' && { developer: { name: 'Ash', verified: true }, updatedAt: '2026-12-12', archiveSizeBytes: 35077, downloadSizeBytes: 12058624, uiTargets: ['agents'] as const, localizedOverviews: { en: 'Open an existing chat.\n\nReload after installation.', 'zh-CN': '打开已有对话。\n\n安装后重新加载窗口。' } }),
					package: release?.package ?? { id: summary.id, version: summary.version, digest: 'a'.repeat(64) }, license: 'MIT', source: 'official', upstream: null,
					capabilities: word || release && (docsPlugin || withPackageConnector) ? (word ? docsCapabilities : release!.capabilities)
						.map(item => item.kind === 'mcp' ? { ...item, mcpPreview: previews[item.id] } : item)
						: summary.packageType === 'mcp' ? [{ kind: 'mcp', id: 'data', contractVersion: '1', permissions: [], authenticationProvider: null, mcpPreview: previews.data }]
						: [{ kind: 'skill', id: 'fixture-skill', contractVersion: '1', permissions: [], authenticationProvider: null }] };
			},
		},
	} };
}
// Sessions Parts need startup workspace storage while debugger processes remain outside this fixture.
const unexpectedTransport = async (): Promise<never> => { throw new Error('Sessions component tests must not launch or use a debug adapter'); };
const meetingsCallEnabled = new URL(location.href).searchParams.has('meetingsCall');
function createCallServiceFixture(): ICallService {
	const changed = new Emitter<void>();
	const screensChanged = new Emitter<void>();
	let state: CallState | undefined;
	let meeting: MeetingInfo | undefined;
	let permissions = { revision: 0, transcription: true, minutes: true, questions: true, sharing: true };
	let screens: ScreenFrame[] = [];
	const jpeg1x1 = Uint8Array.from(atob('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q=='), ch => ch.charCodeAt(0));
	const setState = (next: CallState | undefined) => { state = next; changed.fire(); };
	return {
		_serviceBrand: undefined,
		canStart: true,
		onDidChange: changed.event,
		onDidChangeScreens: screensChanged.event,
		get state() { return state; },
		get screens() { return screens; },
		screenError: undefined,
		async start(deployment) {
			const isChannel = deployment.type === 'invitation' && deployment.credential === 'd'.repeat(64);
			meeting = undefined;
			screens = [];
			setState({
				channelId: isChannel ? 'general' : undefined,
				connection: 'connected',
				muted: true,
				deafened: false,
				microphoneAllowed: true,
				canManage: true,
				screenSharing: false,
				screenAllowed: true,
				participants: [{ id: 'guest', name: 'Alice', muted: true }],
				documents: [],
				error: null,
			});
			screensChanged.fire();
		},
		async mute(muted) { if (state) setState({ ...state, muted }); },
		async deafen(deafened) { if (state) setState({ ...state, deafened }); },
		async selectDevice() { },
		async screenSources() {
			return [
				{ target: { type: 'display', id: 'display-1' }, title: 'Built-in Retina Display', width: 2560, height: 1600 },
				{ target: { type: 'window', id: 'window-1' }, title: 'Ash Editor', width: 1280, height: 800 },
				{ target: { type: 'renderer', id: { session: 's1', width: 1280, height: 720 } }, title: 'This Window', width: 1280, height: 720 },
			];
		},
		async shareScreen() {
			if (!state) return;
			screens = [{ trackId: 'screen-1', participantId: 'guest', data: jpeg1x1 }];
			setState({ ...state, screenSharing: true });
			screensChanged.fire();
		},
		async stopScreenShare() {
			if (!state) return;
			screens = [];
			setState({ ...state, screenSharing: false });
			screensChanged.fire();
		},
		async invite() { return { url: 'https://fixture.invalid', credential: 'e'.repeat(64) }; },
		async shareDocument(document) { if (state) setState({ ...state, documents: [...state.documents, document] }); },
		async unshareDocument(document) { if (state) setState({ ...state, documents: state.documents.filter(d => d.roomId !== document.roomId) }); },
		async leave() {
			screens = [];
			if (state) setState({ ...state, connection: 'ended', screenSharing: false });
			screensChanged.fire();
		},
		async end() {
			screens = [];
			if (state) setState({ ...state, connection: 'ended', screenSharing: false });
			screensChanged.fire();
		},
		async meeting(action) {
			if (action.type === 'setPermission') {
				if (!state?.canManage || action.expectedRevision !== permissions.revision) throw new Error('Access changed');
				permissions = { ...permissions, revision: permissions.revision + 1, [action.permission]: action.enabled };
				if (meeting && !permissions.transcription) meeting = { ...meeting, state: 'paused' };
			} else if (action.type === 'start') {
				meeting = {
					id: 'live', ordinal: 1, title: action.title, host: 'Lance', hostId: 'owner', hostRevision: 0,
					startedAt: 1, endedAt: 0, state: 'recording', confirmed: true, canManage: true, canRead: true, pending: 0, failure: false,
				};
			} else if (meeting && (action.type === 'transferHost' || action.type === 'takeOver')) {
				const owner = action.type === 'takeOver';
				meeting = { ...meeting, host: owner ? 'Lance' : 'Alice', hostId: owner ? 'owner' : action.memberId,
					hostRevision: action.hostRevision + 1, canManage: owner, state: 'paused' };
			}
			return {
				permissions, meetings: meeting ? [meeting] : [], segments: [], hasMore: false,
				hostCandidates: action.type === 'hostCandidates' ? [{ id: 'guest', name: 'Alice', role: 'viewer' }] : undefined,
			};
		},
		async meetingHistory() {
			return { meetings: [], segments: [], hasMore: false };
		},
		async summarizeLocalMeeting({ segments, expectedVersion }) {
			const source = segments[0].sequence;
			return {
				version: expectedVersion + 1, createdAt: Date.now(), fromSequence: source, throughSequence: segments.at(-1)!.sequence,
				items: [
					{ kind: 'summary', text: 'The team reviewed the release plan.', sources: [source] },
					{ kind: 'decision', text: 'Release on Friday.', sources: [source] },
					{ kind: 'action', text: 'Send the release notes.', sources: [source] },
				],
			};
		},
	};
}
globalThis.ashWebWorkbenchHost = {
	api: {
		...globalThis.ashWebWorkbenchHost!.api,
		...(new URL(location.href).searchParams.has('discussions') || meetingsCallEnabled ? { channels: new ChannelServiceFixture(true) } : {}),
		...(meetingsCallEnabled ? { calls: createCallServiceFixture() } : {}),
		debugAdapter: installDebugClientFixture({
			start: unexpectedTransport, send: unexpectedTransport, read: unexpectedTransport, close: unexpectedTransport,
			getConnectionState: async () => 'stopped', onConnectionState: Event.None,
		}),
	},
};
if (new URL(location.href).searchParams.has('automations')) {
	const sendAt = Date.now() + 3600000;
	const scheduled = new URL(location.href).searchParams.has('scheduledMessage');
	globalThis.ashWebWorkbenchHost = {
		api: {
			...globalThis.ashWebWorkbenchHost!.api, automation: {
				onDidChange: Event.None,
				list: async () => scheduled ? [{
					id: 'scheduled-reply', revision: 1, status: 'enabled', createdAt: 1, updatedAt: 1, nextRunAt: sendAt,
					definition: {
						title: 'Reply', prompt: 'Check the pending build', directory: '/tmp',
						session: { type: 'continue', sessionId: 'same', threadId: 'same' }, schedule: { type: 'once', at: sendAt },
					},
				}] : [],
				runs: async () => [],
				getRun: async () => { throw new Error('Unexpected automation run lookup'); },
				preview: async () => [], readResult: async () => ({ output: '', files: [] }),
				save: async () => { throw new Error('Unexpected automation save'); },
				delete: async () => { throw new Error('Unexpected automation delete'); },
				run: async () => { throw new Error('Window restoration must not run automations'); },
				stop: async () => { throw new Error('Window disposal must not stop automations'); },
			}
		}
	};
}
let registerTestSlot: (() => void) | undefined;
const homeEffect = new URL(location.href).searchParams.has('homeEffect');
if (homeEffect || new URL(location.href).searchParams.has('scenes')) {
	const { createBuiltinExtensionFixture } = await import('./builtinExtensionsFixture.js');
	globalThis.ashWebWorkbenchHost = { api: { ...globalThis.ashWebWorkbenchHost!.api, extensions: createBuiltinExtensionFixture(homeEffect ? ['ash.snow', 'test.firefly'] : 'ash.theme-examples') } };
	if (new URL(location.href).searchParams.has('modSlots')) {
		const { IModSurfaceService } = await import('../../../src/ash/workbench/services/extensions/browser/modSurface.js');
		const { ILogService } = await import('../../../src/ash/platform/log/common/log.js');
		const { createModsFixture } = await import('./modsFixture.js');
		registerWorkbenchServiceContribution({
			service: createServiceIdentifier<BrandedService>('test.modSlots'),
			dependencies: [],
			install: ({ register, container }) => {
				registerTestSlot = () => {
					testMods = register(createModsFixture(container.get(IModSurfaceService), container.get(ILogService)));
				};
				return { _serviceBrand: undefined };
			},
		});
	}
}
const themes = WorkbenchThemesRegistry.registerColorThemes([darkColorTheme, lightColorTheme, highContrastDarkColorTheme, highContrastLightColorTheme]);
window.addEventListener('pagehide', () => themes.dispose(), { once: true });
const initialErrorHandler = errorHandler.getUnexpectedErrorHandler();
const multiHost = new URL(location.href).searchParams.has('multiHost') ? installMultiHostSessionsFixture() : undefined;
let openInstalledCatalog: (category: string) => Promise<void>;
if (new URL(location.href).searchParams.has('customize')) {
	registerWorkbenchServiceContribution({
		service: createServiceIdentifier<BrandedService>('test.customizeCatalog'),
		dependencies: [ICommandService],
		install: ({ container }) => {
			openInstalledCatalog = category => container.get(ICommandService).executeCommand<void>('sessions.open.customize', { category, collection: 'yours' });
			return { _serviceBrand: undefined };
		},
	});
}
let setWorkspaceFolderCount: (count: number) => void;
registerWorkbenchServiceContribution({
	service: createServiceIdentifier<BrandedService>('test.workspaceFolderCount'),
	dependencies: [IContextKeyService],
	install: ({ container }) => {
		const contextKeys = container.get(IContextKeyService);
		setWorkspaceFolderCount = count => contextKeys.setContext(WorkspaceFolderCountContext.key, count);
		return { _serviceBrand: undefined };
	},
});
if (new URL(location.href).searchParams.has('treeSearch')) {
	const api = globalThis.ashWebWorkbenchHost.api;
	const root = URI.file('/workspace/host-a');
	globalThis.ashWebWorkbenchHost = {
		workspace: { id: 'fixture', uri: root },
		webWorkspaceClient: {
			list: async () => { throw new Error('Unexpected folder picker'); },
			authorize: async () => { throw new Error('Unexpected folder change'); },
		},
		api: {
			...api,
			fs: {
				...api.fs,
				readBinaryFile: async ({ path }) => { throw new FileNotFoundError(root.joinPathSegment(path)); },
				readDirectory: async () => ({ entries: ['fixture.md', 'readme.md'].map(name => ({ name, fileType: 'file' as const })) }),
			},
		},
	};
}
if (new URL(location.href).searchParams.has('learning')) {
	const { createLearningFixture } = await import('./learningFixture.js');
	const host = globalThis.ashWebWorkbenchHost;
	globalThis.ashWebWorkbenchHost = { ...host, api: { ...host.api, learning: createLearningFixture() } };
}
let main = new SessionsBrowserMain(document.querySelector<HTMLElement>('#app')!, codeSessionsProfile);
window.addEventListener('pagehide', () => main.dispose(), { once: true });
let workbench = await main.open(installWorkbenchServiceContributions);
registerTestSlot?.();
// Component scenarios own their layout rather than inheriting a previous fixture's setting.
const errors: string[] = [];
const errorDetails: string[] = [];
const stopObservingErrors = errorHandler.addListener(error => { errors.push(String(error)); errorDetails.push(error instanceof Error ? error.stack ?? String(error) : String(error)); });
window.addEventListener('pagehide', stopObservingErrors, { once: true });

declare global {
	interface Window {
		ashSessionsIntegration: {
			readonly testMods?: typeof testMods;
			readonly subscriptionLogouts: readonly string[];
			removeWorkSubscription?(): void;
			publishArtifactResource(itemId: string, title: string): Promise<void>;
			openArtifactLink(link: string): Promise<boolean>;
			refreshArtifactCatalog(): Promise<void>;
			updateArtifactResource(itemId: string, markdown: string): Promise<number>;
			searchArtifactAssets: typeof searchArtifactAssets;
			readSavedDraft: typeof readSavedDraft;
			editSelectedSlideExit: typeof editSelectedSlideExit;
			chooseExportFile: typeof chooseExportFile;
			chooseExportedVideo(): Promise<void>;
			chooseMotionVideo(bytes: number[]): Promise<void>;
			chooseDesignTokens(name: string, content: string, global?: boolean): Promise<void>;
			chooseAshFile(content?: number[]): Promise<void>;
			chooseExportedDesignSystem(): Promise<void>;
			chooseDesignSource(content: string): Promise<void>;
			designSystemTool: typeof designSystemTool;
			openCanvasArtifact: typeof openCanvasArtifact;
			stopDesignReview(): void;
			chooseSheetCsv(content: string): Promise<void>;
			chooseDataCsv(content: string): Promise<void>;
			chooseSheetExcel(bytes: number[], extension?: 'xls' | 'xlsx' | 'xlsm'): Promise<void>;
			bindChatSheet(bound: boolean, host?: 'Host A' | 'Host B'): Promise<void>;
			setArtifactSheetCell(row: number, column: number, value: string): void;
			recordModelUsage(): void;
			getUsageReads(): readonly number[];
			refreshProject(): void;
			setDisplayLanguage(locale: 'en' | 'zh-CN'): void;
			openInstalledCatalog(category: string): Promise<void>;
			completeCustomizeDetails(): void;
			setNativeGitHubEnabled(enabled: boolean): void;
			setCustomizeDetailsRead(mode: CustomizeReadMode): void;
			readonly errors: readonly string[];
			readonly multiHost?: ReturnType<typeof installMultiHostSessionsFixture>;
			readonly errorDetails: readonly string[];
			takeErrors(): string[];
			disposeAndCheckErrorHandler(): Promise<boolean>;
			remountAfterDirectDispose(): Promise<void>;
			openChat(): Promise<void>;
			showEmptyEditorArea?(conversationVisible?: boolean): void;
			openTerminalTab?(title?: string): Promise<void>;
			setTheme(id: string): Promise<void>;
			emitMeetingSpeech(text: string, final: boolean): void;
			setTestShortcut(enabled: boolean): void;
			setWorkspaceFolderCount(count: number): void;
			getConfiguration(key: string): unknown;
			updateConfiguration(key: string, value: unknown): Promise<void>;
			setUpdateState(value: UpdateState): void;
			getUpdateInstallCount(): number;
			finishUpdateInstall(fail: boolean): Promise<void>;
		};
	}
}

const testShortcut = new DisposableStore();
window.addEventListener('pagehide', () => testShortcut.dispose(), { once: true });
window.ashSessionsIntegration = {
	testMods,
	subscriptionLogouts, removeWorkSubscription,
	setDisplayLanguage(locale) {
		setNlsMessages(locale, productLanguagePackCatalogs.find(catalog => catalog.locale === locale)!.bundles);
	},
	setTestShortcut(enabled) {
		testShortcut.clear();
		if (!enabled) return;
		const command = 'fixture.unclassifiedShortcut';
		testShortcut.add(CommandsRegistry.register(command, () => {}));
		const rule = { command, when: ContextKeyExpr.has('fixtureFocus'), keybinding: Keybinding.single(logicalKey('F8', { shiftKey: true })) };
		testShortcut.add(KeybindingsRegistry.registerKeybindingRule(rule));
		testShortcut.add(KeybindingsRegistry.registerKeybindingRule(rule));
	},
	publishArtifactResource: (itemId, title) => publishArtifactResource(itemId, title),
	openArtifactLink: link => openArtifactLink(link),
	refreshArtifactCatalog: () => refreshArtifactCatalog(),
	updateArtifactResource: (itemId, markdown) => updateArtifactResource(itemId, markdown),
	searchArtifactAssets: (text, scope, selection) => searchArtifactAssets(text, scope, selection),
	readSavedDraft: kind => readSavedDraft(kind),
	editSelectedSlideExit: edit => editSelectedSlideExit(edit),
	chooseExportFile: extension => chooseExportFile(extension),
	chooseExportedVideo: () => chooseImportFile(undefined, 'mp4', ['mp4', 'webm']),
	chooseMotionVideo: bytes => chooseImportFile(bytes, 'webm', ['mp4', 'webm']),
	chooseDesignTokens: (name, content, global) => chooseImportFile(content, 'json', global ? ['json', 'zip'] : ['ash-design-library', 'json'], name),
	chooseAshFile: content => chooseImportFile(content, 'ash', ['ash']),
	chooseExportedDesignSystem: () => chooseImportFile(undefined, 'zip', ['json', 'zip']),
	chooseDesignSource: content => chooseImportFile(content, 'css', ['css', 'scss', 'sass', 'less', 'json', 'ts', 'tsx', 'js', 'jsx', 'vue', 'svelte', 'html', 'md', 'yaml', 'yml'], 'theme'),
	designSystemTool: (operation, turnId, useChoice) => designSystemTool(operation, turnId, useChoice),
	openCanvasArtifact: id => openCanvasArtifact(id),
	stopDesignReview: () => designSystemReview?.abort(),
	chooseSheetCsv: content => chooseImportFile(content, 'csv', ['csv']),
	chooseDataCsv: content => chooseImportFile(content, 'csv', ['csv', 'tsv']),
	chooseSheetExcel: (bytes, extension = 'xlsx') => chooseImportFile(bytes, extension, ['xlsx', 'xlsm', 'xls']),
	bindChatSheet: (bound, host) => bindChatSheet(bound, host),
	setArtifactSheetCell: (row, column, value) => setArtifactSheetCell(row, column, value),
	getUsageReads: () => usageReads,
	recordModelUsage: () => {
		extraCalls++;
		for (const type of ['modelInvocationRecorded', 'modelUsageRecorded'] as const) {
			usageUpdates.fire({ sessionId: 'profile', threadId: 'thread', durableSequence: extraCalls, update: { type: 'committed', event: { type } } });
		}
	},
	refreshProject: () => projectChanges.fire(),
	completeCustomizeDetails: () => completeCustomizeDetails(),
	setNativeGitHubEnabled: enabled => setNativeGitHubEnabled(enabled),
	openInstalledCatalog: category => openInstalledCatalog(category),
	setCustomizeDetailsRead: mode => { customizeDetailsRead = mode; },
	errors, errorDetails, multiHost,
	setUpdateState: value => { updateState = value; updateChanges.fire(value); },
	getUpdateInstallCount: () => updateInstallCount,
	finishUpdateInstall: async fail => {
		if (fail) await updateInstallation!.error(new Error('Synthetic install failure'));
		else await updateInstallation!.complete();
	},
	openChat: () => workbench.acceptHandoff({ mode: 'chat' }),
	showEmptyEditorArea,
	openTerminalTab,
	takeErrors: () => { errorDetails.splice(0); return errors.splice(0); },
	disposeAndCheckErrorHandler: async () => {
		await workbench.shutdown('windowClose');
		main.dispose();
		return errorHandler.getUnexpectedErrorHandler() === initialErrorHandler;
	},
	remountAfterDirectDispose: async () => {
		main.dispose();
		main = new SessionsBrowserMain(document.querySelector<HTMLElement>('#app')!, codeSessionsProfile);
		workbench = await main.open(installWorkbenchServiceContributions);
	},
	setTheme: id => workbench.configurationService.updateValue('workbench.colorTheme', id),
	emitMeetingSpeech(text, final) {
		if (!meetingSpeech) throw new Error('Enable the meetingSpeech fixture first');
		meetingSpeech.fire({ status: final ? SpeechToTextStatus.Recognized : SpeechToTextStatus.Recognizing, text });
	},
	setWorkspaceFolderCount: count => setWorkspaceFolderCount(count),
	getConfiguration: key => workbench.configurationService.getValue(key),
	updateConfiguration: (key, value) => workbench.configurationService.updateValue(key, value),
};
document.body.dataset.ready = 'true';
