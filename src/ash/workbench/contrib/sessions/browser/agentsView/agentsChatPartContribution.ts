import { onUnexpectedError } from '../../../../../base/common/errors.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../../base/common/lxicons.js';
import { isNative } from '../../../../../base/common/platform.js';
import { localize } from '../../../../../nls.js';
import { SyncDescriptor } from '../../../../../platform/instantiation/common/descriptors.js';
import { registerEditorPane } from '../../../../browser/editor.js';
import { EditorPaneMatch } from '../../../../browser/parts/editor/editorPane.js';
import { registerWorkbenchContribution, WorkbenchPhase } from '../../../../common/contributions.js';
import { ViewContainerLocation, ViewsRegistry } from '../../../../common/views.js';
import { EditorInputSerializers } from '../../../../services/editor/common/editorInputSerializer.js';
import { IViewsService } from '../../../../services/views/common/viewsService.js';
import { ChatEditor } from '../../../chat/browser/widgetHosts/editor/chatEditor.js';
import { ChatEditorInput, ChatEditorInputSerializer } from '../../../chat/browser/widgetHosts/editor/chatEditorInput.js';
import { ChatContextKeys } from '../../../chat/common/actions/chatContextKeys.js';
import { CHAT_VIEW_CONTAINER_ID, CHAT_VIEW_ID } from '../../../chat/common/chat.js';
import { IChatWindowService } from '../../../chatWindow/browser/chatWindow.js';
import { registerAgentsChatPartActions } from './agentsChatPartActions.js';
import { SessionChatViewPane } from './sessionChatViewPane.js';

/** Only the editor window owns this Chat area. The Agent Window registers its own grid and navigation. */
export function registerAgentsChatPart(): void {
	registerAgentsChatPartActions();
	ViewsRegistry.registerStaticViewContainer({
		id: CHAT_VIEW_CONTAINER_ID,
		title: 'Chat',
		localizationKey: { bundle: 'ash.views', key: 'chat' },
		location: ViewContainerLocation.Chat,
		icon: Lxicon.chat,
		order: 1,
		isDefault: true,
		rejectAddedViews: true,
	});
	ViewsRegistry.registerStaticViews(CHAT_VIEW_CONTAINER_ID, [{
		id: CHAT_VIEW_ID,
		title: 'Chat',
		localizationKey: { bundle: 'ash.views', key: 'chat' },
		order: 1,
		canToggleVisibility: false,
		when: ChatContextKeys.enabled.isEqualTo(true),
		ctorDescriptor: new SyncDescriptor(SessionChatViewPane),
	}]);

	EditorInputSerializers.registerStatic(new ChatEditorInputSerializer());
	registerEditorPane({
		id: ChatEditorInput.EditorID,
		name: localize({ bundle: 'ash.views', key: 'chat' }, 'Chat'),
		canOpen: input => input instanceof ChatEditorInput ? EditorPaneMatch.Default : EditorPaneMatch.None,
		create: options => options.instantiationService!.createInstance(ChatEditor),
	});

	if (isNative) {
		registerWorkbenchContribution('workbench.contrib.restoreChatWindows', WorkbenchPhase.AfterRestored, accessor => {
			if (accessor.get(IChatWindowService).hasWindowsToRestore) {
				const view = accessor.get(IViewsService).getViewWithId<SessionChatViewPane>(CHAT_VIEW_ID, { create: true });
				void view?.restoreChatWindows().catch(onUnexpectedError);
			}
			return Disposable.None;
		});
	}
}
