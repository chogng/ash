import assert from 'node:assert/strict';
import { test } from 'mocha';
import { Separator, SubmenuAction, type IAction } from '../../../../../base/common/actions.js';
import { Event } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { getActionBarActions } from '../../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { type MenuId, MenuItemAction, SubmenuItemAction } from '../../../../../platform/actions/common/actions.js';
import { MenuService } from '../../../../../platform/actions/common/menuService.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import type { IDialogService, IFileDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import type { IFileService } from '../../../../../platform/files/common/files.js';
import { InstantiationService } from '../../../../../platform/instantiation/common/instantiationService.js';
import type { INotificationService } from '../../../../../platform/notification/common/notification.js';
import type { ArkdownEditorPane } from '../../../../../workbench/contrib/markdown/browser/arkdown/arkdownEditorPane.js';
import { defaultDocsTypography, DocsFontFamily, type DocsTypography } from '../../../../../workbench/contrib/markdown/common/arkdownTypography.js';
import { Menus } from '../../../../../workbench/contrib/sessions/browser/menus.js';
import { ArtifactKindContext } from '../../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { CommandService } from '../../../../../workbench/services/commands/common/commandService.js';
import { IChatSessionNavigationService } from '../../../../../workbench/services/chat/common/chatSessionNavigationService.js';
import { IEditorService } from '../../../../../workbench/services/editor/common/editorService.js';
import { IAgentWindowService } from '../../../../../workbench/services/sessions/common/agentWindowService.js';
import { getArtifactContextActions } from '../../../artifact/browser/artifactContextMenu.js';
import { floatingToolbarOptions } from '../../../../../platform/actions/browser/floatingToolbar.js';
import { DocsToolbar } from '../../browser/docsToolbar.js';

DocsToolbar.registerActions();

function submenu(action: IAction | undefined): readonly IAction[] {
	assert.ok(action instanceof SubmenuAction);
	return action.actions;
}

function fixture(options: { readonly readOnly?: boolean; readonly tableSelection?: boolean; readonly fileDialogs?: IFileDialogService; } = {}) {
	let wide = false;
	let bold = false;
	let typography = defaultDocsTypography;
	const widget = {
		syncTextSelection: () => { }, getSelectedText: () => 'selected passage',
		hasTextSelection: !options.tableSelection,
		hasTableSelection: options.tableSelection === true,
		get isPageWide() { return wide; }, togglePageWidth: () => { wide = !wide; },
		getMode: () => 'rich', getSelectionFormatting: () => ({ bold, list: 'task', heading: 0 }), canIndentList: () => true,
		format: (mark: string) => { if (mark === '**') bold = !bold; },
		getTypography: () => typography, setTypography: (part: keyof DocsTypography, family: DocsFontFamily) => { typography = { ...typography, [part]: family }; },
		insertImages: (read: () => Promise<unknown>) => read(),
	};
	const editor = { isReadonly: options.readOnly === true, getControl: () => widget } as unknown as ArkdownEditorPane;
	const store = new DisposableStore();
	const context = store.add(new ContextKeyService());
	ArtifactKindContext.bindTo(context).set('docs');
	const services = store.add(new InstantiationService());
	const commands = store.add(new CommandService(services));
	services.registerInstance(ICommandService, commands);
	const menus = new MenuService(commands, context);
	const configuration = { onDidChangeConfiguration: Event.None, getValue: () => false } as unknown as IConfigurationService;
	services.registerInstance(IConfigurationService, configuration);
	const toolbar = store.add(new DocsToolbar(editor, () => 'Document', () => { }, {} as IDialogService, services, {} as IAgentWindowService, configuration, { error: (error: unknown) => { throw error; } } as unknown as INotificationService, options.fileDialogs ?? {} as IFileDialogService, {} as IFileService, context, menus));
	toolbar.update();
	const contextActions = (menu = Menus.DocsContext) => getArtifactContextActions(menus, context, menu, { docsToolbar: toolbar }, item => toolbar.resolveContextSubmenu(item));
	const read = () => getActionBarActions(menus.getMenuActions(Menus.ArtifactFloatingToolbar,
		undefined, { arg: { docsToolbar: toolbar }, preserveEmptySubmenus: true }), floatingToolbarOptions.primaryGroup);
	return {
		toolbar, services, commands, widget: editor.getControl()!, dispose: () => store.dispose(),
		get bold() { return bold; },
		clearSelection() { widget.hasTextSelection = false; toolbar.update(); },
		setReadOnly(value: boolean) { Object.assign(editor, { isReadonly: value }); toolbar.update(); },
		actions: () => read().primary,
		selection: () => menus.getMenuActions(Menus.DocsSelectionToolbar, context, { arg: { docsToolbar: toolbar }, preserveEmptySubmenus: true }).flatMap(([, actions]) => actions),
		comments: (menu: MenuId) => menus.getMenuActions(menu).flatMap(([, actions]) => actions).find(item => item.id === 'sessions.docs.comments'),
		contextActions,
		typography: () => contextActions().find(action => action.id === 'sessions.docs.typography')!,
		secondary: () => read().secondary,
	};
}

