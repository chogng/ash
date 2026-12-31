import type { PptxSlide as NativeSlide, PptxElement as NativeElement, PptxImageProperties, ShapeStyle, TextStyle } from 'pptx-viewer-core';
import type { PptxCue, PptxDrawing, PptxElement, PptxGradient, PptxPicture, PptxSlide, PptxTextRun } from '../../common/powerPoint.js';

export const emuPerPixel = 9525;

type SlideSize = { width: number; height: number; };
type Transition = Exclude<PptxCue['effect'], 'move'>;
type NativeDrawing = Extract<NativeElement, { type: 'text' | 'shape' | 'connector'; }>;

function slideBounds(element: NativeElement, inGroup: boolean) {
	// The handler normalizes group children to the group's local pixels. Top-level
	// EMUs retain fractional positions that matter for aligned rules and images.
	const px = (value: number, emu?: number) => inGroup || emu === undefined ? value : emu / emuPerPixel;
	return {
		x: px(element.x, element.xEmu), y: px(element.y, element.yEmu),
		width: Math.max(1, px(element.width, element.widthEmu)), height: Math.max(1, px(element.height, element.heightEmu)),
		rotation: element.rotation ?? 0,
	};
}

function gradient(style?: ShapeStyle): PptxGradient | undefined {
	const stops = style?.fillGradientStops;
	if (!stops || stops.length < 2 || stops.length > 256) return undefined;
	return {
		angle: style.fillGradientAngle ?? 0, scaled: !!style.fillGradientScaled,
		stops: stops.map(({ color, position, opacity }) => ({ color, position: position / 100, opacity })),
	};
}

function picture(path: string | undefined, source: PptxImageProperties | undefined, videoPath: string | undefined, unsupported: () => void): PptxPicture | undefined {
	const x = source?.cropLeft ?? 0, y = source?.cropTop ?? 0;
	const w = 1 - x - (source?.cropRight ?? 0), h = 1 - y - (source?.cropBottom ?? 0);
	const left = Math.max(0, x), top = Math.max(0, y);
	const right = Math.min(1, x + w), bottom = Math.min(1, y + h);
	if (!(right > left && bottom > top)) { unsupported(); return undefined; }
	const mediaType = videoPath && /\.webm$/iu.test(videoPath) ? 'video/webm' : videoPath && /\.mp4$/iu.test(videoPath) ? 'video/mp4' : undefined;
	if (videoPath && !mediaType) unsupported();
	return {
		name: (videoPath ?? path ?? '').split('/').pop()!,
		imageId: path, equation: !!path && /\.wmf$/iu.test(path),
		video: videoPath && mediaType ? { id: videoPath, mediaType } : undefined,
		opacity: Math.min(1, Math.max(0, (source?.imageEffects?.alphaModFix ?? 100) / 100)),
		crop: { x: left, y: top, width: right - left, height: bottom - top },
		// Negative crop values are padding outside the bitmap in DrawingML.
		placement: { x: (left - x) / w, y: (top - y) / h, width: (right - left) / w, height: (bottom - top) / h },
	};
}

function arrow(value: ShapeStyle['connectorStartArrow']): PptxDrawing['startArrow'] {
	switch (value) {
		case 'triangle': case 'stealth': return 'triangle';
		case 'arrow': return 'line';
		case 'oval': return 'circle';
		case 'diamond': return 'diamond';
		default: return undefined;
	}
}

function textRun(text: string, style: TextStyle): PptxTextRun {
	const { fontFamily, fontSize, color, bold, italic, underline, strikethrough, align, lineSpacing } = style;
	return {
		text, fontFamily, fontSize, color, bold, italic, underline, strikethrough, lineSpacing,
		eastAsiaFont: style.eastAsiaFont || style.scriptFallbackFont,
		alignment: align === 'center' || align === 'right' || align === 'justify' ? align : 'left',
		lineHeight: style.lineSpacingExactPt ? style.lineSpacingExactPt * 4 / 3 : undefined,
		letterSpacing: (style.characterSpacing ?? 0) / 75,
		spaceBefore: style.paragraphSpacingBefore, spaceAfter: style.paragraphSpacingAfter,
		paragraphIndent: (style.paragraphMarginLeft ?? 0) + (style.paragraphIndent ?? 0),
	};
}

function textBody({ textStyle: body = {}, textSegments, text }: NativeDrawing): PptxDrawing['text'] {
	if (!textSegments?.length && !text) return undefined;
	// The summary describes the first run. Only paragraph properties carry over to later runs.
	let paragraph: TextStyle | undefined;
	const runs = textSegments?.length ? textSegments.map(segment => {
		if (segment.text === '\n') paragraph = undefined;
		else if (segment.text) paragraph ??= segment.paragraphProperties ?? {};
		const style = segment.style;
		return textRun(segment.text, paragraph ? {
			...style, ...paragraph,
			paragraphSpacingBefore: paragraph.paragraphSpacingBefore ?? style.paragraphSpacingBefore,
			paragraphSpacingAfter: paragraph.paragraphSpacingAfter ?? style.paragraphSpacingAfter,
		} : style);
	}) : [textRun(text!, body)];
	return {
		runs, wrap: body.textWrap !== 'none',
		verticalAlignment: body.vAlign === 'middle' || body.vAlign === 'bottom' ? body.vAlign : 'top',
		left: body.bodyInsetLeft, right: body.bodyInsetRight, top: body.bodyInsetTop, bottom: body.bodyInsetBottom,
	};
}

