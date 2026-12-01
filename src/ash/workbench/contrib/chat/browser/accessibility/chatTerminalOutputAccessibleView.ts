import { isHTMLElement } from '../../../../../base/browser/dom.js';
import { localize } from '../../../../../nls.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType, AccessibilityVerbositySettingId } from '../../../../../platform/accessibility/browser/accessibleView.js';
import type { IAccessibleViewImplementation } from '../../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import type { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { ChatContextKeys } from '../../common/actions/chatContextKeys.js';
import { ChatTerminalToolProgressPart } from '../widget/chatContentParts/toolInvocationParts/chatTerminalToolProgressPart.js';

export class ChatTerminalOutputAccessibleView implements IAccessibleViewImplementation {
	public readonly priority = 115;
	public readonly name = 'chatTerminalOutput';
	public readonly when = ContextKeyExpr.and(ChatContextKeys.enabled.isEqualTo(true), ChatContextKeys.inChatTerminalToolOutput.isEqualTo(true));

	constructor(public readonly type = AccessibleViewType.View) { }

	public getProvider(_accessor: ServicesAccessor, target?: Element | null): AccessibleContentProvider | undefined {
		if (!isHTMLElement(target)) return undefined;
		const part = ChatTerminalToolProgressPart.getFocusedProgressPart(target);
		if (!part) return undefined;
		const provider = new AccessibleContentProvider(
			AccessibleViewProviderId.ChatTerminalOutput,
			{ type: this.type },
			this.type === AccessibleViewType.Help
				? () => localize('chat.tool.terminalOutputHelp', 'Use {0} to read the command and its output as plain text. Output updates while the view is open. Press Escape to return to the output. For a long result, use the paging controls under Result, then open the accessible view again to read the current page.', '<keybinding:editor.action.accessibleView>')
				: () => part.getCommandAndOutputAsText(),
			() => part.focusOutput(target),
			AccessibilityVerbositySettingId.TerminalChatOutput,
		);
		if (this.type === AccessibleViewType.View) provider.onDidChangeContent = part.onDidChangeHeight;
		return provider;
	}
}