test('shared menu contributions retain the originating document and its scoped state', async () => {
	const first = fixture();
	const second = fixture({ readOnly: true });
	try {
		const [typography, table] = first.actions();
		assert.ok(!first.actions().some(item => item.id === 'sessions.docs.comments'));
		assert.equal(second.comments(Menus.ArtifactEditorToolbar), undefined);
		assert.ok(second.comments(Menus.DocsContext)?.enabled);
		assert.ok(typography instanceof SubmenuItemAction);
		assert.equal(typography.item.submenu.id, 'sessions.docs.typography');
		assert.ok(table instanceof MenuItemAction);
		assert.equal(table.enabled, true);
		assert.equal(second.actions().find(item => item.id === table.id)!.enabled, false);
		const width = () => first.secondary().find(item => item.id === 'sessions.docs.pageWidth')!;
		const other = () => second.secondary().find(item => item.id === 'sessions.docs.pageWidth')!;
		const before = other().label;
		await width().run();
		first.toolbar.update();
		second.toolbar.update();
		assert.notEqual(width().label, before);
		assert.equal(other().label, before);
	} finally { first.dispose(); second.dispose(); }
});

test('selection commands use the originating pane and recheck editability after opening the menu', async () => {
	const first = fixture();
	const second = fixture();
	const bold = (pane: typeof first) => pane.selection().find(item => item.id === 'arkdown.editor.bold')!;
	try {
		const command = bold(first);
		await command.run();
		first.toolbar.update();
		second.toolbar.update();
		assert.equal(bold(first).checked, true);
		assert.equal(bold(second).checked, false);
		first.setReadOnly(true);
		assert.equal(bold(first).enabled, false);
		await command.run();
		assert.equal(first.bold, true);
		first.setReadOnly(false);
		second.clearSelection();
		assert.deepEqual(second.selection(), []);
		assert.equal(bold(first).enabled, true);
		first.toolbar.dispose();
		await command.run();
		assert.equal(first.bold, true);
		assert.equal(second.bold, false);
	} finally { first.dispose(); second.dispose(); }
});

test('a keyboard shortcut, selection toolbar and context menu execute one registered command', async () => {
	const first = fixture();
	const second = fixture();
	const ids: string[] = [];
	const listener = first.commands.onWillExecuteCommand(event => ids.push(event.commandId));
	try {
		assert.equal(first.toolbar.runTextShortcut(second.widget, 'bold'), false);
		assert.equal(first.toolbar.runTextShortcut(first.widget, { heading: 4 }), false);
		assert.equal(first.toolbar.runTextShortcut(first.widget, 'bold'), true);
		assert.equal(first.bold, true);
		await first.selection().find(item => item.id === 'arkdown.editor.bold')!.run();
		assert.equal(first.bold, false);
		await first.contextActions(Menus.DocsTextContext).find(item => item.id === 'arkdown.editor.bold')!.run();
		assert.equal(first.bold, true);
		assert.deepEqual(ids, Array(3).fill('arkdown.editor.bold'));
		assert.equal(second.bold, false);
	} finally { listener.dispose(); first.dispose(); second.dispose(); }
});

