import { localize } from '../../../../nls.js';
import { attr, child, children, type DocxDocument, type WordParagraph } from './docxDocument.js';
import { office, word } from './docxPackage.js';
import { DocxDrawings } from './docxDrawing.js';
import { DocxFootnotes } from './docxFootnotes.js';
import { equation, math } from './docxMath.js';
import { renderTable, splitTable } from './docxTable.js';
import { DocxStyles, enabled, relatedPart, twips } from './docxStyles.js';

const compatibility = 'http://schemas.openxmlformats.org/markup-compatibility/2006';

interface Section {
	readonly blocks: Element[];
	readonly properties?: Element;
}

function sections(body: Element): Section[] {
	const result: Section[] = [];
	let blocks: Element[] = [];
	for (const element of body.children) {
		if (element.localName === 'sectPr') continue;
		blocks.push(element);
		const properties = child(child(element, 'pPr'), 'sectPr');
		if (properties) {
			result.push({ blocks, properties });
			blocks = [];
		}
	}
	result.push({ blocks, properties: child(body, 'sectPr') });
	return result;
}

function metric(node: Element | undefined, name: string, fallback: number, min: number, max: number): number {
	return Math.min(max, Math.max(min, twips(attr(node, name), fallback)));
}

/** Each column is a real flow area, so page breaks, footnotes and table fragments share the same geometry. */
function columns(body: HTMLElement, spec: Element | undefined, width: number): HTMLElement[] {
	const explicit = children(spec, 'col');
	const requested = Number(attr(spec, 'num') ?? (explicit.length || 1));
	const count = Number.isInteger(requested) ? Math.min(45, Math.max(1, requested)) : 1;
	if (count === 1) return [body];
	const gap = metric(spec, 'space', 48, 0, width / (count - 1) * 0.8);
	const custom = explicit.length === count && !['1', 'true'].includes(attr(spec, 'equalWidth') ?? '0');
	const sizes = Array.from({ length: count }, (_, index) => custom ? metric(explicit[index], 'w', 1, 1, width) : 1);
	const gaps = sizes.map((_, i) => i + 1 === count ? 0 : custom ? metric(explicit[i], 'space', gap, 0, width / (count - 1) * 0.8) : gap);
	const free = width - gaps.reduce((a, b) => a + b, 0);
	const total = sizes.reduce((a, b) => a + b, 0);
	body.classList.add('ash-docx-columns');
	const result = sizes.map((size, i) => {
		const column = body.ownerDocument.createElement('div');
		column.className = 'ash-docx-column';
		column.style.width = size * free / total + 'px';
		column.style.marginRight = gaps[i] + 'px';
		if (i + 1 < count && ['1', 'true'].includes(attr(spec, 'sep') ?? '')) {
			column.style.setProperty('--ash-docx-rule-offset', -gaps[i] / 2 + 'px');
			column.classList.add('ash-docx-column-rule');
		}
		body.append(column);
		return column;
	});
	return result;
}

function usedHeight(body: HTMLElement): number {
	const areas = body.classList.contains('ash-docx-columns') ? Array.from(body.children) : [body];
	const top = body.getBoundingClientRect().top;
	const scale = body.getBoundingClientRect().width / body.offsetWidth || 1;
	return Math.max(...areas.map(area => ((area.lastElementChild?.getBoundingClientRect().bottom ?? top) - top) / scale));
}

/** Before a continuous section, equal-width text columns share the remaining lines.
 * Keep explicit breaks, unequal columns and positioned objects in their measured frames.
 */
