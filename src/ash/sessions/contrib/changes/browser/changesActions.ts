import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { CHANGES_HEADER_ACTIONS_ID, ChangesActionsBarActionViewItem, ChangesHasActionsContext } from '../../../../workbench/contrib/sessionChanges/browser/changesActionBar.js';
import type { IActionViewItemService } from '../../../../platform/actions/browser/actionViewItemService.js';
import { ChangesPickerActionItem, VERSIONS_PICKER_ACTION_ID } from '../../../../workbench/contrib/sessionChanges/browser/changesPicker.js';
import { CHANGES_REPOSITORY_PICKER_ID, ChangesRepositoryPickerActionItem } from '../../../../workbench/contrib/sessionChanges/browser/changesRepositoryPicker.js';
import { ChangesHasRepositoriesContext } from '../../../../workbench/contrib/sessionChanges/browser/changesViewService.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import { MultiDiffEditorAllCollapsed } from '../../../../workbench/contrib/multiDiffEditor/browser/multiDiffEditor.js';
import { getMultiDiffEditorFileListViewMode, MultiDiffEditorFileListAvailableContext, MultiDiffEditorFileListEnabledContext, setMultiDiffEditorFileListViewMode } from '../../../../workbench/contrib/multiDiffEditor/common/multiDiffEditor.js';
import { DisposableStore, type IDisposable } from '../../../../base/common/lifecycle.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { CODE_EDITOR_ID } from '../../../../workbench/common/editor/codeEditorId.js';
import { getDiffWordWrap } from '../../../../workbench/services/editor/common/editorConfiguration.js';
import { IDiffEditorOptionsService } from '../../../../workbench/services/editor/common/diffEditorOptionsService.js';
import { SESSIONS_DIFF_IGNORE_WHITESPACE, SESSIONS_DIFF_HIGHLIGHT_WORDS } from '../../../../workbench/services/sessions/common/editorConfiguration.js';
import { Keybinding, logicalKey } from '../../../../base/common/keybindings.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { ChangesFileListPosition, ChangesGroupByFolder, ChangesSeparateFiles, ChangesShowFileList } from '../../../../workbench/contrib/sessionChanges/browser/changesFileList.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { isRecord } from '../../../../base/common/types.js';
import { localize2 } from '../../../../nls.js';
import { Action2, type IAction2Options, MenuId, MenusRegistry, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IEditorPart } from '../../../../workbench/browser/parts/editor/editorPart.js';
import { ActiveEditorContext, SessionsCodeEditorContext } from '../../../../workbench/common/contextkeys.js';
import { SessionChangesEditor } from '../../../../workbench/contrib/sessionChanges/browser/sessionChangesEditor.js';

const listPositionMenu = new MenuId('SessionsChangesFileListPosition');
const moreSettingsMenu = new MenuId('SessionsChangesMoreSettings');

