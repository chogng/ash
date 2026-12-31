import { canvasSvgRotation, applyCanvasPaints, applyCanvasLayerBlend } from './canvasPaintRendering.js';
import { svg as createSvg } from '../../../../../base/browser/dom.js';
import { applyCanvasEffects, canvasEffectGeometry, canvasChildBackdrop } from './canvasEffectRendering.js';
import { canvasEffects, canvasEffectPadding } from '../../common/model/canvasEffects.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { canvasEndpointContours, canvasStrokeLayers, canvasVariableStrokeContours } from '../../common/model/canvasVectorStroke.js';
import type { CanvasPathLayers } from './canvasPathLayers.js';
import { needsCanvasPathGroup, canvasControlPoints, canvasPathStrokeContours, canvasPathFillContours, canvasPathData } from '../../common/model/canvasVector.js';
import { getCanvasVectorContours } from './canvasVectorGeometry.js';
import { measureCanvasText, renderCanvasTextFrame } from './canvasTextRendering.js';
import { isArtifactWebLink } from '../../../artifact/common/artifactWebLink.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { localize } from '../../../../../nls.js';
import type { CanvasDocument, CanvasShape } from '../../common/model/canvasDocument.js';
import { canvasTreeSome, flattenCanvasShapes } from '../../common/model/canvasShapes.js';
import { canvasBounds, canvasPointBounds, canvasPointFromCenter, placeCanvasFrame } from '../../common/canvasGeometry.js';

import type { CanvasImageSource } from './canvasMedia.js';

const hasBackdrop = canvasTreeSome(shape => !!shape.effects && canvasEffects(shape).some(effect => effect.visible !== false && effect.type === 'background-blur'));

function renderStrokePadding(shape: CanvasShape): number {
	// Outside miters can extend up to four stroke widths beyond the editable bounds.
	if (shape.kind === 'path') { return shape.strokeWidth * ((shape.strokeJoin ?? 'miter') === 'miter' ? 4 : 1); }
	if (shape.kind === 'frame') { return shape.clip ? 0 : Math.max(0, ...shape.children.map(renderStrokePadding)); }
	if (shape.kind === 'group') { return Math.max(0, ...shape.children.map(renderStrokePadding)) * shape.width / shape.contentWidth; }
	return 0;
}

function paintShape(element: SVGGraphicsElement, shape: CanvasShape, images: ReadonlyMap<string, CanvasImageSource>, backdrop: readonly SVGGraphicsElement[]): SVGGraphicsElement {
	const effects = canvasEffects(shape).some(effect => effect.visible !== false);
	// Backdrop snapshots and blend filter inputs cannot reference session-local blob URLs.
	for (const image of element.querySelectorAll('image')) {
		const source = [...images.values()].find(source => source.url === image.getAttribute('href'));
		if (source?.embeddedUrl) { image.setAttribute('href', source.embeddedUrl); }
	}
	if (shape.effects && 'x' in shape.effects) {
		element.style.filter = `drop-shadow(${shape.effects.x}px ${shape.effects.y}px ${shape.effects.blur / 2}px ${shape.effects.color})`;
	}
	const geometry = effects && Array.isArray(shape.effects) ? canvasEffectGeometry(element, shape) : undefined;
	const painted = applyCanvasPaints(element, shape);
	if (!effects && shape.blendMode !== 'plus-darker') { return applyCanvasLayerBlend(painted, shape); }
	const bounds = getCanvasRenderBounds([{ ...shape, rotation: 0 }]);
	const stroke = renderStrokePadding(shape);
	const content = { x: bounds.x - stroke, y: bounds.y - stroke, width: bounds.width + stroke * 2, height: bounds.height + stroke * 2 };
	const result = applyCanvasEffects(painted, geometry, shape, content, backdrop);
	const rotated = getCanvasRenderBounds([shape]), padding = canvasEffectPadding(shape) + stroke;
	return applyCanvasLayerBlend(result, shape, { x: rotated.x - padding, y: rotated.y - padding, width: rotated.width + padding * 2, height: rotated.height + padding * 2 });
}

