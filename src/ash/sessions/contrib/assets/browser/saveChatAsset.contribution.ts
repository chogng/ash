import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize2 } from '../../../../nls.js';
import { MenuId, MenusRegistry } from '../../../../platform/actions/common/actions.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { ChatContextMenuActionContext } from '../../../../workbench/contrib/chat/browser/chat.js';
import { saveChatImageToLibrary } from '../../../../workbench/contrib/chat/browser/chatImageActions.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { saveToLibrary } from './saveToLibrary.js';

const saveText = 'sessions.library.saveSelection';
for (const menu of [MenuId.ChatContext, MenuId.ChatResponseSelection]) {
	MenusRegistry.appendMenuItem(menu, {
		command: { id: saveText, title: localize2('sessions.assets.saveSelection', 'Save to library'), icon: Lxicon.library },
		group: 'navigation', order: 4,
	});
}

for (const id of [saveText, saveChatImageToLibrary]) {
	CommandsRegistry.register(id, async (accessor, value, name) => {
		const selection = accessor.getOptional(ISessionsService)?.activePane.get()?.selection.get();
		const active = selection?.kind === 'session' ? selection.active : undefined;
		const origin = active && { sessionId: active.session.sessionId, threadId: active.threadId, title: active.session.title.get() };
		if (value instanceof ChatContextMenuActionContext && id === saveText) {
			await saveToLibrary(accessor, library => library.addText(value.text, undefined, origin));
		} else if (value instanceof Blob && id === saveChatImageToLibrary && typeof name === 'string') {
			await saveToLibrary(accessor, library => library.addImage(value, name, origin));
		}
	});
}
