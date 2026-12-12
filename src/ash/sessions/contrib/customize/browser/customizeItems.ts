import { h } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { appendIcon } from '../../../../base/browser/ui/lxicons/lxicon.js';
import type { Icon } from '../../../../base/common/icon.js';
import type { DisposableStore } from '../../../../base/common/lifecycle.js';
import { Lxicon } from '../../../../base/common/lxicons.js';
import { localize } from '../../../../nls.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import type { ExtensionsCapabilityInput, ExtensionsInput } from '../../../../workbench/contrib/extensions/common/extensionsInput.js';

export type CustomizeDetailInput = ExtensionsInput | ExtensionsCapabilityInput;

export interface CustomizeCard {
	readonly icon?: Icon;
	readonly id: string;
	readonly name: string;
	readonly description: string;
	readonly metadata?: string;
	readonly installed?: boolean;
	readonly install?: () => Promise<boolean>;
	/** Resolve only when opened. The editor owns and disposes the resulting input. */
	getInput(): CustomizeDetailInput | Promise<CustomizeDetailInput>;
}

/** The host owns the article and clears its controls and hovers on the next render. */
interface CustomizeItemContext {
	readonly resources: DisposableStore;
	readonly icon: Icon;
	hover(element: HTMLElement, content: string | (() => string)): void;
	open(): void;
	runAction(button: Button): void;
}

export type CustomizeItemRenderer = (article: HTMLElement, card: CustomizeCard, context: CustomizeItemContext) => void;

export function appendResourceIcon(container: HTMLElement, icon: Icon): void {
	appendIcon(icon, container).classList.add('ash-customize-resource-icon');
}

export function renderCustomizeRow(article: HTMLElement, card: CustomizeCard, context: CustomizeItemContext): void {
	const document = article.ownerDocument;
	const row = context.resources.add(new Button(article, {
		...defaultButtonStyles,
		label: '',
		ariaLabel: card.name,
		onClick: context.open,
	})).element;
	row.classList.add('ash-customize-row');
	appendResourceIcon(row, context.icon);
	const text = h(document, 'span', { className: 'ash-customize-row-text' });
	const appendLine = (className: string, value: string): void => {
		const line = h(document, 'span', { className }, value);
		text.append(line);
		context.hover(line, () => line.scrollWidth > line.clientWidth ? value : '');
	};
	appendLine('ash-customize-row-name', card.name);
	// Keep status such as pending removal visible before a long summary is truncated.
	const description = [card.metadata, card.description].filter(Boolean).join(' · ');
	if (description) {
		appendLine('ash-customize-row-description', description);
		row.setAttribute('aria-description', description);
	}
	row.append(text);
	appendIcon(Lxicon.arrowRight, row).classList.add('ash-customize-row-arrow');
}

export function renderCustomizeCard(article: HTMLElement, card: CustomizeCard, context: CustomizeItemContext): void {
	const document = article.ownerDocument;
	article.className = 'ash-customize-card';
	const icon = h(document, 'div', {
		className: 'ash-customize-card-icon',
		attributes: { 'aria-hidden': 'true' },
	});
	appendIcon(context.icon, icon);
	const content = h(document, 'div', { className: 'ash-customize-card-content' });
	const name = context.resources.add(new Button(content, {
		...defaultButtonStyles,
		label: card.name,
		onClick: context.open,
	}));
	name.element.classList.add('ash-customize-card-name');
	context.hover(name.element, card.name);
	const description = h(document, 'p', { className: 'ash-customize-card-description' }, card.description);
	content.append(description);
	context.hover(description, card.description);
	if (card.metadata) {
		const metadata = h(document, 'p', { className: 'ash-customize-card-metadata' }, card.metadata);
		content.append(metadata);
		context.hover(metadata, card.metadata);
	}
	article.append(icon, content);
	const action = getCardAction(card);
	const open = context.resources.add(new Button(article, {
		...defaultButtonStyles,
		...action,
		iconOnly: true,
		onClick: () => context.runAction(open),
	}));
	open.element.classList.add('ash-customize-card-open');
	open.element.classList.toggle('installed', !!card.installed);
	open.setTitle(open.label);
}

function getCardAction(card: CustomizeCard): { label: string; icon: Icon; } {
	if (card.installed) {
		return { label: localize('customize.installedDetails', 'Installed: {0}. View details', card.name), icon: Lxicon.check };
	}
	if (card.install) {
		return { label: localize('customize.installSkill', 'Install {0}', card.name), icon: Lxicon.add };
	}
	return { label: localize('customize.details', 'View {0}', card.name), icon: Lxicon.arrowRight };
}
