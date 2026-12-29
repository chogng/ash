import { Color, HSLA } from '../../../../base/common/color.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import type { CanvasShape, CanvasPathNode } from '../../canvasEditor/common/model/canvasDocument.js';
import type { CanvasPaint } from '../../canvasEditor/common/model/canvasPaint.js';
import { pathNode, roundedRectangle } from '../../canvasEditor/common/model/canvasShapes.js';
import type { CanvasTextRun, CanvasTextStyle } from '../../canvasEditor/common/model/canvasText.js';

export const emuPerPixel = 9525;
export type SlideBounds = Pick<CanvasShape, 'x' | 'y' | 'width' | 'height' | 'rotation'>;

export function child(parent: Element | undefined, name: string): Element | undefined {
	if (parent) for (const element of parent.children) if (element.localName === name) return element;
}

export function descendant(parent: Element | undefined, name: string): Element | undefined {
	return parent?.getElementsByTagNameNS('*', name)[0];
}

export function number(element: Element | undefined, name: string, fallback = 0): number {
	const value = element?.getAttribute(name);
	return value && Number.isFinite(Number(value)) ? Number(value) : fallback;
}

function percent(element: Element | undefined, fallback = 100000): number {
	return number(element, 'val', fallback) / 100000;
}

export function color(fill: Element | undefined, theme?: Element): string | undefined {
	const scheme = child(fill, 'schemeClr');
	const key = scheme?.getAttribute('val');
	const source = key ? child(theme, key.replace(/^tx/u, 'dk').replace(/^bg/u, 'lt')) : fill;
	const rgb = child(source, 'srgbClr')?.getAttribute('val') ?? child(source, 'sysClr')?.getAttribute('lastClr');
	if (!rgb || !/^[\da-f]{6}$/iu.test(rgb)) return undefined;
	const modifiers = scheme ?? child(source, 'srgbClr');
	if (!modifiers?.childElementCount) return '#' + rgb;
	const { h, s, l } = Color.fromHex('#' + rgb).hsla;
	const lightness = l * percent(child(modifiers, 'lumMod')) + percent(child(modifiers, 'lumOff'), 0);
	return Color.Format.CSS.formatHexA(new Color(new HSLA(h, s, lightness, percent(child(modifiers, 'alpha')))), true);
}

function gradient(fill: Element, theme: Element | undefined, bounds: SlideBounds): CanvasPaint | undefined {
	const list = child(fill, 'gsLst');
	if (!list || list.childElementCount < 2 || list.childElementCount > 256) return undefined;
	const stops = Array.from(list.children, stop => ({
		id: generateUuid(), position: Math.max(0, Math.min(1, number(stop, 'pos') / 100000)), color: color(stop, theme) ?? '#ffffff',
	})).sort((a, b) => a.position - b.position);
	const linear = child(fill, 'lin');
	const angle = number(linear, 'ang') * Math.PI / 10800000;
	const scaled = linear?.getAttribute('scaled') === '1';
	const width = scaled ? 1 : bounds.width, height = scaled ? 1 : bounds.height;
	const x = Math.cos(angle), y = Math.sin(angle);
	const length = Math.abs(width * x) + Math.abs(height * y);
	const dx = length * x / width, dy = length * y / height;
	const start = { x: .5 - dx / 2, y: .5 - dy / 2 };
	return {
		id: generateUuid(), type: 'linear', stops,
		handles: [start, { x: start.x + dx, y: start.y + dy }, { x: start.x - y / width, y: start.y + x / height }],
	};
}

function endpoint(node: CanvasPathNode, end: Element | undefined): CanvasPathNode {
	switch (end?.getAttribute('type')) {
		case 'triangle': case 'stealth': return { ...node, endpoint: 'triangle-arrow' };
		case 'arrow': return { ...node, endpoint: 'line-arrow' };
		case 'oval': return { ...node, endpoint: 'circle-arrow' };
		case 'diamond': return { ...node, endpoint: 'diamond-arrow' };
		default: return node;
	}
}