function balanceText(body: HTMLElement, areas: HTMLElement[]): void {
	const first = areas[0];
	if (areas.some(area => area.style.width !== first.style.width)
		|| areas[0] !== body.firstElementChild || body.querySelector('table, [data-break], [data-start], [data-note], .ash-docx-anchor')) return;
	const balanced = body.ownerDocument.createElement('div');
	balanced.className = 'ash-docx-balanced';
	balanced.style.columnCount = String(areas.length);
	balanced.style.columnGap = first.style.marginRight;
	if (first.classList.contains('ash-docx-column-rule')) balanced.style.columnRule = '1px solid currentColor';
	const blocks = areas.map(area => Array.from(area.children));
	for (const column of blocks) balanced.append(...column);
	body.classList.remove('ash-docx-columns');
	body.replaceChildren(balanced);
	if (balanced.offsetHeight <= body.offsetHeight) return;
	body.classList.add('ash-docx-columns');
	body.replaceChildren(...areas);
	areas.forEach((area, i) => area.append(...blocks[i]));
}

/** Split at the first line crossing the content box, retaining the styled runs on both pages. */
function splitParagraph(block: HTMLElement, bottom: number): HTMLElement | undefined {
	const doc = block.ownerDocument;
	const walker = doc.createTreeWalker(block, 4);
	const range = doc.createRange();
	let count = 0;
	for (let node = walker.nextNode(); node; node = walker.nextNode()) {
		const length = node.textContent?.length ?? 0;
		range.selectNodeContents(node);
		if (!length || range.getBoundingClientRect().bottom <= bottom + 0.5) { count += length; continue; }
		let low = 0, high = length;
		while (low < high) {
			const middle = (low + high) >>> 1;
			range.setStart(node, middle);
			range.setEnd(node, middle + 1);
			if (range.getBoundingClientRect().bottom > bottom + 0.5) high = middle;
			else low = middle + 1;
		}
		if (count + low === 0 || count + low >= (block.textContent?.length ?? 0)) return;
		const tail = block.cloneNode(false) as HTMLElement;
		range.selectNodeContents(block);
		range.setStart(node, low);
		tail.append(range.extractContents());
		tail.dataset.start = String(Number(block.dataset.start ?? 0) + count + low);
		tail.style.textIndent = '0';
		tail.style.marginTop = '0';
		delete tail.dataset.marker;
		block.style.marginBottom = '0';
		return tail;
	}
	return undefined;
}

/** Page geometry is in CSS pixels at 96 dpi. Only trusted DOM nodes are painted, never package HTML. */
export class DocxLayout {
	private readonly owner: Document;
	private readonly styles: DocxStyles;
	private readonly drawings: DocxDrawings;
	private readonly footnotes: DocxFootnotes;
	private readonly indices = new Map<Element, number>();
	private readonly paragraphs: WordParagraph[];
	private readonly stories = new Map<string, Element>();
	private readonly evenAndOdd: boolean;
	private readonly pages: HTMLElement[] = [];
	private approximate = false;
	private linePitch = 0;

	constructor(private readonly host: HTMLElement, private readonly model: DocxDocument, private readonly readonly: boolean) {
		this.owner = host.ownerDocument;
		this.styles = new DocxStyles(model.pkg);
		this.drawings = new DocxDrawings(model, this.styles);
		this.footnotes = new DocxFootnotes(model.pkg, node => this.blocks(node));
		this.evenAndOdd = enabled(child(relatedPart(model.pkg, 'settings'), 'evenAndOddHeaders'));
		this.paragraphs = model.paragraphs;
		this.paragraphs.forEach((p, index) => this.indices.set(p.node, index));
	}

	render(): { pages: number; approximate: boolean; } {
		this.host.replaceChildren();
		const parts = sections(this.model.pkg.body);
		for (const [index, section] of parts.entries()) {
			this.flow(section, attr(child(parts[index + 1]?.properties, 'type')) === 'continuous');
		}
		for (const field of this.host.querySelectorAll('[data-page-count]')) field.textContent = String(this.pages.length);
		return { pages: this.pages.length, approximate: this.approximate };
	}

