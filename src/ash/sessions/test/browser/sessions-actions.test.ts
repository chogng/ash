import { browserEnvironment } from '../../../editor/test/browser/testEditorDom.js';
import { testSessionLookup } from '../../../workbench/contrib/sessions/test/browser/testSessionLookup.js';
import { testSessionPanes } from './testSessionPanes.js';
import { SessionModel, createSession, copySession } from '../../../workbench/contrib/sessions/common/sessionModel.js';
import '../../contrib/docs/browser/docsDrafts.js';
import '../../contrib/canvasEditor/browser/agent/canvasDrafts.js';
import '../../contrib/data/browser/dataDraft.js';
import '../../contrib/sheets/browser/sheetDraft.js';
import { constObservable } from '../../../base/common/observable.js';
import { quickInputServiceTestControls } from '../../../platform/quickinput/test/browser/testQuickInputService.js';
import { QuickInputType, QuickInputHideReason, type IQuickInput, type IQuickInputHideEvent, type IQuickPickDidAcceptEvent } from '../../../platform/quickinput/common/quickInput.js';
import { Event as QuickPickTestEvent } from '../../../base/common/event.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { Emitter, Event } from '../../../base/common/event.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { InstantiationService } from '../../../platform/instantiation/common/instantiationService.js';
import { IQuickInputService, type IQuickPick, type IQuickPickItem } from '../../../platform/quickinput/common/quickInput.js';
import { NEW_CHAT_COMMAND_ID, SHOW_CHAT_HISTORY_COMMAND_ID } from '../../../workbench/contrib/chat/common/chat.js';
import { CommandService } from '../../../workbench/services/commands/common/commandService.js';
import { SHOW_SESSIONS_PICKER_COMMAND_ID } from '../../../workbench/contrib/sessions/browser/sessionsActions.js';
import '../../browser/actions/sessionsChatActions.js';
import '../../browser/actions/devContainerActions.js';
import { IDevContainerAgentHostService } from '../../../workbench/contrib/sessions/common/devContainerAgentHostService.js';
import { AgentWindowModeContext } from '../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { IProgressService } from '../../../platform/progress/common/progress.js';
import '../../contrib/sessions/browser/sessionDetailsAction.js';
import { IEditorService } from '../../../workbench/services/editor/common/editorService.js';
import { NEW_SESSION_ACTION_ID } from '../../../workbench/contrib/sessions/common/chatConstants.js';
import { ICanvasWorkingCopyService } from '../../contrib/canvasEditor/browser/workingCopy/canvasWorkingCopyService.js';
import { IFileService } from '../../../platform/files/common/files.js';
import { writePendingCreationKind } from '../../../workbench/contrib/sessions/common/newChatDraftState.js';
import { addArtifactToChat, createArtifactSession, createChatArtifact } from '../../contrib/artifact/browser/newArtifactAction.js';
import { IArtifactDraftService } from '../../contrib/artifact/common/artifactDraftService.js';
import { handoffArtifactToCodeCommand, openArtifactCommands } from '../../contrib/artifact/common/artifactWorkspace.js';
import '../../contrib/artifact/browser/artifact.contribution.js';
import { artifactSessionBindingKeyPrefix, getActiveArtifactBinding, readArtifactSessionBindings, saveArtifactSessionBinding, selectArtifactBinding } from '../../../workbench/contrib/sessions/common/artifactSessionBinding.js';
import { CREATE_DOCS_ARTIFACT_DRAFT_COMMAND_ID, OPEN_DOCS_ARTIFACT_COMMAND_ID } from '../../common/sessionCommands.js';
import { IStorageService } from '../../../platform/storage/common/storage.js';
import { URI } from '../../../base/common/uri.js';
import { SHOW_ASH_CHAT_COMMAND } from '../../../workbench/services/sessions/common/chatWorkspace.js';
import '../../contrib/chat/browser/chat.contribution.js';
import { registerNewChatActions } from '../../../workbench/contrib/chat/browser/actions/chatNewActions.js';
import { registerChatActions } from '../../../workbench/contrib/chat/browser/actions/chatActions.js';
import { IChatSessionNavigationService } from '../../../workbench/services/chat/common/chatSessionNavigationService.js';
import type { ChatContextAttachment } from '../../../workbench/services/chat/common/chatContextService.js';
import { ILifecycleService } from '../../../workbench/services/lifecycle/common/lifecycle.js';
import { AppServerAvailableContext } from '../../../workbench/common/contextkeys.js';
import { IConfigurationService } from '../../../platform/configuration/common/configuration.js';
import { IChatWindowService } from '../../../workbench/contrib/chatWindow/browser/chatWindow.js';
import { ISessionsService } from '../../../workbench/contrib/sessions/browser/sessionsService.js';
import { chatCreationKinds, type ISession } from '../../../workbench/services/sessions/common/session.js';
import { ISessionsManagementService } from '../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ILanguageModelsService } from '../../../workbench/contrib/chat/common/languageModels.js';
import type { ApprovalReviewModelSelection } from '../../../platform/models/common/agentModels.js';
import { productLanguagePackCatalogs } from '../../../workbench/services/localization/common/localizationCatalogs.js';
import { formatNlsMessage, localize, setNlsResolver, resetNlsResolver } from '../../../nls.js';
import { approvalModeDefinitions, type ApprovalMode } from '../../../platform/agentHost/common/approvalModes.js';
import { IDialogService, type IConfirmationDialogOptions } from '../../../platform/dialogs/common/dialogs.js';
import type { IChatWidgetModel } from '../../../workbench/contrib/chat/browser/widget/chatWidget.js';
import { ISessionsProvidersService, SessionsProvidersService } from '../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { ContextKeyService, IContextKeyService } from '../../../platform/contextkey/browser/contextKeyService.js';
import { CommandsRegistry, ICommandService } from '../../../platform/commands/common/commands.js';
import { IAgentWindowService } from '../../../workbench/services/sessions/common/agentWindowService.js';
import { ILayoutService } from '../../../platform/layout/browser/layoutService.js';
import { ISessionGroupsService } from '../../../workbench/contrib/sessions/browser/sessionGroupsService.js';
import { IProjectService, type Project } from '../../../platform/projects/common/projectService.js';
import '../../../workbench/contrib/sessions/browser/sessionsActions.contribution.js';

