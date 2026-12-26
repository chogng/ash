import './iconlabel.css';
import type { HoverContent } from '../hover/hover.js';
import { getHoverDelegate, type IManagedHover } from '../hover/hoverDelegate.js';
import { appendIcon } from '../lxicons/lxicon.js';
import { getIconAriaLabel } from '../../../common/iconLabels.js';
import type { IMatch } from '../../../common/filters.js';
import { URI } from '../../../common/uri.js';
import type { Icon } from '../../../common/icon.js';
import { Disposable, MutableDisposable, toDisposable } from '../../../common/lifecycle.js';
import { h } from '../../dom.js';
import { HighlightedLabel } from '../highlightedlabel/highlightedLabel.js';

export interface IconLabelValueOptions {
	readonly title?: HoverContent;
	readonly descriptionTitle?: HoverContent;
	readonly suffix?: string;
	readonly suffixIcon?: Icon;
	readonly hideIcon?: boolean;
	readonly extraClasses?: readonly string[];
	readonly bold?: boolean;
	readonly italic?: boolean;
	readonly strikethrough?: boolean;
	readonly matches?: readonly IMatch[];
	readonly descriptionMatches?: readonly IMatch[];
	readonly labelEscapeNewLines?: boolean;
	readonly disabledCommand?: boolean;
	readonly domId?: string;
	readonly ariaLabel?: string;
	readonly separator?: string;
	readonly supportIcons?: boolean;
	readonly icon?: Icon;
	readonly iconPath?: URI;
	readonly renderIcon?: (container: HTMLSpanElement) => void;
	readonly reserveIconSpace?: boolean;
}

/** Construction inputs for a semantic icon and text label. */
export interface IconLabelOptions extends IconLabelValueOptions {
	readonly label: string | readonly string[];
	readonly description?: string;
	/** Use the containing control as the title hover target and anchor. */
	readonly hoverTargetOverride?: HTMLElement;
}

/**
 * Reusable label whose icon, name, description, suffix, and hover lifetimes
 * share one stable DOM shape.
 */
export class IconLabel extends Disposable {
	readonly element: HTMLSpanElement;
	readonly iconElement: HTMLSpanElement;
	readonly labelElement: HTMLSpanElement;

	private readonly labelContainer: HTMLSpanElement;
	private readonly titleHover = this._register(new MutableDisposable<IManagedHover>());
	private readonly supportIcons: boolean;
	private readonly hoverTarget: HTMLElement;
	private appliedClasses: readonly string[] = [];
	private description: HighlightedLabel | undefined;
	private suffixElement: HTMLSpanElement | undefined;
	private suffixIconElement: HTMLSpanElement | undefined;
	private suffixIconId: string | undefined;

	constructor(container: HTMLElement, options: IconLabelOptions) {
		super();
		if (options.icon && options.renderIcon) {
			throw new TypeError('IconLabel accepts either a semantic icon or an icon renderer');
		}
		const ownerDocument = container.ownerDocument;
		const element = h(ownerDocument, 'span');
		this.element = element;
		this.hoverTarget = options.hoverTargetOverride ?? element;
		this._register(toDisposable(() => element.remove()));
		element.className = 'ash-icon-label';
		this.supportIcons = options.supportIcons === true;

		this.iconElement = h(ownerDocument, 'span');
		this.iconElement.className = 'ash-icon-label-icon';
		this.iconElement.removeAttribute('style');
		this.iconElement.setAttribute('aria-hidden', 'true');

		this.labelContainer = h(ownerDocument, 'span');
		this.labelContainer.className = 'ash-icon-label-container';
		this.labelElement = h(ownerDocument, 'span');
		this.labelElement.className = 'ash-icon-label-text';
		this.labelContainer.append(this.labelElement);
		element.append(this.iconElement, this.labelContainer);
		container.append(element);

		this.setLabel(options.label, options.description, options);
	}

	setLabel(
		label: string | readonly string[] | undefined,
		description?: string,
		options?: IconLabelValueOptions,
	): void {
		this.setIcon(
			options?.hideIcon ? undefined : options?.icon,
			options?.hideIcon ? undefined : options?.renderIcon,
			options?.reserveIconSpace === true,
			options?.hideIcon === true,
			options?.iconPath,
		);

		this.updateClasses(options);
		this.labelContainer.classList.toggle('disabled', options?.disabledCommand === true || options?.extraClasses?.includes('disabled') === true);
		const ariaLabel = options?.ariaLabel ?? (typeof options?.title === 'string' ? getIconAriaLabel(options.title) : undefined);
		if (ariaLabel !== undefined) this.element.setAttribute('aria-label', ariaLabel);
		else this.element.removeAttribute('aria-label');

		const supportIcons = options?.supportIcons ?? this.supportIcons;
		const separator = options?.separator ?? '/';
		const escapeNewLines = options?.labelEscapeNewLines === true;
		this.renderName(label ?? '', supportIcons, options?.matches, separator, options?.domId, escapeNewLines);
		if (description !== undefined || this.description) {
			if (!this.description) {
				this.description = this._register(new HighlightedLabel(this.labelContainer));
				this.description.element.classList.add('ash-icon-label-description');
			}
			this.description.element.hidden = !description;
			this.description.set(description, options?.descriptionMatches, options?.descriptionTitle, escapeNewLines, supportIcons);
		}
		this.renderSuffix(options?.suffix);
		this.renderSuffixIcon(options?.suffixIcon);
		this.setHover(this.titleHover, this.hoverTarget, options?.title);
	}

