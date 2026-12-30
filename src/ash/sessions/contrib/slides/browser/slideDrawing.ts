import type { PptxElement, PptxSlide, ShapeStyle, TextStyle } from 'pptx-viewer-core';
import { generateUuid } from '../../../../base/common/uuid.js';
import type { CanvasShape, CanvasPathNode, CanvasMotion, CanvasMotionCue, CanvasTransitionEffect } from '../../canvasEditor/common/model/canvasDocument.js';
import type { CanvasEffect } from '../../canvasEditor/common/model/canvasEffects.js';
import type { CanvasPaint } from '../../canvasEditor/common/model/canvasPaint.js';
import { canvasGroupChildGeometry, flattenCanvasShapes, mapCanvasShapes, pathNode, roundedRectangle } from '../../canvasEditor/common/model/canvasShapes.js';
import type { CanvasTextRun, CanvasTextStyle } from '../../canvasEditor/common/model/canvasText.js';
import { motionCue, presetMotion, scheduleSlide, slideSteps, type AnimatedShape } from '../common/slideAnimation.js';
import type { PptxAnimation, PptxLayer } from './pptxWorker.js';
import { composeGroupMotion, slideCurves, type LayerMotion } from './slideTiming.js';

export const emuPerPixel = 9525;
export type SlideBounds = Pick<CanvasShape, 'x' | 'y' | 'width' | 'height' | 'rotation'>;
type Drawing = Extract<PptxElement, { type: 'text' | 'shape' | 'connector'; }>;

/** Bake group rotation into child geometry so a nested scroll can retain its own animation layers. */
export function powerPointScrollGroups(shapes: readonly CanvasShape[]): readonly CanvasShape[] {
	const groups = new Set<string>();
	function mark(shape: CanvasShape): boolean {
		if (shape.kind !== 'group') return shape.motion?.cue?.effect === 'scroll';
		for (const child of shape.children) {
			if (mark(child)) groups.add(shape.id);
		}
		return groups.has(shape.id);
	}
	shapes.forEach(mark);
	if (!groups.size) return shapes;
	return mapCanvasShapes(shapes, shape => {
		if (shape.kind !== 'group' || !groups.has(shape.id)) return;
		if (!shape.rotation) return shape;
		// The layer writer already applies the group scale and translation.
		const local = { ...shape, x: 0, y: 0, width: shape.contentWidth, height: shape.contentHeight };
		const motion = shape.motion && { ...shape.motion, keyframes: shape.motion.keyframes.map(frame => ({ ...frame, rotation: frame.rotation - shape.rotation })) };
		return { ...shape, motion, rotation: 0, children: shape.children.map(child => canvasGroupChildGeometry(local, child)) };
	});
}

/** A group may expand into several editable objects, all sharing the same cue. */
export interface SlideAnimationTarget {
	readonly start: number;
	readonly end: number;
	readonly scale: number;
	readonly center?: { x: number; y: number; };
	readonly scroll?: { layer: number; distance: number; coverEnd?: number; };
}

type SlideSize = Pick<SlideBounds, 'width' | 'height'>;

function powerPointEffect(shape: AnimatedShape, cue: CanvasMotionCue, target: SlideAnimationTarget, page: SlideSize): Omit<PptxAnimation, 'layer'> | undefined {
	const { effect, exit } = cue;
	const { scale, scroll } = target;
	switch (effect) {
		case 'scroll': {
			if (!scroll) return undefined;
			const angle = shape.rotation * Math.PI / 180;
			const distance = scroll.distance * scale;
			return { motionPath: `M 0 0 L ${Math.sin(angle) * distance / page.width} ${-Math.cos(angle) * distance / page.height} E` };
		}
		case 'fade': return exit ? { exit: 'fadeOut' } : { entrance: 'fadeIn' };
		case 'grow': return exit ? { exit: 'zoomOut', direction: 'outSlightly' } : { entrance: 'zoomIn', direction: 'inSlightly' };
		case 'pop': return exit ? { exit: 'bounceOut' } : { entrance: 'bounceIn' };
		case 'rise': case 'drop': case 'left': case 'right': {
			const direction = ({ rise: 'fromBottom', drop: 'fromTop', left: 'fromLeft', right: 'fromRight' } as const)[effect];
			const hidden = shape.motion.keyframes[exit ? shape.motion.keyframes.length - 1 : 0];
			const travel = scale * (effect === 'left' || effect === 'right' ? (hidden.x - shape.x) / page.width : (hidden.y - shape.y) / page.height);
			return exit ? { exit: 'flyOut', direction, travel } : { entrance: 'flyIn', direction, travel };
		}
		default: {
			const frames = shape.motion.keyframes;
			if (frames.some(point => point.x !== shape.x || point.y !== shape.y)) {
				// DrawingML uses fractions of the entire slide, relative to the object's resting position.
				const path = frames.map(({ x, y }, index) => `${index ? 'L' : 'M'} ${(x - shape.x) * scale / page.width} ${(y - shape.y) * scale / page.height}`);
				return { motionPath: path.join(' ') + ' E', offsets: frames.length > 2 ? frames.map(frame => frame.offset) : undefined };
			}
			if (frames.some(point => point.rotation !== shape.rotation)) return { emphasis: 'spin' };
			if (frames[0].opacity !== frames.at(-1)!.opacity) return frames[0].opacity ? { exit: 'fadeOut' } : { entrance: 'fadeIn' };
			return undefined;
		}
	}
}