registerNewChatActions();
registerChatActions();

test('Dev Container removal confirms the selected workspace and rechecks Code mode', async () => {
	using services = new InstantiationService();
	using commands = new CommandService(services);
	using contexts = new ContextKeyService();
	services.registerInstance(IContextKeyService, contexts);
	services.registerInstance(ICommandService, commands);
	const mode = AgentWindowModeContext.bindTo(contexts);
	mode.set('code');
	const removed: string[] = [];
	const confirmations: IConfirmationDialogOptions[] = [];
	const workspace = '/work/project';
	services.registerInstance(ISessionsManagementService, { sessions: [], untitledSessions: [] } as unknown as ISessionsManagementService);
	services.registerInstance(IDevContainerAgentHostService, {
		getTargets: async () => [{ type: 'provider', providerId: 'ash.dev-containers', workspace, root: '/app' }],
		removeContainer: async (value: string) => { removed.push(value); },
	} as unknown as IDevContainerAgentHostService);
	services.registerInstance(IQuickInputService, { pick: async (items: IQuickPickItem[]) => items[0] } as unknown as IQuickInputService);
	services.registerInstance(IProgressService, { _serviceBrand: undefined, withProgress: (_options, run) => run({ report() { } }) });
	let confirmed = false;
	let switchMode = false;
	services.registerInstance(IDialogService, {
		confirm: async (options: IConfirmationDialogOptions) => {
			confirmations.push(options);
			if (switchMode) mode.set('chat');
			return { confirmed };
		},
	} as unknown as IDialogService);
	await commands.executeCommand('sessions.devContainer.remove');
	assert.equal(confirmations[0].detail, workspace);
	assert.equal(confirmations[0].destructive, true);
	assert.deepEqual(removed, []);
	confirmed = true;
	await commands.executeCommand('sessions.devContainer.remove');
	assert.deepEqual(removed, [workspace]);
	switchMode = true;
	await commands.executeCommand('sessions.devContainer.remove');
	assert.deepEqual(removed, [workspace]);
	assert.equal(confirmations.length, 3);
});

test('permission commands use shared Chinese copy and require confirmation only for Bypass', async () => {
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters));
	using services = new InstantiationService();
	let confirmed = false;
	const confirmations: string[] = [];
	services.registerInstance(IDialogService, {
		confirm: async (options: { primaryButton: string; }) => { confirmations.push(options.primaryButton); return { confirmed }; },
	} as unknown as IDialogService);
	using commands = new CommandService(services);
	const selections: ApprovalMode[] = [];
	const otherSelections: ApprovalMode[] = [];
	const model = { composerGeneration: 0, inputState: { aiDisabled: false }, selectApprovalMode: (mode: ApprovalMode) => selections.push(mode) } as unknown as IChatWidgetModel;
	const otherModel = { composerGeneration: 0, inputState: { aiDisabled: false }, selectApprovalMode: (mode: ApprovalMode) => otherSelections.push(mode) } as unknown as IChatWidgetModel;
	try {
		assert.deepEqual(approvalModeDefinitions.map(definition => [localize(definition.label.key, definition.label.text), localize(definition.description.key, definition.description.text)]), [
			['自动', '自动审核操作，无法判断时询问你'],
			['手动', '操作需要授权时由你确认'],
			['跳过权限审批', '跳过大部分审批，访问范围限制仍然有效'],
		]);
		await commands.executeCommand('sessions.chat.permission.auto', model);
		await commands.executeCommand('sessions.chat.permission.manual', otherModel);
		await commands.executeCommand('sessions.chat.permission.bypassPermissions', model);
		assert.deepEqual(selections, ['auto']);
		confirmed = true;
		await commands.executeCommand('sessions.chat.permission.bypassPermissions', model);
		assert.deepEqual(selections, ['auto', 'bypassPermissions']);
		assert.deepEqual(otherSelections, ['manual']);
		assert.deepEqual(confirmations, ['跳过权限审批', '跳过权限审批']);
	} finally { resetNlsResolver(); }
});

test('Sessions owns its New Session command and routes explicit provider choices', async () => {
	const onDidChange = new Emitter<void>();
	const created: Array<string | undefined> = [];
	const viewService: ISessionsService = {
		setChatSource() { },
		async openNewChatInSession() { },
		async clearChat() { throw new Error('Unexpected clear'); },
		gridHost: { _serviceBrand: undefined, kind: 'mainWindow', content: constObservable({ kind: 'empty' } as const), id: 'test', selection: constObservable(undefined), session: constObservable(undefined), chat: constObservable(undefined), chatResource: constObservable(undefined) },
		activePane: constObservable(undefined), panes: constObservable([]),
		chatSelection: constObservable(undefined), ...testSessionPanes({ compact: () => undefined, grid: () => { return { visibleSelections: [], activeSelection: undefined }; }, visible: () => ([]), code: () => (undefined) }), async restoreChatSelection() { },
		openChatDraft() { }, recoverMissingThread: () => false, selectChatThread() { }, setChatModelPreference() { },
		navigationRevision: 0,
		getLastViewedAt: () => undefined,
		markVisibleThreadViewed() { },

		async openThread() { },
		onDidChange: onDidChange.event,


		canNavigateBack: false,
		canNavigateForward: false, recentSessions: [], editingDraftId: constObservable(undefined),
		async initialize() { },
		async openSession() { },
		async openUntitledSession() { },
		openNewSession(_title, options) {
			created.push(options?.providerId);
			return { untitledSessionId: `untitled-${created.length}`, title: 'New code session', model: undefined, agent: undefined, workspace: { type: 'current' } };
		},
		activateSelection() { },
		closeVisibleSelection() { },
		discardUnusedDraft() { },
		async reopenLastClosedItem() { },
		recordEntryNavigation() { },
		async openPreviousSession() { },
		async openNextSession() { },
	};
	const services = new InstantiationService();
	services.registerInstance(ISessionsService, viewService);
	using providers = new SessionsProvidersService();
	services.registerInstance(ISessionsProvidersService, providers);
	using commands = new CommandService(services);

	await commands.executeCommand(NEW_SESSION_ACTION_ID);

	await commands.executeCommand(NEW_SESSION_ACTION_ID, 'ssh-host');
	await assert.rejects(commands.executeCommand(NEW_SESSION_ACTION_ID, {}), TypeError);
	assert.deepEqual(created, [undefined, 'ssh-host']);
	onDidChange.dispose();
});