/** Canvas and export share SVG construction; user text never becomes markup. */
export function renderCanvasShape(shape: CanvasShape, previous?: SVGGraphicsElement, images: ReadonlyMap<string, CanvasImageSource> = new Map(), backdrop: readonly SVGGraphicsElement[] = [], retained?: WeakMap<Element, CanvasShape>, layers?: CanvasPathLayers): SVGGraphicsElement {
	if (previous && retained?.get(previous) === shape) return previous;
	if (previous) retained?.delete(previous);
	const element = renderShape(shape, previous, images, backdrop, retained, layers);
	// External media, text editing, filter inputs and boolean geometry can change without a model edit.
	// Retain a container only when every child is also independent of these inputs.
	if (retained && !shape.effects && !shape.fills && !shape.blendMode && shape.kind !== 'image' && shape.kind !== 'text'
		&& !(shape.kind === 'group' && shape.booleanOperation)
		&& (shape.kind !== 'frame' && shape.kind !== 'group' || !layers && shape.children.every((child, i) => retained.get(element.children[i + (shape.kind === 'frame' ? 1 : 0)]) === child))) {
		retained.set(element, shape);
	}
	return element;
}

function renderShape(shape: CanvasShape, previous: SVGGraphicsElement | undefined, images: ReadonlyMap<string, CanvasImageSource>, backdrop: readonly SVGGraphicsElement[], retained?: WeakMap<Element, CanvasShape>, layers?: CanvasPathLayers): SVGGraphicsElement {
	const tag = shape.kind === 'path' && needsCanvasPathGroup(shape) ? 'g' : ({ rectangle: 'rect', ellipse: 'ellipse', path: 'path', text: 'svg', group: 'svg', frame: 'svg', image: 'svg' } as const)[shape.kind];
	// The plus-darker filter reparents its source into a temporary SVG during serialization.
	const element = shape.fills === undefined && !shape.effects && shape.blendMode !== 'plus-darker' && previous?.tagName === tag ? previous : createSvg(mainWindow.document, tag);
	element.dataset.shapeId = shape.id;
	element.removeAttribute('visibility');
	element.setAttribute('transform', canvasSvgRotation(shape));
	element.setAttribute('fill', shape.fill);
	element.style.display = shape.visible === false ? 'none' : '';
	element.setAttribute('opacity', `${shape.opacity ?? 1}`);
	element.style.filter = '';
	if (shape.kind === 'ellipse') {
		for (const [key, value] of Object.entries({ cx: shape.x + shape.width / 2, cy: shape.y + shape.height / 2, rx: shape.width / 2, ry: shape.height / 2 })) { element.setAttribute(key, `${value}`); }
	} else if (shape.kind === 'path') {
		if (tag === 'g') {
			const contours = canvasPathFillContours(shape), colors = [...new Set([...(shape.network ? [shape.fill] : []), ...contours.map(contour => contour.fill ?? shape.fill)])];
			const children: SVGElement[] = colors.map(color => {
				const fill = createSvg(mainWindow.document, 'path');
				fill.setAttribute('data-design-fill', ''); fill.setAttribute('d', canvasPathData(contours.filter(contour => (contour.fill ?? shape.fill) === color), shape)); fill.setAttribute('fill', color); fill.setAttribute('fill-rule', shape.network ? 'nonzero' : shape.fillRule ?? 'nonzero'); return fill;
			});
			if (shape.strokeWidth) {
				const variable = canvasVariableStrokeContours(shape);
				const filledStroke = (contours: ReturnType<typeof canvasEndpointContours>) => { const path = createSvg(mainWindow.document, 'path'); path.setAttribute('data-design-stroke', ''); path.setAttribute('d', canvasPathData(contours, shape)); path.setAttribute('fill', shape.stroke ?? shape.fill); path.setAttribute('fill-rule', 'nonzero'); children.push(path); };
				if (variable.length) { filledStroke(variable); }
				else {
					for (const layer of canvasStrokeLayers(shape)) {
						const stroke = createSvg(mainWindow.document, 'path');
						stroke.setAttribute('data-design-stroke', ''); stroke.setAttribute('d', canvasPathData(layer.contours, shape)); stroke.setAttribute('fill', 'none');
						for (const [key, value] of Object.entries({ stroke: shape.stroke ?? shape.fill, 'stroke-width': layer.width, 'stroke-linecap': shape.dashArray?.length ? shape.strokeCap ?? 'butt' : 'butt', 'stroke-linejoin': shape.strokeJoin ?? 'miter', 'stroke-dasharray': shape.dashArray?.join(' ') || 'none' })) { stroke.setAttribute(key, String(value)); }
						if (layer.alignment !== 'center') {
							const id = `stroke-${generateUuid()}`, outside = layer.alignment === 'outside', clip = createSvg(mainWindow.document, outside ? 'mask' : 'clipPath'); clip.id = id;
							const boundary = createSvg(mainWindow.document, 'path'); boundary.setAttribute('d', canvasPathData(layer.contours, shape)); boundary.setAttribute('fill', outside ? '#000000' : '#ffffff'); boundary.setAttribute('fill-rule', shape.fillRule ?? 'nonzero'); boundary.setAttribute('clip-rule', shape.fillRule ?? 'nonzero');
							if (outside) {
								clip.setAttribute('maskUnits', 'userSpaceOnUse'); clip.setAttribute('maskContentUnits', 'userSpaceOnUse');
								const bounds = canvasPointBounds(layer.contours.flatMap(contour => canvasControlPoints(contour.nodes)));
								const pad = layer.width * 4 + 1;
								const left = bounds.x * shape.width + shape.x - pad, top = bounds.y * shape.height + shape.y - pad;
								const width = bounds.width * shape.width + pad * 2, height = bounds.height * shape.height + pad * 2;
								const background = createSvg(mainWindow.document, 'rect');
								for (const [key, value] of Object.entries({ x: left, y: top, width, height })) { background.setAttribute(key, String(value)); clip.setAttribute(key, String(value)); }
								background.setAttribute('fill', '#ffffff'); clip.append(background);
							}
							clip.append(boundary); children.push(clip); stroke.setAttribute(outside ? 'mask' : 'clip-path', `url(#${id})`);
						}
						children.push(stroke);
					}
					const ends = canvasEndpointContours(shape); if (ends.length) { filledStroke(ends); }
				}
			}
			element.replaceChildren(...children); return paintShape(element, shape, images, backdrop);
		}
		element.setAttribute('d', canvasPathData(canvasPathStrokeContours(shape), shape));
		element.setAttribute('fill', canvasPathStrokeContours(shape).some(contour => contour.closed) ? shape.fill : 'none');
		element.setAttribute('fill-rule', shape.fillRule ?? 'nonzero');
		element.setAttribute('stroke', shape.stroke ?? shape.fill);
		element.setAttribute('stroke-width', `${shape.strokeWidth}`);
		element.setAttribute('stroke-linecap', shape.strokeCap ?? 'butt');
		element.setAttribute('stroke-linejoin', shape.strokeJoin ?? 'miter');
		element.setAttribute('stroke-dasharray', shape.dashArray?.join(' ') || 'none');
	} else {
		for (const key of ['x', 'y', 'width', 'height'] as const) { element.setAttribute(key, `${shape[key]}`); }
		if (shape.kind === 'group' || shape.kind === 'frame') {
			element.setAttribute('viewBox', shape.kind === 'group' ? `0 0 ${shape.contentWidth} ${shape.contentHeight}` : `0 0 ${shape.width} ${shape.height}`);
			element.setAttribute('overflow', shape.kind === 'frame' && shape.clip ? 'hidden' : 'visible');
			element.setAttribute('preserveAspectRatio', 'none');
			const children: SVGElement[] = [];
			if (shape.kind === 'frame') {
				const background = element.firstElementChild?.tagName === 'rect' && !element.firstElementChild.hasAttribute('data-shape-id') ? element.firstElementChild : createSvg(mainWindow.document, 'rect');
				background.setAttribute('data-design-fill', ''); background.setAttribute('width', `${shape.width}`);
				background.setAttribute('height', `${shape.height}`);
				background.setAttribute('fill', shape.fill);
				children.push(background as SVGRectElement);
			}
			if (shape.kind === 'group' && shape.booleanOperation) {
				const path = createSvg(mainWindow.document, 'path');
				path.setAttribute('data-design-fill', ''); path.setAttribute('d', canvasPathData(getCanvasVectorContours(shape), { x: 0, y: 0, width: shape.contentWidth, height: shape.contentHeight }));
				path.setAttribute('fill', shape.fill); path.setAttribute('fill-rule', 'nonzero');
				children.push(path);
			} else {
				const needsBackdrop = !layers && hasBackdrop(shape.children);
				const behind = needsBackdrop ? canvasChildBackdrop(shape, backdrop, element.ownerDocument) : [];
				if (needsBackdrop && shape.kind === 'frame') {
					const background = createSvg(mainWindow.document, 'rect');
					background.setAttribute('width', String(shape.width)); background.setAttribute('height', String(shape.height)); background.setAttribute('fill', shape.fill);
					behind.push(applyCanvasPaints(background, { ...shape, kind: 'rectangle', x: 0, y: 0, rotation: 0, effects: undefined }));
				}
				const byId = retained ? new Map(Array.from(element.children, child => [child.getAttribute('data-shape-id'), child as SVGGraphicsElement])) : undefined;
				const count = layers?.count(shape) ?? shape.children.length;
				for (let index = 0; index < count; index++) {
					const batch = layers?.batch(index, shape);
					if (batch) {
						children.push(batch.element);
						index += batch.count - 1;
						continue;
					}
					const child = layers?.shape(index, shape) ?? shape.children[index];
					const prior = byId ? byId.get(child.id) : element.children[index + (shape.kind === 'frame' ? 1 : 0)] as SVGGraphicsElement | undefined;
					const rendered = renderCanvasShape(child, prior, images, behind, retained, layers);
					children.push(rendered); behind.push(rendered);
				}
			}
			if (shape.kind === 'frame' && shape.layoutGuide) {
				const guide = createSvg(mainWindow.document, 'svg');
				guide.setAttribute('data-layout-guide', ''); guide.setAttribute('width', `${shape.width}`); guide.setAttribute('height', `${shape.height}`); guide.style.pointerEvents = 'none';
				const pattern = createSvg(mainWindow.document, 'pattern');
				pattern.id = `guide-${shape.id}`; pattern.setAttribute('width', `${shape.layoutGuide.size}`); pattern.setAttribute('height', `${shape.layoutGuide.size}`); pattern.setAttribute('patternUnits', 'userSpaceOnUse');
				const path = createSvg(mainWindow.document, 'path'); path.setAttribute('d', `M ${shape.layoutGuide.size} 0 L 0 0 0 ${shape.layoutGuide.size}`); path.setAttribute('fill', 'none'); path.setAttribute('stroke', shape.layoutGuide.color); path.setAttribute('stroke-width', '1'); pattern.append(path);
				const rect = createSvg(mainWindow.document, 'rect'); rect.setAttribute('width', '100%'); rect.setAttribute('height', '100%'); rect.setAttribute('fill', `url(#${pattern.id})`); guide.append(pattern, rect); children.push(guide);
			}
			for (const [index, child] of children.entries()) {
				const previous = element.children[index];
				if (!previous) { element.append(child); }
				else if (previous !== child) {
					if (retained) element.insertBefore(child, previous);
					else previous.replaceWith(child);
				}
			}
			while (element.children.length > children.length) { element.lastElementChild!.remove(); }
		} else if (shape.kind === 'image') {
			const source = images.get(shape.assetVersionId);
			if (!source) { throw new Error(localize('sessions.design.imageSourceMissing', 'Image preview is missing: {0}', shape.assetVersionId)); }
			const crop = shape.crop;
			element.setAttribute('viewBox', `${crop.x * source.width} ${crop.y * source.height} ${crop.width * source.width} ${crop.height * source.height}`);
			element.setAttribute('overflow', 'hidden');
			element.setAttribute('preserveAspectRatio', 'xMidYMid slice');
			const image = element.firstElementChild?.tagName === 'image' ? element.firstElementChild : createSvg(mainWindow.document, 'image');
			image.setAttribute('href', source.url);
			image.setAttribute('width', `${source.width}`);
			image.setAttribute('height', `${source.height}`);
			if (image.parentNode !== element) { element.replaceChildren(image); }
		} else if (shape.kind === 'text') {
			element.setAttribute('overflow', shape.textTruncate ? 'hidden' : 'visible');
			element.setAttribute('viewBox', `0 0 ${shape.width} ${shape.height}`);
			const foreignObject = createSvg(mainWindow.document, 'foreignObject'); foreignObject.setAttribute('data-design-fill', '');
			foreignObject.setAttribute('width', String(shape.width)); foreignObject.setAttribute('height', String(shape.height));
			foreignObject.style.overflow = 'visible';
			const content = renderCanvasTextFrame(mainWindow.document, shape);
			foreignObject.append(content);
			element.replaceChildren(foreignObject);
		}
	}
	return paintShape(element, shape, images, backdrop);
}

