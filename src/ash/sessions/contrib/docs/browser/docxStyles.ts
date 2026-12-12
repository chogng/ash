import { attr, child, children } from './docxDocument.js';
import { drawing, office, type DocxPackage } from './docxPackage.js';

/** Word page dimensions and paragraph distances use twentieths of a point. */
export function twips(value: string | undefined, fallback = 0): number {
	const number = Number(value);
	return Number.isFinite(number) && Math.abs(number) < 100000 ? number / 15 : fallback;
}

export function enabled(element: Element | undefined): boolean {
	return !!element && !['0', 'false', 'off', 'none'].includes(attr(element) ?? '');
}

export function color(value: string | undefined): string | undefined {
	return value && /^[0-9a-f]{6}$/i.test(value) ? '#' + value : undefined;
}

export function relatedPart(pkg: DocxPackage, type: string): Element | undefined {
	const part = [...pkg.rels.values()].find(rel => !rel.external && rel.type === office + '/' + type);
	return part ? pkg.parse(part.target).documentElement : undefined;
}

function runStyle(target: HTMLElement, properties: Element | undefined, theme: ReadonlyMap<string, string>): void {
	if (!properties) return;
	const style = target.style;
	const size = Number(attr(child(properties, 'sz'))) / 2;
	if (size >= 1 && size <= 400) style.fontSize = size + 'pt';
	const fonts = child(properties, 'rFonts');
	const families = ['ascii', 'hAnsi', 'eastAsia'].map(key =>
		theme.get(attr(fonts, key + 'Theme') ?? '') ?? attr(fonts, key));
	const names = [...new Set(families)].filter((name): name is string => !!name && /^[\p{L}\p{N} ._-]{1,80}$/u.test(name));
	if (names.length) style.fontFamily = names.map(name => '"' + name + '"').join(', ') + ', serif';
	if (child(properties, 'b')) style.fontWeight = enabled(child(properties, 'b')) ? 'bold' : 'normal';
	if (child(properties, 'i')) style.fontStyle = enabled(child(properties, 'i')) ? 'italic' : 'normal';
	if (enabled(child(properties, 'u'))) style.textDecoration = 'underline';
	if (enabled(child(properties, 'strike'))) style.textDecoration = 'line-through';
	const ink = color(attr(child(properties, 'color')));
	if (ink) style.color = ink;
	const highlight = attr(child(properties, 'highlight'));
	if (highlight && /^[a-z]+$/i.test(highlight)) style.backgroundColor = highlight;
	const align = attr(child(properties, 'vertAlign'));
	if (align === 'superscript' || align === 'subscript') {
		style.verticalAlign = align === 'superscript' ? 'super' : 'sub';
		style.fontSize = 'smaller';
	}
	if (enabled(child(properties, 'vanish'))) target.hidden = true;
}

function paragraphStyle(target: HTMLElement, properties: Element): void {
	const style = target.style;
	const alignment = attr(child(properties, 'jc')) ?? attr(child(properties, 'framePr'), 'xAlign');
	if (alignment) style.textAlign = alignment === 'both' || alignment === 'distribute' ? 'justify' : alignment;
	const indent = child(properties, 'ind');
	if (indent) {
		style.marginLeft = twips(attr(indent, 'left') ?? attr(indent, 'start')) + 'px';
		style.marginRight = twips(attr(indent, 'right') ?? attr(indent, 'end')) + 'px';
		style.textIndent = (twips(attr(indent, 'firstLine')) - twips(attr(indent, 'hanging'))) + 'px';
	}
	const spacing = child(properties, 'spacing');
	if (spacing) {
		if (attr(spacing, 'before')) style.marginTop = twips(attr(spacing, 'before')) + 'px';
		if (attr(spacing, 'after')) style.marginBottom = twips(attr(spacing, 'after')) + 'px';
		const line = attr(spacing, 'line');
		const rule = attr(spacing, 'lineRule');
		if (line) style.lineHeight = rule === 'exact' || rule === 'atLeast' ? twips(line) + 'px' : String(1.15 * Number(line) / 240);
	}
	if (child(properties, 'pageBreakBefore')) target.toggleAttribute('data-break', enabled(child(properties, 'pageBreakBefore')));
	if (child(properties, 'keepLines')) target.toggleAttribute('data-keep', enabled(child(properties, 'keepLines')));
	if (child(properties, 'keepNext')) target.toggleAttribute('data-keep-next', enabled(child(properties, 'keepNext')));
	if (enabled(child(properties, 'bidi'))) target.dir = 'rtl';
}

/** Resolve defaults, inherited named styles and direct formatting in document order. */
export class DocxStyles {
	private readonly theme = new Map<string, string>();
	private readonly colors = new Map<string, string>();
	private readonly styles = new Map<string, Element>();
	private readonly lists = new Map<string, Element>();
	private readonly counts = new Map<string, number[]>();
	private readonly defaults: Element | undefined;
	private defaultParagraph: string | undefined;

