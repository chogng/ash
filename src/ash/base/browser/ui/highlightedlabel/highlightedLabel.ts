import { Disposable, MutableDisposable, toDisposable } from '../../../common/lifecycle.js';
import { structuralEquals } from '../../../common/equals.js';
import { h } from '../../dom.js';
import type { HoverContent } from '../hover/hover.js';
import { getHoverDelegate, type IHoverDelegate, type IManagedHover } from '../hover/hoverDelegate.js';
import { renderLabelWithIcons } from '../iconlabel/iconLabels.js';
import type { IMatch } from '../../../common/filters.js';

export interface IHighlight extends IMatch {
	readonly extraClasses?: readonly string[];
}

export interface IHighlightedLabelOptions {
	readonly hoverDelegate?: IHoverDelegate;
}

/** A reusable label with UTF-16 match ranges and an optional managed hover. */
export class HighlightedLabel extends Disposable {
	readonly element: HTMLSpanElement;
	private readonly hover = this._register(new MutableDisposable<IManagedHover>());
	private lastRender?: { text: string; highlights?: readonly IHighlight[]; escapeNewLines: boolean; supportIcons: boolean; };

	constructor(container: HTMLElement, private readonly options?: IHighlightedLabelOptions) {
		super();
		this.element = h(container.ownerDocument, 'span', { className: 'ash-highlighted-label' });
		container.append(this.element);
		this._register(toDisposable(() => this.element.remove()));
	}

	set(text: string | undefined, highlights?: readonly IHighlight[], title?: HoverContent, escapeNewLines = false, supportIcons = false): void {
		const previous = this.lastRender;
		text ??= '';
		if (!previous || previous.text !== text || previous.supportIcons !== supportIcons || previous.escapeNewLines !== escapeNewLines || !structuralEquals(previous.highlights, highlights)) {
			HighlightedLabel.render(this.element, text, highlights, escapeNewLines, supportIcons);
			this.lastRender = { text, highlights, escapeNewLines, supportIcons };
		}
		if (!title) this.hover.clear();
		else if (this.hover.value) this.hover.value.update(title);
		else this.hover.value = (this.options?.hoverDelegate ?? getHoverDelegate()).setupHover({ target: this.element, content: title });
	}

	/** Render into an existing segment when the caller owns its DOM and hover. */
	static render(container: HTMLElement, text: string, highlights?: readonly IHighlight[], escapeNewLines = false, supportIcons = false): void {
		if (escapeNewLines && /[\r\n]/u.test(text)) {
			highlights = highlights?.map(match => ({ ...match }));
			text = HighlightedLabel.escapeNewLines(text, highlights);
		}
		if (supportIcons) renderLabelWithIcons(container, text, highlights?.length ? {
			renderText: (run, offset) => appendHighlightedText(container, run, offset, highlights),
			isIconHighlighted: (start, end) => highlights.some(match => match.start < end && match.end > start),
		} : undefined);
		else if (!highlights?.length) container.textContent = text;
		else {
			container.replaceChildren();
			appendHighlightedText(container, text, 0, highlights);
		}
	}

	/** Adjust offsets in place for every CRLF collapsed into a single glyph. */
	static escapeNewLines(text: string, highlights: readonly IHighlight[] = []): string {
		let removed = 0;
		return text.replace(/\r\n|[\r\n]/gu, (newline, index: number) => {
			if (newline.length === 2) {
				const offset = index - removed++;
				for (const match of highlights) {
					if (match.start > offset) match.start--;
					if (match.end > offset) match.end--;
				}
			}
			return '↵';
		});
	}
}

/** Append the part of each source range that falls inside this text run. */
function appendHighlightedText(container: HTMLElement, text: string, offset: number, matches: readonly IHighlight[] | undefined): void {
	let cursor = 0;
	for (const match of matches ?? []) {
		const start = Math.max(cursor, match.start - offset);
		const end = Math.min(text.length, match.end - offset);
		if (end <= start) continue;
		if (start > cursor) container.append(text.slice(cursor, start));
		const span = h(container.ownerDocument, 'span', { className: 'ash-icon-label-highlight' });
		if (match.extraClasses) span.classList.add(...match.extraClasses);
		span.textContent = text.slice(start, end);
		container.append(span);
		cursor = end;
	}
	if (cursor < text.length) container.append(text.slice(cursor));
}