export function canvasAnimationKeyframes(shape: CanvasShape) {
	return shape.motion?.keyframes.map(frame => ({
		offset: frame.offset, opacity: frame.opacity,
		transform: `translate(${frame.x - shape.x}px, ${frame.y - shape.y}px) rotate(${frame.rotation}deg)`,
	})) ?? [];
}

export function canvasAnimation(shape: CanvasShape, className: string, rules: string[]): string {
	const motion = shape.motion;
	if (!motion) return 'none';
	const keyframes = canvasAnimationKeyframes(shape).map(frame => `  ${frame.offset * 100}% { transform: ${frame.transform}; opacity: ${frame.opacity}; }`);
	rules.push(`@keyframes ${className}-motion {\n${keyframes.join('\n')}\n}`);
	return `${className}-motion ${motion.duration}ms linear ${motion.loop ? 'infinite' : '1'} both`;
}

function animateCanvasSvg(svg: SVGSVGElement, shapes: readonly CanvasShape[]): void {
	const moving = new Map(flattenCanvasShapes(shapes).filter(shape => shape.motion).map(shape => [shape.id, shape]));
	if (!moving.size) return;
	const rules: string[] = [];
	for (const element of svg.querySelectorAll<SVGGraphicsElement>('[data-shape-id]')) {
		const shape = moving.get(element.dataset.shapeId!);
		if (!shape) continue;
		const name = 'layer-' + rules.length;
		element.classList.add(name);
		const animation = canvasAnimation(shape, name, rules);
		rules.push(`.${name}{transform-origin:${shape.x + shape.width / 2}px ${shape.y + shape.height / 2}px;animation:${animation}}`);
	}
	const style = createSvg(mainWindow.document, 'style');
	style.textContent = `@media (prefers-reduced-motion: no-preference){${rules.join('\n')}}`;
	svg.prepend(style);
}