function registerMainWindow(services: InstantiationService, focus?: () => void): void {
	services.registerInstance(ILayoutService, { activeContainer: browserEnvironment.window.document.body, focus } as unknown as ILayoutService);
	services.registerInstance(IChatWindowService, { getWindow: () => undefined } as unknown as IChatWindowService);
}

test('navigation New uses the active entry owner before the default Chat entry', async () => {
	using services = new InstantiationService();
	registerMainWindow(services);
	const calls: string[] = [];
	let entryCommand: string | undefined = 'test.entry.newChat';
	services.registerInstance(IContextKeyService, { getValue: () => 'chat' } as unknown as IContextKeyService);
	services.registerInstance(IAgentWindowService, { get newSessionCommand() { return entryCommand; } } as IAgentWindowService);
	using native = CommandsRegistry.register('test.entry.newChat', () => { calls.push('native'); });
	using defaultChat = CommandsRegistry.register('sessions.open.new', () => { calls.push('defaultChat'); });
	using commands = new CommandService(services);
	services.registerInstance(ICommandService, commands);
	await commands.executeCommand('sessions.newSession');
	entryCommand = undefined;
	await commands.executeCommand('sessions.newSession');
	assert.deepEqual(calls, ['native', 'defaultChat']);
});

test('Artifact handoff attaches one file to a new Code draft and ignores superseded navigation', async () => {
	using services = new InstantiationService();
	using commands = new CommandService(services);
	using context = new ContextKeyService();
	services.registerInstance(IContextKeyService, context);
	services.registerInstance(ICommandService, commands);
	services.registerInstance(IConfigurationService, { getValue: () => false } as unknown as IConfigurationService);
	services.registerInstance(ILifecycleService, { willShutdown: false } as ILifecycleService);
	const mode = AgentWindowModeContext.bindTo(context);
	mode.set('chat');
	const server = AppServerAvailableContext.bindTo(context);
	const file = { name: 'design.html', content: '<button>Next</button>' };
	const target = { providerId: 'local', workspace: { type: 'current' } } as const;
	let revision = 0;
	const calls: string[] = [];
	services.registerInstance(ISessionsManagementService, { resolveNewSessionTarget: async () => target } as unknown as ISessionsManagementService);
	services.registerInstance(ISessionsService, {
		get navigationRevision() { return revision; },
		openNewSession: (_title: string | undefined, options: unknown) => {
			assert.deepEqual(options, target);
			calls.push('new');
		},
	} as unknown as ISessionsService);
	let fileContext: ChatContextAttachment | undefined;
	services.registerInstance(IChatSessionNavigationService, {
		appendToActiveDraft: (text, _media, attachment) => {
			assert.equal(text, '');
			fileContext = attachment;
			calls.push('attach');
		},
	} as IChatSessionNavigationService);
	using code = CommandsRegistry.register('sessions.open.code', (_accessor, source) => {
		assert.equal(source, 'conversation');
		mode.set('code');
		calls.push('code');
	});
	const handoff = () => commands.executeCommand(handoffArtifactToCodeCommand, file);
	server.set(false);
	await handoff();
	server.set(true);
	const stale = handoff();
	revision++;
	await stale;
	assert.deepEqual(calls, []);
	await handoff();
	assert.deepEqual(calls, ['code', 'new', 'attach']);
	assert.equal(fileContext?.kind, 'file');
	assert.deepEqual(await fileContext?.resolve(), file);
});

test('same-kind artifacts are selected independently by session, thread and resource', async () => {
	using services = new InstantiationService();
	const first = URI.parse('ash-artifacts:/sheet/first');
	const second = URI.parse('ash-artifacts:/sheet/second');
	const owner = { sessionId: 'session', threadId: 'thread' };
	const values = new Map([[artifactSessionBindingKeyPrefix + owner.threadId, JSON.stringify({ ...owner, kind: 'sheet', resource: first.toString() })]]);
	const storage = { get: values.get.bind(values), store: values.set.bind(values), keys: () => [...values.keys()], flush: async () => { } } as unknown as IStorageService;
	services.registerInstance(IStorageService, storage);
	services.registerInstance(IEditorService, { activeEditor: { resource: first } } as IEditorService);
	let activeArtifactOwner: typeof owner | undefined;
	services.registerInstance(IAgentWindowService, { get activeArtifactOwner() { return activeArtifactOwner; } } as IAgentWindowService);
	services.registerInstance(ISessionsService, { ...testSessionPanes({}), chatSelection: constObservable({ kind: 'thread', ...owner }) } as unknown as ISessionsService);
	services.registerInstance(IArtifactDraftService, { create: async () => ({}), resource: () => second } as unknown as IArtifactDraftService);
	using chat = CommandsRegistry.register(SHOW_ASH_CHAT_COMMAND, () => undefined);
	const opened: unknown[] = [];
	using open = CommandsRegistry.register(openArtifactCommands.sheet, (_accessor, target) => opened.push(target));
	using commands = new CommandService(services);
	services.registerInstance(ICommandService, commands);
	const active = () => getActiveArtifactBinding(storage, owner.sessionId, owner.threadId)!;
	assert.equal(active(), undefined);
	await saveArtifactSessionBinding(storage, { ...owner, kind: 'sheet', resource: first });
	assert.deepEqual(active().resource, first);
	const firstId = active().bindingId;
	assert.ok(firstId);
	// The previously selected chat is still present while Library owns the tab strip.
	await services.invokeFunction(addArtifactToChat, 'sheet');
	assert.deepEqual(opened, [second.toString()]);
	assert.deepEqual(readArtifactSessionBindings(storage).map(item => item.resource), [first]);
	activeArtifactOwner = owner;
	await services.invokeFunction(addArtifactToChat, 'sheet');
	assert.deepEqual(opened, [second.toString(), second.toString()]);
	assert.deepEqual(active().resource, second);
	const secondId = active().bindingId;
	assert.notEqual(firstId, secondId);
	await saveArtifactSessionBinding(storage, { ...owner, kind: 'sheet', resource: second });
	assert.equal(active().bindingId, secondId);
	const bindings = readArtifactSessionBindings(storage);
	assert.deepEqual(bindings.map(item => item.resource), [first, second]);
	selectArtifactBinding(storage, bindings[0]);
	assert.deepEqual(active().resource, first);
	assert.equal(active().bindingId, firstId);
	assert.equal(getActiveArtifactBinding(storage, 'other', owner.threadId), undefined);
	await saveArtifactSessionBinding(storage, { sessionId: 'other', threadId: owner.threadId, kind: 'data', resource: URI.file('/other.csv') });
	assert.equal(getActiveArtifactBinding(storage, 'other', owner.threadId)?.kind, 'data');
	assert.deepEqual(active().resource, first);
});

