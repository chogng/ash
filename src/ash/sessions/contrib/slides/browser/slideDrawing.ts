import type { PptxElement, ShapeStyle, TextStyle } from 'pptx-viewer-core';
import { generateUuid } from '../../../../base/common/uuid.js';
import type { CanvasShape, CanvasPathNode } from '../../canvasEditor/common/model/canvasDocument.js';
import type { CanvasEffect } from '../../canvasEditor/common/model/canvasEffects.js';
import type { CanvasPaint } from '../../canvasEditor/common/model/canvasPaint.js';
import { pathNode, roundedRectangle } from '../../canvasEditor/common/model/canvasShapes.js';
import type { CanvasTextRun, CanvasTextStyle } from '../../canvasEditor/common/model/canvasText.js';

export type SlideBounds = Pick<CanvasShape, 'x' | 'y' | 'width' | 'height' | 'rotation'>;
type Drawing = Extract<PptxElement, { type: 'text' | 'shape' | 'connector'; }>;

export function slideBounds(element: PptxElement, inGroup = false): SlideBounds {
	// The handler normalizes group children to the group's local pixels. Top-level
	// EMUs retain fractional positions that matter for aligned rules and images.
	const px = (value: number, emu?: number) => inGroup || emu === undefined ? value : emu / 9525;
	return {
		x: px(element.x, element.xEmu), y: px(element.y, element.yEmu),
		width: Math.max(1, px(element.width, element.widthEmu)), height: Math.max(1, px(element.height, element.heightEmu)),
		rotation: element.rotation ?? 0,
	};
}

export function slideColor(value?: string, opacity = 1): string | undefined {
	if (!value || !/^#[\da-f]{6}$/iu.test(value)) return undefined;
	return opacity >= 1 ? value : value + Math.round(255 * Math.max(0, opacity)).toString(16).padStart(2, '0');
}

export function gradient(style: ShapeStyle, bounds: SlideBounds): CanvasPaint | undefined {
	const list = style.fillGradientStops;
	if (!list || list.length < 2 || list.length > 256) return undefined;
	const stops = list.map(stop => ({
		id: generateUuid(), position: Math.max(0, Math.min(1, stop.position / 100)), color: slideColor(stop.color, stop.opacity) ?? '#ffffff',
	})).sort((a, b) => a.position - b.position);
	const angle = (style.fillGradientAngle ?? 0) * Math.PI / 180;
	const width = style.fillGradientScaled ? 1 : bounds.width, height = style.fillGradientScaled ? 1 : bounds.height;
	const x = Math.cos(angle), y = Math.sin(angle);
	const length = Math.abs(width * x) + Math.abs(height * y);
	const dx = length * x / width, dy = length * y / height;
	const start = { x: .5 - dx / 2, y: .5 - dy / 2 };
	return {
		id: generateUuid(), type: 'linear', stops,
		handles: [start, { x: start.x + dx, y: start.y + dy }, { x: start.x - y / width, y: start.y + x / height }],
	};
}

function endpoint(node: CanvasPathNode, end: string | undefined): CanvasPathNode {
	switch (end) {
		case 'triangle': case 'stealth': return { ...node, endpoint: 'triangle-arrow' };
		case 'arrow': return { ...node, endpoint: 'line-arrow' };
		case 'oval': return { ...node, endpoint: 'circle-arrow' };
		case 'diamond': return { ...node, endpoint: 'diamond-arrow' };
		default: return node;
	}
}

function cornerRadius(shape: Drawing, bounds: SlideBounds): number {
	if (shape.shapeType !== 'roundRect') return 0;
	const adjustment = (shape.shapeAdjustments?.adj ?? 100000 / 6) / 100000;
	return Math.min(bounds.width, bounds.height) * Math.max(0, Math.min(.5, adjustment));
}

export function drawGeometry(shape: Drawing, bounds: SlideBounds): CanvasShape | undefined {
	const { shapeStyle: style = {}, shapeType: type } = shape;
	const connector = shape.type === 'connector' || type === 'line';
	const stroke = style.strokeFillMode === 'none' ? undefined : slideColor(style.strokeColor, style.strokeOpacity) ?? (connector ? '#000000' : undefined);
	const strokeWidth = stroke ? Math.max(0, style.strokeWidth ?? 4 / 3) : 0;
	const base = { ...bounds, id: generateUuid() };
	if (connector) {
		if (!stroke) return undefined;
		const x = shape.flipHorizontal ? 1 : 0;
		const y = shape.flipVertical ? 1 : 0;
		const nodes = [
			endpoint(pathNode(x, y), style.connectorStartArrow),
			endpoint(pathNode(1 - x, 1 - y), style.connectorEndArrow),
		];
		return { ...base, kind: 'path', fill: stroke, stroke, strokeWidth, closed: false, nodes };
	}
	const paint = gradient(style, bounds);
	const solid = style.fillMode === 'none' ? undefined : slideColor(style.fillColor, style.fillOpacity);
	if (!paint && !solid && !stroke) return undefined;
	const fill = solid ?? (paint && paint.type !== 'solid' ? paint.stops[0].color : '#00000000');
	const effects: CanvasEffect[] = [];
	const shadow = slideColor(style.shadowColor, style.shadowOpacity);
	const inner = slideColor(style.innerShadowColor, style.innerShadowOpacity);
	if (shadow) effects.push({ id: generateUuid(), type: 'drop-shadow', color: shadow, x: style.shadowOffsetX ?? 0, y: style.shadowOffsetY ?? 0, blur: style.shadowBlur ?? 0 });
	if (inner) effects.push({ id: generateUuid(), type: 'inner-shadow', color: inner, x: style.innerShadowOffsetX ?? 0, y: style.innerShadowOffsetY ?? 0, blur: style.innerShadowBlur ?? 0 });
	const painted = { ...base, fill, ...(paint && { fills: [paint] }), ...(effects.length && { effects }) };
	if (type === 'roundRect' || stroke && type !== 'ellipse') {
		const radius = cornerRadius(shape, bounds);
		const nodes = radius ? roundedRectangle(bounds.width, bounds.height, radius).nodes
			: [pathNode(0, 0), pathNode(1, 0), pathNode(1, 1), pathNode(0, 1)];
		return { ...painted, kind: 'path', nodes, closed: true, stroke, strokeWidth };
	}
	return { ...painted, kind: type === 'ellipse' ? 'ellipse' : 'rectangle' };
}

function textStyle(style: TextStyle, text: string, paragraphSpacing: number): CanvasTextStyle {
	const eastAsian = /[\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}\p{Script=Hangul}]/u.test(text);
	const family = [...new Set([style.fontFamily, eastAsian && (style.eastAsiaFont || style.scriptFallbackFont)]
		.filter(face => face && !face.startsWith('+') && face.length <= 120 && !/[\u0000-\u001f]/u.test(face)))].join(', ');
	const fontSize = style.fontSize && style.fontSize > 0 ? style.fontSize : 24;
	const align = style.align;
	return {
		...(family && { fontFamily: family }), fontSize, fontWeight: style.bold ? 700 : 400,
		fontStyle: style.italic ? 'italic' : 'normal',
		textDecoration: style.underline ? 'underline' : style.strikethrough ? 'line-through' : 'none',
		textAlign: align === 'center' || align === 'right' || align === 'justify' ? align : 'left',
		lineHeight: Math.max(1, style.lineSpacingExactPt ? style.lineSpacingExactPt * 4 / 3 : fontSize * 1.2 * (style.lineSpacing ?? 1)),
		letterSpacing: (style.characterSpacing ?? 0) / 75,
		paragraphSpacing,
		paragraphIndent: (style.paragraphMarginLeft ?? 0) + (style.paragraphIndent ?? 0),
		fill: slideColor(style.color) ?? '#000000',
	};
}

