import { WorkerDiffComputationService } from '../../../../../../../editor/browser/services/workerDiffComputationService.js';
import { DiffTestPort } from '../../../../../../../editor/test/browser/services/diffTestPort.js';
import { IDiffService } from '../../../../../../services/diff/common/diffService.js';
import { IWorkingCopyFileService, WorkingCopyFileService } from '../../../../../../services/workingCopy/common/workingCopyFileService.js';
import { addDisposableListener } from '../../../../../../../base/browser/dom.js';
import { setARIAContainer } from '../../../../../../../base/browser/ui/aria/aria.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../../../base/common/uri.js';
import { Range } from '../../../../../../../editor/common/core/range.js';
import { IBulkEditService } from '../../../../../../../editor/browser/services/bulkEditService.js';
import { ICodeEditorService } from '../../../../../../../editor/browser/services/codeEditorService.js';
import { setNlsMessages } from '../../../../../../../nls.js';
import { IAccessibleViewService } from '../../../../../../../platform/accessibility/browser/accessibleView.js';
import { IAccessibilitySignalService } from '../../../../../../../platform/accessibilitySignal/browser/accessibilitySignalService.js';
import { IConfigurationService } from '../../../../../../../platform/configuration/common/configuration.js';
import { Extensions, type IConfigurationRegistry } from '../../../../../../../platform/configuration/common/configurationRegistry.js';
import { Registry } from '../../../../../../../platform/registry/common/platform.js';
import { InMemoryConfigurationService } from '../../../../../../../platform/configuration/common/inMemoryConfigurationService.js';
import { ContextKeyService } from '../../../../../../../platform/contextkey/browser/contextKeyService.js';
import { BrowserContextMenuService } from '../../../../../../../platform/contextview/browser/contextMenuService.js';
import { IContextMenuService } from '../../../../../../../platform/contextview/browser/contextView.js';
import { IDialogService } from '../../../../../../../platform/dialogs/common/dialogs.js';
import { FileService } from '../../../../../../../platform/files/common/fileService.js';
import { IFileService } from '../../../../../../../platform/files/common/files.js';
import { InstantiationService } from '../../../../../../../platform/instantiation/common/instantiationService.js';
import { BrowserLayoutService, ILayoutService } from '../../../../../../../platform/layout/browser/layoutService.js';
import { ILogService } from '../../../../../../../platform/log/common/log.js';
import { IStorageService } from '../../../../../../../platform/storage/common/storage.js';
import { INotificationService } from '../../../../../../../platform/notification/common/notification.js';
import { IQuickInputService } from '../../../../../../../platform/quickinput/common/quickInput.js';
import { bindTestColorTheme } from '../../../../../../../../../test/fixtures/browser/themeFixture.js';
import { highContrastDarkColorTheme, lightColorTheme } from '../../../../../../../platform/theme/common/colorTheme.js';
import { registerCodeEditorServices } from '../../../../../../../editor/test/browser/testCodeEditor.js';
import { TestThemeService } from '../../../../../../../platform/theme/test/common/testThemeService.js';
import { IUriIdentityService } from '../../../../../../../platform/uriIdentity/common/uriIdentity.js';
import { UriIdentityService } from '../../../../../../../platform/uriIdentity/common/uriIdentityService.js';
import { BulkEditService } from '../../../../../bulkEdit/browser/bulkEditService.js';
import { createBrowserEditorPart } from '../../../../../codeEditor/browser/browserEditorPart.js';
import { BrowserTextResourceStore } from '../../../../../codeEditor/browser/browserTextResourceStore.js';
import { ChatEditingEditorOverlay } from '../../../../browser/chatEditing/chatEditingEditorOverlay.js';
import { ChatEditingService } from '../../../../browser/chatEditing/chatEditingServiceImpl.js';
import { autoAcceptDelaySetting } from '../../../../common/constants.js';
import { IChatEditingService } from '../../../../common/editing/chatEditingService.js';
import { CommandService } from '../../../../../../services/commands/common/commandService.js';
import { CodeEditorService } from '../../../../../../services/editor/browser/codeEditorService.js';
import { DialogService } from '../../../../../../services/dialogs/common/dialogService.js';
import { AccessibleViewService } from '../../../../../accessibility/browser/accessibleView.js';
import { productLanguagePackCatalogs } from '../../../../../../services/localization/common/localizationCatalogs.js';
import { TestNotificationService } from '../../../../../../../../../test/fixtures/browser/notificationFixture.js';
import { TestQuickInputService } from '../../../../../../../platform/quickinput/test/browser/testQuickInputService.js';
import { ITextModelResourceService } from '../../../../../../services/textmodelResolver/common/textModelResourceService.js';
import { BrowserTextModelService } from '../../../../../../services/textmodelResolver/browser/browserTextModelService.js';
import { IWorkingCopyService } from '../../../../../../services/workingCopy/common/workingCopyService.js';
import { BrowserWorkingCopyService } from '../../../../../../services/workingCopy/browser/browserWorkingCopyService.js';
import { BrowserStorageService } from '../../../../../../services/storage/browser/storageService.js';
import { ILifecycleService } from '../../../../../../services/lifecycle/common/lifecycle.js';
import { BrowserLifecycleService } from '../../../../../../services/lifecycle/browser/lifecycleService.js';
import { createTestEditorServices } from '../../../../../../test/common/testEditorServices.js';
import { MemoryTextFiles } from '../../../../../../../../../test/fixtures/browser/memoryTextFiles.js';
import { Emitter, Event } from '../../../../../../../base/common/event.js';
import '../../../../../comments/browser/comments.contribution.js';
import { CommentService, ICommentService, COMMENTS_VIEW_ID } from '../../../../../comments/common/commentService.js';
import { CommentCommandId } from '../../../../../comments/common/commentCommandIds.js';
import { TestEditorService } from '../../../../../bulkEdit/test/browser/bulkEditTestServices.js';
import { IEditorService } from '../../../../../../services/editor/common/editorService.js';
import { CommentsController } from '../../../../../comments/browser/commentsController.js';
import { CommentsPanel } from '../../../../../comments/browser/commentsView.js';
import { commentWidget } from '../../../../../comments/browser/commentThreadEditorWidget.js';
import { AgentEditorCommentsEditorContribution } from '../../../../../comments/browser/agentEditorCommentsOverlayWidget.js';
import { IAgentEditorCommentsBridge, type IAgentEditorComment } from '../../../../../../services/agentEditorComments/common/agentEditorComments.js';
import { DeferredPromise } from '../../../../../../../base/common/async.js';
import { IChatService, ChatHistoryConflictError, type RestoreChatCheckpointOptions } from '../../../../../../services/chat/common/chatService.js';
import { IChatSessionNavigationService } from '../../../../../../services/chat/common/chatSessionNavigationService.js';
import '../../../../../../browser/media/style.css';