export function drawGeometry(shape: Element, properties: Element | undefined, bounds: SlideBounds, theme?: Element): CanvasShape | undefined {
	const preset = child(properties, 'prstGeom');
	const type = preset?.getAttribute('prst');
	const style = child(shape, 'style');
	const line = child(properties, 'ln');
	const lineRef = child(style, 'lnRef');
	const connector = shape.localName === 'cxnSp' || type === 'line';
	const stroke = child(line, 'noFill') ? undefined : color(child(line, 'solidFill'), theme)
		?? (connector || number(lineRef, 'idx') > 0 ? color(lineRef, theme) ?? '#000000' : undefined);
	const strokeWidth = stroke ? Math.max(0, number(line, 'w', 12700) / emuPerPixel) : 0;
	const base = { ...bounds, id: generateUuid() };
	if (connector) {
		if (!stroke) return undefined;
		const transform = child(properties, 'xfrm');
		const x = transform?.getAttribute('flipH') === '1' ? 1 : 0;
		const y = transform?.getAttribute('flipV') === '1' ? 1 : 0;
		const nodes = [
			endpoint(pathNode(x, y), child(line, 'headEnd')),
			endpoint(pathNode(1 - x, 1 - y), child(line, 'tailEnd')),
		];
		return { ...base, kind: 'path', fill: stroke, stroke, strokeWidth, closed: false, nodes };
	}
	const grad = child(properties, 'gradFill');
	const paint = grad && gradient(grad, theme, bounds);
	const ref = child(style, 'fillRef');
	const solid = child(properties, 'noFill') || child(properties, 'blipFill') ? undefined :
		color(child(properties, 'solidFill'), theme) ?? (number(ref, 'idx') ? color(ref, theme) : undefined);
	if (!paint && !solid && !stroke) return undefined;
	const fill = solid ?? (paint && paint.type !== 'solid' ? paint.stops[0].color : '#00000000');
	const painted = { ...base, fill, ...(paint && { fills: [paint] }) };
	if (type === 'roundRect' || stroke && type !== 'ellipse') {
		const formula = descendant(preset, 'gd')?.getAttribute('fmla')?.match(/^val (\d+)$/u);
		const radius = type === 'roundRect' ? Math.min(bounds.width, bounds.height) * (formula ? Number(formula[1]) / 100000 : 1 / 6) : 0;
		const nodes = radius ? roundedRectangle(bounds.width, bounds.height, radius).nodes
			: [pathNode(0, 0), pathNode(1, 0), pathNode(1, 1), pathNode(0, 1)];
		return { ...painted, kind: 'path', nodes, closed: true, stroke, strokeWidth };
	}
	return { ...painted, kind: type === 'ellipse' ? 'ellipse' : 'rectangle' };
}

type Source = Element | undefined;
function attribute(sources: Source[], key: string): string | undefined {
	for (const source of sources) if (source?.hasAttribute(key)) return source.getAttribute(key)!;
}
function first(sources: Source[], name: string): Source {
	for (const source of sources) {
		const result = child(source, name);
		if (result) return result;
	}
}