	private flow(section: Section, balance: boolean): void {
		const grid = child(section.properties, 'docGrid');
		this.linePitch = ['lines', 'linesAndChars', 'snapToChars'].includes(attr(grid, 'type') ?? '') ? twips(attr(grid, 'linePitch')) : 0;
		const size = child(section.properties, 'pgSz');
		const margins = child(section.properties, 'pgMar');
		const width = metric(size, 'w', 816, 96, 2400);
		const height = metric(size, 'h', 1056, 96, 3200);
		const left = metric(margins, 'left', 96, 0, width * 0.45);
		const right = metric(margins, 'right', 96, 0, width * 0.45);
		const top = metric(margins, 'top', 96, 0, height * 0.45);
		const bottom = metric(margins, 'bottom', 96, 0, height * 0.45);
		const first = this.pages.length;
		for (const kind of ['header', 'footer']) {
			for (const ref of children(section.properties, kind + 'Reference')) {
				const relation = this.model.pkg.rels.get(ref.getAttributeNS(office, 'id') ?? '');
				if (!relation || relation.external || relation.type !== office + '/' + kind) continue;
				this.stories.set(kind + attr(ref, 'type'), this.model.pkg.parse(relation.target).documentElement);
			}
		}
		const newPage = () => {
			if (this.pages.length >= 512) throw new RangeError(localize({ bundle: 'ash.docs', key: 'docxPageLimit' }, 'This document exceeds the 512-page preview limit.'));
			const page = this.owner.createElement('section');
			page.className = 'ash-docx-page';
			Object.assign(page.style, { width: width + 'px', height: height + 'px', padding: [top, right, bottom, left].join('px ') + 'px' });
			this.host.append(page);
			const title = this.pages.length === first && enabled(child(section.properties, 'titlePg'));
			this.pages.push(page);
			page.setAttribute('aria-label', localize({ bundle: 'ash.docs', key: 'docxPage' }, 'Page {0}', this.pages.length));
			for (const kind of ['header', 'footer']) {
				const story = this.stories.get(kind + (title ? 'first' : this.evenAndOdd && this.pages.length % 2 === 0 ? 'even' : 'default'));
				if (!story) continue;
				const box = this.owner.createElement(kind);
				box.style.left = left + 'px';
				box.style.right = right + 'px';
				box.style[kind === 'header' ? 'top' : 'bottom'] = metric(margins, kind, 48, 0, height / 2) + 'px';
				for (const node of story.children) box.append(...this.blocks(node));
				// A positioned page-number frame is anchored to an empty paragraph, not a second line.
				if (box.childElementCount === 2 && !box.lastElementChild?.hasChildNodes() && child(child(story.firstElementChild ?? undefined, 'pPr'), 'framePr')) {
					box.lastElementChild?.remove();
				}
				page.append(box);
				this.drawings.place(box);
			}
			const area = this.owner.createElement('div');
			area.className = 'ash-docx-body';
			page.append(area);
			return area;
		};
		const previous = this.pages.at(-1);
		const previousBody = previous?.querySelector<HTMLElement>('.ash-docx-body:last-of-type');
		const type = attr(child(section.properties, 'type'));
		const continuous = type === 'continuous' && previous && previousBody
			&& previous.style.width === width + 'px' && previous.style.height === height + 'px';
		const createAreas = (body: HTMLElement) => {
			const areas = columns(body, child(section.properties, 'cols'), width - left - right);
			return enabled(child(section.properties, 'bidi')) ? areas.reverse() : areas;
		};
		let body: HTMLElement;
		if (continuous) {
			const occupied = usedHeight(previousBody);
			const available = previousBody.offsetHeight - occupied;
			if (available > 16) {
				previousBody.style.height = occupied + 'px';
				body = this.owner.createElement('div');
				body.className = 'ash-docx-body';
				body.style.height = available + 'px';
				previous.append(body);
			} else body = newPage();
		} else body = newPage();

		let areas = createAreas(body);
		let columnIndex = 0;
		let area = areas[0];
		const page = () => body.parentElement!;
		const advance = (forcePage = false) => {
			if (forcePage || columnIndex + 1 === areas.length) {
				body = newPage();
				areas = createAreas(body);
				columnIndex = 0;
			} else columnIndex++;
			area = areas[columnIndex];
		};
		const limit = () => Math.min(area.getBoundingClientRect().bottom, this.footnotes.top(page()));
		const overflows = (block: HTMLElement) => block.getBoundingClientRect().bottom > limit() + 0.5;
		const place = (block: HTMLElement) => {
			if (!area.childElementCount && block.tagName === 'P' && this.pages.length > 1 && this.linePitch > 0 && block.style.marginTop) {
				const before = parseFloat(block.style.marginTop);
				block.style.marginTop = Math.floor(before / this.linePitch) * this.linePitch + 'px';
			}
			area.append(block);
			this.drawings.place(block);
			if (block.querySelector('[data-note]')) this.footnotes.sync(page());
		};
		for (const node of section.blocks) {
			for (let block of this.blocks(node)) {
				if (block.hasAttribute('data-break') && (area.childElementCount || columnIndex > 0 || block.hasAttribute('data-explicit'))) {
					advance(block.dataset.break !== 'column');
				}
				if (block.hasAttribute('data-explicit') && !block.hasChildNodes()) continue;
				place(block);
				if (block.hasAttribute('data-column-end') && overflows(block)) {
					block.remove();
					continue;
				}
				// If a new note intrudes on a filled earlier column, keep that column intact
				// and put the reference and its note together on the next sheet.
				if (block.querySelector('[data-note]') && areas.slice(0, columnIndex).some(a => a.lastElementChild && overflows(a.lastElementChild as HTMLElement))) {
					block.remove();
					this.footnotes.sync(page());
					advance(true);
					place(block);
				}
				let moved = false;
				while (overflows(block)) {
					const boundary = limit();
					const tail = block.tagName === 'P' && block.hasAttribute('data-splittable') && !block.hasAttribute('data-keep')
						? splitParagraph(block, boundary) : block.tagName === 'TABLE'
							? splitTable(block as HTMLTableElement, boundary, splitParagraph) : undefined;
					if (tail) {
						if (tail.querySelector('[data-note]')) this.footnotes.sync(page());
						advance();
						place(tail);
						block = tail;
						moved = false;
						continue;
					}
					if (!moved && (area.childElementCount > 1 || body.previousElementSibling?.classList.contains('ash-docx-body'))) {
						const prior = block.previousElementSibling as HTMLElement | null;
						const keep = prior?.hasAttribute('data-keep-next') && prior.previousElementSibling ? prior : undefined;
						keep?.remove();
						block.remove();
						this.footnotes.sync(page());
						advance();
						if (keep) place(keep);
						place(block);
						moved = true;
						continue;
					}
					// Preserve an indivisible object taller than a page without clipping it or retrying forever.
					this.approximate = true;
					page().style.height = 'auto';
					page().style.minHeight = height + 'px';
					body.style.height = 'auto';
					area.style.height = 'auto';
					const notes = page().querySelector<HTMLElement>('.ash-docx-footnotes');
					if (notes) {
						notes.style.position = 'static';
						notes.style.width = '100%';
					}
					break;
				}
			}
		}
		if (areas.length > 1) {
			const used = usedHeight(body);
			if (used > 0) body.style.setProperty('--ash-docx-rule-height', used + 'px');
			if (balance) balanceText(body, areas);
		}
	}