type MoveChatHistoryOptions = Parameters<IChatService['moveHistory']>[0];

declare global {
	interface Window {
		ashComments: {
			add(): void;
			enable(value: boolean): Promise<void>;
			attached(): boolean;
			style(value: string): Promise<void>;
			visible(value: boolean): Promise<void>;
		};
		ashChatEditingIntegration: {
			snapshot(): { entries: string[][]; texts: string[]; };
			prepareReload(): Promise<void>;
			checkpointState(): { requests: RestoreChatCheckpointOptions[]; opened: string[]; };
			switchChat(target?: 'source' | 'other'): void;
			finishRestore(): Promise<void>;
			historyState(): { requests: MoveChatHistoryOptions[]; opened: string[]; };
			dirtyFile(): Promise<void>;
			setSaveFailure(fail: boolean): void;
			reviewState(): { resource: string; pendingSave: boolean; hunks: number; }[];
			diskTexts(): string[];
		};
	}
}

const parameters = new URLSearchParams(location.search);
if (parameters.has('gated')) {
	Registry.as<IConfigurationRegistry>(Extensions.Configuration).deltaConfiguration({
		addedConfigurations: [{ id: 'test', properties: { 'test.editorComments': { type: 'boolean', default: false } } }],
	});
}
const locale = parameters.get('locale') ?? 'en';
const catalog = productLanguagePackCatalogs.find(candidate => candidate.locale === locale)!;
setNlsMessages(locale, catalog.bundles);
await import('../../../../browser/chatEditing/chatEditingEditorActions.js');
(await import('../../../../browser/chatEditing/chatEditingActions.js')).registerChatEditingActions();