/** Follow playback order independently of paint order. Only the first emitted object starts each step. */
export function powerPointAnimations(shapes: readonly CanvasShape[], targets: ReadonlyMap<string, SlideAnimationTarget>, page: SlideSize, layers?: readonly PptxLayer[]): PptxAnimation[] {
	const animations: PptxAnimation[] = [];
	const steps = slideSteps(shapes);
	const timeline = new Map(scheduleSlide(steps).map(item => [item.shape, item]));
	const order = new Map(flattenCanvasShapes(shapes).map((shape, i) => [shape.id, i]));
	const transforms = new Map<number, LayerMotion[]>();
	const moving = new Set<number>();
	// Edge covers reproduce the background. Fading them exposes the overhang midway through a fade.
	const covers = new Set<number>();
	for (const { end, scroll } of targets.values()) {
		for (let layer = end; layer < (scroll?.coverEnd ?? end); layer++) covers.add(layer);
	}
	for (const step of steps) {
		let trigger: PptxAnimation['trigger'] = step.start === 'click' ? 'onClick' : step.start === 'after' ? 'afterPrevious' : 'withPrevious';
		// PowerPoint uses the first effect on a layer to decide whether it is visible before the click.
		const entrance = (shape: AnimatedShape) => shape.kind === 'group' && !shape.motion.cue?.exit && (shape.motion.cue?.effect === 'grow' || shape.motion.cue?.effect === 'pop');
		const parallel = [...step.shapes].sort((a, b) => Number(entrance(b)) - Number(entrance(a)));
		for (const shape of [...parallel, ...(step.exits ?? [])]) {
			const target = targets.get(shape.id);
			if (!target) continue;
			const cue = motionCue(shape);
			const effect = powerPointEffect(shape, cue, target, page);
			if (!effect) continue;
			for (let layer = target.start; layer < target.end; layer++) {
				if (cue.effect === 'fade' && covers.has(layer)) continue;
				if (cue.effect === 'scroll' && target.scroll?.layer !== layer) continue;
				const { click, offset } = timeline.get(shape)!;
				if (layers && (cue.effect === 'scroll' || shape.kind === 'group' && target.center && (effect.emphasis === 'spin' || cue.effect === 'grow' || cue.effect === 'pop'))) {
					const list = transforms.get(layer) ?? [];
					list.push({ shape, click, offset, order: order.get(shape.id)!, center: target.center, distance: (target.scroll?.distance ?? 0) * target.scale, index: animations.length, cover: covers.has(layer) });
					transforms.set(layer, list);
				}
				animations.push({
					...effect, layer, trigger, groupDelay: Math.round(offset - cue.delay),
					additiveMotion: !!effect.motionPath && moving.has(layer),
					durationMs: Math.max(1, Math.round(shape.motion.duration)), delayMs: Math.round(cue.delay),
					timingCurve: cue.easing === 'ease-in-out' ? 'ease' : cue.easing,
					easing: cue.easing ?? (effect.motionPath ? 'ease-in-out' : undefined),
					repeatMode: shape.motion.loop ? 'untilEndOfSlide' : undefined,
				});
				if (effect.motionPath) moving.add(layer);
				trigger = 'withPrevious';
			}
		}
	}
	if (layers) for (const [layer, list] of transforms) composeGroupMotion(animations, list, layers[layer], page);
	return animations;
}

type NativeAnimation = NonNullable<PptxSlide['nativeAnimations']>[number];

function transitionEffect(item: NativeAnimation, unsupported: () => void): CanvasTransitionEffect {
	// DrawingML preset IDs are shared by entrances and exits, including the edge used by Fly.
	switch (item.presetId) {
		case 2: {
			const edges: Record<number, CanvasTransitionEffect> = { 1: 'drop', 2: 'right', 4: 'rise', 8: 'left' };
			const edge = edges[item.presetSubtype ?? 4];
			if (edge) return edge;
			break;
		}
		case 23: return 'grow';
		case 26: return 'pop';
		case 37: return 'rise';
	}
	const filter = item.effectFilter?.raw;
	if (filter && filter !== 'fade') unsupported();
	return filter === 'wipe(down)' ? 'drop' : filter === 'wipe(up)' ? 'rise' : 'fade';
}

/** Accept relative line segments. A curve or an absolute path needs a different coordinate mapping. */
function pathOffsets(path: string | undefined, page: SlideSize) {
	const parts = path?.trim().split(/\s+/u);
	if (!parts || parts[0] !== 'M' || parts.at(-1) !== 'E' || parts.length < 7 || parts.length % 3 !== 1) return undefined;
	const offsets = [];
	for (let i = 0; i < parts.length - 1; i += 3) {
		const x = Number(parts[i + 1]) * page.width, y = Number(parts[i + 2]) * page.height;
		if (i && parts[i] !== 'L' || !Number.isFinite(x) || !Number.isFinite(y)) return undefined;
		offsets.push({ x, y, offset: i / (parts.length - 4) });
	}
	return offsets;
}

