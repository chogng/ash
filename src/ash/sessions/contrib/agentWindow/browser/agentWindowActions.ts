import { TOGGLE_SIDE_PANEL_COMMAND_ID } from '../../../../workbench/contrib/sessions/common/sessionCommands.js';
import type { IDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize2 } from '../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { EditorAreaVisibleContext, SessionsCodeEditorContext } from '../../../../workbench/common/contextkeys.js';
import { Menus } from '../../../browser/menus.js';
import { ChatConversationPageContext } from '../../../common/contextkeys.js';

export function registerSidePaneToggleAction(toggle: () => Promise<void> | undefined): IDisposable {
	const sidePaneAvailable = ContextKeyExpr.or(ChatConversationPageContext.isEqualTo(true), SessionsCodeEditorContext.isEqualTo(true));
	return registerAction2(class ToggleSidePaneAction extends Action2 {
		constructor() {
			super({
				id: TOGGLE_SIDE_PANEL_COMMAND_ID,
				title: localize2({ bundle: 'ash', key: 'sessions.layout.toggleSidePane' }, 'Toggle Side Panel'),
				icon: Lxicon.layoutSidebarRightOff,
				toggled: { condition: EditorAreaVisibleContext.isEqualTo(true), icon: Lxicon.layoutSidebarRight },
				precondition: sidePaneAvailable,
				f1: true,
				menu: [
					{ id: Menus.TitleBarSidePane, when: sidePaneAvailable, group: 'navigation', order: 2 },
					{ id: MenuId.MenubarViewMenu, when: sidePaneAvailable, group: '2_code_layout', order: 0 },
				],
			});
		}

		override run(): Promise<void> | undefined { return toggle(); }
	});
}