const resources = new DisposableStore();
const services = resources.add(new InstantiationService());
const first = URI.file('/workspace/first.txt');
const second = URI.file('/workspace/second.txt');
const disk = parameters.has('reopen') ? JSON.parse(localStorage.getItem('chatEditing.test-files')!) as string[] : ['original', 'original'];
const files = new MemoryTextFiles(first, disk[0]!);
resources.add(toDisposable(() => files.dispose()));
await files.save({ resource: second, text: disk[1]! }, new AbortController().signal);
resources.add(files.onDidChangeFiles(() => localStorage.setItem('chatEditing.test-files', JSON.stringify([files.read(first), files.read(second)]))));
services.registerInstance(IFileService, resources.add(new FileService()));
services.registerInstance(IUriIdentityService, resources.add(services.createInstance(UriIdentityService)));
const models = resources.add(services.createInstance(BrowserTextModelService, new BrowserTextResourceStore(files), {}));
services.registerInstance(ITextModelResourceService, models);
services.registerInstance(IWorkingCopyService, resources.add(services.createInstance(BrowserWorkingCopyService)));
services.registerInstance(IConfigurationService, resources.add(new InMemoryConfigurationService()));
if (parameters.has('countdown')) await services.get(IConfigurationService).updateValue(autoAcceptDelaySetting, 30);
services.registerInstance(IDialogService, resources.add(new DialogService()));
services.registerInstance(IWorkingCopyFileService, resources.add(services.createInstance(WorkingCopyFileService)));
services.registerInstance(IBulkEditService, resources.add(services.createInstance(BulkEditService)));
services.registerInstance(IStorageService, resources.add(new BrowserStorageService({ ownerWindow: window, workspaceId: 'chat-editing', flushInterval: 0 })));
services.registerInstance(ILogService, { _serviceBrand: undefined, trace() { }, debug() { }, info() { }, warn() { }, error() { } });
const lifecycle = resources.add(services.createInstance(BrowserLifecycleService, { ownerWindow: window, onError: (error: unknown) => console.error(error) }));
services.registerInstance(ILifecycleService, lifecycle);
services.registerInstance(IAccessibilitySignalService, { _serviceBrand: undefined, playSignal: async () => { }, playSignalLoop: () => Disposable.None });
const notifications = resources.add(new TestNotificationService());
services.registerInstance(INotificationService, notifications);
resources.add(notifications.model.onDidAdd(item => { document.querySelector('#error')!.textContent = item.message; }));
services.registerInstance(IEditorService, new TestEditorService());
services.registerSingleton(ICodeEditorService, () => services.createInstance(CodeEditorService));
const contexts = resources.add(new ContextKeyService());
services.registerInstance(IQuickInputService, resources.add(new TestQuickInputService({ instantiationService: services, container: document.body, contextKeyService: contexts })));
const commands = resources.add(new CommandService(services));
services.registerInstance(IDiffService, { _serviceBrand: undefined, createComputationService: () => new WorkerDiffComputationService(() => new DiffTestPort()) });
const editing = resources.add(services.createInstance(ChatEditingService));
services.registerInstance(IChatEditingService, editing);
let activeChat = { sessionId: 'session', threadId: 'source' };
let navigationRevision = 0;
const pendingCommands = new Set<Promise<unknown>>();
const restoreRequests: RestoreChatCheckpointOptions[] = [];
const historyRequests: MoveChatHistoryOptions[] = [];
let historySequence = 17;
let canRedo = false;
const opened: string[] = [];
const restoring = (parameters.has('restoreSlow') || parameters.has('historySlow')) ? new DeferredPromise<void>() : undefined;
services.registerInstance(IChatSessionNavigationService, {
	_serviceBrand: undefined,
	createNewConversation: () => { throw new Error('Unexpected draft creation'); },
	get revision() { return navigationRevision; },
	getActiveConversation: () => activeChat,
	getConversations: () => [], startVoiceConversation: async () => { throw new Error("Unexpected voice start"); }, appendToActiveDraft() { }, captureActiveDraft: async () => undefined,
	openConversation: async (sessionId, threadId) => { activeChat = { sessionId, threadId }; navigationRevision++; opened.push(threadId); },
});
// Durable message history is the external boundary of this UI fixture.
services.registerInstance(IChatService, {
	readHistoryState: async () => {
		if (parameters.has('historyReadConflict')) throw new ChatHistoryConflictError();
		if (parameters.has('historySlow')) await restoring?.p;
		return { sequence: historySequence, canUndo: !canRedo && !parameters.has('historyBusy'), canRedo };
	},
	readThread: async () => ({ directory: { type: 'local', root: '/workspace' } }),
	moveHistory: async (options: MoveChatHistoryOptions) => {
		historyRequests.push(options);
		if (parameters.has('historyConflict')) throw new ChatHistoryConflictError();
		historySequence++;
		canRedo = options.direction === 'undo';
	},
	readCheckpoints: async () => parameters.has('unavailable')
		? [{ itemId: 'message', turnId: 'turn', sourceThreadId: 'source', files: 'unavailable', unavailableReason: 'No Git snapshot' }]
		: [{ itemId: 'message', turnId: 'turn', sourceThreadId: 'source', files: 'git' }],
	restoreCheckpoint: async (options: RestoreChatCheckpointOptions) => {
		restoreRequests.push(options);
		if (restoring) { await restoring.p; }
		return { sessionId: 'session', threadId: 'restored' };
	},
} as unknown as IChatService);
resources.add(bindTestColorTheme(resources.add(new TestThemeService(locale === 'en' ? lightColorTheme : highContrastDarkColorTheme)), document.body));
setARIAContainer(document.body);