for (const kind of chatCreationKinds) test(`${kind} starts in New Chat and binds only on an explicit creation call`, async () => {
	using services = new InstantiationService();
	const values = new Map<string, string>();
	const storage = { get: values.get.bind(values), store: values.set.bind(values), keys: () => [...values.keys()], flush: async () => { } } as unknown as IStorageService;
	const calls: string[] = [];
	let mode = 'chat';
	const table = kind === 'sheet' || kind === 'data';
	const resource = URI.from({ scheme: 'ash-artifacts', path: `/${kind}/canvas-id` });
	services.registerInstance(IContextKeyService, { getValue: (key: string) => key === 'sessions.agentWindowMode' ? mode : mode === 'chat' } as unknown as IContextKeyService);
	services.registerInstance(IStorageService, storage);
	services.registerInstance(IArtifactDraftService, {
		async create(kind: string) { calls.push(kind); return {}; },
		resource: () => resource,
	} as unknown as IArtifactDraftService);
	services.registerInstance(ICanvasWorkingCopyService, {
		createArtifactDocument(kind: string) {
			return {
				resource, model: { value: { documentId: 'canvas-id' } },
				async flushAutoSave() { calls.push(kind); return true; },
			};
		},
	} as unknown as ICanvasWorkingCopyService);
	services.registerInstance(ISessionsManagementService, {
		setUntitledSessionCreationKind(id: string, selected: string) {
			assert.equal(id, 'draft');
			assert.equal(selected, kind);
			calls.push('select');
			return true;
		},
	} as unknown as ISessionsManagementService);
	services.registerInstance(ISessionsService, {
		...testSessionPanes({}),
		chatSelection: constObservable({ kind: 'thread', sessionId: 'session', threadId: 'thread' }),
		...testSessionPanes({ compact: () => ({ kind: 'session' }) }),
		openChatDraft(_model: unknown, prepare: (id: string) => void) { prepare('draft'); },
	} as unknown as ISessionsService);
	services.registerInstance(IFileService, {} as IFileService);
	using show = CommandsRegistry.register(SHOW_ASH_CHAT_COMMAND, () => { calls.push('chat'); });
	using createDocs = CommandsRegistry.register(CREATE_DOCS_ARTIFACT_DRAFT_COMMAND_ID, () => {
		calls.push('docs');
		return resource;
	});
	const command = kind === 'docs' ? OPEN_DOCS_ARTIFACT_COMMAND_ID : table ? openArtifactCommands[kind] : openArtifactCommands.canvas;
	using open = CommandsRegistry.register(command, (_accessor, target) => {
		assert.equal(target, command === openArtifactCommands.canvas ? 'canvas-id' : resource.toString());
		const [binding] = readArtifactSessionBindings(storage);
		assert.equal(binding.creation?.title, 'Example');
		assert.deepEqual(binding.resource, resource);
		assert.equal(binding.kind, kind);
		calls.push('editor');
	});
	using commands = new CommandService(services);
	services.registerInstance(ICommandService, commands);
	await services.invokeFunction(createArtifactSession, kind);
	mode = 'code';
	await services.invokeFunction(createArtifactSession, 'data');
	assert.deepEqual(calls, ['select', 'chat']);
	assert.deepEqual(readArtifactSessionBindings(storage), []);
	mode = 'chat';
	const create = () => services.invokeFunction(createChatArtifact, { type: 'createArtifact', kind, content: { type: 'blank' }, title: 'Example' }, 'session', 'thread', 'turn', new AbortController().signal);
	await assert.rejects(create());
	writePendingCreationKind(storage, { session: { sessionId: 'session' }, threadId: 'thread' }, kind);
	await create();
	await assert.rejects(create());
	assert.deepEqual(calls, ['select', 'chat', kind, 'editor']);
});

test('Code navigation New creates a Session and opens its workspace without the shared Chat view', async () => {
	using services = new InstantiationService();
	const calls: string[] = [];
	const target = { providerId: 'test', workspace: { type: 'local', root: '/project' } } as const;
	let revision = 0;
	let switchDuringProbe = false;
	let switchPageDuringProbe = false;
	using contextChanged = new Emitter<{ keys: ReadonlySet<string>; affectsSome: () => boolean; }>();
	services.registerInstance(ISessionsManagementService, {
		async resolveNewSessionTarget() {
			if (switchDuringProbe) revision++;
			if (switchPageDuringProbe) contextChanged.fire({ keys: new Set(['sessions.activity.customizeSelected']), affectsSome: () => true });
			return target;
		}
	} as unknown as ISessionsManagementService);
	services.registerInstance(IContextKeyService, { getValue: () => 'code', onDidChangeContext: contextChanged.event } as unknown as IContextKeyService);
	services.registerInstance(IAgentWindowService, { newSessionCommand: undefined } as IAgentWindowService);
	services.registerInstance(ISessionsService, {
		...testSessionPanes({}),
		get navigationRevision() { return revision; }, openNewSession: (_title: undefined, options: unknown) => {
			assert.deepEqual(options, target);
			calls.push('create');
			return { untitledSessionId: 'draft' };
		}
	} as unknown as ISessionsService);
	using providers = new SessionsProvidersService();
	services.registerInstance(ISessionsProvidersService, providers);
	registerMainWindow(services, () => calls.push('focus'));
	using code = CommandsRegistry.register('sessions.open.code', () => { calls.push('code'); });
	using commands = new CommandService(services);
	services.registerInstance(ICommandService, commands);
	await commands.executeCommand('sessions.newSession');
	assert.deepEqual(calls, ['create', 'code', 'focus']);
	calls.length = 0;
	switchDuringProbe = true;
	await commands.executeCommand('sessions.newSession');
	assert.deepEqual(calls, []);
	switchDuringProbe = false;
	switchPageDuringProbe = true;
	await commands.executeCommand('sessions.newSession');
	assert.deepEqual(calls, []);
});

