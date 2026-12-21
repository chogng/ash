import type { Icon } from '../../../../base/common/icon.js';
import { renderAvatar } from '../../../browser/ui/avatar.js';

export function renderBotAvatar(element: HTMLElement, avatar: string | undefined, fallback: Icon): void {
	element.classList.add('ash-bot-avatar');
	renderAvatar(element, avatar, fallback);
}
