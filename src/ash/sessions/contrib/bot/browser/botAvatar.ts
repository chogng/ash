import { addDisposableListener, h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { Dialog } from '../../../../base/browser/ui/dialog/dialog.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import type { CancellationToken } from '../../../../base/common/cancellation.js';
import type { Icon } from '../../../../base/common/icon.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { localize, localize2 } from '../../../../nls.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { createWorkbenchDialogOptions, type WorkbenchDialogHost } from '../../../../workbench/browser/parts/dialogs/dialog.js';

const portraits = [
	['🦉', localize('sessions.bots.owl', 'Owl')], ['🦊', localize('sessions.bots.fox', 'Fox')],
	['🐙', localize('sessions.bots.octopus', 'Octopus')], ['🐼', localize('sessions.bots.panda', 'Panda')],
	['🐱', localize('sessions.bots.cat', 'Cat')], ['🐳', localize('sessions.bots.whale', 'Whale')],
	['🌙', localize('sessions.bots.moon', 'Moon')], ['🪴', localize('sessions.bots.plant', 'Plant')],
] as const;

export const changeAvatarLabel = localize2('sessions.bots.changeAvatar', 'Change avatar');

/** Only presets and bounded, locally encoded thumbnails are accepted from profile storage. */
export function readBotAvatar(value: string | undefined): string | undefined {
	return value && (portraits.some(([symbol]) => symbol === value)
		|| value.length <= 32768 && /^data:image\/jpeg;base64,[a-zA-Z0-9+/]+={0,2}$/u.test(value)) ? value : undefined;
}

export function renderBotAvatar(element: HTMLElement, avatar: string | undefined, fallback: Icon): void {
	element.classList.add('ash-bot-avatar');
	element.replaceChildren();
	delete element.dataset.portrait;
	if (!avatar) appendIcon(fallback, element);
	else if (avatar.startsWith('data:')) element.append(h(element.ownerDocument, 'img', { properties: { src: avatar, alt: '' } }));
	else element.dataset.portrait = avatar;
}

/** null resets the preference; undefined leaves it untouched. */
export async function pickBotAvatar(parent: HTMLElement, token: CancellationToken, selected?: string, hostService?: WorkbenchDialogHost): Promise<string | null | undefined> {
	if (token.isCancellationRequested) return undefined;
	using lifetime = new DisposableStore();
	const document = parent.ownerDocument;
	const grid = h(document, 'div', { className: 'ash-bot-avatar-choices' });
	const file = h(document, 'input', { properties: { type: 'file', accept: 'image/png,image/jpeg,image/webp', hidden: true } });
	const error = h(document, 'p', { attributes: { role: 'alert' } });
	let result: string | null | undefined;
	const dialog = lifetime.add(new Dialog(parent, changeAvatarLabel.value, [], createWorkbenchDialogOptions({
		layout: 'form', disableDefaultAction: true,
		renderBody: body => body.append(grid, file, error),
		renderFooter: footer => {
			lifetime.add(new Button(footer, {
				...defaultButtonStyles, presentation: 'secondary',
				label: localize('sessions.bots.resetAvatar', 'Use default'), onClick: () => { result = null; dialog.dispose(); }
			}));
			lifetime.add(new Button(footer, {
				...defaultButtonStyles, presentation: 'secondary',
				label: localize('sessions.bots.chooseImage', 'Choose image…'), onClick: () => file.click()
			}));
		},
	}, hostService)));
	for (const [symbol, label] of portraits) {
		const choice = lifetime.add(new Button(grid, {
			...defaultButtonStyles, presentation: 'secondary', label: symbol, ariaLabel: label, title: label,
			checked: symbol === selected, onClick: () => { result = symbol; dialog.dispose(); }
		}));
		choice.element.classList.add('ash-bot-avatar-choice');
	}
	lifetime.add(addDisposableListener(file, 'change', async () => {
		const source = file.files?.[0];
		if (!source) return;
		try {
			if (source.size > 10 * 1024 * 1024 || !['image/jpeg', 'image/png', 'image/webp'].includes(source.type)) throw new Error();
			const bitmap = await createImageBitmap(source);
			try {
				if (lifetime.isDisposed || token.isCancellationRequested) return;
				const canvas = document.createElement('canvas');
				canvas.width = canvas.height = 96;
				const context = canvas.getContext('2d');
				if (!context) throw new Error();
				const size = Math.min(bitmap.width, bitmap.height);
				context.drawImage(bitmap, (bitmap.width - size) / 2, (bitmap.height - size) / 2, size, size, 0, 0, 96, 96);
				result = canvas.toDataURL('image/jpeg', 0.85);
				dialog.dispose();
			} finally { bitmap.close(); }
		} catch {
			error.textContent = localize('sessions.bots.invalidAvatar', 'Choose a PNG, JPEG or WebP image under 10 MB.');
		}
	}));
	lifetime.add(token.onCancellationRequested(() => dialog.dispose()));
	const closed = dialog.show();
	grid.querySelector('button')?.focus();
	await closed;
	return token.isCancellationRequested ? undefined : result;
}