test('shared Chat commands coexist with Sessions actions and delegate to the window owner', async () => {
	using services = new InstantiationService();
	const created: Array<string | undefined> = [];
	const opened: string[] = [];
	const focus: string[] = [];
	const input = new TestQuickInputService();
	services.registerInstance(IQuickInputService, input);
	services.registerInstance(ISessionsService, {
		...testSessionPanes({}),
		openNewSession: (_title: string, options?: { providerId?: string; }) => { created.push(options?.providerId); return { untitledSessionId: 'draft' }; },
		recentSessions: [],
		openSession: async (sessionId: string, threadId: string, options: { reveal: 'code'; }) => {
			assert.equal(options.reveal, 'code');
			opened.push(`${sessionId}/${threadId}`);
		},
	} as unknown as ISessionsService);
	services.registerInstance(ISessionsManagementService, {
		...testSessionLookup,
		resolveNewSessionTarget: async () => ({ providerId: 'test', workspace: { type: 'current' } }),
		sessions: [
			createSession({ sessionId: 'session', title: 'Session', status: 'active', nextApprovalMode: 'manual', workspace: { authorityId: 'local', root: '/workspace' }, chats: [{ threadId: 'thread', status: 'active', origin: { type: 'root' } }] }),
			createSession({ sessionId: 'legacy', title: 'Legacy session', status: 'active', nextApprovalMode: 'manual', chats: [{ threadId: 'legacy', status: 'active', origin: { type: 'root' } }] }),
		],
	} as unknown as ISessionsManagementService);
	services.registerInstance(IConfigurationService, { getValue: () => false } as unknown as IConfigurationService);
	using contexts = new ContextKeyService();
	contexts.setContext('sessions.agentWindowMode', 'code');
	services.registerInstance(IContextKeyService, contexts);
	services.registerInstance(IAgentWindowService, { newSessionCommand: undefined } as unknown as IAgentWindowService);
	registerMainWindow(services, () => focus.push('composer'));
	using code = CommandsRegistry.register('sessions.open.code', () => { focus.push('code'); });
	using commands = new CommandService(services);
	services.registerInstance(ICommandService, commands);
	services.registerInstance(IChatSessionNavigationService, {
		createNewConversation: async () => { await commands.executeCommand('sessions.newSession'); },
		showConversationHistory: () => commands.executeCommand(SHOW_SESSIONS_PICKER_COMMAND_ID),
	} as unknown as IChatSessionNavigationService);
	assert.equal(NEW_CHAT_COMMAND_ID, 'workbench.action.chat.newChat');
	assert.equal(await commands.executeCommand('workbench.action.chat.newChat'), true);
	assert.deepEqual(created, ['test']);
	assert.deepEqual(focus, ['code', 'composer']);
	await commands.executeCommand(SHOW_CHAT_HISTORY_COMMAND_ID);
	assert.deepEqual(input.picker?.items.map(item => item.label), ['Session', 'Legacy session']);
	input.picker!.acceptFirst();
	assert.deepEqual(opened, ['session/thread']);
});

test('Sessions History ranks recent active chats ahead of unvisited chats', async () => {
	const opened: Array<{ sessionId: string; threadId: string; }> = [];
	const quickInput = new TestQuickInputService();
	const sessions: readonly ISession[] = [
		createSession({
			sessionId: 'session-1',
			title: 'First Session',
			status: 'active',
			nextApprovalMode: 'manual',
			chats: [
				{ threadId: 'thread-1', origin: { type: 'root' }, status: 'active' },
				{ threadId: 'thread-2', origin: { type: 'root' }, status: 'archived' },
			],
		}),
		createSession({
			sessionId: 'recent',
			title: 'Recent Session',
			status: 'active',
			nextApprovalMode: 'manual',
			chats: [{ threadId: 'root', origin: { type: 'root' }, status: 'active' }],
		}),
		createSession({
			sessionId: 'session-2',
			title: 'Archived Session',
			status: 'archived',
			nextApprovalMode: 'manual',
			chats: [{ threadId: 'thread-3', origin: { type: 'root' }, status: 'active' }],
		}),
	];
	const services = new InstantiationService();
	services.registerInstance(ISessionsManagementService, { ...testSessionLookup, sessions, onDidChange: Event.None } as ISessionsManagementService);
	services.registerInstance(ISessionsService, {
		...testSessionPanes({}),
		recentSessions: [
			{ sessionId: 'session-2', threadId: 'thread-3' },
			{ sessionId: 'recent', threadId: 'root' },
		],
		openSession: async (sessionId: string, threadId: string) => { opened.push({ sessionId, threadId }); },
	} as unknown as ISessionsService);
	services.registerInstance(IQuickInputService, quickInput);
	using commands = new CommandService(services);

	using contexts = new ContextKeyService();
	contexts.setContext('sessions.agentWindowMode', 'code');
	services.registerInstance(IContextKeyService, contexts);
	await commands.executeCommand('sessions.chat.history');

	assert.equal(quickInput.picker?.placeholder, 'Select a session');
	assert.deepEqual(quickInput.picker?.items.map(item => item.label), ['Recent Session', 'First Session']);
	quickInput.picker?.acceptFirst();
	assert.deepEqual(opened, [{ sessionId: 'recent', threadId: 'root' }]);
});

