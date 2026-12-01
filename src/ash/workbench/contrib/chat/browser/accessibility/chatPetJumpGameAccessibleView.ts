import { isHTMLElement } from '../../../../../base/browser/dom.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType, AccessibilityVerbositySettingId } from '../../../../../platform/accessibility/browser/accessibleView.js';
import type { IAccessibleViewImplementation } from '../../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import type { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { ChatContextKeys } from '../../common/actions/chatContextKeys.js';
import { ChatPetJumpGame, ChatPetJumpGameFocusedContext } from '../widget/chatPetJumpGame.js';

export class ChatPetJumpGameAccessibleView implements IAccessibleViewImplementation {
	readonly priority = 120;
	readonly name = 'chatPetJumpGame';
	readonly when = ContextKeyExpr.and(ChatContextKeys.enabled.isEqualTo(true), ChatPetJumpGameFocusedContext.isEqualTo(true));

	constructor(readonly type: AccessibleViewType) { }

	getProvider(_accessor: ServicesAccessor, target?: Element | null): AccessibleContentProvider | undefined {
		if (!isHTMLElement(target)) return undefined;
		const game = ChatPetJumpGame.getFocusedJumpGame(target);
		if (!game) return undefined;
		game.pause();
		return new AccessibleContentProvider(
			AccessibleViewProviderId.ChatPetJumpGame,
			{ type: this.type },
			() => this.type === AccessibleViewType.Help ? game.getHelp() : game.getAccessibleContent(),
			() => game.resume(target),
			AccessibilityVerbositySettingId.ChatPetJumpGame,
		);
	}
}