/** Contributes actions for the Changes editor group in the Agent Window. */
export function registerChangesEditorTitleActions(editor: IEditorPart, presentations?: IActionViewItemService): IDisposable {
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
	const showFileListId = 'ash.sessions.changes.showFileList';
	add({
		id: showFileListId, title: localize2('sessions.changes.showFileList', 'Show File List'),
		menu: menu('2_files', 1),
		toggled: ChangesShowFileList.isEqualTo(true), keybinding: shortcut('y', true),
	}, inPane(pane => pane.toggleFileList()));
	disposables.add(MenusRegistry.appendMenuItem(Menus.SessionsEditorTitle, {
		submenu: listPositionMenu, title: localize2('sessions.changes.fileListPosition', 'File List Position'),
		isSelection: true, when: changesTool, group: '2_files', order: 2,
	}));
	for (const [order, [position, title]] of ([
		['left', localize2('sessions.changes.left', 'Left')],
		['right', localize2('sessions.changes.right', 'Right')],
		['top', localize2('sessions.changes.top', 'Top')],
		['bottom', localize2('sessions.changes.bottom', 'Bottom')],
		['floating', localize2('sessions.layout.detailsFloating', 'Floating')],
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
	const collapseAllTitle = localize2('sessions.changes.collapseAllFiles', 'Collapse All Files');
	const expandAllTitle = localize2('sessions.changes.expandAllFiles', 'Expand All Files');
	add({
		id: 'ash.sessions.changes.collapseAll', title: collapseAllTitle,
		precondition: hasFiles,
	}, inPane(pane => pane.collapseAll()));
	add({
		id: 'ash.sessions.changes.expandAll', title: expandAllTitle,
		precondition: hasFiles,
	}, inPane(pane => pane.expandAll()));
	disposables.add(MenusRegistry.appendMenuItem(Menus.SessionsEditorTitle, {
		submenu: MenuId.DiffEditorViewSubmenu, title: localize2({ bundle: 'ash.workbench', key: 'diffView' }, 'Diff View'),
		when: changesTool, group: '4_diff', order: 1,
	}));
	const wordWrapTitle = localize2('sessions.editor.toggleWordWrap', 'Word Wrap');
	const editorWrapEnabled = ContextKeyExpr.notEquals('config.editor.wordWrap', 'off');
	add({
		id: 'workbench.action.agentSessions.toggleEditorWordWrap', title: wordWrapTitle,
		menu: { id: Menus.SessionsEditorTitle, group: '4_diff', order: 2, when: ContextKeyExpr.and(SessionsCodeEditorContext.isEqualTo(true), ActiveEditorContext.isEqualTo(CODE_EDITOR_ID)) },
		toggled: editorWrapEnabled,
	}, accessor => {
		const options = accessor.get(IDiffEditorOptionsService);
		const wrap = options.editorWordWrap.get();
		const enabled = wrap === 'inherit' ? accessor.get(IConfigurationService).getValue('editor.wordWrap') !== 'off' : wrap === 'on';
		return options.setEditorWordWrap(enabled ? 'off' : 'on');
	});
	add({
		id: 'ash.sessions.changes.toggleWordWrap', title: wordWrapTitle,
		menu: menu('4_diff', 2),
		toggled: ContextKeyExpr.or(
			ContextKeyExpr.equals('config.diffEditor.wordWrap', 'on'),
			ContextKeyExpr.and(ContextKeyExpr.equals('config.diffEditor.wordWrap', 'inherit'), editorWrapEnabled),
		),
	}, accessor => {
		const options = accessor.get(IDiffEditorOptionsService);
		const wrap = options.diffEditorWordWrap.get();
		const enabled = wrap === 'inherit' ? getDiffWordWrap(accessor.get(IConfigurationService)) !== 'off' : wrap === 'on';
		return options.setDiffEditorWordWrap(enabled ? 'off' : 'on');
	});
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
	const headerTitle = localize2('sessions.changes.headerActions', 'Changes Actions');
	disposables.add(CommandsRegistry.register(CHANGES_HEADER_ACTIONS_ID, inPane(pane => pane.headerActions.state.get().actions[0]?.run())));
	disposables.add(MenusRegistry.appendMenuItem(Menus.SessionsEditorTitle, {
		command: { id: CHANGES_HEADER_ACTIONS_ID, title: headerTitle }, group: 'navigation', order: 0,
		when: ContextKeyExpr.and(changesTool, ChangesHasActionsContext.isEqualTo(true)),
	}));
	if (presentations) {
		disposables.add(presentations.register(Menus.SessionsEditorTitle, CHANGES_HEADER_ACTIONS_ID, (action, options, services) => {
			const context = options.actionContext;
			return new ChangesActionsBarActionViewItem(action, options, editor, () => {
				const group = isRecord(context) ? editor.groups.find(candidate => candidate.id === context.groupId) : editor.activeGroup;
				return group?.activePane instanceof SessionChangesEditor ? group.activePane.headerActions : undefined;
			}, services.get(IContextMenuService), services.get(INotificationService));
		}));
	}
	for (const [id, title, scope, Item, when, order] of [
		[VERSIONS_PICKER_ACTION_ID, localize2('sessions.changes.title', 'Changes'), 'picker', ChangesPickerActionItem, changesTool, 0],
		[CHANGES_REPOSITORY_PICKER_ID, localize2('sessions.changes.chooseRepository', 'Choose a session repository'), 'repository',
			ChangesRepositoryPickerActionItem, ContextKeyExpr.and(changesTool, ContextKeyExpr.has(ChangesHasRepositoriesContext)), 1],
	] as const) {
		disposables.add(CommandsRegistry.register(id, (_accessor, arg) => {
			const group = getGroup(arg);
			if (group?.activePane instanceof SessionChangesEditor) return group.activePane.selectScope(scope, group.id);
			return undefined;
		}));
		disposables.add(MenusRegistry.appendMenuItem(Menus.SessionsEditorHeaderPrimary, {
			command: { id, title }, when, group: 'navigation', order,
		}));
		if (presentations) {
			disposables.add(presentations.register(Menus.SessionsEditorHeaderPrimary, id, (action, options) =>
				new Item(action, options, editor, () => {
					const pane = getGroup(options.actionContext)?.activePane;
					return pane instanceof SessionChangesEditor ? pane.changesView : undefined;
				})));
		}
	}

	const toggleList = {
		id: showFileListId,
		title: localize2('sessions.changes.toggleFileList', 'Toggle File List'),
		icon: Lxicon.listUnordered,
		toggled: MultiDiffEditorFileListEnabledContext.isEqualTo(true),
	};
	const listAvailable = ContextKeyExpr.and(changesTool, hasFiles);
	disposables.add(MenusRegistry.appendMenuItem(Menus.SessionsEditorHeaderPrimary, {
		command: toggleList, group: 'navigation', order: -1,
		when: ContextKeyExpr.and(listAvailable, ChangesFileListPosition.isEqualTo('left')),
	}));
	disposables.add(MenusRegistry.appendMenuItem(Menus.SessionsEditorTitle, {
		command: toggleList, group: 'navigation', order: 100,
		when: ContextKeyExpr.and(listAvailable, ContextKeyExpr.notEquals(ChangesFileListPosition.key, 'left')),
	}));
	// Keep keyboard focus on one command while its label and icon describe the next action.
	const toggleCollapseId = 'ash.sessions.changes.toggleCollapseAll';
	disposables.add(CommandsRegistry.register(toggleCollapseId, inPane(pane => pane.toggleCollapseAll())));
	for (const [collapsed, title, icon] of [
		[false, collapseAllTitle, Lxicon.collapseFiles],
		[true, expandAllTitle, Lxicon.expandFiles],
	] as const) {
		disposables.add(MenusRegistry.appendMenuItem(Menus.SessionsEditorTitle, {
			command: { id: toggleCollapseId, title, icon }, group: 'navigation', order: 101,
			when: ContextKeyExpr.and(listAvailable, MultiDiffEditorAllCollapsed.isEqualTo(collapsed)),
		}));
	}
	return disposables;
}
