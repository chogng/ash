import { TOGGLE_SIDE_PANEL_COMMAND_ID } from '../../../../workbench/contrib/sessions/common/sessionCommands.js';
import type { IDisposable } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize2 } from '../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { EditorAreaVisibleContext } from '../../../../workbench/common/contextkeys.js';
import { Menus } from '../../../browser/menus.js';
import { SessionsSidePaneAvailable } from '../../../common/contextkeys.js';

export function registerSidePaneToggleAction(toggle: () => Promise<void> | undefined): IDisposable {
	return registerAction2(class ToggleSidePaneAction extends Action2 {
		constructor() {
			super({
				id: TOGGLE_SIDE_PANEL_COMMAND_ID,
				title: localize2({ bundle: 'ash', key: 'sessions.layout.toggleSidePane' }, 'Toggle Side Panel'),
				icon: Lxicon.layoutSidebarRightOff,
				toggled: { condition: EditorAreaVisibleContext.isEqualTo(true), icon: Lxicon.layoutSidebarRight },
				precondition: SessionsSidePaneAvailable,
				f1: true,
				menu: [
					{ id: Menus.TitleBarSidePane, when: SessionsSidePaneAvailable, group: 'navigation', order: 2 },
					{ id: MenuId.MenubarViewMenu, when: SessionsSidePaneAvailable, group: '2_code_layout', order: 0 },
				],
			});
		}

		override run(): Promise<void> | undefined { return toggle(); }
	});
}