export function canvasExportBounds(shapes: readonly CanvasShape[], margin = 0, animate = false) {
	const bounds = getCanvasRenderBounds(animate ? shapes.flatMap(shape =>
		[shape, ...(shape.motion?.keyframes.map(frame => ({ ...shape, ...frame })) ?? [])]) : shapes);
	const padding = margin + Math.max(0, ...shapes.map(shape => renderStrokePadding(shape) + canvasEffectPadding(shape)));
	return { x: bounds.x - padding, y: bounds.y - padding, width: bounds.width + padding * 2, height: bounds.height + padding * 2 };
}

export function renderCanvasScene(svg: SVGSVGElement, shapes: readonly CanvasShape[], images: ReadonlyMap<string, CanvasImageSource>): void {
	const backdrop: SVGGraphicsElement[] = [];
	for (const shape of shapes) {
		const rendered = renderCanvasShape(shape, undefined, images, backdrop);
		svg.append(rendered);
		backdrop.push(rendered);
	}
}

export function exportCanvasSvg(document: CanvasDocument, images: ReadonlyMap<string, CanvasImageSource> = new Map(), margin = 0, links?: ReadonlyMap<string, string>, animate = false): string {
	const svg = createSvg(mainWindow.document, 'svg');
	const { x, y, width, height } = canvasExportBounds(document.shapes, margin, animate);
	svg.setAttribute('viewBox', `${x} ${y} ${width} ${height}`);
	svg.setAttribute('width', String(width));
	svg.setAttribute('height', String(height));
	renderCanvasScene(svg, document.shapes, images);
	if (animate) animateCanvasSvg(svg, document.shapes);
	return serializeCanvasSvg(svg, links);
}

