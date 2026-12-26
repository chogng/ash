import type { Icon } from '../../../common/icon.js';
import { appendIcon, getRegisteredIcon } from '../lxicons/lxicon.js';
import { h } from '../../dom.js';

const iconToken = /\$\(([A-Za-z0-9]+(?:-[A-Za-z0-9]+)*)(?:~([A-Za-z]+))?\)/gu;

export interface RenderLabelWithIconsOptions {
	readonly renderText?: (text: string, offset: number) => void;
	readonly isIconHighlighted?: (start: number, end: number) => boolean;
	readonly renderIconsInDefaultColor?: boolean;
}

/** Renders Ash's literal icon syntax without exposing the icon registry to common code. */
export function renderLabelWithIcons(
	container: HTMLElement,
	label: string,
	options: RenderLabelWithIconsOptions = {},
): void {
	container.replaceChildren();
	const renderText = options.renderText ?? ((text: string) => { if (text) container.append(text); });
	let cursor = 0;

	for (const match of label.matchAll(iconToken)) {
		const index = match.index ?? cursor;
		const token = match[0];
		const escaped = isEscaped(label, index);
		const textEnd = escaped ? index - 1 : index;
		renderText(label.slice(cursor, textEnd), cursor);
		const icon = escaped ? undefined : getRegisteredIcon(match[1]!, container.ownerDocument);
		if (icon) {
			const iconElement = appendLabelIcon(container, icon, match[2]);
			if (options.renderIconsInDefaultColor === false) iconElement.classList.add('default-color');
			if (options.isIconHighlighted?.(index, index + token.length)) iconElement.classList.add('is-highlighted');
		} else {
			renderText(token, index);
		}
		cursor = index + token.length;
	}

	renderText(label.slice(cursor), cursor);
}

/** Appends a semantic icon to a label container and applies a modifier class. */
export function appendLabelIcon(
	container: HTMLElement,
	icon: Icon,
	modifier?: string,
): HTMLElement {
	const iconElement = h(container.ownerDocument, 'span');
	iconElement.className = 'ash-icon-label-inline-icon';
	iconElement.setAttribute('aria-hidden', 'true');
	if (modifier) iconElement.dataset.iconModifier = modifier;
	appendIcon(icon, iconElement);
	container.append(iconElement);
	return iconElement;
}

function isEscaped(value: string, index: number): boolean {
	let backslashes = 0;
	for (let cursor = index - 1; cursor >= 0 && value[cursor] === '\\'; cursor -= 1) backslashes += 1;
	return backslashes % 2 === 1;
}