test('text context actions share command state with the selection toolbar and stay scoped to their pane', async () => {
	const first = fixture();
	const second = fixture({ readOnly: true });
	try {
		const menu = (pane: typeof first) => pane.contextActions(Menus.DocsTextContext);
		const ids = menu(first).map(item => item.id);
		assert.deepEqual(ids.slice(0, 2), ['sessions.docs.addComment', 'sessions.docs.askAsh']);
		assert.deepEqual(ids.slice(-3), ['sessions.docs.cut', 'sessions.docs.copy', 'sessions.docs.paste']);
		assert.ok(!ids.includes('sessions.docs.table'));
		assert.ok(!first.contextActions().some(item => item.id === 'sessions.docs.cut'));
		assert.ok(menu(second).find(item => item.id === 'sessions.docs.copy')?.enabled);
		assert.equal(menu(second).find(item => item.id === 'sessions.docs.cut')?.enabled, false);
		const bold = menu(first).find(item => item.id === 'arkdown.editor.bold')!;
		await bold.run();
		first.toolbar.update();
		assert.equal(first.selection().find(item => item.id === bold.id)?.checked, true);
		assert.equal(second.bold, false);
		first.setReadOnly(true);
		await bold.run();
		assert.equal(first.bold, true);
		second.clearSelection();
		assert.deepEqual(menu(second), []);
	} finally { first.dispose(); second.dispose(); }
});

test('Ask Ash appends only to the original thread while the document remains open', async () => {
	const value = fixture();
	try {
		let threadId = 'first';
		const drafts: string[] = [];
		let onShow = () => { };
		value.services.registerInstance(IEditorService, { activeEditor: undefined } as IEditorService);
		value.services.registerInstance(IAgentWindowService, {
			setConversationVisible: async () => onShow(),
		} as unknown as IAgentWindowService);
		value.services.registerInstance(IChatSessionNavigationService, {
			getActiveConversation: () => ({ sessionId: 'session', threadId }),
			appendToActiveDraft: (text: string) => drafts.push(text),
		} as unknown as IChatSessionNavigationService);
		const ask = value.contextActions().find(action => action.id === 'sessions.docs.askAsh')!;
		await ask.run();
		assert.match(drafts[0], /selected passage/u);
		onShow = () => { threadId = 'second'; };
		await ask.run();
		onShow = () => value.toolbar.dispose();
		await ask.run();
		assert.equal(drafts.length, 1);
	} finally { value.dispose(); }
});

test('text style dropdown omits the inline actions already visible in the selection toolbar', () => {
	const value = fixture();
	try {
		const font = value.selection().find(action => action.id === 'submenu.ArtifactTextStyle')!;
		assert.deepEqual(submenu(font).map(action => action.id), ['sessions.docs.paragraph', 'sessions.docs.heading1', 'sessions.docs.heading2', 'sessions.docs.heading3']);
	} finally { value.dispose(); }
});

test('image insertion opens the shared file chooser and cancellation does not read or insert files', async () => {
	let request: Parameters<IFileDialogService['showOpenDialog']>[0] | undefined;
	const value = fixture({ fileDialogs: { showOpenDialog: async options => { request = options; return undefined; } } as IFileDialogService });
	try {
		await value.actions().find(action => action.id === 'sessions.docs.image')!.run();
		assert.equal(request?.canSelectFiles, true); assert.equal(request?.canSelectFolders, false); assert.equal(request?.canSelectMany, true);
		assert.deepEqual(request?.filters?.[0].extensions, ['png', 'jpg', 'jpeg', 'gif', 'webp']);
	} finally { value.dispose(); }
});

test('checklist insertion stays unpressed while the selection list menu reports task format', () => {
	const value = fixture();
	try {
		assert.equal(value.actions().find(action => action.id === 'sessions.docs.checklist')!.checked, undefined);
		const list = value.selection().find(action => action.id === 'submenu.ArtifactTextList')!;
		assert.equal(submenu(list).find(action => action.id === 'sessions.docs.checklist')!.checked, true);
	} finally { value.dispose(); }
});