async function write(resource: URI, threadId: string, text: string): Promise<void> {
	using reference = await models.acquire({ resource }, new AbortController().signal);
	await editing.applyEdits({ edits: [{ resource, textEdit: { range: Range.lift(reference.model.getFullModelRange()), text } }] }, new AbortController().signal, { threadId, turnId: 'turn' });
}

if (!parameters.has('reopen')) {
	await write(first, 'first-chat', 'first change');
	await write(second, 'second-chat', 'second change');
	if (parameters.has('shared')) { await write(first, 'second-chat', 'shared change'); }
}
await editing.finishTurn(parameters.has('countdown') ? { threadId: 'first-chat', turnId: 'turn' } : { threadId: 'readiness', turnId: 'readiness' }, 'completed');
let saveFailure = parameters.has('saveFailure');
const saveFile = files.save.bind(files);
files.save = async (request, signal) => {
	if (saveFailure) { throw new Error('Injected review save failure'); }
	return saveFile(request, signal);
};

for (const [selector, command] of [['#reject', 'chatEditing.rejectAll'], ['#review', 'chatEditing.reviewChanges'], ['#checkpoint', 'workbench.action.chat.restoreCheckpoint'], ['#undo', 'workbench.action.chat.undoEdit'], ['#redo', 'workbench.action.chat.redoEdit']] as const) {
	resources.add(addDisposableListener(document.querySelector(selector)!, 'click', () => {
		const pending = commands.executeCommand(command).catch(error => {
			document.querySelector('#error')!.textContent = String(error.message);
		});
		pendingCommands.add(pending);
		void pending.finally(() => pendingCommands.delete(pending));
	}));
}
if (parameters.has('editor')) {
	const editorServices = resources.add(createTestEditorServices(undefined, services));
	editorServices.registerSingleton(IContextMenuService, () => editorServices.createInstance(BrowserContextMenuService));
	registerCodeEditorServices(editorServices);
	editorServices.registerInstance(ILayoutService, resources.add(new BrowserLayoutService({ root: document.body })));
	editorServices.registerSingleton(IAccessibleViewService, () => editorServices.createInstance(AccessibleViewService));
	if (parameters.has('workspaceComments')) {
		const comments = resources.add(editorServices.createInstance(CommentService));
		editorServices.registerInstance(ICommentService, comments);
		editorServices.registerInstance(IEditorService, new TestEditorService());
		resources.add(editorServices.createInstance(CommentsController, parameters.has('gated') ? 'test.editorComments' : undefined));
		if (parameters.has('provider')) {
			const source = resources.add(comments.registerCommentController('review', {
				label: 'Review', placeHolder: 'Post feedback',
				ranges: async () => ({ ranges: [new Range(1, 1, 1, 5)], fileComments: true }),
				submit: (resource, range, body): void => source.update([{
					id: 'test', resource, range, label: range ? 'Selection' : 'Entire file',
					messages: [{ id: '1', body, authorName: 'Test reviewer', markdown: true }],
				}]),
			}));
		}
	} else if (parameters.has('comments')) {
		const bridge = editorServices.get(IAgentEditorCommentsBridge);
		const changed = resources.add(new Emitter<void>());
		const comments = new Map<string, IAgentEditorComment>();
		let id = 0;
		resources.add(bridge.registerProvider(first, {
			onDidChangeComments: changed.event,
			getComments: () => [...comments.values()],
			addComment(range, body) {
				const key = String(++id);
				comments.set(key, { id: key, range, body, resource: first });
				changed.fire();
				return true;
			},
			deleteComment(key) { if (comments.delete(key)) changed.fire(); },
		}));
		resources.add(editorServices.createInstance(AgentEditorCommentsEditorContribution));
	} else {
		resources.add(editorServices.createInstance(ChatEditingEditorOverlay));
	}
	const reference = resources.add(await models.acquire({ resource: first }, new AbortController().signal));
	const container = document.createElement('div');
	container.id = 'review-editor';
	container.style.width = '240px';
	container.style.height = '260px';
	document.body.append(container);
	resources.add(toDisposable(() => container.remove()));
	const editor = resources.add(createBrowserEditorPart(editorServices, {
		container, model: reference.model, ariaLabel: first.path, automaticLayout: true,
		minimap: { enabled: false }, lineNumbers: 'off', glyphMargin: false,
	}));
	if (parameters.has('workspaceComments')) {
		container.style.width = '840px';
		container.style.height = '360px';
		const config = editorServices.get(IConfigurationService);
		const panel = resources.add(editorServices.createInstance(CommentsPanel, document.body, { id: COMMENTS_VIEW_ID, title: 'Comments' }));
		document.body.append(panel.element);
		panel.setVisible(true);
		panel.layout(240, 840);
		window.ashComments = {
			enable: value => config.updateValue('test.editorComments', value),
			attached: () => !!commentWidget(editor),
			add: () => { editor.setSelection(new Range(1, 1, 1, 5)); commentWidget(editor)?.run(CommentCommandId.Add); },
			style: value => config.updateValue('comments.thread.experimental.style', value),
			visible: value => config.updateValue('comments.visible', value),
		};
	}
}

