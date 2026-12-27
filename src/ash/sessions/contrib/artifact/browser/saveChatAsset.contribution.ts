import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize, localize2 } from '../../../../nls.js';
import { MenuId, MenusRegistry } from '../../../../platform/actions/common/actions.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { ChatContextMenuActionContext } from '../../../../workbench/contrib/chat/browser/chat.js';
import { saveChatImageToLibrary } from '../../../../workbench/contrib/chat/browser/chatImageActions.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { ISavedAssets } from './savedAssets.js';

const saveText = 'sessions.library.saveSelection';
for (const menu of [MenuId.ChatContext, MenuId.ChatResponseSelection]) {
	MenusRegistry.appendMenuItem(menu, {
		command: { id: saveText, title: localize2('sessions.assets.saveSelection', 'Save to library'), icon: Lxicon.library },
		group: 'navigation', order: 4,
	});
}

for (const id of [saveText, saveChatImageToLibrary]) {
	CommandsRegistry.register(id, async (accessor, value, name) => {
		const library = accessor.get(ISavedAssets);
		const notifications = accessor.get(INotificationService);
		const selection = accessor.getOptional(ISessionsService)?.activePane.get()?.selection.get();
		const active = selection?.kind === 'session' ? selection.active : undefined;
		const origin = active && { sessionId: active.session.sessionId, threadId: active.threadId, title: active.session.title.get() };
		try {
			if (value instanceof ChatContextMenuActionContext && id === saveText) {
				await library.addText(value.text, undefined, origin);
			} else if (value instanceof Blob && id === saveChatImageToLibrary && typeof name === 'string') {
				await library.addImage(value, name, origin);
			} else {
				return;
			}
			notifications.info(localize('sessions.assets.saved', 'Saved to Your library · Assets'));
		} catch (error) {
			notifications.error(String(error));
		}
	});
}
