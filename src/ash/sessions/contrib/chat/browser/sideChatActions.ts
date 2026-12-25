import { Lxicon } from '../../../../base/common/lxicons.js';
import type { IDisposable } from '../../../../base/common/lifecycle.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import type { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import type { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { SessionsCodeEditorContext } from '../../../../workbench/common/contextkeys.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { Menus } from '../../../../workbench/contrib/sessions/browser/menus.js';
import type { EditorParts } from '../../../browser/parts/editorParts.js';
import { SessionSideChatEditorInput } from './sessionSideChatEditorInput.js';

export function registerSideChatAction(editor: EditorParts, contextKeys: IContextKeyService): IDisposable {
	const codeTools = SessionsCodeEditorContext.isEqualTo(true);
	return registerAction2(class OpenSideChatAction extends Action2 {
		constructor() {
			super({
				id: 'ash.sessions.openSideChat',
				title: localize2({ bundle: 'ash', key: 'sessions.layout.sideChat' }, 'Side Chat'),
				icon: Lxicon.chat,
				precondition: codeTools,
				menu: { id: Menus.EditorAddTab, when: codeTools, group: 'navigation', order: 3 },
			});
		}

		override async run(accessor: ServicesAccessor, context?: unknown): Promise<void> {
			if (contextKeys.getValue(SessionsCodeEditorContext.key) !== true) return;
			const management = accessor.get(ISessionsManagementService);
			const title = localize('chat.title.new', 'New Chat');
			// Each tab has its own draft without changing the main Sessions selection.
			const draft = management.createNewSession(title, undefined, undefined, false).composer!;
			const input = new SessionSideChatEditorInput(draft.untitledSessionId, title, { draft });
			await editor.openEditor(input, { pinned: true }, editor.resolveAddTabTarget(context));
		}
	});
}