function textStyle(run: Element, paragraph: Source[], theme: Source, title: boolean, text: string): CanvasTextStyle {
	const props = [child(run, 'rPr'), ...paragraph.map(p => child(p, 'defRPr'))];
	const eastAsian = /[\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}\p{Script=Hangul}]/u.test(text);
	const family = [...new Set((eastAsian ? ['latin', 'ea'] : ['latin'])
		.map(name => first(props, name)?.getAttribute('typeface')?.trim())
		.filter(face => face && !face.startsWith('+') && face.length <= 120 && !/[\u0000-\u001f]/u.test(face)))].join(', ');
	const size = Number(attribute(props, 'sz'));
	const fontSize = size > 0 && size <= 400000 ? size / 75 : title ? 42 : 24;
	const weight = attribute(props, 'b');
	const italic = attribute(props, 'i');
	const underline = attribute(props, 'u');
	const strike = attribute(props, 'strike');
	const align = attribute(paragraph, 'algn');
	const spacing = first(paragraph, 'lnSpc');
	const points = child(spacing, 'spcPts');
	const after = child(first(paragraph, 'spcAft'), 'spcPts');
	const letterSpacing = Number(attribute(props, 'spc'));
	const bullet = paragraph.find(source => child(source, 'buChar') || child(source, 'buNone') || child(source, 'buAutoNum'));
	const left = Number(attribute(paragraph, 'marL') ?? 0);
	const indent = Number(attribute(paragraph, 'indent') ?? 0);
	return {
		...(family && { fontFamily: family }), fontSize, fontWeight: weight === '1' || weight === 'true' ? 700 : 400,
		fontStyle: italic === '1' || italic === 'true' ? 'italic' : 'normal',
		textDecoration: underline && underline !== 'none' ? 'underline' : strike && strike !== 'noStrike' ? 'line-through' : 'none',
		textAlign: align === 'ctr' ? 'center' : align === 'r' ? 'right' : align === 'just' ? 'justify' : 'left',
		lineHeight: Math.max(1, points ? number(points, 'val') / 75 : fontSize * 1.2 * percent(child(spacing, 'spcPct'))),
		letterSpacing: Number.isFinite(letterSpacing) ? letterSpacing / 75 : 0,
		paragraphSpacing: Math.max(0, number(after, 'val') / 75),
		paragraphIndent: Number.isFinite(left + indent) ? (left + indent) / emuPerPixel : 0,
		listType: child(bullet, 'buChar') ? 'bullet' : child(bullet, 'buAutoNum') ? 'number' : 'none',
		fill: color(first(props, 'solidFill'), theme) ?? color(child(theme, 'dk1')) ?? '#000000',
	};
}

/** Resolve paragraph defaults from the placeholder before applying the individual DrawingML runs. */
export function drawText(body: Element, inherited: Source, masterStyle: Source, bounds: SlideBounds, title: boolean, theme?: Element): CanvasShape | undefined {
	const sources = [body, child(inherited, 'txBody')];
	const properties = sources.map(source => child(source, 'bodyPr'));
	const anchor = attribute(properties, 'anchor');
	const runs: CanvasTextRun[] = [];
	let text = '', paragraphs = 0;
	for (const paragraph of body.children) {
		if (paragraph.localName !== 'p') continue;
		const props = child(paragraph, 'pPr');
		const level = number(props, 'lvl');
		const key = 'lvl' + (level + 1) + 'pPr';
		const styles = [props, ...sources.map(source => child(child(source, 'lstStyle'), key)), child(masterStyle, key)];
		if (paragraphs++ > 0) text += '\n';
		for (const run of paragraph.children) {
			if (run.localName === 'br') { text += '\n'; continue; }
			const value = child(run, 't')?.textContent;
			if (!value) continue;
			const start = text.length;
			text += value;
			runs.push({ start, end: text.length, style: textStyle(run, styles, theme, title, value) });
		}
	}
	const base = runs[0]?.style;
	if (!base?.fontSize) return undefined;
	const inset = (key: string, fallback: number) => {
		const value = Number(attribute(properties, key));
		return Number.isFinite(value) ? value / emuPerPixel : fallback;
	};
	const left = inset('lIns', 9.6), top = inset('tIns', 4.8);
	const width = Math.max(1, bounds.width - left - inset('rIns', 9.6));
	const height = Math.max(1, bounds.height - top - inset('bIns', 4.8));
	return {
		...bounds, x: bounds.x + left, y: bounds.y + top, width, height,
		id: generateUuid(), kind: 'text', text, ...base, fontSize: base.fontSize, fill: base.fill!,
		...(attribute(properties, 'wrap') === 'none' && { textAutoResize: 'width' }),
		textVerticalAlign: anchor === 'ctr' ? 'center' : anchor === 'b' ? 'bottom' : 'top',
		...(runs.length > 1 && { listType: 'none', textRuns: runs }),
	};
}
