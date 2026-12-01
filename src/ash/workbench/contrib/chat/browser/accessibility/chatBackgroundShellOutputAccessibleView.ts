import { isHTMLElement } from '../../../../../base/browser/dom.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType, AccessibilityVerbositySettingId } from '../../../../../platform/accessibility/browser/accessibleView.js';
import type { IAccessibleViewImplementation } from '../../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import type { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { ChatContextKeys } from '../../common/actions/chatContextKeys.js';
import { getFocusedBackgroundShellOutputView } from '../sessionBackgroundShellOutputView.js';
import { getBackgroundShellsPillAccessibilityHelp } from '../sessionBackgroundShellsControl.js';

export class ChatBackgroundShellOutputAccessibleView implements IAccessibleViewImplementation {
	readonly priority = 115;
	readonly name = 'chatBackgroundShellOutput';
	readonly when = ContextKeyExpr.and(ChatContextKeys.enabled.isEqualTo(true), ChatContextKeys.inChatBackgroundShellOutput.isEqualTo(true));

	constructor(readonly type = AccessibleViewType.View) { }

	getProvider(_accessor: ServicesAccessor, target?: Element | null): AccessibleContentProvider | undefined {
		if (!isHTMLElement(target)) return undefined;
		const view = getFocusedBackgroundShellOutputView(target);
		if (!view) return undefined;
		const content = this.type === AccessibleViewType.Help ? getBackgroundShellsPillAccessibilityHelp() : view.getAccessibleContent();
		view.closePicker();
		return new AccessibleContentProvider(
			AccessibleViewProviderId.ChatBackgroundShellOutput,
			{ type: this.type },
			() => content,
			() => { if (!view.focusOutput()) view.focusInput(); },
			AccessibilityVerbositySettingId.TerminalChatOutput,
		);
	}
}