window.ashChatEditingIntegration = {
	historyState: () => ({ requests: historyRequests, opened }),
	setSaveFailure: fail => { saveFailure = fail; },
	reviewState: () => editing.entries.map(entry => ({ resource: entry.modifiedURI.path, pendingSave: entry.hasPendingSave, hunks: entry.hunks.length })),
	diskTexts: () => [first, second].map(resource => files.read(resource)),
	dirtyFile: async () => {
		const reference = resources.add(await models.acquire({ resource: first }, new AbortController().signal));
		resources.add(services.get(IWorkingCopyService).register({
			...reference, typeId: 'textFile', backupKind: 'text',
			get isDirty() { return reference.isDirty; },
			onDidChangeContent: Event.map(reference.model.onDidChangeContent, () => undefined),
			backup: () => reference.model.getText(),
			restoreBackup: text => reference.model.applyEdits([{ range: reference.model.getFullModelRange(), text }]),
		}));
		reference.model.applyEdits([{ range: reference.model.getFullModelRange(), text: 'unsaved user text' }]);
	},
	checkpointState: () => ({ requests: restoreRequests, opened }),
	switchChat: (target = 'other') => { activeChat = target === 'source' ? { sessionId: 'session', threadId: 'source' } : { sessionId: 'other-session', threadId: 'other-thread' }; navigationRevision++; },
	finishRestore: async () => { await restoring?.complete(); await Promise.all([...pendingCommands]); },
	prepareReload: () => lifecycle.shutdown('reload'),
	snapshot: () => ({
		entries: editing.entries.map(entry => entry.resources.map(resource => resource.path)),
		texts: [first, second].map(resource => models.getModel(resource)?.getText() ?? files.read(resource)),
	}),
};
window.addEventListener('pagehide', () => resources.dispose(), { once: true });
