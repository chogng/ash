import { drawing, office, word } from './docxPackage.js';
import type { DocxDocument } from './docxDocument.js';
import { color, type DocxStyles } from './docxStyles.js';

const wp = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const wps = 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape';

function descendant(node: Element | undefined, ns: string, name: string): Element | undefined {
	return node?.getElementsByTagNameNS(ns, name)[0];
}

function emu(value: string | null | undefined, fallback = 0): number {
	return value && Number.isFinite(Number(value)) ? Math.min(8192, Math.max(-8192, Number(value) / 9525)) : fallback;
}

function box(node: Element, parent: HTMLElement, styles: DocxStyles, paragraphs: (node: Element) => HTMLElement[]): HTMLElement | undefined {
	const properties = descendant(node, wps, 'spPr');
	if (!properties) return;
	const shape = parent.ownerDocument.createElement('span');
	shape.className = 'ash-docx-shape';
	const geometry = descendant(properties, drawing, 'prstGeom')?.getAttribute('prst');
	if (geometry === 'ellipse') shape.style.borderRadius = '50%';
	if (geometry === 'roundRect') shape.style.borderRadius = '12px';
	if (geometry === 'triangle') shape.style.clipPath = 'polygon(50% 0, 100% 100%, 0 100%)';
	const fill = (node: Element | undefined) => {
		const solid = Array.from(node?.children ?? []).find(n => n.localName === 'solidFill');
		return color(descendant(solid, drawing, 'srgbClr')?.getAttribute('val') ?? '') ??
			styles.schemeColor(descendant(solid, drawing, 'schemeClr')?.getAttribute('val'));
	};
	if (geometry === 'diamond') shape.style.clipPath = 'polygon(50% 0, 100% 50%, 50% 100%, 0 50%)';
	if (geometry === 'rightArrow') shape.style.clipPath = 'polygon(0 25%, 65% 25%, 65% 0, 100% 50%, 65% 100%, 65% 75%, 0 75%)';
	if (geometry === 'leftArrow') shape.style.clipPath = 'polygon(100% 25%, 35% 25%, 35% 0, 0 50%, 35% 100%, 35% 75%, 100% 75%)';
	const noFill = Array.from(properties.children).some(item => item.localName === 'noFill');
	const reference = descendant(node, wps, 'fillRef');
	const background = noFill ? undefined : fill(properties) ?? styles.schemeColor(descendant(reference, drawing, 'schemeClr')?.getAttribute('val'));
	if (background) shape.style.backgroundColor = background;
	const line = descendant(properties, drawing, 'ln');
	if (line && !descendant(line, drawing, 'noFill')) {
		shape.style.border = Math.max(1, emu(line.getAttribute('w'))) + 'px solid ' + (fill(line) ?? 'black');
	}
	const frame = descendant(node, wps, 'bodyPr');
	const content = descendant(node, word, 'txbxContent');
	if (content) {
		shape.style.justifyContent = frame?.getAttribute('anchor') === 'ctr' ? 'center' : frame?.getAttribute('anchor') === 'b' ? 'end' : 'start';
		shape.style.padding = ['t', 'r', 'b', 'l'].map((side, i) => emu(frame?.getAttribute(side + 'Ins'), i % 2 ? 9.6 : 4.8) + 'px').join(' ');
		for (const p of content.children) if (p.namespaceURI === word && p.localName === 'p') shape.append(...paragraphs(p));
	}
	return shape;
}

function axis(axis: Element | undefined, start: number, size: number, extent: number): number {
	const align = descendant(axis, wp, 'align')?.textContent;
	if (align === 'center') return start + (size - extent) / 2;
	if (align === 'right' || align === 'bottom' || align === 'outside') return start + size - extent;
	return start + emu(descendant(axis, wp, 'posOffset')?.textContent);
}