test('Chat history lists Ash Chat threads and opens them without revealing Code', async () => {
	using services = new InstantiationService();
	using contexts = new ContextKeyService();
	using commands = new CommandService(services);
	const input = new TestQuickInputService();
	const calls: string[] = [];
	const chat: ISession = createSession({
		sessionId: 'chat', windowMode: 'chat', title: 'Ash conversation', status: 'active', nextApprovalMode: 'manual',
		chats: [{ threadId: 'root', origin: { type: 'root' }, status: 'active' }],
	});
	contexts.setContext('sessions.agentWindowMode', 'chat');
	services.registerInstance(IContextKeyService, contexts);
	services.registerInstance(ICommandService, commands);
	services.registerInstance(IQuickInputService, input);
	services.registerInstance(ISessionsManagementService, {
		...testSessionLookup,
		sessions: [chat, copySession(chat, { sessionId: 'code', windowMode: 'code', title: 'Code session' }),
			copySession(chat, { sessionId: 'mirror', backendSessionId: 'remote', title: 'Contributed chat' })],
	} as unknown as ISessionsManagementService);
	services.registerInstance(ISessionsService, {
		...testSessionPanes({ compact: () => undefined }), recentSessions: [],
		openSession: () => assert.fail('Opening an Ash Chat should use the Chat selection'),
		selectChatThread: (sessionId: string, threadId: string) => calls.push(`${sessionId}/${threadId}`),
	} as unknown as ISessionsService);
	using openChat = CommandsRegistry.register(SHOW_ASH_CHAT_COMMAND, () => { calls.push('Ash Chat'); });
	await commands.executeCommand(SHOW_SESSIONS_PICKER_COMMAND_ID);
	assert.deepEqual(input.picker?.items.map(item => item.label), ['Ash conversation']);
	input.picker?.acceptFirst();
	await new Promise<void>(resolve => setImmediate(resolve));
	assert.deepEqual(calls, ['Ash Chat', 'chat/root']);
});

test('Session History shows each branch management state in Chinese before opening details', async () => {
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters));
	using services = new InstantiationService();
	const quickInput = new TestQuickInputService();
	const opened: string[] = [];
	services.registerInstance(ISessionsManagementService, {
		...testSessionLookup,
		sessions: [createSession({
			sessionId: 'branch-session', title: 'Branch session', status: 'active', nextApprovalMode: 'manual',
			chats: [
				{ threadId: 'root', origin: { type: 'root' }, status: 'active', management: { status: 'readyForReview', statusChangedAtUnixMs: 10 } },
				{ threadId: 'fork', title: '独立分支名称', origin: { type: 'fork', parentThreadId: 'root', parentSequence: 1 }, status: 'active', management: { status: 'needsInput', statusChangedAtUnixMs: 20, activity: { type: 'question', text: 'Choose a path' } } },
			],
		})], onDidChange: Event.None
	} as unknown as ISessionsManagementService);
	services.registerInstance(ISessionsService, { ...testSessionPanes({}), recentSessions: [], openSession: async (_sessionId: string, threadId: string) => { opened.push(threadId); } } as unknown as ISessionsService);
	services.registerInstance(IQuickInputService, quickInput);
	using commands = new CommandService(services);
	using contexts = new ContextKeyService();
	contexts.setContext('sessions.agentWindowMode', 'code');
	services.registerInstance(IContextKeyService, contexts);
	try {
		await commands.executeCommand(SHOW_SESSIONS_PICKER_COMMAND_ID);
		assert.deepEqual(quickInput.picker?.items.map(item => ({ label: item.label, description: item.description, detail: item.detail })), [
			{ label: 'Branch session', description: '分支 2 · 独立分支名称 · 需要回应', detail: 'Choose a path' },
			{ label: '未读', description: undefined, detail: undefined },
			{ label: 'Branch session', description: '分支 1 · 待审阅', detail: undefined },
		]);
		assert.deepEqual(opened, []);
		quickInput.picker?.hide();
	} finally { resetNlsResolver(); }
});

test('Session History has an unread group for new background activity since the last visit', async () => {
	using services = new InstantiationService();
	using commands = new CommandService(services);
	const quickInput = new TestQuickInputService();
	const catalog = ['unread', 'read', 'working'].map(sessionId => new SessionModel({
		sessionId, title: sessionId, status: 'active', nextApprovalMode: 'manual',
		chats: [{
			threadId: 'root', origin: { type: 'root' }, status: 'active',
			updatedAt: new Date(200), executionStatus: sessionId === 'working' ? 'running' : 'completed'
		}],
	}));
	for (const session of catalog) session.bindCatalog(entry => entry.sessionId === 'read' ? 300 : 100);
	services.registerInstance(ISessionsManagementService, { ...testSessionLookup, sessions: catalog, onDidChange: Event.None } as unknown as ISessionsManagementService);
	services.registerInstance(ISessionsService, {
		...testSessionPanes({}),
		recentSessions: [{ sessionId: 'unread', threadId: 'root' }],
	} as unknown as ISessionsService);
	services.registerInstance(IQuickInputService, quickInput);
	using contexts = new ContextKeyService();
	contexts.setContext('sessions.agentWindowMode', 'code');
	services.registerInstance(IContextKeyService, contexts);
	await commands.executeCommand(SHOW_SESSIONS_PICKER_COMMAND_ID);
	assert.deepEqual(quickInput.picker?.items.map(item => item.label), ['Unread', 'unread', 'Other sessions', 'read', 'working']);
	quickInput.picker?.hide();
});

test('Session Details opens a localized read-only snapshot of active user sessions', async () => {
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters));
	try {
		using services = new InstantiationService();
		using commands = new CommandService(services);
		const opened: Parameters<IEditorService['openEditor']>[] = [];
		const local: ISession = createSession({
			sessionId: 'local', title: 'Local\nTask', status: 'active', nextApprovalMode: 'manual', chats: [],
			workspace: { authorityId: 'local', root: 'C:\\work' },
		});
		services.registerInstance(ISessionsManagementService, {
			...testSessionLookup,
			sessions: [
				local,
				copySession(local, { sessionId: 'archived', title: 'Archived task', status: 'archived' }),
				copySession(local, { sessionId: 'automation', title: 'Automated task', source: 'automation' }),
			]
		} as unknown as ISessionsManagementService);
		services.registerInstance(IEditorService, {
			openEditor: async (...args: Parameters<IEditorService['openEditor']>) => { opened.push(args); },
		} as unknown as IEditorService);
		using contexts = new ContextKeyService();
		contexts.setContext('isSessionsWindow', true);
		contexts.setContext('chatIsEnabled', true);
		contexts.setContext('sessions.agentWindowMode', 'code');
		services.registerInstance(IContextKeyService, contexts);
		await commands.executeCommand('sessions.showSessionDetails');
		const [[input, options]] = opened;
		assert.equal(input.label, '会话详情');
		assert.equal(input.readOnly, true);
		assert.equal(options?.pinned, true);
		assert.match(input.initialText ?? '', /会话：Local Task\n工作目录：C:\\work\n资源：ash-agent-session:/);
		assert.doesNotMatch(input.initialText ?? '', /Archived task|Automated task/);
	} finally { resetNlsResolver(); }
});

