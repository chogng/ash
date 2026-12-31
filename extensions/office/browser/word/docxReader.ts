import type { WordImageSource } from '../../common/word.js';
import { drawing, office, type DocxPackage, unsupportedDocxImport, word } from './docxPackage.js';

export async function readWordContent({ files, body, rels, parse }: DocxPackage, owner: Document, signal: AbortSignal, imageSource: WordImageSource): Promise<HTMLElement> {
	const images = new Map<string, string>();
	for (const blip of body.getElementsByTagNameNS(drawing, 'blip')) {
		const id = blip.getAttributeNS(office, 'embed') ?? '';
		if (images.has(id)) continue;
		const relation = rels.get(id);
		if (!relation || relation.external || relation.type !== office + '/image') return unsupportedDocxImport();
		const data = files.get(relation.target);
		if (!data) return unsupportedDocxImport();
		images.set(id, await imageSource(data, relation.target.split('/').pop()!));
		signal.throwIfAborted();
	}
	const value = (element: Element | undefined, attr = 'val') => element?.getAttributeNS(word, attr);
	const child = (element: Element, name: string) => [...element.children].find(node => node.namespaceURI === word && node.localName === name);
	const numbering = new Map<string, { ordered: boolean; start: number; }>();
	const numberPart = [...rels.values()].find(rel => rel.type === office + '/numbering');
	if (numberPart) {
		if (numberPart.external) return unsupportedDocxImport();
		const root = parse(numberPart.target).documentElement;
		for (const number of [...root.children].filter(node => node.localName === 'num')) {
			const abstractId = value(child(number, 'abstractNumId'));
			const abstract = [...root.children].find(node => node.localName === 'abstractNum' && value(node, 'abstractNumId') === abstractId);
			if (!abstract) return unsupportedDocxImport();
			for (const level of [...abstract.children].filter(node => node.localName === 'lvl')) {
				const format = value(child(level, 'numFmt'));
				if (format !== 'decimal' && format !== 'bullet') return unsupportedDocxImport();
				const index = value(level, 'ilvl') ?? '0';
				const override = [...number.children].find(node => node.localName === 'lvlOverride' && value(node, 'ilvl') === index);
				const start = Number(value(override ? child(override, 'startOverride') : undefined) ?? value(child(level, 'start')) ?? '1');
				if (!Number.isSafeInteger(start) || start < 0) return unsupportedDocxImport();
				numbering.set(`${value(number, 'numId')}:${index}`, { ordered: format === 'decimal', start });
			}
		}
	}
	const output = owner.createElement('article');
	const enabled = (element: Element, name: string) => { const property = child(element, name); return !!property && !['0', 'false', 'off'].includes(value(property) ?? ''); };
	const append = (source: Element, parent: HTMLElement, depth: number): void => {
		signal.throwIfAborted();
		if (depth > 100) return unsupportedDocxImport();
		const lists: { id: string; list: HTMLElement; }[] = [];
		for (const node of source.children) {
			if (node.namespaceURI !== word) return unsupportedDocxImport();
			const name = node.localName;
			if (['pPr', 'rPr', 'tblPr', 'tblGrid', 'trPr', 'tcPr', 'sectPr', 'bookmarkStart', 'bookmarkEnd', 'proofErr', 'lastRenderedPageBreak'].includes(name)) continue;
			if (name === 't') { parent.append(owner.createTextNode(node.textContent ?? '')); continue; }
			if (name === 'tab') { parent.append(owner.createTextNode('\t')); continue; }
			if (name === 'br' || name === 'cr') { parent.append(owner.createElement('br')); continue; }
			if (name === 'drawing') {
				const blips = node.getElementsByTagNameNS(drawing, 'blip');
				if (blips.length !== 1) return unsupportedDocxImport();
				const source = images.get(blips[0].getAttributeNS(office, 'embed') ?? '');
				if (!source) return unsupportedDocxImport();
				const image = owner.createElement('img');
				image.src = source;
				image.alt = [...node.getElementsByTagName('*')].find(element => element.localName === 'docPr')?.getAttribute('descr') || '';
				parent.append(image); continue;
			}
			if (name === 'hyperlink') {
				const anchor = value(node, 'anchor');
				const rel = rels.get(node.getAttributeNS(office, 'id') ?? '');
				const href = anchor ? '#' + anchor : rel?.external && rel.type === office + '/hyperlink' ? rel.target : undefined;
				if (!href || !/^(https?:|mailto:|#)/i.test(href)) return unsupportedDocxImport();
				const link = owner.createElement('a'); link.setAttribute('href', href); append(node, link, depth + 1); parent.append(link); continue;
			}
			if (name !== 'p') lists.length = 0;
			if (name === 'r') {
				const run = owner.createElement('span'), properties = child(node, 'rPr');
				append(node, run, depth + 1);
				let formatted: HTMLElement = run;
				for (const [property, tag] of [['b', 'strong'], ['i', 'em'], ['strike', 'del']] as const) if (properties && enabled(properties, property)) {
					const wrapper = owner.createElement(tag); wrapper.append(formatted); formatted = wrapper;
				}
				parent.append(formatted); continue;
			}
			if (name === 'p') {
				const properties = child(node, 'pPr');
				const num = properties && child(properties, 'numPr');
				const numId = num && value(child(num, 'numId'));
				if (numId && numId !== '0') {
					const level = Number(value(child(num!, 'ilvl')) ?? '0');
					const definition = numbering.get(`${numId}:${level}`);
					if (!definition || !Number.isInteger(level) || level < 0 || level > 8 || level > lists.length) return unsupportedDocxImport();
					lists.length = Math.min(lists.length, level + 1);
					if (lists[level]?.id !== numId) {
						const list = owner.createElement(definition.ordered ? 'ol' : 'ul');
						if (definition.ordered) list.setAttribute('start', String(definition.start));
						const container = level === 0 ? parent : lists[level - 1].list.lastElementChild;
						if (!container) return unsupportedDocxImport();
						container.append(list); lists[level] = { id: numId, list };
					}
					const item = owner.createElement('li'); append(node, item, depth + 1); lists[level].list.append(item); continue;
				}
				lists.length = 0;
				const style = properties && value(child(properties, 'pStyle'));
				const heading = style?.match(/^Heading([1-6])$/i)?.[1];
				const paragraph = owner.createElement(heading ? `h${heading}` : 'p'); append(node, paragraph, depth + 1); parent.append(paragraph); continue;
			}
			const tag = name === 'tbl' ? 'table' : name === 'tr' ? 'tr' : name === 'tc' ? 'td' : undefined;
			if (!tag) return unsupportedDocxImport();
			if (name === 'tc') {
				const properties = child(node, 'tcPr');
				if (properties && (child(properties, 'vMerge') || Number(value(child(properties, 'gridSpan')) ?? '1') !== 1)) return unsupportedDocxImport();
			}
			const element = owner.createElement(tag); append(node, element, depth + 1); parent.append(element);
		}
	};
	append(body, output, 0);
	return output;
}