test('cell selections expose inline formatting and disable block and link actions', () => {
	const value = fixture({ tableSelection: true });
	try {
		const selection = value.selection();
		assert.equal(selection.some(action => action.id === 'submenu.ArtifactTextStyle'), false);
		assert.equal(selection.find(action => action.id === 'sessions.docs.link')!.enabled, false);
		assert.ok(submenu(selection.find(action => action.id === 'submenu.ArtifactTextList')).every(item => item instanceof Separator || !item.enabled));
		assert.equal(submenu(selection.find(action => action.id === 'submenu.ArtifactTextDecoration')).find(action => action.id === 'sessions.docs.underline')!.enabled, true);
		assert.equal(value.typography().enabled, true);
		for (const id of ['table', 'image', 'checklist', 'dropdown']) {
			assert.equal(value.actions().find(action => action.id === `sessions.docs.${id}`)!.enabled, false);
		}
	} finally { value.dispose(); }
});

test('document typography changes headings and body independently of selection formatting', async () => {
	const value = fixture();
	try {
		const menu = () => submenu(value.typography());
		assert.deepEqual(menu().map(action => action instanceof Separator ? '|' : action.id.slice('sessions.docs.typography.'.length)), ['headings', 'headings.serif', 'headings.sans', '|', 'text', 'text.serif', 'text.sans']);
		await menu().find(action => action.id.endsWith('headings.serif'))!.run(); value.toolbar.update();
		assert.equal(menu().find(action => action.id.endsWith('headings.serif'))!.checked, true);
		assert.equal(menu().find(action => action.id.endsWith('text.sans'))!.checked, true);
		assert.deepEqual(submenu(value.selection().find(action => action.id === 'submenu.ArtifactTextStyle')).map(action => action.id), ['sessions.docs.paragraph', 'sessions.docs.heading1', 'sessions.docs.heading2', 'sessions.docs.heading3']);
	} finally { value.dispose(); }
	const readOnly = fixture({ readOnly: true });
	try { assert.equal(readOnly.typography().enabled, false); }
	finally { readOnly.dispose(); }
});

test('context More uses the standard submenu action consumed by the shared Menu', () => {
	const value = fixture();
	try {
		const more = value.contextActions().find(action => action.id === 'submenu.sessions.docs.more');
		assert.ok(more instanceof SubmenuAction);
		assert.ok(more.actions.some(action => action.id === 'sessions.docs.codeBlock'));
	} finally { value.dispose(); }
});

test('More follows the insertion menu layout and document view actions remain reachable', () => {
	const value = fixture();
	try {
		assert.ok(!value.actions().some(action => action.id === 'sessions.docs.more'));
		assert.deepEqual(value.secondary().map(action => action instanceof Separator ? '|' : action.id.slice('sessions.docs.'.length)),
			['bulletedList', 'numberedList', '|', 'codeBlock', 'divider', '|', 'date', '|', 'pageWidth']);
		assert.deepEqual(value.toolbar.getDocumentActions().map(action => action.id), ['arkdown.editor.toggleMode', 'sessions.docs.discussion']);
		assert.ok(value.contextActions().some(action => action.id === 'arkdown.editor.toggleMode'));
	} finally { value.dispose(); }
});

test('page width is available for read-only documents and refreshes its menu label', async () => {
	const value = fixture({ readOnly: true });
	try {
		const before = value.secondary().find(action => action.id === 'sessions.docs.pageWidth')!;
		assert.equal(before.enabled, true);
		await before.run(); value.toolbar.update();
		const after = value.secondary().find(action => action.id === 'sessions.docs.pageWidth')!;
		assert.notEqual(after.label, before.label);
		await after.run(); value.toolbar.update();
		assert.equal(value.secondary().find(action => action.id === 'sessions.docs.pageWidth')!.label, before.label);
	} finally { value.dispose(); }
});