	private blocks(node: Element): HTMLElement[] {
		if (node.namespaceURI === word && node.localName === 'p') return this.paragraph(node);
		if (node.namespaceURI === word && node.localName === 'tbl') return [renderTable(this.owner, node, this.styles, entry => this.blocks(entry))];
		this.approximate = true;
		const content = child(node, 'sdtContent');
		return content ? Array.from(content.children).flatMap(item => this.blocks(item)) : [];
	}

	private paragraph(node: Element): HTMLElement[] {
		const index = this.indices.get(node);
		const paragraph = this.owner.createElement('p');
		this.styles.paragraph(paragraph, node, index === undefined ? 0 : this.linePitch);
		if (index !== undefined && this.paragraphs[index].editable) {
			paragraph.dataset.index = String(index);
			paragraph.dataset.splittable = '';
			if (!this.readonly) {
				paragraph.contentEditable = 'plaintext-only';
				paragraph.setAttribute('role', 'textbox');
				paragraph.setAttribute('aria-label', localize({ bundle: 'ash.docs', key: 'docxParagraph' }, 'Paragraph {0}', index + 1));
			}
		} else if (index !== undefined) this.approximate = true;
		const parts: HTMLElement[] = [paragraph];
		let field = '';
		const draw = (drawing: Element) => {
			const span = this.owner.createElement('span');
			if (!this.drawings.paint(drawing, span, p => this.paragraph(p))) { this.approximate = true; return; }
			if (span.classList.contains('ash-docx-anchor')) parts.at(-1)!.prepend(span);
			else parts.at(-1)!.append(span);
		};
		const paint = (container: Element) => {
			for (const element of container.children) {
				if (element.namespaceURI === math) {
					parts.at(-1)!.append(equation(this.owner, element));
					continue;
				}
				if (element.namespaceURI !== word) { this.approximate = true; continue; }
				if (element.localName === 'fldSimple') field = attr(element, 'instr') ?? '';
				if (['hyperlink', 'ins', 'fldSimple', 'smartTag', 'sdt', 'sdtContent', 'moveTo'].includes(element.localName)) {
					paint(element);
					continue;
				}
				if (element.localName !== 'r') continue;
				for (const item of element.children) {
					if (item.namespaceURI === compatibility && item.localName === 'AlternateContent') {
						const choice = item.getElementsByTagNameNS(word, 'drawing')[0];
						if (choice) draw(choice);
						else this.approximate = true;
						continue;
					}
					if (item.namespaceURI !== word || item.localName === 'rPr') continue;
					if (item.localName === 'instrText') { field = item.textContent ?? ''; continue; }
					if (item.localName === 'fldChar') {
						if (attr(item, 'fldCharType') === 'end') field = '';
						continue;
					}
					if (item.localName === 'br' && ['page', 'column'].includes(attr(item, 'type') ?? '')) {
						const tail = paragraph.cloneNode(false) as HTMLElement;
						tail.dataset.break = attr(item, 'type');
						tail.dataset.explicit = '';
						tail.style.marginTop = '0';
						const head = parts.at(-1)!;
						if (!head.hasChildNodes() && !head.hasAttribute('data-explicit')) {
							// A leading column break occupies a line in the preceding column,
							// including its style's font metrics but no new paragraph spacing.
							if (tail.dataset.break === 'column') {
								head.dataset.columnEnd = '';
								head.style.marginBlock = '0';
								delete head.dataset.marker;
							} else parts.pop();
						}
						delete tail.dataset.marker;
						parts.push(tail);
						continue;
					}
					const span = this.owner.createElement('span');
					this.styles.run(span, element);
					switch (item.localName) {
						case 't':
							if (/^\s*PAGE\b/i.test(field)) span.textContent = String(this.pages.length);
							else if (/^\s*NUMPAGES\b/i.test(field)) span.dataset.pageCount = '';
							else span.textContent = item.textContent;
							field = '';
							break;
						case 'tab': span.textContent = '\t'; break;
						case 'br': case 'cr': span.append(this.owner.createElement('br')); break;
						case 'drawing': draw(item); continue;
						case 'footnoteReference': case 'footnoteRef':
							if (!this.footnotes.mark(item, span)) this.approximate = true;
							break;
						case 'lastRenderedPageBreak': continue;
						default: this.approximate = true; continue;
					}
					parts.at(-1)!.append(span);
				}
			}
		};
		paint(node);
		return parts;
	}
}