/** Preserve the handler's run boundaries, including generated bullets and blank paragraphs. */
export function drawText(shape: Drawing, bounds: SlideBounds): CanvasShape | undefined {
	const { textStyle: body = {}, textSegments, text: value = '' } = shape;
	const runs: CanvasTextRun[] = [];
	let text = '';
	let paragraph: TextStyle | undefined;
	let previousAfter = 0, spacing = 0;
	for (const segment of textSegments?.length ? textSegments : [{ text: value, style: body }]) {
		const start = text.length;
		text += segment.text;
		if (segment.text === '\n') { paragraph = undefined; continue; }
		if (!segment.text) continue;
		// The shape's summary style is the first run, not a default for later runs.
		// Canvas stores paragraph spacing as the top margin on the next paragraph.
		if (!paragraph) {
			paragraph = segment.paragraphProperties ?? {};
			spacing = Math.max(0, previousAfter + (paragraph.paragraphSpacingBefore ?? segment.style.paragraphSpacingBefore ?? 0));
			previousAfter = paragraph.paragraphSpacingAfter ?? segment.style.paragraphSpacingAfter ?? 0;
		}
		const style = textStyle({ ...segment.style, ...paragraph }, segment.text, spacing);
		runs.push({ start, end: text.length, style });
	}
	const base = runs[0]?.style;
	if (!base?.fontSize) return undefined;
	// A centered single-line label can use the straight sides of the box. Other
	// text stays within the rectangle at the 45-degree point on each corner arc.
	const oneLine = !text.includes('\n') && body.vAlign === 'middle' && bounds.height < 2 * (base.lineHeight ?? base.fontSize);
	const inset = oneLine ? 0 : cornerRadius(shape, bounds) * (1 - Math.SQRT1_2);
	const left = inset + (body.bodyInsetLeft ?? 9.6), top = inset + (body.bodyInsetTop ?? 4.8);
	const width = Math.max(1, bounds.width - left - inset - (body.bodyInsetRight ?? 9.6));
	const height = Math.max(1, bounds.height - top - inset - (body.bodyInsetBottom ?? 4.8));
	return {
		...bounds, x: bounds.x + left, y: bounds.y + top, width, height,
		id: generateUuid(), kind: 'text', text, ...base, fontSize: base.fontSize, fill: base.fill!,
		...(body.textWrap === 'none' && { textAutoResize: 'width' }),
		textVerticalAlign: body.vAlign === 'middle' ? 'center' : body.vAlign === 'bottom' ? 'bottom' : 'top',
		...(runs.length > 1 && { textRuns: runs }),
	};
}
