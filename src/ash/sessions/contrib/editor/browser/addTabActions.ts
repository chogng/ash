import { DisposableStore, toDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { autorun, type IObservable } from '../../../../base/common/observable.js';
import { URI } from '../../../../base/common/uri.js';
import { localize2 } from '../../../../nls.js';
import type { ICommandAction } from '../../../../platform/action/common/action.js';
import { Action2, MenusRegistry, MenuId } from '../../../../platform/actions/common/actions.js';
import { BrowserViewUri } from '../../../../platform/browserView/common/browserViewUri.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { ContextKeyExpr, RawContextKey, IContextKeyService, type ContextKeyExpression } from '../../../../platform/contextkey/common/contextkey.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { IEditorPart } from '../../../../workbench/browser/parts/editor/editorPart.js';
import { SessionsCodeEditorContext, WorkspaceFolderCountContext } from '../../../../workbench/common/contextkeys.js';
import type { IBrowserViewWorkbenchService } from '../../../../workbench/contrib/browserView/common/browserView.js';
import { OpenNewEditorCommandId } from '../../../../workbench/contrib/searchEditor/browser/constants.js';
import { SessionChangesEditorInput } from '../../../../workbench/contrib/sessionChanges/browser/sessionChangesEditorInput.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { SessionsCategories } from '../../../../workbench/contrib/sessions/common/categories.js';
import { VIEW_SESSION_CHANGES_COMMAND_ID } from '../../../../workbench/contrib/sessions/common/changes.js';
import { IsNewChatSessionContext } from '../../../../workbench/contrib/sessions/common/contextkeys.js';
import { NEW_FILE_TAB_COMMAND_ID } from '../../../../workbench/contrib/sessions/common/sessionCommands.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import { ISessionChangesService } from '../../../../workbench/services/sessions/common/sessionChangesService.js';
import { Menus, SessionActivityBarVisibleContext } from '../../../../workbench/contrib/sessions/browser/menus.js';
import type { EditorParts } from '../../../browser/parts/editorParts.js';
import type { IAgentWorkbenchLayoutService } from '../../../browser/workbench.js';
import { ChatConversationPageContext, NewSessionHasUsableWorkspaceContext, SessionBrowserTabsAvailableContext } from '../../../../workbench/contrib/sessions/common/sessionContextKeys.js';
import { IAgentWindowService } from '../../../../workbench/services/sessions/common/agentWindowService.js';
import { openChatBrowserTab } from '../../../../workbench/contrib/sessions/browser/chat/chatBrowserTab.js';

export const NEW_BROWSER_TAB_COMMAND_ID = 'ash.sessions.newBrowserTab';

function registerEditorAddTabAction(
	command: ICommandAction,
	addTabTitle: ICommandAction['title'],
	when: ContextKeyExpression,
	order: number,
	run: (accessor: ServicesAccessor, context: unknown) => Promise<void> | false,
): IDisposable {
	const registrations = new DisposableStore();
	registrations.add(CommandsRegistry.registerMany([{
		id: command.id, handler: run, metadata: { description: command.title, title: command.title },
	}]));
	registrations.add(MenusRegistry.appendMenuItem(Menus.EditorAddTab, {
		command: { ...command, title: addTabTitle }, when, group: 'navigation', order,
	}));
	registrations.add(MenusRegistry.appendMenuItems([MenuId.CommandPalette, MenuId.MenubarViewMenu].map(id => ({
		id, item: { command: { ...command, category: SessionsCategories.Sessions }, when, order: order + 4, group: '2_code_layout' },
	}))));
	return registrations;
}

export const canSearchFiles = ContextKeyExpr.and(SessionsCodeEditorContext.isEqualTo(true), ContextKeyExpr.notEquals(WorkspaceFolderCountContext.key, 0));
export const NEW_SEARCH_TAB_COMMAND_ID = 'ash.sessions.openSearchEditor';

export class NewSearchTabAction extends Action2 {
	constructor() {
		super({
			id: NEW_SEARCH_TAB_COMMAND_ID,
			title: localize2('sessions.search.title', 'Search'),
			icon: Lxicon.search,
			precondition: canSearchFiles,
			menu: { id: Menus.EditorAddTab, when: canSearchFiles, group: 'navigation', order: 2.5 },
		});
	}

	override async run(accessor: ServicesAccessor, context?: unknown): Promise<void> {
		if (!accessor.get(IContextKeyService).contextMatchesRules(canSearchFiles)) return;
		const editor = accessor.get(IEditorPart) as EditorParts;
		await accessor.get(ICommandService).executeCommand(OpenNewEditorCommandId, editor.resolveAddTabTarget(context));
	}
}

export async function openFilesTab(editor: EditorParts, layout: IAgentWorkbenchLayoutService, argument?: unknown): Promise<void> {
	await editor.openFiles(editor.resolveAddTabTarget(argument));
	layout.showPart('editor');
}

export const filesVisibleContext = new RawContextKey<boolean>('sessions.filesVisible', false);
const changesVisibleContext = new RawContextKey<boolean>('sessions.changesVisible', false);

export function registerEditorTabActions(
	editor: EditorParts,
	layout: IAgentWorkbenchLayoutService,
	contextKeys: IContextKeyService,
	documentContent: IObservable<boolean>,
	runOperation: (operation: () => Promise<void>) => Promise<void>,
	openChatFiles: () => Promise<void>,
	runCode: (operation: () => Promise<void>) => Promise<void> | false,
): IDisposable {
	const disposables = new DisposableStore();
	const code = SessionsCodeEditorContext.isEqualTo(true);
	const chatTools = ChatConversationPageContext.isEqualTo(true);
	const title = localize2({ bundle: 'ash', key: 'sessions.layout.openFiles' }, 'Files');
	const filesWhen = ContextKeyExpr.or(code, chatTools)!;
	disposables.add(registerEditorAddTabAction({ id: NEW_FILE_TAB_COMMAND_ID, title, icon: Lxicon.folder }, title, filesWhen, 0, async (_accessor, argument) => {
		const inCode = documentContent.get();
		const mode = inCode ? code : chatTools;
		if (!contextKeys.contextMatchesRules(mode)) return;
		if (inCode) {
			await runCode(() => openFilesTab(editor, layout, argument));
		} else {
			await runOperation(async () => {
				if (contextKeys.contextMatchesRules(mode)) await openChatFiles();
			});
		}
	}));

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
			const selection = sessions.codeHost.selection.get();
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
	disposables.add(MenusRegistry.appendMenuItem(Menus.SessionActivityBar, {
		command: {
			id: 'ash.sessions.toggleFiles',
			title: localize2({ bundle: 'ash', key: 'sessions.layout.toggleFiles' }, 'Toggle files'),
			icon: Lxicon.folder,
			toggled: filesVisibleContext.isEqualTo(true),
		},
		when: ContextKeyExpr.and(code, SessionActivityBarVisibleContext.isEqualTo(true), ContextKeyExpr.or(
			IsNewChatSessionContext.isEqualTo(false),
			NewSessionHasUsableWorkspaceContext.isEqualTo(true),
		)),
		group: 'navigation',
		order: 5,
	}));
	return disposables;
}

export function registerBrowserTabActions(
	services: ServicesAccessor,
	editor: EditorParts,
	browsers: IBrowserViewWorkbenchService,
): IDisposable {
	const disposables = new DisposableStore();
	const contextKeys = services.get(IContextKeyService);
	const editors = services.get(IEditorService);
	const layout = services.get(ILayoutService) as IAgentWorkbenchLayoutService;
	const openBlankBrowser = () => browsers.createBrowserView({ initialUrl: 'about:blank', owner: { type: 'user' } });
	const browserVisible = contextKeys.createKey<boolean>('sessions.browserVisible', false);
	const updateBrowserContext = (): void => browserVisible.set(layout.isPartVisible('editor') && editors.visibleEditors.some(input => input.resource.scheme === BrowserViewUri.scheme));
	disposables.add(toDisposable(() => browserVisible.reset()));
	disposables.add(editor.onDidChangeEditors(updateBrowserContext));
	disposables.add(layout.onDidChangePartVisibility(updateBrowserContext));
	disposables.add(CommandsRegistry.register('ash.sessions.toggleBrowser', async () => {
		if (contextKeys.getValue(SessionsCodeEditorContext.key) !== true) return;
		if (!await editor.toggleToolEditors(input => input.resource.scheme === BrowserViewUri.scheme)) {
			await openBlankBrowser();
		}
		updateBrowserContext();
	}));
	disposables.add(CommandsRegistry.register(NEW_BROWSER_TAB_COMMAND_ID, async (accessor, address?: unknown) => {
		const initialUrl = typeof address === 'string' ? address : 'about:blank';
		if (contextKeys.getValue(SessionsCodeEditorContext.key) === true) {
			await browsers.createBrowserView({ initialUrl, owner: { type: 'user' } }, undefined, { target: editor.resolveAddTabTarget(address) });
			return true;
		}
		if (contextKeys.getValue(ChatConversationPageContext.key) !== true) return false;
		return openChatBrowserTab(initialUrl, accessor.get(IAgentWindowService), browsers, editors);
	}));
	const browserTool = {
		command: {
			id: 'ash.sessions.toggleBrowser', title: localize2('sessions.cards.toggleBrowser', 'Toggle browser pane'),
			icon: Lxicon.browserExplore, toggled: ContextKeyExpr.equals('sessions.browserVisible', true),
		},
		when: SessionsCodeEditorContext.isEqualTo(true),
		group: 'navigation', order: 4.5,
	};
	const newBrowser = {
		id: NEW_BROWSER_TAB_COMMAND_ID,
		title: localize2({ bundle: 'ash.workbench', key: 'browser.newTabCommand' }, 'Browser: New Tab'),
		shortTitle: localize2({ bundle: 'ash.workbench', key: 'browser.title' }, 'Browser'),
		icon: Lxicon.browserExplore,
	};
	disposables.add(MenusRegistry.appendMenuItems([
		{ id: MenuId.CommandPalette, item: browserTool },
		{
			id: Menus.EditorAddTab,
			item: {
				...browserTool,
				command: newBrowser,
				when: ContextKeyExpr.or(browserTool.when, ContextKeyExpr.and(ChatConversationPageContext.isEqualTo(true), SessionBrowserTabsAvailableContext.isEqualTo(true))),
			},
		},
		{
			id: Menus.SessionActivityBar,
			item: {
				...browserTool,
				when: ContextKeyExpr.and(browserTool.when, SessionActivityBarVisibleContext.isEqualTo(true), ContextKeyExpr.not(IsNewChatSessionContext.key)),
			},
		},
	]));
	return disposables;
}
