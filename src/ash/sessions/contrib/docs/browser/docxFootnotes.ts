import { attr, child, children } from './docxDocument.js';
import { type DocxPackage, word } from './docxPackage.js';
import { relatedPart } from './docxStyles.js';

function label(value: number, format: string | undefined): string {
	if (format === 'lowerLetter' || format === 'upperLetter') {
		const letter = String.fromCharCode((value - 1) % 26 + 65).repeat(Math.ceil(value / 26));
		return format === 'lowerLetter' ? letter.toLowerCase() : letter;
	}
	if ((format === 'lowerRoman' || format === 'upperRoman') && value < 4000) {
		let result = '';
		for (const [n, symbol] of [[1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']] as const) {
			while (value >= n) { result += symbol; value -= n; }
		}
		return format === 'lowerRoman' ? result.toLowerCase() : result;
	}
	return String(value);
}

/** Reference ids address the package part. Visible numbers follow reference order, regardless of id. */
export class DocxFootnotes {
	private readonly notes = new Map<string, Element>();
	private readonly labels = new Map<string, string>();
	private readonly rendered = new Map<string, HTMLElement>();
	private readonly areas = new WeakMap<HTMLElement, HTMLElement>();

	constructor(pkg: DocxPackage, private readonly blocks: (node: Element) => HTMLElement[]) {
		for (const note of children(relatedPart(pkg, 'footnotes'), 'footnote')) {
			const id = attr(note, 'id');
			if (id && (attr(note, 'type') ?? 'normal') === 'normal') this.notes.set(id, note);
		}
		const settings = child(relatedPart(pkg, 'settings'), 'footnotePr');
		const section = child(child(pkg.body, 'sectPr'), 'footnotePr');
		const format = attr(child(section, 'numFmt') ?? child(settings, 'numFmt'));
		const start = Number(attr(child(section, 'numStart') ?? child(settings, 'numStart')));
		let number = Number.isInteger(start) && start > 0 && start <= 32767 ? start : 1;
		for (const ref of pkg.body.getElementsByTagNameNS(word, 'footnoteReference')) {
			const id = attr(ref, 'id');
			if (id && !this.labels.has(id)) this.labels.set(id, label(number++, format));
		}
	}

	mark(item: Element, span: HTMLElement): boolean {
		const reference = item.localName === 'footnoteReference';
		let target: Element | undefined = item;
		if (!reference) {
			while (target && target.localName !== 'footnote') target = target.parentElement ?? undefined;
		}
		const id = attr(target, 'id');
		if (!id || !this.labels.has(id)) return false;
		if (reference) span.dataset.note = id;
		span.textContent = this.labels.get(id)!;
		span.style.verticalAlign = 'super';
		span.style.fontSize = 'smaller';
		span.style.lineHeight = '0';
		return this.notes.has(id);
	}

	/** Reconcile after both placement and eviction. A split table can move a reference between pages. */
	sync(page: HTMLElement): void {
		if (!this.labels.size) return;
		const ids = new Set(Array.from(page.querySelectorAll<HTMLElement>('.ash-docx-body [data-note]'), span => span.dataset.note!));
		let area = this.areas.get(page);
		if (!ids.size) {
			area?.remove();
			this.areas.delete(page);
			return;
		}
		if (!area) {
			area = page.ownerDocument.createElement('aside');
			area.className = 'ash-docx-footnotes';
			area.setAttribute('role', 'doc-endnotes');
			Object.assign(area.style, { left: page.style.paddingLeft, right: page.style.paddingRight, bottom: page.style.paddingBottom });
			page.append(area);
			this.areas.set(page, area);
		}
		area.replaceChildren();
		for (const id of ids) {
			const source = this.notes.get(id);
			if (!source) continue;
			let entry = this.rendered.get(id);
			if (!entry) {
				entry = page.ownerDocument.createElement('div');
				entry.setAttribute('role', 'doc-footnote');
				for (const node of source.children) entry.append(...this.blocks(node));
				this.rendered.set(id, entry);
			}
			area.append(entry.cloneNode(true));
		}
	}

	top(page: HTMLElement): number {
		return this.areas.get(page)?.getBoundingClientRect().top ?? Infinity;
	}
}
