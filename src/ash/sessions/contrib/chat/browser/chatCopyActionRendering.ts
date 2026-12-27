import { isCancellationError } from '../../../../base/common/errors.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { IAccessibilityService } from '../../../../platform/accessibility/common/accessibility.js';
import { IActionViewItemService } from '../../../../platform/actions/browser/actionViewItemService.js';
import { MenuId, MenuItemAction } from '../../../../platform/actions/common/actions.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { CopyCodeBlockActionId } from '../../../../workbench/contrib/chat/browser/actions/chatCodeblockActions.js';
import { ChatCopyActionViewItem, CopyItemActionId } from '../../../../workbench/contrib/chat/browser/actions/chatCopyActions.js';
import { CopyActionViewItem } from '../../../../workbench/contrib/chat/browser/widget/copyActionViewItem.js';

class SessionsChatCopyActionViewItem extends ChatCopyActionViewItem {
	protected override setupTooltip(): void {
		this.button.setTitle(localize('chat.message.copyTooltip', 'Copy'));
	}
}

export class SessionsChatCopyActionRendering extends Disposable {
	static readonly ID = 'sessions.chat.copyActionRendering';

	constructor(
		@IActionViewItemService presentations: IActionViewItemService,
		@IAccessibilityService accessibility: IAccessibilityService,
		@INotificationService notifications: INotificationService,
	) {
		super();
		for (const menu of [MenuId.ChatMessageTitle, MenuId.ChatMessageFooter]) {
			this._register(presentations.register(menu, CopyItemActionId, (action, options, instantiation) =>
				action instanceof MenuItemAction ? instantiation.createInstance(SessionsChatCopyActionViewItem, action, options) : undefined));
		}
		this._register(presentations.register(MenuId.ChatCodeBlockToolbar, CopyCodeBlockActionId, (action, options) =>
			new CopyActionViewItem(action, options, () => ({
				run: () => action.run(),
				onSuccess: () => accessibility.status(localize('chat.code.copied', 'Code copied.')),
				onError: error => {
					if (!isCancellationError(error)) notifications.error(localize('chat.code.failed', 'Could not perform the code block action: {0}', String(error)));
				},
			}), options.iconOnly === false ? 'small' : undefined)));
	}
}