	constructor(pkg: DocxPackage) {
		const theme = relatedPart(pkg, 'theme');
		const palette = theme?.getElementsByTagNameNS(drawing, 'clrScheme')[0];
		for (const item of palette?.children ?? []) {
			const swatch = item.firstElementChild;
			const ink = color(swatch?.getAttribute('lastClr') ?? swatch?.getAttribute('val') ?? '');
			if (ink) this.colors.set(item.localName, ink);
		}
		for (const family of ['major', 'minor']) {
			const group = theme?.getElementsByTagNameNS(drawing, family + 'Font')[0];
			if (!group) continue;
			const latin = group.getElementsByTagNameNS(drawing, 'latin')[0]?.getAttribute('typeface');
			const eastAsian = group.getElementsByTagNameNS(drawing, 'ea')[0]?.getAttribute('typeface')
				|| Array.from(group.getElementsByTagNameNS(drawing, 'font')).find(font => font.getAttribute('script') === 'Hans')?.getAttribute('typeface');
			if (latin) this.theme.set(family + 'HAnsi', latin);
			if (eastAsian) this.theme.set(family + 'EastAsia', eastAsian);
		}
		const styles = relatedPart(pkg, 'styles');
		this.defaults = child(styles, 'docDefaults');
		for (const style of children(styles, 'style')) {
			const id = attr(style, 'styleId');
			if (!id) continue;
			this.styles.set(id, style);
			if (attr(style, 'type') === 'paragraph' && attr(style, 'default') === '1') this.defaultParagraph = id;
		}
		const numbering = relatedPart(pkg, 'numbering');
		const definitions = new Map(children(numbering, 'abstractNum').map(n => [attr(n, 'abstractNumId'), n]));
		for (const num of children(numbering, 'num')) {
			const definition = definitions.get(attr(child(num, 'abstractNumId')));
			const id = attr(num, 'numId');
			if (definition && id) this.lists.set(id, definition);
		}
	}

	schemeColor(key: string | null | undefined): string | undefined {
		return key ? this.colors.get(key) : undefined;
	}

	chain(id: string | undefined): Element[] {
		const result: Element[] = [];
		while (id && result.length < 32) {
			const style = this.styles.get(id);
			if (!style || result.includes(style)) break;
			result.unshift(style);
			id = attr(child(style, 'basedOn'));
		}
		return result;
	}

	paragraph(target: HTMLElement, node: Element, pitch: number): void {
		const direct = child(node, 'pPr');
		const styles = this.chain(attr(child(direct, 'pStyle')) ?? this.defaultParagraph);
		runStyle(target, child(child(this.defaults, 'rPrDefault'), 'rPr'), this.theme);
		for (const style of styles) runStyle(target, child(style, 'rPr'), this.theme);
		const properties = [child(child(this.defaults, 'pPrDefault'), 'pPr'), ...styles.map(style => child(style, 'pPr')), direct];
		let numbering: Element | undefined;
		let snap = pitch > 0;
		for (const entry of properties) {
			if (entry) paragraphStyle(target, entry);
			numbering = child(entry, 'numPr') ?? numbering;
			if (child(entry, 'snapToGrid')) snap = enabled(child(entry, 'snapToGrid'));
		}
		// Multiple spacing scales the baseline grid too. A larger font can require
		// additional intervals. An exact (length-valued) line height wins over the grid.
		const line = Number(target.style.lineHeight || 1.15);
		if (snap && pitch > 0 && Number.isFinite(line) && line > 0) {
			const interval = 'round(up, ' + line + 'em, ' + pitch + 'px)';
			target.style.lineHeight = 'max(' + interval + ', ' + (pitch * line / 1.15) + 'px)';
		}
		if (!numbering) return;
		const id = attr(child(numbering, 'numId')) ?? '';
		const level = Number(attr(child(numbering, 'ilvl')) ?? 0);
		if (!Number.isInteger(level) || level < 0 || level > 8) return;
		const spec = children(this.lists.get(id), 'lvl').find(item => Number(attr(item, 'ilvl')) === level);
		if (!spec) return;
		const counts = this.counts.get(id) ?? [];
		counts.length = level + 1;
		counts[level] = (counts[level] ?? Number(attr(child(spec, 'start')) ?? 1) - 1) + 1;
		this.counts.set(id, counts);
		const template = attr(child(spec, 'lvlText')) ?? '%1.';
		target.dataset.marker = attr(child(spec, 'numFmt')) === 'bullet' ? '•' : template.replace(/%([1-9])/g, (_, n) => String(counts[Number(n) - 1] ?? 1));
		const listStyle = child(spec, 'pPr');
		if (listStyle && !child(direct, 'ind')) paragraphStyle(target, listStyle);
	}

	run(target: HTMLElement, node: Element): void {
		const direct = child(node, 'rPr');
		for (const style of this.chain(attr(child(direct, 'rStyle')))) runStyle(target, child(style, 'rPr'), this.theme);
		runStyle(target, direct, this.theme);
	}
}
