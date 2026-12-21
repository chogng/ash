import './avatar.css';
import { addDisposableListener, h } from '../../../base/browser/dom.js';
import { Button } from '../../../base/browser/ui/button/button.js';
import { appendIcon } from '../../../base/browser/ui/lxicons/lxicon.js';
import { SegmentedControl } from '../../../base/browser/ui/segmentedControl/segmentedControl.js';
import type { CancellationToken } from '../../../base/common/cancellation.js';
import type { Icon } from '../../../base/common/icon.js';
import { DisposableStore } from '../../../base/common/lifecycle.js';
import { Lxicon } from '../../../base/common/lxicons.js';
import { localize, localize2 } from '../../../nls.js';
import { defaultButtonStyles } from '../../../platform/theme/browser/defaultStyles.js';
import { createWorkbenchFormDialog, FormDialogButton, type WorkbenchDialogHost } from '../../../workbench/browser/parts/dialogs/dialog.js';
import { AvatarGallery } from './avatarGallery.js';
import { avatarId, avatarPreset, collections, paintPreset, type AvatarPreset, type AvatarStyle } from './avatarPresets.js';

const portraits = [
	['🦉', localize2('sessions.bots.owl', 'Owl')], ['🦊', localize2('sessions.bots.fox', 'Fox')],
	['🐙', localize2('sessions.bots.octopus', 'Octopus')], ['🐼', localize2('sessions.bots.panda', 'Panda')],
	['🐱', localize2('sessions.bots.cat', 'Cat')], ['🐳', localize2('sessions.bots.whale', 'Whale')],
	['🌙', localize2('sessions.bots.moon', 'Moon')], ['🪴', localize2('sessions.bots.plant', 'Plant')],
] as const;

export const changeAvatarLabel = localize2('sessions.bots.changeAvatar', 'Change avatar');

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

