import { IsNewChatSessionContext } from '../../../../workbench/contrib/sessions/common/contextkeys.js';
import { Menus, SessionActivityBarVisibleContext } from '../../../browser/menus.js';
import { getMultiDiffEditorFileListViewMode, getToggleMultiDiffEditorFileListTitle, MultiDiffEditorFileIsBinaryContext, MultiDiffEditorFileListAvailableContext, MultiDiffEditorFileListEnabledContext, setMultiDiffEditorFileListViewMode, toggleMultiDiffEditorFileList, TOGGLE_MULTI_DIFF_EDITOR_FILE_LIST_COMMAND_ID } from '../../../../workbench/contrib/multiDiffEditor/common/multiDiffEditor.js';
import { DisposableStore, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { autorun, type IObservable } from '../../../../base/common/observable.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { SESSIONS_DIFF_VIEW_MODE, SESSIONS_DIFF_WORD_WRAP, SESSIONS_DIFF_IGNORE_WHITESPACE, SESSIONS_DIFF_HIGHLIGHT_WORDS } from '../../../services/configuration/common/editorConfiguration.js';
import { Keybinding, logicalKey } from '../../../../base/common/keybindings.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { ChangesFileListPosition, ChangesGroupByFolder, ChangesSeparateFiles, ChangesShowFileList } from './changesFileList.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { URI } from '../../../../base/common/uri.js';
import { isRecord } from '../../../../base/common/types.js';
import { localize2 } from '../../../../nls.js';
import { Action2, type IAction2Options, MenuId, MenusRegistry, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr, RawContextKey, type IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { registerDiffEditorViewMenu } from '../../../../workbench/browser/parts/editor/diffEditorCommands.js';
import { IEditorPart } from '../../../../workbench/browser/parts/editor/editorPart.js';
import { ActiveEditorContext, SessionsCodeEditorContext } from '../../../../workbench/common/contextkeys.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import { sessionWorkspaceUri, SessionChangesetOperationStatus } from '../../../../workbench/services/sessions/common/session.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { ChangesCanPreviewCommitContext, ChangesHasWorkspaceContext, ChangesScopeContext, SessionChangesEditor } from './sessionChangesEditor.js';
import { ISessionChangesService } from '../../../../workbench/services/sessions/common/sessionChangesService.js';
import type { EditorParts } from '../../../browser/parts/editorParts.js';
import type { IAgentWorkbenchLayoutService } from '../../../browser/workbench.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { registerEditorAddTabAction } from '../../editor/browser/addTabActions.js';
import { VIEW_SESSION_CHANGES_COMMAND_ID } from '../../../../workbench/contrib/sessions/common/changes.js';
import { SessionChangesEditorInput } from './sessionChangesEditorInput.js';

registerDiffEditorViewMenu(ContextKeyExpr.and(ActiveEditorContext.isEqualTo(SessionChangesEditor.ID), ContextKeyExpr.not(SessionsCodeEditorContext.key))!);

const listPositionMenu = new MenuId('SessionsChangesFileListPosition');
const moreSettingsMenu = new MenuId('SessionsChangesMoreSettings');

const captureFile = ContextKeyExpr.and(ActiveEditorContext.isEqualTo(SessionChangesEditor.ID), ContextKeyExpr.not('sessions.changesGitFile'));

class OpenChangedFileAction extends Action2 {
	constructor() {
		super({
			id: 'workbench.agentSessions.changes.openFile', title: localize2('sessions.changes.openFile', 'Open File'),
			icon: Lxicon.goToFile,
			menu: { id: MenuId.MultiDiffEditorFileToolbar, when: captureFile, group: 'navigation', order: 22 },
		});
	}
	public async run(accessor: ServicesAccessor, ...args: unknown[]): Promise<void> {
		const argument = args[0];
		const resource = argument instanceof URI ? argument : isRecord(argument) ? argument.resource : undefined;
		if (!(resource instanceof URI)) { return; }
		const pane = accessor.get(IEditorPart).activePane;
		if (!(pane instanceof SessionChangesEditor)) { return; }
		const change = await pane.getFileChange(resource);
		if (!change) { return; }
		const owner = 'summary' in change ? change.summary : change;
		const session = accessor.get(ISessionsManagementService).sessions.find(session => session.sessionId === owner.sessionId);
		const workspace = session?.chats.find(chat => chat.threadId === owner.threadId)?.workspace ?? session?.workspace;
		if (!workspace) { return; }
		const root = sessionWorkspaceUri(workspace);
		const fileResource = root.with({ path: `${root.path.replace(/\/$/u, '')}/${change.file.path}` });
		await accessor.get(IEditorService).openEditor({ resource: fileResource }, { pinned: true });
	}
}

registerAction2(OpenChangedFileAction);

async function setUnchangedRegions(accessor: ServicesAccessor, resource: unknown, enabled: boolean): Promise<void> {
	if (!(resource instanceof URI) && isRecord(resource)) { resource = resource.resource; }
	if (!(resource instanceof URI)) { return; }
	const pane = accessor.get(IEditorPart).activePane;
	if (!(pane instanceof SessionChangesEditor)) { return; }
	const change = await pane.getFileChange(resource);
	if (!change) { return; }
	// The shared comparison owns region folding; select the row receiving this action.
	pane.restoreViewState({ revealData: { resource: { original: change.originalUri, modified: change.modifiedUri } } });
	pane.getControl()?.updateOptions({ hideUnchangedRegions: { enabled } });
}

class ExpandFullFileAction extends Action2 {
	constructor() {
		super({
			id: 'workbench.agentSessions.changes.expandFullFile',
			title: localize2('sessions.changes.expandFullFile', 'Expand Full File'),
			icon: Lxicon.unfold,
			menu: {
				id: MenuId.MultiDiffEditorFileToolbar,
				when: ContextKeyExpr.and(captureFile, MultiDiffEditorFileIsBinaryContext.isEqualTo(false)),
				group: 'navigation', order: 23,
			},
		});
	}
	public async run(accessor: ServicesAccessor, ...args: unknown[]): Promise<void> {
		await setUnchangedRegions(accessor, args[0], false);
	}
}

class CollapseUnchangedRegionsAction extends Action2 {
	constructor() {
		super({
			id: 'workbench.agentSessions.changes.collapseUnchangedRegions',
			title: localize2('sessions.changes.collapseUnchanged', 'Collapse Unchanged Regions'),
			icon: Lxicon.fold,
			menu: {
				id: MenuId.MultiDiffEditorFileToolbar,
				when: ContextKeyExpr.and(captureFile, MultiDiffEditorFileIsBinaryContext.isEqualTo(false)),
				group: 'navigation', order: 24,
			},
		});
	}
	public async run(accessor: ServicesAccessor, ...args: unknown[]): Promise<void> {
		await setUnchangedRegions(accessor, args[0], true);
	}
}

registerAction2(ExpandFullFileAction);
registerAction2(CollapseUnchangedRegionsAction);

class PreviewChangesetFileAction extends Action2 {
	constructor() {
		super({
			id: 'workbench.agentSessions.changes.previewFile',
			title: localize2('sessions.changes.previewCommit', 'Preview commit…'),
			icon: Lxicon.gitCommit,
			precondition: ContextKeyExpr.has('sessions.changesCanPreview'),
			menu: {
				id: MenuId.MultiDiffEditorFileToolbar,
				when: ActiveEditorContext.isEqualTo(SessionChangesEditor.ID),
				group: 'navigation', order: 30,
			},
		});
	}
	public async run(accessor: ServicesAccessor, ...args: unknown[]): Promise<void> {
		const argument = args[0];
		const resource = argument instanceof URI ? argument : isRecord(argument) ? argument.resource : undefined;
		if (!(resource instanceof URI)) { return; }
		const pane = accessor.get(IEditorPart).activePane;
		if (!(pane instanceof SessionChangesEditor)) { return; }
		const change = await pane.getFileChange(resource);
		if (!change || !('summary' in change)) { return; }
		const sessionResource = URI.from({ scheme: 'ash-session', path: `/${change.summary.sessionId}`, query: new URLSearchParams({ thread: change.summary.threadId }).toString() });
		const changeset = await accessor.get(ISessionChangesService).resolveChangeset(sessionResource, change.summary.changeSetId);
		const operation = changeset.operations.get().find(operation => operation.id === 'preview');
		if (operation && operation.status !== SessionChangesetOperationStatus.Disabled && operation.status !== SessionChangesetOperationStatus.Running) {
			await changeset.invokeOperation(operation.id, { kind: 'resource', resource: change.uri });
		}
	}
}

registerAction2(PreviewChangesetFileAction);

const changesVisibleContext = new RawContextKey<boolean>('sessions.changesVisible', false);

export function registerChangesEditorActions(
	editor: EditorParts,
	layout: IAgentWorkbenchLayoutService,
	contextKeys: IContextKeyService,
	documentContent: IObservable<boolean>,
	runCode: (operation: () => Promise<void>) => Promise<void> | false,
): IDisposable {
	const disposables = new DisposableStore();
	const code = SessionsCodeEditorContext.isEqualTo(true);
	const changesVisible = changesVisibleContext.bindTo(contextKeys);
	const update = (): void => changesVisible.set(documentContent.get() && layout.isPartVisible('editor') && editor.groups.some(group =>
		editor.isGroupVisible(group.id) && group.activeInput?.resource.scheme === 'ash-session-changes'));
	disposables.add(layout.onDidLayoutMainContainer(update));
	disposables.add(editor.onDidChangeEditors(update));
	disposables.add(toDisposable(() => changesVisible.reset()));
	disposables.add(autorun(reader => {
		documentContent.read(reader);
		update();
	}));
	const openChanges = (accessor: ServicesAccessor, argument?: unknown): Promise<void> | false => {
		if (!documentContent.get()) return false;
		const sessions = accessor.get(ISessionsService);
		const changes = accessor.get(ISessionChangesService);
		return runCode(async () => {
			const selection = sessions.activeSelection;
			const resource = selection ? SessionChangesEditorInput.resourceForSelection(selection).with({ scheme: 'ash-session' }) : URI.parse('ash-session:/draft/empty');
			await changes.openChangesEditor(resource, { changesetSelection: { kind: 'id', id: undefined } }, editor.resolveAddTabTarget(argument));
			update();
		});
	};
	disposables.add(registerEditorAddTabAction({
		id: VIEW_SESSION_CHANGES_COMMAND_ID,
		title: localize2({ bundle: 'ash', key: 'sessions.layout.openChanges' }, 'Open Changes'),
		icon: Lxicon.diffChanges,
	}, localize2({ bundle: 'ash', key: 'sessions.layout.addTab.changes' }, 'Changes'), code, 1, openChanges));
	const toggleChangesId = 'ash.sessions.toggleChanges';
	disposables.add(CommandsRegistry.register(toggleChangesId, accessor => openChanges(accessor)));
	disposables.add(MenusRegistry.appendMenuItem(Menus.SessionActivityBar, {
		command: {
			id: toggleChangesId, title: localize2({ bundle: 'ash', key: 'sessions.changes.title' }, 'Changes'),
			icon: Lxicon.diffChanges, toggled: changesVisibleContext.isEqualTo(true),
		},
		when: ContextKeyExpr.and(code, SessionActivityBarVisibleContext.isEqualTo(true), ContextKeyExpr.not(IsNewChatSessionContext.key)),
		group: 'navigation', order: 4,
	}));
	return disposables;
}

/** Contributes actions for the Changes editor group in the Agent Window. */
export function registerChangesEditorTitleActions(editor: IEditorPart): IDisposable {
	const disposables = new DisposableStore();
	const getGroup = (arg: unknown) =>
		(isRecord(arg) ? editor.groups.find(group => group.id === arg.groupId) : undefined) ?? editor.activeGroup;
	const changesTool = ContextKeyExpr.and(SessionsCodeEditorContext.isEqualTo(true), ActiveEditorContext.isEqualTo(SessionChangesEditor.ID));
	const hasFiles = MultiDiffEditorFileListAvailableContext.isEqualTo(true);
	const shortcut = (key: string, shiftKey = false) => ({
		primary: Keybinding.single(logicalKey(key, { primaryKey: true, shiftKey })),
		when: ContextKeyExpr.and(changesTool, ContextKeyExpr.has('sessionsChangesEditorFocused')),
		priority: 200,
	});
	const add = (options: IAction2Options, run: (accessor: ServicesAccessor, arg: unknown) => unknown) => {
		disposables.add(registerAction2(class extends Action2 {
			constructor() { super(options); }
			override run(accessor: ServicesAccessor, arg: unknown) { return run(accessor, arg); }
		}));
	};
	const inPane = (run: (pane: SessionChangesEditor) => unknown) => (_accessor: ServicesAccessor, arg: unknown) => {
		const pane = getGroup(arg)?.activePane;
		if (pane instanceof SessionChangesEditor) return run(pane);
	};
	const menu = (group: string, order: number) => ({ id: Menus.SessionsEditorTitle, when: changesTool, group, order });
	const toggleDiff = (key: string, effectiveKey: string) => (accessor: ServicesAccessor) => {
		const configuration = accessor.get(IConfigurationService);
		return configuration.updateValue(key, !configuration.getValue<boolean>(effectiveKey));
	};
	add({
		id: 'ash.sessions.changes.goToFile', title: localize2('sessions.changes.goToFile', 'Go to File'),
		menu: menu('1_changes', 1), precondition: hasFiles, keybinding: shortcut('p'),
	}, inPane(pane => pane.goToFile()));
	add({
		id: 'ash.sessions.changes.showFileList', title: localize2('sessions.changes.showFileList', 'Show File List'),
		menu: menu('2_files', 1), toggled: ChangesShowFileList.isEqualTo(true), keybinding: shortcut('y', true),
	}, accessor => toggleMultiDiffEditorFileList(accessor.get(IStorageService)));
	disposables.add(MenusRegistry.appendMenuItem(Menus.SessionsEditorTitle, {
		submenu: listPositionMenu, title: localize2('sessions.changes.fileListPosition', 'File List Position'),
		when: changesTool, group: '2_files', order: 2,
	}));
	for (const [order, [position, title]] of ([
		['automatic', localize2({ bundle: 'ash.workbench', key: 'diffView.automatic' }, 'Automatic')],
		['left', localize2('sessions.changes.left', 'Left')],
		['right', localize2('sessions.changes.right', 'Right')],
		['top', localize2('sessions.changes.top', 'Top')],
	] as const).entries()) {
		add({
			id: 'ash.sessions.changes.fileListPosition.' + position, title,
			menu: { id: listPositionMenu, order }, toggled: ChangesFileListPosition.isEqualTo(position),
		}, accessor => accessor.get(IStorageService).store(ChangesFileListPosition.key, position, StorageScope.PROFILE, StorageTarget.USER));
	}
	add({
		id: 'ash.sessions.changes.find', title: localize2('sessions.changes.find', 'Find in Changes'),
		menu: menu('3_search', 1), precondition: hasFiles, keybinding: shortcut('f'),
	}, inPane(pane => pane.findInChanges()));
	add({
		id: 'ash.sessions.changes.collapseAll', title: localize2('sessions.changes.collapseAllFiles', 'Collapse All Files'),
		menu: menu('3_search', 2), precondition: hasFiles,
	}, inPane(pane => pane.collapseAll()));
	add({
		id: 'ash.sessions.changes.expandAll', title: localize2('sessions.changes.expandAllFiles', 'Expand All Files'),
		menu: menu('3_search', 3), precondition: hasFiles,
	}, inPane(pane => pane.expandAll()));
	add({
		id: 'ash.sessions.changes.sideBySide', title: localize2({ bundle: 'ash.workbench', key: 'diffView.sideBySide' }, 'Side by Side'),
		menu: menu('4_diff', 1), toggled: ContextKeyExpr.and(ContextKeyExpr.equals('config.diffEditor.renderSideBySide', true), ContextKeyExpr.equals('config.diffEditor.useInlineViewWhenSpaceIsLimited', false)),
	}, accessor => {
		const configuration = accessor.get(IConfigurationService);
		return configuration.updateValue(SESSIONS_DIFF_VIEW_MODE, configuration.getValue(SESSIONS_DIFF_VIEW_MODE) === 'sideBySide' ? 'inline' : 'sideBySide');
	});
	add({
		id: 'ash.sessions.changes.toggleWordWrap', title: localize2('sessions.editor.toggleWordWrap', 'Word Wrap'),
		menu: menu('4_diff', 2), toggled: ContextKeyExpr.equals('config.diffEditor.wordWrap', 'on'),
	}, toggleDiff(SESSIONS_DIFF_WORD_WRAP, SESSIONS_DIFF_WORD_WRAP));
	add({
		id: 'ash.sessions.changes.hideWhitespace', title: localize2('sessions.changes.hideWhitespace', 'Hide Whitespace Changes'),
		menu: menu('4_diff', 3), toggled: ContextKeyExpr.equals('config.diffEditor.ignoreTrimWhitespace', true),
	}, toggleDiff(SESSIONS_DIFF_IGNORE_WHITESPACE, 'diffEditor.ignoreTrimWhitespace'));
	disposables.add(MenusRegistry.appendMenuItem(Menus.SessionsEditorTitle, {
		submenu: moreSettingsMenu, title: localize2('sessions.changes.moreSettings', 'More Settings'),
		when: changesTool, group: '4_diff', order: 4,
	}));
	add({
		id: 'ash.sessions.changes.groupByFolder', title: localize2('sessions.changes.groupByFolder', 'Group Files by Folder'),
		menu: { id: moreSettingsMenu, order: 1 }, toggled: ChangesGroupByFolder.isEqualTo(true),
	}, accessor => {
		const storage = accessor.get(IStorageService);
		setMultiDiffEditorFileListViewMode(storage, getMultiDiffEditorFileListViewMode(storage) === 'tree' ? 'list' : 'tree');
	});
	add({
		id: 'ash.sessions.changes.separateFiles', title: localize2('sessions.changes.separateFiles', 'Separate Test, Build, and Generated Files'),
		menu: { id: moreSettingsMenu, order: 2 }, toggled: ChangesSeparateFiles.isEqualTo(true),
	}, accessor => {
		const storage = accessor.get(IStorageService);
		storage.store(ChangesSeparateFiles.key, !storage.getBoolean(ChangesSeparateFiles.key, StorageScope.PROFILE, false), StorageScope.PROFILE, StorageTarget.USER);
	});
	add({
		id: 'ash.sessions.changes.highlightWords', title: localize2('sessions.changes.highlightWords', 'Highlight Changed Words'),
		menu: { id: moreSettingsMenu, order: 3 }, toggled: ContextKeyExpr.equals('config.diffEditor.showInlineChanges', true),
	}, toggleDiff(SESSIONS_DIFF_HIGHLIGHT_WORDS, 'diffEditor.showInlineChanges'));
	add({
		id: 'ash.sessions.changes.reload', title: localize2('sessions.changes.reload', 'Reload'), menu: menu('5_reload', 1),
	}, inPane(pane => pane.reload()));
	const previewCommitId = 'ash.sessions.changes.previewCommit';
	disposables.add(CommandsRegistry.register(previewCommitId, (_accessor, arg) => {
		const pane = getGroup(arg)?.activePane;
		return pane instanceof SessionChangesEditor ? pane.previewCommit() : undefined;
	}));
	disposables.add(MenusRegistry.appendMenuItem(Menus.SessionsEditorTitle, {
		command: { id: previewCommitId, title: localize2('sessions.changes.previewCommit', 'Preview commit…') },
		when: ContextKeyExpr.and(changesTool, ChangesHasWorkspaceContext.isEqualTo(true), ChangesCanPreviewCommitContext.isEqualTo(true),
			ContextKeyExpr.or(ChangesScopeContext.isEqualTo('all'), ChangesScopeContext.isEqualTo('turn'))),
		group: '1_changes', order: 0,
	}));
	disposables.add(MenusRegistry.appendMenuItem(Menus.SessionsEditorHeaderPrimary, {
		submenu: Menus.SessionsChangesScope, title: localize2('sessions.changes.title', 'Changes'),
		when: changesTool, group: 'navigation',
	}));
	for (const [order, [scope, title]] of ([
		['all', localize2('sessions.changes.allChanges', 'All Changes')],
		['turn', localize2('sessions.changes.chooseTurn', 'Changes from Turn')],
		['uncommitted', localize2('sessions.changes.uncommittedChanges', 'Uncommitted Changes')],
		['branch', localize2('sessions.changes.compareAgainst', 'Compare Against…')],
	] as const).entries()) {
		const id = `ash.sessions.changesScope.${scope}`;
		disposables.add(CommandsRegistry.register(id, (_accessor, arg) => {
			const group = getGroup(arg);
			if (group?.activePane instanceof SessionChangesEditor) return group.activePane.selectScope(scope, group.id);
			return undefined;
		}));
		disposables.add(MenusRegistry.appendMenuItem(Menus.SessionsChangesScope, {
			command: { id, title, toggled: ChangesScopeContext.isEqualTo(scope) }, group: 'navigation', order,
		}));
	}

	disposables.add(MenusRegistry.appendMenuItem(Menus.SessionsEditorHeaderLayout, {
		command: {
			id: TOGGLE_MULTI_DIFF_EDITOR_FILE_LIST_COMMAND_ID,
			title: getToggleMultiDiffEditorFileListTitle(),
			icon: Lxicon.listUnordered,
			toggled: MultiDiffEditorFileListEnabledContext.isEqualTo(true),
		},
		when: ContextKeyExpr.and(changesTool, MultiDiffEditorFileListAvailableContext.isEqualTo(true)),
		group: 'navigation',
		order: -1,
	}));
	return disposables;
}
