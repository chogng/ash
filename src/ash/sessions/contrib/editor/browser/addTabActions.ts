import { DisposableStore, type IDisposable } from '../../../../base/common/lifecycle.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { MenusRegistry, MenuId } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr, type ContextKeyExpression } from '../../../../platform/contextkey/common/contextkey.js';
import { localize2 } from '../../../../nls.js';
import { AppServerAvailableContext, EditorGroupEditorsCountContext } from '../../../../workbench/common/contextkeys.js';
import { TerminalCommandId } from '../../../../workbench/contrib/terminal/common/terminal.js';
import { NEW_FILE_TAB_COMMAND_ID } from '../../../../workbench/contrib/sessions/common/sessionCommands.js';
import { SessionsCategories } from '../../../../workbench/contrib/sessions/common/categories.js';
import { Menus } from '../../../browser/menus.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { VIEW_SESSION_CHANGES_COMMAND_ID } from '../../changes/common/changes.js';

export const NEW_BROWSER_TAB_COMMAND_ID = 'ash.sessions.newBrowserTab';

export function registerAddTabActions(
	openFiles: (context?: unknown) => Promise<void>,
	openChanges: (context?: unknown) => Promise<void> | false,
	filesWhen: ContextKeyExpression,
	codeWhen: ContextKeyExpression,
): IDisposable {
	const registrations = new DisposableStore();
	const filesTitle = localize2({ bundle: 'ash', key: 'sessions.layout.openFiles' }, 'Files');
	const changes = {
		id: VIEW_SESSION_CHANGES_COMMAND_ID,
		title: localize2({ bundle: 'ash', key: 'sessions.layout.openChanges' }, 'Open Changes'),
		addTabTitle: localize2({ bundle: 'ash', key: 'sessions.layout.addTab.changes' }, 'Changes'),
		icon: Lxicon.diffChanges,
		run: openChanges,
		when: codeWhen,
	};
	const actions = [
		{
			id: NEW_FILE_TAB_COMMAND_ID,
			title: filesTitle,
			addTabTitle: filesTitle,
			icon: Lxicon.folder,
			run: openFiles,
			when: filesWhen,
		},
		changes,
	];
	for (const [order, action] of actions.entries()) {
		const command = { id: action.id, title: action.addTabTitle, icon: action.icon };
		registrations.add(CommandsRegistry.registerMany([{ id: action.id, handler: (_accessor, context) => action.run(context), metadata: { description: action.title, title: action.title } }]));
		registrations.add(MenusRegistry.appendMenuItem(Menus.EditorAddTab, {
			command, when: action.when, group: 'navigation', order,
		}));
		registrations.add(MenusRegistry.appendMenuItems(
			[MenuId.CommandPalette, MenuId.MenubarViewMenu].map(id => ({
				id,
				item: {
					command: { id: action.id, title: action.title, category: SessionsCategories.Sessions },
					when: action.when,
					order: order + 4,
					group: '2_code_layout',
				},
			})),
		));
	}
	const terminalTitle = localize2({ bundle: 'ash', key: 'sessions.layout.addTab.terminal' }, 'Terminal');
	for (const [id, when] of [
		[TerminalCommandId.CreateTerminalEditor, ContextKeyExpr.not(EditorGroupEditorsCountContext.key)],
		[TerminalCommandId.CreateTerminalEditorSameGroup, ContextKeyExpr.has(EditorGroupEditorsCountContext.key)],
	] as const) {
		registrations.add(MenusRegistry.appendMenuItem(Menus.EditorAddTab, {
			command: { id, title: terminalTitle, icon: Lxicon.terminalSession },
			when: ContextKeyExpr.and(codeWhen, AppServerAvailableContext.isEqualTo(true), when),
			group: 'navigation',
			order: actions.length,
		}));
	}
	return registrations;
}