/** Export only the painted geometry, approved links and any presentation styles. */
export function serializeCanvasSvg(svg: SVGSVGElement, links?: ReadonlyMap<string, string>): string {
	for (const guide of svg.querySelectorAll('[data-layout-guide], [data-design-hit-area]')) { guide.remove(); }
	for (const element of svg.querySelectorAll('[data-shape-id], [data-paint-id], [data-design-fills]')) {
		const href = links?.get(element.getAttribute('data-shape-id') ?? '');
		if (href && !element.closest('a, defs, mask, clipPath, filter')) {
			const anchor = createSvg(mainWindow.document, 'a');
			anchor.setAttribute('href', href);
			anchor.setAttribute('rel', 'noreferrer noopener');
			element.replaceWith(anchor);
			anchor.append(element);
		}
		for (const attribute of ['data-shape-id', 'data-paint-id', 'data-design-fills']) element.removeAttribute(attribute);
	}
	for (const span of svg.querySelectorAll<HTMLElement>('[data-canvas-text-link]')) {
		const url = span.dataset.canvasTextLink;
		delete span.dataset.canvasTextLink;
		const href = url?.startsWith('#') ? links?.get(url) : isArtifactWebLink(url) ? url : undefined;
		if (!href || span.closest('a, defs, mask, clipPath, filter')) continue;
		const link = span.ownerDocument.createElement('a');
		link.setAttribute('href', href);
		link.rel = 'noreferrer noopener';
		link.style.color = 'inherit';
		link.style.textDecoration = 'none';
		span.replaceWith(link);
		link.append(span);
	}
	return new mainWindow.XMLSerializer().serializeToString(svg) + '\n';
}

