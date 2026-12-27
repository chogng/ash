import { h } from '../../../../base/browser/dom.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import type { Icon } from '../../../../base/common/icon.js';
import { avatarPreset, paintPreset, portraits } from './avatarPresets.js';
import './media/avatar.css';

/** Only presets and bounded, locally encoded thumbnails are accepted from profile storage. */
export function parseAvatar(value: string | undefined): string | undefined {
	return value && (avatarPreset(value) || portraits.some(([symbol]) => symbol === value)
		|| value.length <= 32768 && /^data:image\/jpeg;base64,[a-zA-Z0-9+/]+={0,2}$/u.test(value)) ? value : undefined;
}

export function renderAvatar(element: HTMLElement, avatar: string | undefined, fallback: Icon | string): void {
	element.classList.add('ash-sessions-avatar');
	element.classList.toggle('has-initial', !avatar && typeof fallback === 'string');
	element.replaceChildren();
	delete element.dataset.portrait;
	if (!avatar) {
		if (typeof fallback === 'string') element.textContent = fallback;
		else appendIcon(fallback, element);
	} else if (avatar.startsWith('data:')) element.append(h(element.ownerDocument, 'img', { properties: { src: avatar, alt: '' } }));
	else {
		const preset = avatarPreset(avatar);
		if (preset) {
			const art = h(element.ownerDocument, 'span', { attributes: { 'aria-hidden': 'true' } });
			paintPreset(art, preset);
			element.append(art);
		} else element.dataset.portrait = avatar;
	}
}