function drawing(shape: NativeDrawing, bounds: SlideSize): PptxDrawing {
	const { shapeStyle: style = {}, shapeType: type } = shape;
	const geometry = type || (shape.type === 'connector' ? 'line' : 'rect');
	const adjustment = shape.shapeAdjustments?.adj;
	return {
		geometry, placeholder: !!shape.placeholderType, text: textBody(shape),
		radius: geometry === 'roundRect' ? Math.min(bounds.width, bounds.height) * Math.max(0, Math.min(.5, (adjustment ?? 100000 / 6) / 100000)) : undefined,
		adjustment: geometry === 'triangle' ? (adjustment ?? 50000) / 100000 : geometry === 'star5' ? (adjustment ?? 19098) / 50000 : undefined,
		flipHorizontal: shape.flipHorizontal, flipVertical: shape.flipVertical,
		startArrow: arrow(style.connectorStartArrow), endArrow: arrow(style.connectorEndArrow),
		fill: style.fillMode !== 'none' && style.fillColor ? { color: style.fillColor, opacity: style.fillOpacity } : undefined,
		gradient: gradient(style),
		stroke: style.strokeFillMode === 'none' ? undefined : { color: style.strokeColor, opacity: style.strokeOpacity, width: style.strokeWidth },
		shadow: style.shadowColor ? {
			color: style.shadowColor, opacity: style.shadowOpacity, x: style.shadowOffsetX ?? 0, y: style.shadowOffsetY ?? 0, blur: style.shadowBlur ?? 0,
		} : undefined,
		innerShadow: style.innerShadowColor ? {
			color: style.innerShadowColor, opacity: style.innerShadowOpacity, x: style.innerShadowOffsetX ?? 0, y: style.innerShadowOffsetY ?? 0, blur: style.innerShadowBlur ?? 0,
		} : undefined,
	};
}

/** Project every nested value before structured cloning. Raw XML and SDK models stay in the worker. */
export function readSlide(slide: NativeSlide, page: SlideSize): PptxSlide {
	let partial = !!slide.transition;
	const unsupported = () => { partial = true; };
	function elements(items: readonly NativeElement[], inGroup = false): PptxElement[] {
		const result: PptxElement[] = [];
		for (const item of items) {
			const id = item.id, bounds = slideBounds(item, inGroup);
			switch (item.type) {
				case 'group':
					result.push({ id, bounds, kind: 'group', children: elements(item.children, true) });
					break;
				case 'text': case 'shape': case 'connector':
					result.push({ id, bounds, kind: 'drawing', drawing: drawing(item, bounds) });
					break;
				case 'image': case 'picture': case 'media': case 'ole': {
					const media = item.type === 'media';
					const ole = item.type === 'ole';
					if (ole || media && (item.mediaType !== 'video' || item.isLinked || !item.mediaPath)) unsupported();
					const path = ole ? item.previewImagePath : media ? item.posterFramePath : item.imagePath;
					const videoPath = media && !item.isLinked && item.mediaType === 'video' ? item.mediaPath : undefined;
					const image = picture(path, ole ? undefined : item, videoPath, unsupported);
					if (image) result.push({ id, bounds, kind: 'picture', picture: image });
					break;
				}
				default: unsupported();
			}
		}
		return result;
	}
	const backgroundImage = slide.backgroundImagePath ? picture(slide.backgroundImagePath, slide.backgroundImageProperties, undefined, unsupported) : undefined;
	const content = elements(slide.elements);
	const cues = [...animations(slide, page, unsupported)];
	return {
		id: slide.id, notes: slide.notes, backgroundColor: slide.backgroundColor,
		backgroundImage, backgroundGradient: gradient(slide.backgroundGradientFill),
		elements: content, animations: cues, partial,
	};
}

type NativeAnimation = NonNullable<NativeSlide['nativeAnimations']>[number];

function transitionEffect(item: NativeAnimation): Transition {
	switch (item.presetId) {
		case 1: return 'appear';
		case 2: {
			const edges: Record<number, Transition> = { 1: 'flyFromTop', 2: 'flyFromRight', 4: 'flyFromBottom', 8: 'flyFromLeft' };
			return edges[item.presetSubtype ?? 4] ?? 'unknown';
		}
		case 10: return 'fade';
		case 23: return 'zoom';
		case 26: return 'bounce';
		case 37: return 'float';
	}
	switch (item.effectFilter?.raw) {
		case 'wipe(down)': return 'wipeDown';
		case 'wipe(up)': return 'wipeUp';
		case 'fade': return 'fade';
		default: return 'unknown';
	}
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
	return offsets;
}

function* animations(slide: NativeSlide, page: SlideSize, unsupported: () => void): Iterable<PptxCue> {
	for (const item of slide.nativeAnimations ?? []) {
		const { targetId, presetClass, durationMs, delayMs } = item;
		const trigger = item.startMode ?? item.trigger;
		const start = trigger === 'onClick' || trigger === 'afterPrevious' ? trigger : 'withPrevious';
		const exit = presetClass === 'exit';
		const sampled = presetClass === 'path' && !item.motionPath ? sampledMotion(item, page) : undefined;
		const offsets = sampled ?? (presetClass === 'path' ? pathOffsets(item.motionPath, page) : undefined);
		if (!targetId || !exit && presetClass !== 'entr' && !offsets || item.triggerShapeId) { unsupported(); continue; }
		const duration = Math.max(1, durationMs ?? (item.presetId === 1 ? 1 : 380));
		const delay = Math.max(0, delayMs ?? (start === 'afterPrevious' ? 0 : item.parGroupDelayMs ?? 0));
		const easing = item.accel && item.decel ? 'ease-in-out' : item.accel ? 'ease-in' : item.decel ? 'ease-out' : undefined;
		if (offsets) yield { targetId, start, exit: false, offsets, effect: 'move', duration, delay, easing: sampled ? 'sampled' : easing ?? 'linear' };
		else yield { targetId, start, exit, effect: transitionEffect(item), duration, delay, easing };
	}
}