/** Unclipped containers include overflowing content in exports without changing their editable geometry. */
export function getCanvasRenderBounds(shapes: readonly CanvasShape[]): { x: number; y: number; width: number; height: number; } {
	return canvasBounds(shapes.filter(shape => shape.visible !== false).flatMap(shape => {
		if (shape.kind === 'path') {
			const points = [...canvasPathStrokeContours(shape), ...canvasEndpointContours(shape), ...canvasVariableStrokeContours(shape)]
				.flatMap(contour => canvasControlPoints(contour.nodes))
				.map(point => canvasPointFromCenter(shape, (point.x - .5) * shape.width, (point.y - .5) * shape.height));
			return points.length ? [shape, { ...canvasPointBounds(points, 1), rotation: 0 }] : [shape];
		}
		if (shape.kind === 'text' && !shape.textTruncate) {
			const size = measureCanvasText(shape, shape.textAutoResize === 'width' && shape.sizing?.width !== 'fill' && !shape.sizeLimits?.maxWidth ? undefined : shape.width);
			const offset = shape.textVerticalAlign === 'center' ? (shape.height - size.height) / 2 : shape.textVerticalAlign === 'bottom' ? shape.height - size.height : 0;
			const dy = offset + size.height / 2 - shape.height / 2;
			const center = canvasPointFromCenter(shape, 0, dy);
			return [shape, { ...shape, x: center.x - shape.width / 2, y: center.y - size.height / 2, width: Math.max(shape.width, size.width), height: size.height }];
		}
		if ((shape.kind !== 'frame' && shape.kind !== 'group') || (shape.kind === 'frame' && shape.clip) || shape.children.length === 0) { return [shape]; }
		const child = getCanvasRenderBounds(shape.children);
		const scale = shape.kind === 'group' ? shape.width / shape.contentWidth : 1;
		return [shape, placeCanvasFrame(shape, { ...child, rotation: 0 }, scale)];
	}));
}