test('Show Conversation Recap opens the latest saved text for the selected branch', async () => {
	using services = new InstantiationService();
	using commands = new CommandService(services);
	const opened: Parameters<IEditorService['openEditor']>[] = [];
	const session: ISession = createSession({
		sessionId: 'session', title: 'Task', status: 'active', nextApprovalMode: 'manual',
		chats: [
			{ threadId: 'root', origin: { type: 'root' }, status: 'active', recap: 'Root recap' },
			{ threadId: 'branch', origin: { type: 'root' }, status: 'active', recap: 'Branch recap' },
		],
	});
	services.registerInstance(ISessionsService, {
		...testSessionPanes({ code: () => ({ kind: 'session', active: { session: copySession(session, { chats: [] }), threadId: 'branch' } }) }),
	} as unknown as ISessionsService);
	services.registerInstance(ISessionsManagementService, { ...testSessionLookup, sessions: [session] } as unknown as ISessionsManagementService);
	services.registerInstance(IEditorService, {
		openEditor: async (...args: Parameters<IEditorService['openEditor']>) => { opened.push(args); },
	} as unknown as IEditorService);
	using contexts = new ContextKeyService();
	contexts.setContext('isSessionsWindow', true);
	contexts.setContext('chatIsEnabled', true);
	contexts.setContext('sessions.agentWindowMode', 'chat');
	services.registerInstance(IContextKeyService, contexts);
	await commands.executeCommand('sessions.showConversationRecap');
	assert.equal(opened.length, 0);
	contexts.setContext('sessions.agentWindowMode', 'code');
	await commands.executeCommand('sessions.showConversationRecap');
	assert.equal(opened[0]?.[0].initialText, 'Branch recap');
	assert.equal(opened[0]?.[0].readOnly, true);
});

test('Moving a conversation follows its destination only if navigation stayed on the original conversation', async () => {
	using services = new InstantiationService();
	using commands = new CommandService(services);
	const source: ISession = createSession({ sessionId: 'source', title: 'Source', status: 'active', nextApprovalMode: 'manual', chats: [] });
	const destination: ISession = copySession(source, { sessionId: 'destination', title: 'Destination' });
	const calls: string[][] = [];
	let navigationRevision = 0;
	let navigateDuringMove = false;
	services.registerInstance(IQuickInputService, new TestQuickInputService(['Destination', 'Destination']));
	services.registerInstance(ISessionsService, {
		...testSessionPanes({ code: () => ({ kind: 'session', active: { session: source, threadId: 'thread' } }) }),
		get navigationRevision() { return navigationRevision; },
		openThread: async (...ids: string[]) => { calls.push(['open', ...ids]); },
	} as unknown as ISessionsService);
	services.registerInstance(ISessionsManagementService, {
		getChatMoveDestinations: (sessionId: string, threadId: string) => sessionId === source.sessionId && threadId === 'thread' ? [destination] : [],
		moveChat: async (...ids: string[]) => {
			calls.push(['move', ...ids]);
			if (navigateDuringMove) navigationRevision++;
		},
	} as unknown as ISessionsManagementService);

	const context = { sessionId: source.sessionId, threadId: 'thread' };
	await commands.executeCommand('sessions.list.moveChatToSession', context);
	navigateDuringMove = true;
	await commands.executeCommand('sessions.list.moveChatToSession', context);

	assert.deepEqual(calls, [
		['move', 'source', 'thread', 'destination'],
		['open', 'destination', 'thread'],
		['move', 'source', 'thread', 'destination'],
	]);
});

test('The group appearance picker localizes choices and saves or resets the selected field', async () => {
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters));
	try {
		using services = new InstantiationService();
		using commands = new CommandService(services);
		const input = new TestQuickInputService(['聊天', '红色', '默认', null]);
		services.registerInstance(IQuickInputService, input);
		const updates: unknown[][] = [];
		services.registerInstance(ISessionGroupsService, {
			getGroups: () => [{ sectionId: 'review', name: 'Review', sessionIds: [], color: 'charts.orange' }],
			setGroupAppearance: async (...args: unknown[]) => { updates.push(args); },
		} as unknown as ISessionGroupsService);
		await commands.executeCommand('sessions.list.changeGroupAppearance', 'review', 'icon');
		assert.equal(input.picker?.ariaLabel, '更改分组图标');
		assert.ok(input.picker?.items.some(item => item.id === 'circle-filled' && item.iconClass));
		await commands.executeCommand('sessions.list.changeGroupAppearance', 'review', 'color');
		assert.equal(input.picker?.activeItems[0]?.id, 'charts.orange');
		assert.deepEqual(input.picker?.items.filter(item => item.iconColor).map(item => item.iconColor?.id), [
			'terminal.ansiBlack', 'terminal.ansiRed', 'terminal.ansiGreen', 'terminal.ansiYellow',
			'terminal.ansiBlue', 'terminal.ansiMagenta', 'terminal.ansiCyan', 'terminal.ansiWhite', 'charts.orange',
		]);
		await commands.executeCommand('sessions.list.changeGroupAppearance', 'review', 'icon');
		await commands.executeCommand('sessions.list.changeGroupAppearance', 'review', 'color');
		assert.deepEqual(updates, [['review', { icon: 'chat' }], ['review', { color: 'terminal.ansiRed' }], ['review', { icon: undefined }]]);
	} finally { resetNlsResolver(); }
});