function sampledMotion(item: NativeAnimation, page: SlideSize) {
	const tracks = item.attributeAnimations;
	if (!tracks?.length || tracks.length > 2) return undefined;
	const keys = tracks[0].keyframes;
	if (!keys || keys.length < 2 || keys[0].tm !== 0 || keys.at(-1)!.tm !== 100000) return undefined;
	const offsets = keys.map(({ tm }) => ({ x: 0, y: 0, offset: Number(tm) / 100000 }));
	for (const { attrName, keyframes } of tracks) {
		if (!keyframes || keyframes.length !== keys.length || (attrName !== 'ppt_x' && attrName !== 'ppt_y')) return undefined;
		const axis = attrName === 'ppt_x' ? 'x' : 'y';
		for (const [i, { tm, value }] of keyframes.entries()) {
			if (typeof tm !== 'number' || tm !== keys[i].tm || i && tm <= Number(keys[i - 1].tm) || typeof value !== 'string' || !value.startsWith('#' + attrName)) return undefined;
			const delta = Number(value.slice(attrName.length + 1));
			if (!Number.isFinite(delta)) return undefined;
			offsets[i][axis] = delta * (axis === 'x' ? page.width : page.height);
		}
	}
	const end = offsets.at(-1)!;
	for (const [easing, samples] of slideCurves) {
		if (keys.length === samples.length && samples.every(({ tm, progress }, i) =>
			keys[i].tm === tm && Math.abs(offsets[i].x - end.x * progress) < page.width * 1e-8
			&& Math.abs(offsets[i].y - end.y * progress) < page.height * 1e-8)) {
			return { easing, offsets: [offsets[0], end] };
		}
	}
	// Multi-segment tracks already include easing in their shared timestamps.
	return { easing: 'linear' as const, offsets };
}

/** One native target can expand to several editable layers, all sharing its timeline. */
export function drawAnimations(slide: Pick<PptxSlide, 'nativeAnimations'>, page: SlideSize, unsupported: () => void) {
	type Effect = { cue: CanvasMotionCue; duration: number; offsets?: ReturnType<typeof pathOffsets>; out?: CanvasMotion['out']; };
	const effects = new Map<string, Effect>();
	let step = 0, index = 0;
	for (const item of slide.nativeAnimations ?? []) {
		const { targetId, presetClass, durationMs, delayMs } = item;
		const start = item.startMode ?? item.trigger;
		const exit = presetClass === 'exit';
		const sampled = presetClass === 'path' && !item.motionPath ? sampledMotion(item, page) : undefined;
		const offsets = sampled?.offsets ?? (presetClass === 'path' ? pathOffsets(item.motionPath, page) : undefined);
		if (!targetId || !exit && presetClass !== 'entr' && !offsets || item.triggerShapeId) { unsupported(); continue; }
		if (start === 'onClick' || start === 'afterPrevious' || exit && !step) step++;
		const effect = transitionEffect(item, unsupported);
		const duration = Math.max(1, durationMs ?? (item.presetId === 1 ? 1 : 380));
		const delay = Math.max(0, delayMs ?? (start === 'afterPrevious' ? 0 : item.parGroupDelayMs ?? 0));
		const easing = item.accel && item.decel ? 'ease-in-out' : item.accel ? 'ease-in' : item.decel ? 'ease-out' : undefined;
		const cue: CanvasMotionCue = { step, index: index++, after: start === 'afterPrevious', delay, easing: sampled?.easing ?? easing ?? (offsets ? 'linear' : undefined) };
		const previous = effects.get(targetId);
		if (!previous) effects.set(targetId, { cue: { ...cue, effect: offsets ? 'move' : effect, exit }, duration, offsets });
		else if (exit && !previous.cue.exit && !previous.out && step > previous.cue.step) previous.out = { ...cue, effect, exit, duration };
		else unsupported();
	}
	return (id: string, shapes: CanvasShape[], first: number) => {
		const animation = effects.get(id);
		if (!animation) return;
		const { cue, duration, out, offsets } = animation;
		for (let index = first; index < shapes.length; index++) {
			const shape = shapes[index];
			const motion = presetMotion(shape, cue.effect!, !!cue.exit, cue);
			const keyframes = offsets?.map(({ x, y, offset }) => ({
				...motion.keyframes[0], offset, x: shape.x + x, y: shape.y + y,
			})) ?? motion.keyframes;
			shapes[index] = { ...shape, motion: { ...motion, cue, keyframes, duration, ...(out && { out }) } };
		}
	};
}

export function slideBounds(element: PptxElement, inGroup = false): SlideBounds {
	// The handler normalizes group children to the group's local pixels. Top-level
	// EMUs retain fractional positions that matter for aligned rules and images.
	const px = (value: number, emu?: number) => inGroup || emu === undefined ? value : emu / emuPerPixel;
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