/** Measure only after placement. A paragraph may move to a new column, page or cell on overflow. */
function position(marker: HTMLElement, anchor: Element, object: HTMLElement, width: number, height: number): void {
	const page = marker.closest<HTMLElement>('.ash-docx-page');
	const frame = marker.closest<HTMLElement>('td, .ash-docx-column, .ash-docx-body, header, footer');
	const paragraph = marker.closest('p');
	if (!page || !frame || !paragraph || !page.offsetWidth) return;
	const sheet = page.getBoundingClientRect();
	const scale = sheet.width / page.offsetWidth;
	if (!scale) return;
	const bounds = frame.getBoundingClientRect();
	const text = paragraph.getBoundingClientRect();
	const px = (bounds.left - sheet.left) / scale;
	const py = (text.top - sheet.top) / scale;
	const horizontal = descendant(anchor, wp, 'positionH');
	const vertical = descendant(anchor, wp, 'positionV');
	const xFrame = horizontal?.getAttribute('relativeFrom');
	const yFrame = vertical?.getAttribute('relativeFrom');
	const pageWidth = sheet.width / scale;
	const pageHeight = sheet.height / scale;
	const left = parseFloat(page.style.paddingLeft), right = parseFloat(page.style.paddingRight);
	const top = parseFloat(page.style.paddingTop), bottom = parseFloat(page.style.paddingBottom);
	const [x0, w] = xFrame === 'page' ? [0, pageWidth] : xFrame === 'margin' ? [left, pageWidth - left - right]
		: xFrame === 'leftMargin' ? [0, left] : xFrame === 'rightMargin' ? [pageWidth - right, right] : [px, bounds.width / scale];
	const [y0, h] = yFrame === 'page' ? [0, pageHeight] : yFrame === 'margin' ? [top, pageHeight - top - bottom]
		: yFrame === 'topMargin' ? [0, top] : yFrame === 'bottomMargin' ? [pageHeight - bottom, bottom] : [py, 0];
	const simple = ['1', 'true'].includes(anchor.getAttribute('simplePos') ?? '') && descendant(anchor, wp, 'simplePos');
	const x = simple ? emu(simple.getAttribute('x')) : axis(horizontal, x0, w, width);
	const y = simple ? emu(simple.getAttribute('y')) : axis(vertical, y0, h, height);
	const wrap = Array.from(anchor.children).find(n => n.namespaceURI === wp && n.localName.startsWith('wrap'));
	const side = wrap?.getAttribute('wrapText');
	const distance = (edge: string) => emu(wrap?.getAttribute('dist' + edge) ?? anchor.getAttribute('dist' + edge));
	const fromRight = side === 'left' || (side !== 'right' && x + width / 2 > px + bounds.width / (scale * 2));
	marker.style.cssFloat = fromRight ? 'right' : 'left';
	if (wrap && wrap.localName !== 'wrapNone') {
		const gap = fromRight ? px + bounds.width / scale - x + distance('L') : x + width - px + distance('R');
		marker.style.width = wrap.localName === 'wrapTopAndBottom' ? '100%' : Math.max(0, Math.min(gap, bounds.width / scale)) + 'px';
		marker.style.height = Math.max(0, y - py + height + distance('B')) + 'px';
		marker.style.shapeOutside = 'inset(' + Math.max(0, y - py - distance('T')) + 'px 0 0)';
	}
	const rect = marker.getBoundingClientRect();
	object.style.left = (x - (rect.left - sheet.left) / scale) + 'px';
	object.style.top = (y - (rect.top - sheet.top) / scale) + 'px';
}

export class DocxDrawings {
	private readonly anchors = new WeakMap<HTMLElement, () => void>();

	constructor(private readonly model: DocxDocument, private readonly styles: DocxStyles) { }

	paint(node: Element, parent: HTMLElement, paragraphs: (node: Element) => HTMLElement[]): boolean {
		const anchor = descendant(node, wp, 'anchor');
		const extent = descendant(node, wp, 'extent');
		const id = descendant(node, drawing, 'blip')?.getAttributeNS(office, 'embed');
		const source = id && this.model.imageSource(node.ownerDocument, id);
		let object: HTMLElement | undefined;
		if (source) {
			const img = parent.ownerDocument.createElement('img');
			img.alt = descendant(node, wp, 'docPr')?.getAttribute('descr') ?? '';
			img.src = source;
			object = img;
		} else {
			object = box(node, parent, this.styles, paragraphs);
		}
		if (!object) return false;
		const width = Math.max(1, emu(extent?.getAttribute('cx')));
		const height = Math.max(1, emu(extent?.getAttribute('cy')));
		if (extent) {
			object.style.width = width + 'px';
			object.style.height = height + 'px';
		}
		const transform = descendant(node, drawing, 'xfrm');
		const rotation = Number(transform?.getAttribute('rot') ?? 0) / 60000;
		const transforms: string[] = [];
		if (rotation && Number.isFinite(rotation)) transforms.push('rotate(' + rotation + 'deg)');
		if (transform?.getAttribute('flipH') === '1') transforms.push('scaleX(-1)');
		if (transform?.getAttribute('flipV') === '1') transforms.push('scaleY(-1)');
		if (transforms.length) object.style.transform = transforms.join(' ');
		if (anchor) {
			parent.className = 'ash-docx-anchor';
			object.style.position = 'absolute';
			object.style.maxWidth = 'none';
			object.style.zIndex = ['1', 'true'].includes(anchor.getAttribute('behindDoc') ?? '') ? '-1' : '1';
			const visual = object;
			this.anchors.set(parent, () => position(parent, anchor, visual, width, height));
		}
		parent.append(object);
		return true;
	}

	place(container: HTMLElement): void {
		for (const marker of container.querySelectorAll<HTMLElement>('.ash-docx-anchor')) this.anchors.get(marker)?.();
	}
}
