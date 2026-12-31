import type { PptxAnimation, PptxCue, PptxDrawing, PptxGradient, PptxLayer, PptxTextRun } from '../../../../../../extensions/office/common/api.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { moveCanvasShape, type CanvasShape, type CanvasPathNode, type CanvasMotion, type CanvasMotionCue, type CanvasTransitionEffect } from '../../canvasEditor/common/model/canvasDocument.js';
import type { CanvasEffect } from '../../canvasEditor/common/model/canvasEffects.js';
import type { CanvasPaint } from '../../canvasEditor/common/model/canvasPaint.js';
import { canvasGroupChildGeometry, flattenCanvasShapes, mapCanvasShapes, pathNode, roundedRectangle } from '../../canvasEditor/common/model/canvasShapes.js';
import type { CanvasTextRun, CanvasTextStyle } from '../../canvasEditor/common/model/canvasText.js';
import { motionCue, presetMotion, scheduleSlide, slideSteps, type AnimatedShape } from '../common/slideAnimation.js';
import { slideCurves } from './slideCurves.js';
import { composeGroupMotion, type LayerMotion } from './slideTiming.js';

export type SlideBounds = Pick<CanvasShape, 'x' | 'y' | 'width' | 'height' | 'rotation'>;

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
		return { ...moveCanvasShape(shape, shape.x, shape.y, 0), children: shape.children.map(child => canvasGroupChildGeometry(local, child)) };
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

function powerPointEffect(shape: AnimatedShape, cue: CanvasMotionCue, target: SlideAnimationTarget): Omit<PptxAnimation, 'layer'> | undefined {
	const { effect, exit } = cue;
	const { scale, scroll } = target;
	switch (effect) {
		case 'scroll': {
			if (!scroll) return undefined;
			const angle = shape.rotation * Math.PI / 180;
			const distance = scroll.distance * scale;
			return { motion: [{ offset: 0, x: 0, y: 0 }, { offset: 1, x: Math.sin(angle) * distance, y: -Math.cos(angle) * distance }] };
		}
		case 'fade': return exit ? { exit: 'fadeOut' } : { entrance: 'fadeIn' };
		case 'grow': return exit ? { exit: 'zoomOut', direction: 'outSlightly' } : { entrance: 'zoomIn', direction: 'inSlightly' };
		case 'pop': return exit ? { exit: 'bounceOut' } : { entrance: 'bounceIn' };
		case 'rise': case 'drop': case 'left': case 'right': {
			const direction = ({ rise: 'fromBottom', drop: 'fromTop', left: 'fromLeft', right: 'fromRight' } as const)[effect];
			const hidden = shape.motion.keyframes[exit ? shape.motion.keyframes.length - 1 : 0];
			const travel = scale * (effect === 'left' || effect === 'right' ? hidden.x - shape.x : hidden.y - shape.y);
			return exit ? { exit: 'flyOut', direction, travel } : { entrance: 'flyIn', direction, travel };
		}
		default: {
			const frames = shape.motion.keyframes;
			if (frames.some(point => point.x !== shape.x || point.y !== shape.y)) {
				return { motion: frames.map(({ x, y, offset }) => ({ offset, x: (x - shape.x) * scale, y: (y - shape.y) * scale })) };
			}
			if (frames.some(point => point.rotation !== shape.rotation)) return { emphasis: 'spin' };
			if (frames[0].opacity !== frames.at(-1)!.opacity) return frames[0].opacity ? { exit: 'fadeOut' } : { entrance: 'fadeIn' };
			return undefined;
		}
	}
}

/** Follow playback order independently of paint order. Only the first emitted object starts each step. */
export function powerPointAnimations(shapes: readonly CanvasShape[], targets: ReadonlyMap<string, SlideAnimationTarget>, layers?: readonly PptxLayer[]): PptxAnimation[] {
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
			const effect = powerPointEffect(shape, cue, target);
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
					additiveMotion: !!effect.motion && moving.has(layer),
					durationMs: Math.max(1, Math.round(shape.motion.duration)), delayMs: Math.round(cue.delay),
					easing: cue.easing ?? (effect.motion ? 'ease-in-out' : undefined),
					repeatMode: shape.motion.loop ? 'untilEndOfSlide' : undefined,
				});
				if (effect.motion) moving.add(layer);
				trigger = 'withPrevious';
			}
		}
	}
	if (layers) for (const [layer, list] of transforms) composeGroupMotion(animations, list, layers[layer]);
	return animations;
}

/** Recover an editable Canvas curve only if every sample matches. */
function motionCurve(animation: PptxCue, page: SlideSize) {
	const { easing, offsets } = animation;
	if (easing !== 'sampled') return { easing, offsets };
	const end = offsets.at(-1)!;
	for (const [name, samples] of slideCurves.value) {
		if (offsets.length === samples.length && samples.every(({ offset, progress }, i) =>
			Math.abs(offsets[i].offset - offset) < 1e-5 && Math.abs(offsets[i].x - end.x * progress) < page.width * 1e-8
			&& Math.abs(offsets[i].y - end.y * progress) < page.height * 1e-8)) {
			return { easing: name, offsets: [offsets[0], end] };
		}
	}
	return { easing: 'linear' as const, offsets };
}