	/** Replaces the current icon while keeping the label nodes stable. */
	setIcon(
		icon: Icon | undefined,
		renderIcon: ((container: HTMLSpanElement) => void) | undefined = undefined,
		reserveIconSpace = false,
		hideIcon = false,
		iconPath?: URI,
	): void {
		if (Number(!!icon) + Number(!!renderIcon) + Number(!!iconPath) > 1) throw new TypeError('IconLabel accepts one icon source');
		this.iconElement.replaceChildren();
		this.iconElement.className = 'ash-icon-label-icon';
		this.iconElement.removeAttribute('style');
		this.iconElement.setAttribute('aria-hidden', 'true');
		this.iconElement.classList.toggle('is-reserved', reserveIconSpace);
		if (hideIcon) return;
		if (iconPath) {
			const image = this.element.ownerDocument.createElement('img');
			image.className = 'ash-icon-label-image';
			image.alt = '';
			image.src = iconPath.toString();
			this.iconElement.append(image);
		} else if (icon) appendIcon(icon, this.iconElement);
		else renderIcon?.(this.iconElement);
	}

	clear(): void {
		this.setLabel('');
	}

	private renderName(
		label: string | readonly string[],
		supportIcons: boolean,
		matches: readonly IMatch[] | undefined,
		separator: string,
		domId: string | undefined,
		escapeNewLines: boolean,
	): void {
		// Buttons frequently publish the same plain label as their state changes.
		// Reuse only an unadorned segment, never a highlighted or multi-part name.
		const segment = this.labelElement.firstElementChild;
		if (typeof label === 'string' && !supportIcons && !escapeNewLines && !matches?.length && !domId
			&& !this.labelElement.id && !this.labelElement.classList.contains('multiple')
			&& this.labelElement.childNodes.length === 1 && segment?.className === 'ash-icon-label-segment'
			&& !segment.childElementCount && segment.textContent === label) return;
		this.labelElement.replaceChildren();
		const labels = typeof label === 'string' ? [label] : label ?? [''];
		this.labelElement.classList.toggle('multiple', typeof label !== 'string');
		if (typeof label === 'string' && domId) this.labelElement.id = domId;
		else this.labelElement.removeAttribute('id');
		let offset = 0;
		for (let index = 0; index < labels.length; index += 1) {
			const value = labels[index] ?? '';
			const segment = h(this.element.ownerDocument, 'span');
			segment.className = 'ash-icon-label-segment';
			if (domId && labels.length > 1) {
				segment.id = `${domId}_${index}`;
				segment.dataset.iconLabelCount = String(labels.length);
				segment.dataset.iconLabelIndex = String(index);
				segment.setAttribute('role', 'treeitem');
			}
			const segmentMatches = matches?.flatMap(match => {
				const start = Math.max(offset, match.start);
				const end = Math.min(offset + value.length, match.end);
				return start < end ? [{ start: start - offset, end: end - offset }] : [];
			});
			HighlightedLabel.render(segment, value, segmentMatches, escapeNewLines, supportIcons);
			this.labelElement.append(segment);
			offset += value.length;
			if (index < labels.length - 1) {
				const separatorElement = h(this.element.ownerDocument, 'span');
				separatorElement.className = 'ash-icon-label-separator';
				separatorElement.textContent = separator;
				this.labelElement.append(separatorElement);
				offset += separator.length;
			}
		}
	}


	private renderSuffix(suffix: string | undefined): void {
		if (suffix !== undefined || this.suffixElement) {
			const element = this.suffixElement ??= this.createSuffixElement();
			element.textContent = suffix ?? '';
			element.hidden = !suffix;
		}
	}

	private renderSuffixIcon(icon: Icon | undefined): void {
		if (!icon && !this.suffixIconElement) return;
		const element = this.suffixIconElement ??= h(this.element.ownerDocument, 'span');
		element.className = 'ash-icon-label-suffix-icon';
		element.setAttribute('aria-hidden', 'true');
		element.hidden = !icon;
		this.element.append(element);
		// Retain mounted icons so theme changes can update their artwork in place.
		if (this.suffixIconId !== icon?.id) {
			element.replaceChildren();
			if (icon) appendIcon(icon, element);
			this.suffixIconId = icon?.id;
		}
	}


	private createSuffixElement(): HTMLSpanElement {
		const element = h(this.element.ownerDocument, 'span');
		element.className = 'ash-icon-label-suffix';
		this.element.append(element);
		return element;
	}

	private updateClasses(options: IconLabelValueOptions | undefined): void {
		for (const className of this.appliedClasses) this.element.classList.remove(className);
		const classes = [
			...(options?.extraClasses ?? []),
			...(options?.bold ? ['bold'] : []),
			...(options?.italic ? ['italic'] : []),
			...(options?.strikethrough ? ['strikethrough'] : []),
		];
		this.appliedClasses = classes;
		this.element.classList.add(...classes);
	}

	private setHover(
		slot: MutableDisposable<IManagedHover>,
		target: HTMLElement,
		content: HoverContent,
	): void {
		slot.clear();
		target.removeAttribute('title');
		if (content === undefined || content === '') return;
		slot.value = getHoverDelegate().setupHover({ target, content });
	}
}