/** null resets the preference; undefined leaves it untouched. */
export async function pickAvatar(parent: HTMLElement, token: CancellationToken, selected?: string, hostService?: WorkbenchDialogHost): Promise<string | null | undefined> {
	if (token.isCancellationRequested) return undefined;
	using lifetime = new DisposableStore();
	const document = parent.ownerDocument;
	const form = h(document, 'form', { className: 'ash-avatar-form' });
	const header = h(document, 'div', { className: 'ash-avatar-tools' });
	const file = h(document, 'input', { properties: { type: 'file', accept: 'image/png,image/jpeg,image/webp', hidden: true } });
	const error = h(document, 'p', { attributes: { role: 'alert' } });
	const preview = h(document, 'span', { attributes: { 'aria-hidden': 'true' } });
	const colors = h(document, 'div', { className: 'ash-avatar-colors', attributes: { role: 'group', 'aria-label': localize('sessions.avatar.background', 'Background color') } });
	const controls = h(document, 'div', { className: 'ash-avatar-tools ash-avatar-preview' }, preview, colors);
	form.append(header);
	const drafts: Record<AvatarStyle, AvatarPreset> = {
		ink: { style: 'ink', shape: 1, color: 1 },
		paper: { style: 'paper', shape: 9, color: 0 },
	};
	const current = avatarPreset(selected);
	if (current) drafts[current.style] = current;
	const initialStyle = current?.style ?? 'ink';
	let style: AvatarStyle | 'emoji' = initialStyle;
	let emoji = portraits.find(([symbol]) => symbol === selected)?.[0] ?? portraits[0][0];
	let draft: string | null = selected ?? avatarId(drafts[initialStyle]);
	let result: string | null | undefined;
	const selector = lifetime.add(new SegmentedControl<AvatarStyle | 'emoji'>(header, {
		ariaLabel: localize('sessions.avatar.styles', 'Avatar style'),
		items: [
			{ id: 'ink', label: collections.ink.label.value },
			{ id: 'paper', label: collections.paper.label.value },
			{ id: 'emoji', label: localize('sessions.avatar.emoji', 'Emoji') },
		],
		sizing: 'content', selectedId: style,
		onActivate: id => {
			selector.setSelection(id);
			style = id;
			if (id === 'emoji') update(emoji);
			else selectPreset(drafts[id]);
		},
	}));
	const upload = localize('sessions.bots.chooseImage', 'Choose image…');
	lifetime.add(new Button(header, {
		...defaultButtonStyles, presentation: 'secondary', icon: Lxicon.imageSimple,
		label: upload, ariaLabel: upload, title: upload, onClick: () => file.click(),
	}));
	const gallery = lifetime.add(new AvatarGallery(form, drafts[initialStyle], selectPreset));
	const emojis = h(document, 'div', { className: 'ash-sessions-avatar-choices' });
	const choices = portraits.map(([symbol, label]) => lifetime.add(new Button(emojis, {
		...defaultButtonStyles, presentation: 'secondary', label: symbol, ariaLabel: label.value, title: label.value,
		onClick: () => update(symbol),
	})));
	const swatches = collections.ink.colors.map((_, index) => {
		const button = h(document, 'button', { properties: { type: 'button' } });
		colors.append(button);
		lifetime.add(addDisposableListener(button, 'click', () => gallery.recolor(index)));
		return button;
	});
	const shuffle = localize('sessions.avatar.shuffle', 'Shuffle');
	lifetime.add(new Button(controls, {
		...defaultButtonStyles, presentation: 'secondary', icon: Lxicon.refresh, label: shuffle, ariaLabel: shuffle, title: shuffle,
		onClick: () => {
			if (style === 'emoji') {
				const options = portraits.filter(([symbol]) => symbol !== draft);
				update(options[Math.floor(Math.random() * options.length)][0]);
			} else {
				const { shapes, colors } = collections[style];
				const shape = (drafts[style].shape + 1 + Math.floor(Math.random() * (shapes.length - 1))) % shapes.length;
				selectPreset({ style, shape, color: Math.floor(Math.random() * colors.length) });
			}
		},
	}));
	form.append(emojis, controls, file, error);
	const dialog = lifetime.add(createWorkbenchFormDialog(parent, changeAvatarLabel.value, form, {
		extraClasses: ['ash-avatar-dialog'], primaryButton: localize('sessions.avatar.save', 'Save'),
		renderFooter: footer => {
			lifetime.add(new Button(footer, {
				...defaultButtonStyles, presentation: 'secondary',
				label: localize('sessions.bots.resetAvatar', 'Use default'), onClick: () => update(null),
			}));
		},
	}, hostService));

	function selectPreset(preset: AvatarPreset): void {
		drafts[preset.style] = preset;
		update(avatarId(preset));
	}

	function update(value: string | null): void {
		draft = value;
		error.textContent = '';
		const preset = avatarPreset(value ?? undefined);
		renderAvatar(preview, value ?? undefined, Lxicon.account);
		gallery.element.hidden = style === 'emoji';
		emojis.hidden = style !== 'emoji';
		colors.hidden = style === 'emoji';
		if (style === 'emoji') {
			emoji = portraits.find(([symbol]) => symbol === value)?.[0] ?? emoji;
			choices.forEach((button, index) => button.checked = portraits[index][0] === value);
		} else {
			gallery.center(preset ?? drafts[style], !!preset);
			const palette = collections[style].colors;
			swatches.forEach((button, index) => {
				button.setAttribute('aria-label', palette[index].label.value);
				button.setAttribute('aria-pressed', String(index === preset?.color));
				button.style.backgroundColor = palette[index].background;
			});
		}
		dialog.getButton(FormDialogButton.Submit).enabled = value !== selected;
	}

	update(draft);
	lifetime.add(addDisposableListener(form, 'submit', event => {
		event.preventDefault();
		if (dialog.formBusy) return;
		result = draft;
		dialog.dispose();
	}));
	lifetime.add(addDisposableListener(file, 'change', async () => {
		const source = file.files?.[0];
		if (!source) return;
		file.value = '';
		dialog.formBusy = true;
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
				update(canvas.toDataURL('image/jpeg', 0.85));
			} finally { bitmap.close(); }
		} catch {
			error.textContent = localize('sessions.bots.invalidAvatar', 'Choose a PNG, JPEG or WebP image under 10 MB.');
		} finally { dialog.formBusy = false; }
	}));
	lifetime.add(token.onCancellationRequested(() => dialog.dispose()));
	const closed = dialog.show();
	gallery.element.focus();
	await closed;
	return token.isCancellationRequested ? undefined : result;
}
