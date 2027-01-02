import { browserEnvironment } from '../../../../../editor/test/browser/testEditorDom.js';
import '../../../../../workbench/contrib/terminal/common/terminalConfiguration.js';
import '../../browser/emptyFileEditor.contribution.js';
import assert from 'node:assert/strict';
import { test } from 'mocha';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { setARIAContainer } from '../../../../../base/browser/ui/aria/aria.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { autorun, constObservable, observableValue } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { isIMenuItem, MenuId, MenuItemAction, MenuRegistry, registerAction2, SubmenuItemAction } from '../../../../../platform/actions/common/actions.js';
import { MenuService } from '../../../../../platform/actions/common/menuService.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { DiffEditorOptionsService } from '../../../../../workbench/services/editor/browser/diffEditorOptionsService.js';
import { IDiffEditorOptionsService } from '../../../../../workbench/services/editor/common/diffEditorOptionsService.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { InMemoryConfigurationService } from '../../../../../platform/configuration/common/inMemoryConfigurationService.js';
import { ContextKeyService, IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import { IEditorPart } from '../../../../../workbench/browser/parts/editor/editorPart.js';
import { CODE_EDITOR_ID } from '../../../../../workbench/browser/parts/editor/textResourceEditor.js';
import { ToggleFileListAction } from '../../../../../workbench/contrib/multiDiffEditor/browser/multiDiffEditorActions.js';
import { MULTI_DIFF_EDITOR_ID } from '../../../../../workbench/contrib/multiDiffEditor/browser/multiDiffEditorInput.js';
import { ActiveEditorContext, AppServerAvailableContext, EditorAreaVisibleContext, EditorPartMaximizedEditorGroupContext, EditorPartMultipleEditorGroupsContext, IsSessionsWindowContext, ResourceSchemeContext, SessionsCodeEditorContext, WorkspaceFolderCountContext } from '../../../../../workbench/common/contextkeys.js';
import { IChatAttachmentResolveService } from '../../../../../workbench/contrib/chat/browser/attachments/chatAttachmentResolveService.js';
import { NEW_UNTITLED_FILE_COMMAND_ID } from '../../../../../workbench/contrib/files/browser/fileConstants.js';
import { EmptyFileEditorInput } from '../../../../../workbench/contrib/sessions/browser/emptyFileEditorInput.js';
import { ITerminalEditorService, type ITerminalInstance } from '../../../../../workbench/contrib/terminal/browser/terminal.js';
import { TerminalCommandId } from '../../../../../workbench/contrib/terminal/common/terminal.js';
import { TerminalEditorInput } from '../../../../../workbench/contrib/terminal/browser/terminalEditorInput.js';
import { WorkbenchContributionsRegistry, WorkbenchPhase } from '../../../../../workbench/common/contributions.js';
import { CommandService } from '../../../../../workbench/services/commands/common/commandService.js';
import type { ChatContextAttachment } from '../../../../../workbench/services/chat/common/chatContextService.js';
import { GroupDirection, IEditorGroupsService } from '../../../../../workbench/services/editor/common/editorGroupsService.js';
import { productLanguagePackCatalogs } from '../../../../../workbench/services/localization/common/localizationCatalogs.js';
import { resetNlsResolver, setNlsResolver } from '../../../../../nls.js';
import { registerHideEditorToolAction, showDocumentEditor } from '../../../../browser/parts/editorPartActions.js';
import { registerFilesEditorActions } from '../../../files/browser/filesEditorActions.js';
import { ISessionsService } from '../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { ISessionChangesService } from '../../../../../workbench/services/sessions/common/sessionChangesService.js';
import { Menus } from '../../../../../workbench/contrib/sessions/browser/menus.js';
import { ArtifactKindContext, ChatConversationPageContext, SessionsEditorToolContext, SessionsPartHiddenContext } from '../../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { OPEN_SESSION_FILE_COMMAND_ID } from '../../../../common/sessionCommands.js';
import type { EditorParts } from '../../../../browser/parts/editorParts.js';
import { NEW_FILE_TAB_COMMAND_ID } from '../../../../../workbench/contrib/sessions/common/sessionCommands.js';
import type { IAgentWorkbenchLayoutService } from '../../../../browser/workbench.js';
import { registerEditorTabActions } from '../../browser/addTabActions.js';
import { registerChangesEditorTitleActions } from '../../../changes/browser/changesActions.js';
import { registerSessionsTerminalTitleActions } from '../../../terminal/browser/sessionsTerminalContribution.js';
import { EditorTitleMenuBridgeContribution, registerAddFileAsContextAction, registerSessionsModalEditorActions } from '../../browser/editor.contribution.js';

ensureNoDisposablesAreLeakedInTestSuite();

test('the Command Palette adds the active file to the Sessions draft', async () => {
	using aria = setARIAContainer(browserEnvironment.window.document.body);
	using services = new InstantiationService();
	using contextKeys = new ContextKeyService();
	using commands = new CommandService(services);
	const menus = new MenuService(commands, contextKeys);
	const file = { resource: URI.file('/fixture/main.ts') };
	const group = { id: 1, activeInput: file, inputs: [file], selectedInputs: [file], editors: [] };
	services.registerInstance(IEditorGroupsService, { activeGroup: group, groups: [group], getGroup: () => group } as unknown as IEditorGroupsService);
	const attachment: ChatContextAttachment = {
		id: 'main', kind: 'file', resource: file.resource, name: 'main.ts',
		resolve: async () => ({ name: 'main.ts', content: 'export {};\n' }),
	};
	services.registerInstance(IChatAttachmentResolveService, {
		resolveEditorAttachContext: async input => {
			assert.equal(input, file);
			return attachment;
		},
	} as IChatAttachmentResolveService);
	const draft: ChatContextAttachment[] = [];
	using action = registerAddFileAsContextAction({
		async acquireContext(prepare: (signal: AbortSignal) => Promise<readonly ChatContextAttachment[]>) {
			const prepared = await prepare(new AbortController().signal);
			draft.push(...prepared);
			return prepared;
		},
	});
	const entry = () => menus.getMenuActions(MenuId.CommandPalette).flatMap(([, actions]) => actions)
		.find(action => action.id === 'workbench.action.agentSessions.addFileAsContext');
	ResourceSchemeContext.bindTo(contextKeys).set('file');
	assert.equal(entry(), undefined);
	IsSessionsWindowContext.bindTo(contextKeys).set(true);
	await entry()!.run();
	assert.deepEqual(draft, [attachment]);
	ResourceSchemeContext.bindTo(contextKeys).set('ash-session-changes');
	assert.equal(entry(), undefined);
});

test('the startup contribution projects shared editor commands and submenus until the window closes', () => {
	using services = new InstantiationService();
	using contribution = WorkbenchContributionsRegistry.createHost(
		services, error => { throw error; }, [EditorTitleMenuBridgeContribution.ID],
	);
	const submenu = MenuId.for('test.sessions.editorTitleSubmenu');
	const shared = { command: { id: 'test.sessions.sharedEditorCommand', title: 'Shared editor command' } };
	const excluded = { command: { id: 'workbench.action.splitEditor', title: 'Split editor' } };
	const dynamic = { submenu, title: 'Dynamic editor submenu', group: 'navigation' };
	using initialPlacements = MenuRegistry.appendMenuItems([
		{ id: MenuId.EditorTitle, item: shared },
		{ id: MenuId.EditorTitle, item: excluded },
	]);
	using context = new ContextKeyService();
	using commands = new CommandService(services);
	const menus = new MenuService(commands, context);
	const projected = () => menus.getMenuActions(Menus.SessionsEditorTitle, context, { preserveEmptySubmenus: true })
		.flatMap(([, actions]) => actions.map(action => action.id));
	assert.ok(!projected().includes(shared.command.id));
	contribution.advance(WorkbenchPhase.BlockStartup);
	assert.ok(projected().includes(shared.command.id));
	assert.ok(!projected().includes(excluded.command.id));
	using submenuPlacement = MenuRegistry.appendMenuItem(MenuId.EditorTitle, dynamic);
	assert.ok(projected().includes('submenu.' + submenu.id));
	const kind = ArtifactKindContext.bindTo(context);
	kind.set('sheet');
	assert.ok(!projected().includes(shared.command.id));
	assert.ok(!projected().includes('submenu.' + submenu.id));
	kind.reset();
	submenuPlacement.dispose();
	assert.ok(!projected().includes('submenu.' + submenu.id));
	assert.ok(projected().includes(shared.command.id));
	contribution.dispose();
	assert.ok(!projected().includes(shared.command.id));
	assert.ok(MenuRegistry.getMenuItems(MenuId.EditorTitle).includes(shared));
});

test('editor contributions follow layout state, serialize Add Tab commands and release window registrations', async () => {
	using services = new InstantiationService();
	using contextKeys = new ContextKeyService();
	using configuration = new InMemoryConfigurationService();
	services.registerInstance(IConfigurationService, configuration);
	const editorTool = SessionsEditorToolContext.bindTo(contextKeys);
	editorTool.set('files');
	using commands = new CommandService(services);
	using layoutChanged = new Emitter<void>();
	using editorChanged = new Emitter<void>();
	const documentContent = observableValue('document content', true);
	const codeEditor = SessionsCodeEditorContext.bindTo(contextKeys);
	using entryContext = autorun(reader => codeEditor.set(documentContent.read(reader)));
	const parts = { editor: false, auxiliarybar: true };
	const filesDetails = {
		isEditorVisible: false, onDidChangeDetailsVisibility: Event.None,
		setEditorVisible(visible: boolean) { this.isEditorVisible = visible; },
		showDetails() { parts.auxiliarybar = true; },
		toggleDetails() { parts.auxiliarybar = !parts.auxiliarybar; },
	};
	const effects: string[] = [];
	const pending = new DeferredPromise<void>();
	const started = new DeferredPromise<void>();
	let queue = Promise.resolve();
	let changesVisible = false;
	const runOperation = (operation: () => Promise<void>): Promise<void> => {
		queue = queue.then(operation);
		return queue;
	};
	const runCode = (operation: () => Promise<void>) => documentContent.get() && runOperation(operation);
	const layout = {
		isPartVisible: (part: keyof typeof parts) => parts[part],
		showPart: (part: keyof typeof parts) => { parts[part] = true; layoutChanged.fire(); },
		hidePart: (part: keyof typeof parts) => { parts[part] = false; layoutChanged.fire(); },
		onDidLayoutMainContainer: layoutChanged.event,
	} as unknown as IAgentWorkbenchLayoutService;
	const editor = {
		onDidChangeEditors: editorChanged.event, mainPart: filesDetails,
		groups: [{ id: 2, activeInput: { resource: URI.parse('ash-session-changes:/test') } }],
		resolveAddTabTarget(argument?: unknown) { return argument; },
		isGroupVisible() { return changesVisible; },
		get filesDetailsOpen() { return parts.auxiliarybar; },
		get filesDetailsVisible() { return parts.editor && parts.auxiliarybar; },
		get fileEditorsVisible() { return true; },
		async openFiles() {
			await started.complete();
			await pending.p;
			effects.push('files');
		},
		showDocumentEditors() { filesDetails.setEditorVisible(true); return true; },
		focus() { },
		focusDocuments() { },
	} as unknown as EditorParts;
	services.registerInstance(ISessionsService, {
		codeHost: { selection: constObservable(undefined) },
	} as ISessionsService);
	services.registerInstance(ISessionChangesService, {
		openChangesEditor: async (_resource, _options, target) => {
			if (target) effects.push('changes');
			else { parts.editor = true; changesVisible = true; }
			return undefined;
		},
	} as ISessionChangesService);
	const menus = new MenuService(commands, contextKeys);
	using addTab = menus.createMenu(Menus.EditorAddTab);
	const addTabLabels = () => addTab.getActions().flatMap(([, actions]) => actions.map(action => action.label));
	using palette = menus.createMenu(MenuId.CommandPalette);
	const paletteIds = () => palette.getActions().flatMap(([, actions]) => actions.map(action => action.id))
		.filter(id => id !== OPEN_SESSION_FILE_COMMAND_ID && id !== NEW_UNTITLED_FILE_COMMAND_ID).sort();
	// Shared editor imports may already contribute commands to the same registry.
	const existingPaletteIds = paletteIds();
	const registerEntryActions = () => {
		const registrations = new DisposableStore();
		registrations.add(registerHideEditorToolAction(editor, layout, contextKeys, documentContent, runOperation));
		registrations.add(registerFilesEditorActions(editor, layout, contextKeys, configuration, documentContent, runCode,
			() => showDocumentEditor(editor, layout, async () => { })));
		registrations.add(registerEditorTabActions(editor, layout, contextKeys, documentContent, runOperation, async () => { effects.push('chat files'); }, runCode));
		registrations.add(registerChangesEditorTitleActions(editor));
		registrations.add(registerSessionsTerminalTitleActions(editor, contextKeys, configuration));
		registrations.add(registerSessionsModalEditorActions(editor, () => documentContent.get()));
		return registrations;
	};
	using contribution = registerEntryActions();
	using desktopTitle = menus.createMenu(Menus.SessionsEditorTitle);
	using headerLayout = menus.createMenu(Menus.SessionsEditorHeaderLayout);
	using layoutMenu = menus.createMenu(Menus.TitleBarRightLayout);
	assert.ok(!layoutMenu.getActions().flatMap(([, actions]) => actions).some(action => action.id === 'ash.sessions.toggleChanges'));
	contextKeys.setContext('sessions.sessionActivityBarVisible', true);
	using activity = menus.createMenu(Menus.SessionActivityBar);
	contextKeys.setContext('sessions.isNewSession', true);
	assert.deepEqual(activity.getActions().flatMap(([, actions]) => actions.map(action => action.id)), [
		'ash.sessions.toggleChanges', 'ash.sessions.toggleFiles',
	]);
	contextKeys.setContext('sessions.isNewSession', false);
	const changesAction = () => activity.getActions().flatMap(([, actions]) => actions).find(action => action.id === 'ash.sessions.toggleChanges')!;
	const headerActions = () => headerLayout.getActions().flatMap(([, actions]) => actions);
	const detailsPositionId = `submenu.${Menus.DetailsPosition.id}`;
	const detailsButton = () => desktopTitle.getActions()
		.find(([group]) => group === 'navigation')?.[1]
		.find(action => action.id === 'ash.sessions.toggleDetails');
	const layoutTitleActions = () => desktopTitle.getActions().find(([group]) => group === '9_layout')?.[1] ?? [];
	const positionMenu = () => {
		const button = layoutTitleActions().find(action => action.id === detailsPositionId);
		assert.ok(button instanceof SubmenuItemAction && !button.item.isSplitButton);
		return button;
	};
	const detailsActions = () => positionMenu().actions.filter(action => action instanceof MenuItemAction);
	assert.equal(CommandsRegistry.getCommand('ash.sessions.maximizeTool'), undefined);
	assert.deepEqual(headerActions().map(action => action.id), []);
	const areaVisible = EditorAreaVisibleContext.bindTo(contextKeys);
	areaVisible.set(false);
	assert.deepEqual(desktopTitle.getActions(), []);
	areaVisible.set(true);
	assert.deepEqual(detailsActions().map(action => action.id), ['top', 'bottom', 'left', 'right', 'floating'].map(position => `ash.sessions.detailsPosition.${position}`));
	assert.equal(detailsActions().find(action => action.id === 'ash.sessions.detailsPosition.right')?.checked, true);
	assert.equal(positionMenu().menuHint, 'Right');
	await commands.executeCommand('ash.sessions.detailsPosition.left');
	assert.equal(detailsActions().find(action => action.id === 'ash.sessions.detailsPosition.left')?.checked, true);
	assert.equal(positionMenu().menuHint, 'Left');
	const multiple = EditorPartMultipleEditorGroupsContext.bindTo(contextKeys);
	const maximized = EditorPartMaximizedEditorGroupContext.bindTo(contextKeys);
	const hidden = SessionsPartHiddenContext.bindTo(contextKeys);
	const groupAction = () => headerActions().map(action => [action.id, action.icon, action.label]);
	assert.deepEqual(groupAction(), [['sessions.toggleSessionPart', Lxicon.maximize, 'Maximize Side Panel']]);
	hidden.set(true);
	assert.deepEqual(groupAction(), [['sessions.toggleSessionPart', Lxicon.minimize, 'Restore Side Panel Size']]);
	assert.equal(headerActions()[0]!.tooltip, 'Restore Side Panel Size');
	multiple.set(true);
	assert.deepEqual(groupAction(), [['workbench.action.toggleMaximizeEditorGroup', Lxicon.maximize, 'Maximize group']]);
	maximized.set(true);
	assert.deepEqual(groupAction(), [['workbench.action.toggleMaximizeEditorGroup', Lxicon.minimize, 'Restore group']]);
	maximized.set(false);
	hidden.set(false);
	multiple.set(false);
	assert.deepEqual(groupAction(), [['sessions.toggleSessionPart', Lxicon.maximize, 'Maximize Side Panel']]);
	multiple.set(true);
	const desktopIds = () => desktopTitle.getActions().flatMap(([, actions]) => actions).map(action => action.id);
	assert.deepEqual(desktopTitle.getActions().find(([group]) => group === '9_layout')?.[1].map(action => action.id),
		['ash.sessions.toggleDetails', detailsPositionId, 'ash.sessions.showEditor']);
	assert.ok(!MenuRegistry.getMenuItems(MenuId.EditorTitle).some(item => 'command' in item && item.command.id === 'ash.sessions.toggleDetails'));
	ActiveEditorContext.bindTo(contextKeys).set('ash.sessions.changesEditor');
	ResourceSchemeContext.bindTo(contextKeys).set('ash-session-changes');
	contextKeys.setContext('sessions.changes.hasWorkspace', true);
	contextKeys.setContext('sessions.changes.scope', 'all');
	assert.ok(!desktopIds().includes('workbench.changesView.headerActions'));
	contextKeys.setContext('sessions.changes.hasActions', true);
	contextKeys.setContext('multiDiffEditorFileListAvailable', true);
	contextKeys.setContext('multiDiffEditorFileListEnabled', true);
	assert.ok(!headerActions().some(action => action.id === 'ash.sessions.changes.showFileList'));
	assert.equal(desktopTitle.getActions().find(([group]) => group === 'navigation')?.[1].find(action => action.id === 'ash.sessions.changes.showFileList')?.checked, true);
	assert.ok(!headerActions().some(action => action.id === 'ash.sessions.changes.createPullRequest'));
	assert.ok(desktopIds().includes('workbench.changesView.headerActions'));
	using primary = menus.createMenu(Menus.SessionsEditorHeaderPrimary);
	const primaryIds = () => primary.getActions().flatMap(([, actions]) => actions.map(action => action.id));
	assert.ok(primaryIds().includes('chatEditing.versionsPicker'));
	assert.ok(!primaryIds().includes('sessions.changes.pickRepository'));
	contextKeys.setContext('sessions.changesHasRepositories', true);
	assert.ok(primaryIds().includes('sessions.changes.pickRepository'));
	contextKeys.setContext('sessions.changesHasRepositories', false);
	for (const scope of ['all', 'turn', 'uncommitted', 'branch']) {
		contextKeys.setContext('sessions.changes.scope', scope);
		assert.ok(desktopIds().includes('workbench.changesView.headerActions'));
		contextKeys.setContext('sessions.changes.hasActions', false);
		assert.ok(!desktopIds().includes('workbench.changesView.headerActions'));
		contextKeys.setContext('sessions.changes.hasActions', true);
	}
	contextKeys.setContext('sessions.changes.scope', 'all');
	ActiveEditorContext.bindTo(contextKeys).reset();
	ResourceSchemeContext.bindTo(contextKeys).reset();
	editorTool.set('files');
	const titleState = () => layoutTitleActions().map(action => [action.label, action.enabled, action.checked]);
	assert.deepEqual(titleState(), [['Toggle File Tree', true, false], ['File Tree Position', true, undefined], ['Show editor', true, undefined]]);
	const workspaceFolders = WorkspaceFolderCountContext.bindTo(contextKeys);
	assert.deepEqual(addTabLabels(), ['Files', 'Changes']);
	workspaceFolders.set(1);
	assert.deepEqual(addTabLabels(), ['Files', 'Changes', 'Search']);
	workspaceFolders.reset();
	const appServerAvailable = AppServerAvailableContext.bindTo(contextKeys);
	appServerAvailable.set(true);
	assert.deepEqual(addTabLabels(), ['Files', 'Changes', 'Terminal']);
	const terminal = addTab.getActions().flatMap(([, actions]) => actions).at(-1);
	assert.equal(terminal?.id, TerminalCommandId.CreateTerminalEditor);
	assert.equal(terminal?.icon, Lxicon.terminalSession);
	contextKeys.setContext('groupEditorsCount', 1);
	assert.equal(addTab.getActions().flatMap(([, actions]) => actions).at(-1)?.id, TerminalCommandId.CreateTerminalEditorSameGroup);
	contextKeys.setContext('groupEditorsCount', 0);
	appServerAvailable.reset();
	assert.deepEqual(paletteIds(), [
		...existingPaletteIds,
		NEW_FILE_TAB_COMMAND_ID,
		'workbench.agentSessions.action.viewChanges',
		'ash.sessions.toggleDetails',
		'ash.sessions.showEditor',
	].sort());

	await commands.executeCommand('ash.sessions.showEditor');
	assert.deepEqual(titleState(), [['Toggle File Tree', true, true], ['File Tree Position', true, undefined], ['Hide editor', true, undefined]]);
	const resourceScheme = ResourceSchemeContext.bindTo(contextKeys);
	for (const scheme of [EmptyFileEditorInput.SCHEME, 'file', 'ash-remote']) {
		resourceScheme.set(scheme);
		assert.ok(detailsButton());
		assert.ok(!headerActions().some(action => action.id === detailsPositionId));
	}
	await commands.executeCommand('ash.sessions.hideEditor');
	assert.ok(detailsButton());
	assert.ok(!headerActions().some(action => action.id === detailsPositionId));
	await commands.executeCommand('ash.sessions.showEditor');
	ActiveEditorContext.bindTo(contextKeys).set('ash.sessions.changesEditor');
	ResourceSchemeContext.bindTo(contextKeys).set('ash-session-changes');
	assert.ok(!desktopIds().includes(detailsPositionId));
	assert.equal(desktopTitle.getActions().flatMap(([, actions]) => actions).filter(action => action.label === 'File List Position').length, 1);
	assert.ok(!headerActions().some(action => action.id === detailsPositionId));
	assert.ok(!desktopIds().includes('ash.sessions.toggleDetails'));
	assert.ok(!desktopIds().includes('ash.sessions.hideEditor'));
	assert.ok(!headerActions().some(action => action.id === 'ash.sessions.toggleChangesFileList'));
	{
		using bridge = new EditorTitleMenuBridgeContribution();
		using fileList = registerAction2(ToggleFileListAction);
		const listButtons = () => [...headerActions(), ...(desktopTitle.getActions().find(([group]) => group === 'navigation')?.[1] ?? [])]
			.filter(action => action.id === 'ash.sessions.changes.showFileList' || action.id === 'multiDiffEditor.toggleFileList' || action.id === 'ash.sessions.toggleDetails');
		assert.deepEqual(listButtons().map(action => action.id), ['ash.sessions.changes.showFileList']);
		assert.equal(listButtons()[0].checked, true);
		ActiveEditorContext.bindTo(contextKeys).set(MULTI_DIFF_EDITOR_ID);
		resourceScheme.set('ash-multi-diff');
		assert.deepEqual(listButtons().map(action => action.id), ['multiDiffEditor.toggleFileList']);
		assert.deepEqual(layoutTitleActions(), []);
		ActiveEditorContext.bindTo(contextKeys).reset();
		resourceScheme.set('file');
		assert.deepEqual(listButtons().map(action => action.id), ['ash.sessions.toggleDetails']);
		assert.equal(listButtons()[0].icon, Lxicon.folders);
	}
	editorTool.set('terminal');
	assert.ok(!desktopIds().includes('ash.sessions.toggleDetails'));
	assert.ok(!desktopIds().includes('ash.sessions.hideEditor'));
	editorTool.set('files');
	ActiveEditorContext.bindTo(contextKeys).reset();
	ResourceSchemeContext.bindTo(contextKeys).reset();
	await commands.executeCommand('ash.sessions.toggleDetails');
	assert.equal(contextKeys.getValue('sessions.detailsVisible'), false);
	assert.equal(contextKeys.getValue('sessions.filesVisible'), true, 'Files remains selected while its editor is visible without the attached tree');
	editorTool.set('terminal');
	ActiveEditorContext.bindTo(contextKeys).set(TerminalEditorInput.ID);
	assert.deepEqual(headerActions().map(action => action.id), ['workbench.action.toggleMaximizeEditorGroup']);
	assert.ok(!desktopIds().includes('workbench.action.terminal.selectDefaultProfile'));
	assert.ok(!desktopIds().includes('ash.sessions.configureTerminal'));
	assert.ok(!desktopIds().includes('ash.sessions.closeTerminalPane'));
	const [unavailableSplit, unavailableClear, unavailableBlink] = desktopTitle.getActions().find(([group]) => group === '1_terminal')?.[1] ?? [];
	assert.ok(unavailableSplit instanceof SubmenuItemAction);
	assert.equal(unavailableSplit.actions.length, 4);
	assert.ok(unavailableSplit.actions.every(action => !action.enabled), 'an unavailable shell cannot be split');
	assert.equal(unavailableClear?.enabled, false);
	assert.equal(unavailableBlink?.enabled, true);
	assert.ok(desktopIds().includes('ash.sessions.toggleTerminalCursorBlinking'), 'an unavailable terminal still has More Actions');
	editorTool.set('files');
	parts.editor = false;
	layoutChanged.fire();
	assert.equal(contextKeys.getValue('sessions.editorContentVisible'), false);

	const files = commands.executeCommand(NEW_FILE_TAB_COMMAND_ID);
	await started.p;
	const changes = commands.executeCommand('workbench.agentSessions.action.viewChanges', { groupId: 2 });
	assert.deepEqual(effects, []);
	await pending.complete();
	await Promise.all([files, changes]);
	assert.deepEqual(effects, ['files', 'changes']);
	assert.equal(changesAction().checked, false);
	await changesAction().run();
	assert.equal(changesVisible, true);
	assert.equal(changesAction().checked, true);
	changesVisible = false;
	editorChanged.fire();
	assert.equal(changesAction().checked, false);
	changesVisible = true;
	editorChanged.fire();
	assert.equal(changesAction().checked, true, 'Opening Changes elsewhere updates the activity-bar selection');
	parts.editor = false;
	layoutChanged.fire();
	assert.equal(changesAction().checked, false, 'Hiding the editor area clears the activity-bar selection');
	parts.editor = true;
	layoutChanged.fire();
	assert.equal(changesAction().checked, true);
	changesVisible = false;
	editorChanged.fire();
	assert.equal(changesAction().checked, false, 'Closing Changes elsewhere clears the activity-bar selection');
	parts.editor = false;
	layoutChanged.fire();
	documentContent.set(false, undefined);
	assert.deepEqual(headerActions(), []);
	assert.ok(!desktopIds().includes(detailsPositionId));
	contextKeys.setContext('sessions.chatConversationPage', true);
	assert.deepEqual(headerActions().map(action => action.id), ['ash.sessions.hideTool']);
	multiple.set(false);
	assert.deepEqual(groupAction(), [['sessions.toggleSessionPart', Lxicon.maximize, 'Maximize Side Panel']]);
	assert.deepEqual(addTabLabels(), ['Files', 'Search Session Files']);
	await commands.executeCommand(NEW_FILE_TAB_COMMAND_ID);
	assert.equal(effects.pop(), 'chat files');
	contextKeys.setContext('sessions.chatConversationPage', false);
	multiple.set(true);
	assert.deepEqual(layoutTitleActions(), []);
	assert.deepEqual(paletteIds(), existingPaletteIds);
	await commands.executeCommand('workbench.agentSessions.action.viewChanges');
	assert.deepEqual(effects, ['files', 'changes']);

	contribution.dispose();
	assert.deepEqual(addTab.getActions(), []);
	assert.deepEqual(paletteIds(), existingPaletteIds);
	assert.equal(CommandsRegistry.getCommand('workbench.agentSessions.action.viewChanges'), undefined);
	assert.equal(CommandsRegistry.getCommand(NEW_FILE_TAB_COMMAND_ID), undefined);
	assert.equal(CommandsRegistry.getCommand('ash.sessions.openFilesTab'), undefined);
	assert.equal(CommandsRegistry.getCommand('sessions.cards.files.expand'), undefined);
	assert.equal(CommandsRegistry.getCommand('sessions.cards.files.close'), undefined);
	for (const id of ['toggleDetails', 'hideEditor', 'showEditor', 'toggleChanges']) {
		assert.equal(CommandsRegistry.getCommand('ash.sessions.' + id), undefined);
	}
	assert.equal(layoutChanged.hasListeners(), false);
	assert.equal(editorChanged.hasListeners(), false);
	assert.equal(contextKeys.getValue('sessions.detailsVisible'), false);
	assert.equal(contextKeys.getValue('sessions.filesVisible'), false);
	assert.equal(contextKeys.getValue('sessions.changesVisible'), false);
	assert.equal(contextKeys.getValue('sessions.supportedDetails'), false);

	const catalog = productLanguagePackCatalogs.find(pack => pack.locale === 'zh-CN')!;
	try {
		setNlsResolver((bundle, key, original) => catalog.bundles[bundle]?.[key] ?? original);
		documentContent.set(true, undefined);
		using translated = registerEntryActions();
		assert.deepEqual(titleState().map(([label]) => label), ['切换文件树', '文件树位置', '显示编辑器']);
		assert.equal(detailsButton()?.label, '切换文件树');
		assert.deepEqual(headerActions().map(action => action.label), ['最大化组']);
		assert.deepEqual(detailsActions().map(action => action.label), ['编辑器上方', '编辑器下方', '左侧', '右侧', '浮动']);
		appServerAvailable.set(true);
		assert.deepEqual(addTabLabels(), ['文件', '变更', '终端']);
		appServerAvailable.reset();
		assert.equal(palette.getActions().flatMap(([, actions]) => actions).find(action => action.id === NEW_FILE_TAB_COMMAND_ID)?.label, '文件');
		contextKeys.setContext('sessions.sessionActivityBarVisible', true);
		assert.equal(changesAction().label, '更改');
		editorTool.set('terminal');
		ActiveEditorContext.bindTo(contextKeys).set(TerminalEditorInput.ID);
		maximized.set(true);
		assert.deepEqual(headerActions().map(action => [action.label, action.tooltip]), [['还原组', '还原组']]);
		contextKeys.setContext('terminalEditorCanSplit', true);
		const split = desktopTitle.getActions().flatMap(([, actions]) => actions)
			.find(action => action instanceof SubmenuItemAction && action.item.submenu === Menus.SessionsTerminalSplit);
		assert.ok(split instanceof SubmenuItemAction);
		assert.deepEqual(split.actions.map(action => action.label), ['上', '下', '左', '右']);
		assert.deepEqual(desktopTitle.getActions().find(([group]) => group === '1_terminal')?.[1].map(action => action.label),
			['拆分', '清屏', '光标闪烁']);
	} finally {
		resetNlsResolver();
	}
});

test('The split menu splits the selected terminal into a group in the requested direction', async () => {
	using services = new InstantiationService();
	using contextKeys = new ContextKeyService();
	using commands = new CommandService(services);
	using configuration = new InMemoryConfigurationService();
	services.registerInstance(IConfigurationService, configuration);
	const activeEditor = ActiveEditorContext.bindTo(contextKeys);
	activeEditor.set(TerminalEditorInput.ID);
	contextKeys.setContext('appServerAvailable', true);
	contextKeys.setContext('terminalEditorCanSplit', true);
	SessionsCodeEditorContext.bindTo(contextKeys).set(true);
	services.registerInstance(IContextKeyService, contextKeys);
	const input = new TerminalEditorInput(URI.parse('vscode-terminal:/test/1'));
	const source = { id: 1, activeInput: input, inputs: [input], selectedInputs: [input] };
	services.registerInstance(IEditorGroupsService, { getGroup: () => source } as unknown as IEditorGroupsService);
	let visible = true;
	const editor = { groups: [source], isGroupVisible: () => visible } as unknown as IEditorPart;
	const instance = { resource: input.resource } as ITerminalInstance;
	const splits: GroupDirection[] = [];
	services.registerInstance(ITerminalEditorService, {
		getInstanceFromInput(candidate) {
			assert.equal(candidate, input);
			return instance;
		},
		async splitInstance(parent, options) {
			assert.equal(parent, instance);
			assert.equal(options?.preserveFocus, false);
			splits.push(options!.direction!);
			return instance;
		},
	} as ITerminalEditorService);
	using contribution = registerSessionsTerminalTitleActions(editor, contextKeys, configuration);
	const menus = new MenuService(commands, contextKeys);
	using title = menus.createMenu(Menus.SessionsEditorTitle);
	const groupActions = (group: string) => title.getActions({ arg: { groupId: source.id } }).find(([name]) => name === group)?.[1] ?? [];
	const toolbarSplit = () => groupActions('navigation').find(action => action instanceof SubmenuItemAction && action.item.submenu === Menus.SessionsTerminalSplit);
	assert.equal(toolbarSplit(), undefined);
	const [overflowSplit, clear, blink] = groupActions('1_terminal');
	assert.ok(overflowSplit instanceof SubmenuItemAction && !overflowSplit.item.isSplitButton);
	assert.deepEqual(groupActions('1_terminal').map(action => action.label), ['Split', 'Clear', 'Cursor Blink']);
	assert.deepEqual(overflowSplit.actions.map(action => action.label), ['Up', 'Down', 'Left', 'Right']);
	assert.ok(overflowSplit.actions.every(action => action.enabled));
	assert.ok([...groupActions('1_terminal'), ...overflowSplit.actions].every(action => action.icon === undefined));
	assert.equal(clear?.id, 'ash.sessions.clearTerminal');
	assert.equal(clear.enabled, true);
	assert.equal(blink?.id, 'ash.sessions.toggleTerminalCursorBlinking');
	for (const action of overflowSplit.actions) await action.run();
	assert.deepEqual(splits, [GroupDirection.UP, GroupDirection.DOWN, GroupDirection.LEFT, GroupDirection.RIGHT]);

	assert.equal(blink?.checked, false);
	await blink?.run();
	assert.equal(configuration.getValue('terminal.integrated.cursorBlinking'), true);
	assert.equal(groupActions('1_terminal').at(-1)?.checked, true);
	await configuration.updateValue('terminal.integrated.cursorBlinking', false);
	assert.equal(groupActions('1_terminal').at(-1)?.checked, false);
	activeEditor.set('otherEditor');
	assert.deepEqual(groupActions('1_terminal'), []);
	await overflowSplit.actions[1]!.run();
	assert.equal(splits.at(-1), GroupDirection.DOWN);
	visible = false;
	await overflowSplit.actions[0]!.run();
	visible = true;
	contextKeys.setContext(SessionsCodeEditorContext.key, false);
	await overflowSplit.actions[0]!.run();
	assert.equal(splits.length, 5);
});

test('the file and Changes title menus toggle their own word wrap preferences', async () => {
	using services = new InstantiationService();
	using contextKeys = new ContextKeyService();
	using commands = new CommandService(services);
	using registration = registerChangesEditorTitleActions({} as IEditorPart);
	SessionsCodeEditorContext.bindTo(contextKeys).set(true);
	SessionsEditorToolContext.bindTo(contextKeys).set('files');
	const activeEditor = ActiveEditorContext.bindTo(contextKeys);
	using configuration = new InMemoryConfigurationService();
	services.registerInstance(IConfigurationService, configuration);
	const options = services.createInstance(DiffEditorOptionsService);
	services.registerInstance(IDiffEditorOptionsService, options);
	using editorListener = options.editorWordWrap.onDidChange(value => contextKeys.setContext('config.editor.wordWrap', value));
	using diffListener = options.diffEditorWordWrap.onDidChange(value => contextKeys.setContext('config.diffEditor.wordWrap', value));
	contextKeys.setContext('config.editor.wordWrap', options.editorWordWrap.get());
	contextKeys.setContext('config.diffEditor.wordWrap', options.diffEditorWordWrap.get());
	const menus = new MenuService(commands, contextKeys);
	using title = menus.createMenu(Menus.SessionsEditorTitle);
	const wordWrap = () => title.getActions().flatMap(([, actions]) => actions)
		.find(action => action.label === 'Word Wrap');
	assert.equal(wordWrap(), undefined);
	activeEditor.set(CODE_EDITOR_ID);
	assert.equal(wordWrap()?.checked, false);
	await wordWrap()?.run();
	assert.equal(wordWrap()?.checked, true);
	assert.equal(options.editorWordWrap.get(), 'on');
	activeEditor.set('ash.sessions.changesEditor');
	assert.equal(wordWrap()?.checked, false);
	await wordWrap()?.run();
	assert.equal(wordWrap()?.checked, true);
	await wordWrap()?.run();
	assert.equal(options.diffEditorWordWrap.get(), 'off');
	assert.equal(options.editorWordWrap.get(), 'on');
});

test('Add Tab offers Search Session Files in Chat while Code Files keeps file search and creation', () => {
	using contextKeys = new ContextKeyService();
	IsSessionsWindowContext.bindTo(contextKeys).set(true);
	const code = SessionsCodeEditorContext.bindTo(contextKeys);
	const chat = ChatConversationPageContext.bindTo(contextKeys);
	code.set(true);
	const files = MenuRegistry.getMenuItems(Menus.EmptyFileEditorActions).filter(isIMenuItem);
	assert.deepEqual(files.map(item => item.command.id), [OPEN_SESSION_FILE_COMMAND_ID, NEW_UNTITLED_FILE_COMMAND_ID]);
	const fileCommands = (menu: MenuId) => MenuRegistry.getMenuItems(menu).filter(isIMenuItem)
		.filter(entry => files.some(item => item.command.id === entry.command.id) && contextKeys.contextMatchesRules(entry.when))
		.map(entry => entry.command);
	assert.deepEqual(fileCommands(Menus.EditorAddTab), []);
	assert.deepEqual(fileCommands(Menus.EmptyFileEditorActions), files.map(item => item.command));
	assert.deepEqual(fileCommands(MenuId.CommandPalette), files.map(item => item.command));
	code.set(false);
	chat.set(true);
	assert.deepEqual(fileCommands(Menus.EditorAddTab), [files[0].command]);
	assert.deepEqual(fileCommands(Menus.EmptyFileEditorActions), [files[0].command]);
	const newFile = files.find(item => item.command.id === NEW_UNTITLED_FILE_COMMAND_ID);
	assert.ok(newFile?.command.precondition);
	assert.equal(contextKeys.contextMatchesRules(newFile.command.precondition), false);
});