test('The project appearance command uses the project revision and the shared localized picker', async () => {
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters));
	try {
		using services = new InstantiationService();
		using commands = new CommandService(services);
		const input = new TestQuickInputService(['聊天', '默认', null]);
		services.registerInstance(IQuickInputService, input);
		const project: Project = {
			id: 'review', revision: 3, name: 'Review', archived: false, createdAtMs: 1, updatedAtMs: 1, sessionCount: 0,
			description: '', materials: [], sessionIds: [], color: 'terminal.ansiRed',
		};
		const updates: unknown[][] = [];
		services.registerInstance(IProjectService, {
			read: async (id: string) => { assert.equal(id, project.id); return project; },
			setAppearance: async (base, field, value) => {
				updates.push([base, field, value]);
				return { ...project, [field]: value, revision: base.revision + 1 };
			},
		} as IProjectService);
		await commands.executeCommand('sessions.list.changeProjectAppearance', 'review', 'icon');
		assert.equal(input.picker?.ariaLabel, '更改项目图标');
		await commands.executeCommand('sessions.list.changeProjectAppearance', 'review', 'color');
		assert.equal(input.picker?.ariaLabel, '更改项目颜色');
		assert.equal(input.picker?.activeItems[0]?.id, 'terminal.ansiRed');
		await commands.executeCommand('sessions.list.changeProjectAppearance', 'review', 'color');
		assert.deepEqual(updates, [[project, 'icon', 'chat'], [project, 'color', undefined]]);
	} finally { resetNlsResolver(); }
});

class TestQuickInputService implements IQuickInputService {
	declare readonly _serviceBrand: undefined;
	readonly pick = quickInputServiceTestControls.pick;
	readonly quickAccess = quickInputServiceTestControls.quickAccess;
	readonly onShow = quickInputServiceTestControls.onShow;
	readonly onHide = quickInputServiceTestControls.onHide;
	readonly currentQuickInput = undefined;
	focus = quickInputServiceTestControls.focus;
	toggle = quickInputServiceTestControls.toggle;
	setAlignment = quickInputServiceTestControls.setAlignment;
	navigate = quickInputServiceTestControls.navigate;
	accept = quickInputServiceTestControls.accept;
	cancel = quickInputServiceTestControls.cancel;
	createQuickTree = quickInputServiceTestControls.createQuickTree;
	createQuickWidget = quickInputServiceTestControls.createQuickWidget;

	picker: TestQuickPick<IQuickPickItem> | undefined;
	constructor(private readonly labels: (string | null)[] = []) { }

	createQuickPick<TItem extends IQuickPickItem>(): IQuickPick<TItem> {
		const picker = new TestQuickPick<TItem>(() => {
			const label = this.labels.shift();
			if (label) {
				picker.chooseItem(label);
			} else if (label === null) {
				picker.hide();
			}
		});
		this.picker = picker as unknown as TestQuickPick<IQuickPickItem>;
		return picker;
	}

	async input(): Promise<string | undefined> { return undefined; }
}

class TestQuickPick<TItem extends IQuickPickItem> extends Disposable implements IQuickPick<TItem> {
	title: string | undefined;
	description: string | undefined;
	step: number | undefined;
	totalSteps: number | undefined;
	buttons: IQuickInput['buttons'] = [];
	enabled = true;
	busy = false;
	contextKey: string | undefined;
	ignoreFocusOut = false;
	readonly onWillHide = Event.None;
	readonly onDispose = Event.None;
	readonly onDidTriggerButton = Event.None;
	willHide(): void { }
	didHide(): void { }
	readonly type = QuickInputType.QuickPick;
	activeItems: readonly TItem[] = [];
	focus(): void { }
	toggle(): void { }
	accept(inBackground = false): void { this.selectedItems = this.activeItems; this.acceptEmitter.fire({ inBackground }); }

	canSelectMany = false;
	selectedItems: readonly TItem[] = [];
	readonly onDidChangeSelection = QuickPickTestEvent.None;
	constructor(private readonly onShow: () => void) { super(); }
	private readonly acceptEmitter = this._register(new Emitter<IQuickPickDidAcceptEvent>());
	private readonly hideEmitter = this._register(new Emitter<IQuickInputHideEvent>());
	readonly onDidAccept = this.acceptEmitter.event;
	readonly onDidHide = this.hideEmitter.event;
	readonly onDidChangeValue = Event.None;
	readonly onDidBlur = Event.None;
	readonly onDidTriggerItemButton = Event.None;
	sortByLabel = true;
	items: readonly TItem[] = [];
	ariaLabel = '';
	placeholder = '';
	value = '';
	valueSelection = { start: 0, end: 0 };
	filterValue = (value: string): string => value;

	acceptFirst(): void {
		const item = this.items[0];
		if (item) { this.selectedItems = [item]; this.acceptEmitter.fire({ inBackground: false }); }
	}

	chooseItem(label: string): void {
		const item = this.items.find(item => item.label === label);
		assert.ok(item, `Expected review choice: ${label}`);
		this.selectedItems = [item]; this.acceptEmitter.fire({ inBackground: false });
	}
	show(): void { this.onShow(); }
	hide(): void { this.hideEmitter.fire({ reason: QuickInputHideReason.Other }); }
}

test('Review settings select an independent connection, model and effort through the Chinese picker', async () => {
	const chinese = productLanguagePackCatalogs.find(catalog => catalog.locale === 'zh-CN')!;
	setNlsResolver((bundle, key, fallback, parameters) => formatNlsMessage(chinese.bundles[bundle]?.[key] ?? fallback, parameters));
	using services = new InstantiationService();
	const selections: ApprovalReviewModelSelection[] = [];
	const models = {
		readApprovalReviewModel: async () => ({ type: 'automatic' }),
		listModels: async () => [{ source: { providerId: 'openai', connectionId: 'openai' }, model: { provider: 'openai', model: 'gpt-6-luna' }, displayName: 'GPT-6 Luna', supportedReasoningEfforts: [{ effort: 'low' }, { effort: 'medium' }] }],
		setApprovalReviewModel: async (selection: ApprovalReviewModelSelection) => { selections.push(selection); },
	};
	services.registerInstance(ILanguageModelsService, models as unknown as ILanguageModelsService);
	const input = new TestQuickInputService(['GPT-6 Luna', 'low', '自动（连接默认值）']);
	services.registerInstance(IQuickInputService, input);
	using commands = new CommandService(services);
	try {
		await commands.executeCommand('sessions.chat.permission.reviewModel');
		assert.equal(input.picker?.ariaLabel, '审核思考强度');
		assert.deepEqual(selections, [{ type: 'explicit', connection: 'openai', model: { provider: 'openai', model: 'gpt-6-luna' }, reasoningEffort: 'low' }]);
		await commands.executeCommand('sessions.chat.permission.reviewModel');
		assert.deepEqual(selections[1], { type: 'automatic' });
	} finally { resetNlsResolver(); }
});