/** Only Slides chooses an editable preset or reports an approximation. */
function transitionPreset(effect: Exclude<PptxCue['effect'], 'move'>, unsupported: () => void): CanvasTransitionEffect {
	switch (effect) {
		case 'flyFromBottom': case 'float': return 'rise';
		case 'flyFromTop': return 'drop';
		case 'flyFromLeft': return 'left';
		case 'flyFromRight': return 'right';
		case 'zoom': return 'grow';
		case 'bounce': return 'pop';
		case 'appear': case 'fade': return 'fade';
		case 'wipeDown': unsupported(); return 'drop';
		case 'wipeUp': unsupported(); return 'rise';
		case 'unknown': unsupported(); return 'fade';
	}
}

/** One native target can expand to several editable layers, all sharing its timeline. */
export function drawAnimations(animations: readonly PptxCue[], page: SlideSize, unsupported: () => void) {
	type Effect = { cue: CanvasMotionCue; duration: number; offsets?: PptxCue['offsets']; out?: CanvasMotion['out']; };
	const effects = new Map<string, Effect>();
	let step = 0, index = 0;
	for (const animation of animations) {
		const { targetId, start, exit, duration, delay } = animation;
		const effect = animation.effect === 'move' ? 'move' : transitionPreset(animation.effect, unsupported);
		const { easing, offsets } = motionCurve(animation, page);
		if (start === 'onClick' || start === 'afterPrevious' || exit && !step) step++;
		const cue: CanvasMotionCue = { step, index: index++, after: start === 'afterPrevious', delay, easing };
		const previous = effects.get(targetId);
		if (!previous) effects.set(targetId, { cue: { ...cue, effect, exit }, duration, offsets });
		else if (exit && effect !== 'move' && !previous.cue.exit && !previous.out && step > previous.cue.step) previous.out = { ...cue, effect, exit, duration };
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

export function slideColor(value?: string, opacity = 1): string | undefined {
	if (!value || !/^#[\da-f]{6}$/iu.test(value)) return undefined;
	return opacity >= 1 ? value : value + Math.round(255 * Math.max(0, opacity)).toString(16).padStart(2, '0');
}

export function gradient(style: PptxGradient, bounds: SlideBounds): CanvasPaint {
	const stops = style.stops.map(stop => ({
		id: generateUuid(), position: Math.max(0, Math.min(1, stop.position)), color: slideColor(stop.color, stop.opacity) ?? '#ffffff',
	})).sort((a, b) => a.position - b.position);
	const angle = style.angle * Math.PI / 180;
	const width = style.scaled ? 1 : bounds.width, height = style.scaled ? 1 : bounds.height;
	const x = Math.cos(angle), y = Math.sin(angle);
	const length = Math.abs(width * x) + Math.abs(height * y);
	const dx = length * x / width, dy = length * y / height;
	const start = { x: .5 - dx / 2, y: .5 - dy / 2 };
	return {
		id: generateUuid(), type: 'linear', stops,
		handles: [start, { x: start.x + dx, y: start.y + dy }, { x: start.x - y / width, y: start.y + x / height }],
	};
}

function endpoint(node: CanvasPathNode, end: PptxDrawing['startArrow']): CanvasPathNode {
	return end ? { ...node, endpoint: `${end}-arrow` } : node;
}

function polygonNodes(shape: PptxDrawing): CanvasPathNode[] {
	const point = (x: number, y: number) => pathNode(shape.flipHorizontal ? 1 - x : x, shape.flipVertical ? 1 - y : y);
	const ratio = Math.max(0, Math.min(1, shape.adjustment ?? .5));
	if (shape.geometry === 'triangle') return [point(ratio, 0), point(1, 1), point(0, 1)];
	// Fit the outer pentagon to the frame. Alternate outer vertices with the inset points.
	const angle = Math.PI / 5;
	return Array.from({ length: 10 }, (_, i) => {
		const radius = i % 2 ? ratio : 1;
		return point(.5 + radius * Math.sin(i * angle) / (2 * Math.sin(2 * angle)),
			(1 - radius * Math.cos(i * angle)) / (1 + Math.cos(angle)));
	});
}

export function drawGeometry(shape: PptxDrawing, bounds: SlideBounds, unsupported: () => void): CanvasShape | undefined {
	const { geometry: type, radius } = shape;
	const line = type === 'line' || type === 'straightConnector1';
	const stroke = shape.stroke && (slideColor(shape.stroke.color, shape.stroke.opacity) ?? (line ? '#000000' : undefined));
	const strokeWidth = stroke ? Math.max(0, shape.stroke?.width ?? 4 / 3) : 0;
	const base = { ...bounds, id: generateUuid() };
	if (line) {
		if (!stroke) return undefined;
		const x = shape.flipHorizontal ? 1 : 0;
		const y = shape.flipVertical ? 1 : 0;
		const nodes = [
			endpoint(pathNode(x, y), shape.startArrow),
			endpoint(pathNode(1 - x, 1 - y), shape.endArrow),
		];
		return { ...base, kind: 'path', fill: stroke, stroke, strokeWidth, closed: false, nodes };
	}
	const paint = shape.gradient && gradient(shape.gradient, bounds);
	const solid = shape.fill && slideColor(shape.fill.color, shape.fill.opacity);
	if (!paint && !solid && !stroke) return undefined;
	const fill = solid ?? (paint && paint.type !== 'solid' ? paint.stops[0].color : '#00000000');
	const effects: CanvasEffect[] = [];
	for (const [type, shadow] of [['drop-shadow', shape.shadow], ['inner-shadow', shape.innerShadow]] as const) {
		if (!shadow) continue;
		const color = slideColor(shadow.color, shadow.opacity);
		if (color) effects.push({ id: generateUuid(), type, color, x: shadow.x, y: shadow.y, blur: shadow.blur });
	}
	const painted = { ...base, fill, ...(paint && { fills: [paint] }), ...(effects.length && { effects }) };
	if (type === 'triangle' || type === 'star5') {
		return { ...painted, kind: 'path', nodes: polygonNodes(shape), closed: true, stroke, strokeWidth };
	}
	if (type !== 'rect' && type !== 'roundRect' && type !== 'ellipse') unsupported();
	if (type === 'roundRect' || stroke && type !== 'ellipse') {
		const nodes = radius ? roundedRectangle(bounds.width, bounds.height, radius).nodes
			: [pathNode(0, 0), pathNode(1, 0), pathNode(1, 1), pathNode(0, 1)];
		return { ...painted, kind: 'path', nodes, closed: true, stroke, strokeWidth };
	}
	return { ...painted, kind: type === 'ellipse' ? 'ellipse' : 'rectangle' };
}

function textStyle(style: PptxTextRun, paragraphSpacing: number): CanvasTextStyle {
	const eastAsian = /[\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}\p{Script=Hangul}]/u.test(style.text);
	const family = [...new Set([style.fontFamily, eastAsian && style.eastAsiaFont]
		.filter(face => face && !face.startsWith('+') && face.length <= 120 && !/[\u0000-\u001f]/u.test(face)))].join(', ');
	const fontSize = style.fontSize && style.fontSize > 0 ? style.fontSize : 24;
	return {
		...(family && { fontFamily: family }), fontSize, fontWeight: style.bold ? 700 : 400,
		fontStyle: style.italic ? 'italic' : 'normal',
		textDecoration: style.underline ? 'underline' : style.strikethrough ? 'line-through' : 'none',
		textAlign: style.alignment ?? 'left',
		lineHeight: Math.max(1, style.lineHeight ?? fontSize * 1.2 * (style.lineSpacing ?? 1)),
		letterSpacing: style.letterSpacing ?? 0,
		paragraphSpacing, paragraphIndent: style.paragraphIndent ?? 0,
		fill: slideColor(style.color) ?? '#000000',
	};
}

/** Preserve run boundaries, including generated bullets and blank paragraphs. */
export function drawText(shape: PptxDrawing, bounds: SlideBounds): CanvasShape | undefined {
	const body = shape.text;
	if (!body) return undefined;
	const runs: CanvasTextRun[] = [];
	let text = '';
	let paragraphStart = true;
	let previousAfter = 0, spacing = 0;
	for (const segment of body.runs) {
		const start = text.length;
		text += segment.text;
		if (segment.text === '\n') { paragraphStart = true; continue; }
		if (!segment.text) continue;
		// Canvas stores paragraph spacing as the top margin on the next paragraph.
		if (paragraphStart) {
			paragraphStart = false;
			spacing = Math.max(0, previousAfter + (segment.spaceBefore ?? 0));
			previousAfter = segment.spaceAfter ?? 0;
		}
		const style = textStyle(segment, spacing);
		runs.push({ start, end: text.length, style });
	}
	const base = runs[0]?.style;
	if (!base?.fontSize) return undefined;
	// A centered single-line label can use the straight sides of the box. Other
	// text stays within the rectangle at the 45-degree point on each corner arc.
	const oneLine = !text.includes('\n') && body.verticalAlignment === 'middle' && bounds.height < 2 * (base.lineHeight ?? base.fontSize);
	const inset = oneLine ? 0 : (shape.radius ?? 0) * (1 - Math.SQRT1_2);
	const left = inset + (body.left ?? 9.6), top = inset + (body.top ?? 4.8);
	const width = Math.max(1, bounds.width - left - inset - (body.right ?? 9.6));
	const height = Math.max(1, bounds.height - top - inset - (body.bottom ?? 4.8));
	return {
		...bounds, x: bounds.x + left, y: bounds.y + top, width, height,
		id: generateUuid(), kind: 'text', text, ...base, fontSize: base.fontSize, fill: base.fill!,
		...(body.wrap === false && { textAutoResize: 'width' }),
		textVerticalAlign: body.verticalAlignment === 'middle' ? 'center' : body.verticalAlignment === 'bottom' ? 'bottom' : 'top',
		...(runs.length > 1 && { textRuns: runs }),
	};
}
