import { DisposableStore, type IDisposable } from '../../../../base/common/lifecycle.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import type { ICommandAction } from '../../../../platform/action/common/action.js';
import { MenusRegistry, MenuId } from '../../../../platform/actions/common/actions.js';
import type { ContextKeyExpression } from '../../../../platform/contextkey/common/contextkey.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { SessionsCategories } from '../../../../workbench/contrib/sessions/common/categories.js';
import { Menus } from '../../../browser/menus.js';

export const NEW_BROWSER_TAB_COMMAND_ID = 'ash.sessions.newBrowserTab';

export function registerEditorAddTabAction(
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
