import { IContextMenuService, IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { IContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IAccessibleViewService } from '../../../../../platform/accessibility/browser/accessibleView.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { getWindowId } from '../../../../../base/browser/window.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { IVoiceModeOnboardingService } from '../../../../../workbench/contrib/agentsVoice/browser/voiceModeOnboarding.js';
import { getChatWidthOverride } from '../../../../../workbench/contrib/sessions/browser/chat/chatView.js';
import { IChatWidgetService } from '../../../../../workbench/contrib/chat/browser/chat.js';
import { ChatWidget, type IChatWidgetModel } from '../../../../../workbench/contrib/chat/browser/widget/chatWidget.js';
import type { ChatInputDelegate } from '../../../../../workbench/contrib/chat/browser/widget/input/chatInput.js';
import type { IChatInputPart } from '../../../../../workbench/contrib/chat/browser/widget/input/chatInputPart.js';
import { constObservable } from '../../../../../base/common/observable.js';
import { CHAT_HISTORY_VIRTUALIZE_FROM } from '../../../../../workbench/contrib/sessions/browser/chat/chatPresentation.js';
import './media/nativeChat.css';
import './media/nativeChatList.css';

/** Composes the shared conversation renderer with the native Chat input and layout. */
export class NativeChatWidget<TModel extends IChatWidgetModel = IChatWidgetModel> extends ChatWidget<TModel> {
	constructor(
		container: HTMLElement,
		panelId: string,
		model: TModel,
		openNewComposer: () => void,
		createInput: (container: HTMLElement, delegate: ChatInputDelegate) => IChatInputPart,
		@IInstantiationService instantiation: IInstantiationService,
		@IContextMenuService contextMenus: IContextMenuService,
		@IContextViewService contextViews: IContextViewService,
		@ICommandService commands: ICommandService,
		@IAccessibleViewService accessibleViews: IAccessibleViewService,
		@INotificationService notifications: INotificationService,
		@IOpenerService opener: IOpenerService,
		@IDialogService dialogs: IDialogService,
		@IQuickInputService quickInput: IQuickInputService,
		@IChatWidgetService widgets: IChatWidgetService,
		@IContextKeyService contextKeys: IContextKeyService,
		@IVoiceModeOnboardingService voiceOnboarding: IVoiceModeOnboardingService,
		@IConfigurationService configuration: IConfigurationService,
	) {
		super(container, panelId, model, openNewComposer, contextMenus, contextViews, commands, accessibleViews, notifications,
			undefined, undefined, undefined, createInput, {
			classPrefix: 'ash-native-chat', showWelcome: false, messageActionSurface: 'chat',
			virtualizeHistoryFrom: constObservable(CHAT_HISTORY_VIRTUALIZE_FROM),
			// Share web navigation without enabling Code's command or editor links.
			openWebLink: async resource => {
				await opener.open(resource, {
					openExternal: true, fromUserGesture: true, allowCommands: false, allowContributedOpeners: true,
					sourceWindowId: getWindowId(container.ownerDocument.defaultView!),
				});
			},
		},
			instantiation, dialogs, quickInput, widgets, contextKeys, voiceOnboarding, configuration);
	}

	setSplit(split: boolean, previewWidth?: number): void {
		this.setMaximumWidth(getChatWidthOverride(split, previewWidth));
	}
}
