import type { CanvasBounds, CanvasFrame } from '../../../common/canvasGeometry.js';
import { getWindow, svg as createSvg } from '../../../../../../base/browser/dom.js';
import { generateUuid } from '../../../../../../base/common/uuid.js';
import { canvasGradientPosition, sampleCanvasPaint, type CanvasPaint } from '../../../common/model/canvasPaint.js';
import type { CanvasShape } from '../../../common/model/canvasDocument.js';

export function canvasPaintSource(svg: SVGSVGElement): string {
	const { XMLSerializer } = getWindow(svg);
	return 'data:image/svg+xml,' + encodeURIComponent(new XMLSerializer().serializeToString(svg));
}

export function canvasSvgRotation({ x, y, width, height, rotation }: CanvasFrame, inverse = false): string {
	return `rotate(${inverse ? -rotation : rotation} ${x + width / 2} ${y + height / 2})`;
}

const textures = new WeakMap<CanvasPaint, Map<string, string>>();

/** Angular and diamond gradients have no SVG paint server; embed a bounded texture so exported SVG is self-contained. */
function texture(document: Document, paint: CanvasPaint, width: number, height: number): string {
	const scale = Math.min(2, 2048 / Math.max(width, height));
	const w = Math.max(1, Math.ceil(width * scale));
	const h = Math.max(1, Math.ceil(height * scale));
	const key = `${w}:${h}`;
	let cache = textures.get(paint);
	if (!cache) {
		cache = new Map();
		textures.set(paint, cache);
	}
	const cached = cache.get(key);
	if (cached) {
		return cached;
	}
	const canvas = document.createElement('canvas');
	canvas.width = w;
	canvas.height = h;
	const context = canvas.getContext('2d')!;
	const image = context.createImageData(w, h);
	for (let y = 0; y < h; y++) {
		for (let x = 0; x < w; x++) {
			const color = sampleCanvasPaint(paint, paint.type === 'solid' ? 0 : canvasGradientPosition(paint, { x: (x + .5) / w, y: (y + .5) / h }));
			const index = (y * w + x) * 4;
			for (let channel = 0; channel < 4; channel++) {
				image.data[index + channel] = color[channel];
			}
		}
	}
	context.putImageData(image, 0, 0);
	const result = canvas.toDataURL('image/png');
	if (cache.size > 4) {
		cache.clear();
	}
	cache.set(key, result);
	return result;
}
// SVG interpolates straight RGB and alpha separately. The canvas model and
// Rust interpolate premultiplied stops. Preserve vector gradients and add
// samples only where the two interpolation rules would produce different ink.
function appendGradientStops(gradient: SVGGradientElement, paint: Exclude<CanvasPaint, { type: 'solid'; }>): void {
	const add = (offset: number, color: string, alpha: number) => gradient.append(createSvg(gradient.ownerDocument, 'stop', {
		attributes: { offset, 'stop-color': color, 'stop-opacity': alpha / 255 }
	}));
	const alpha = (color: string) => parseInt(color.slice(7) || 'ff', 16);
	for (const [index, stop] of paint.stops.entries()) {
		const previous = paint.stops[index - 1];
		const rgb = stop.color.slice(0, 7);
		const opacity = alpha(stop.color);
		if (previous && previous.position < stop.position && previous.color.slice(0, 7) !== rgb && alpha(previous.color) !== opacity) {
			// The transparent endpoint takes the adjacent color on this side
			// only. Two coincident stops preserve hard edges and the other side.
			if (!opacity) {
				add(stop.position, previous.color.slice(0, 7), 0);
			} else if (!alpha(previous.color)) {
				add(previous.position, rgb, 0);
			} else {
				const steps = Math.ceil(Math.sqrt(Math.abs(opacity - alpha(previous.color))));
				for (let i = 1; i < steps; i++) {
					const offset = previous.position + (stop.position - previous.position) * i / steps;
					const [r, g, b, a] = sampleCanvasPaint(paint, offset);
					add(offset, `rgb(${r},${g},${b})`, a);
				}
			}
		}
		add(stop.position, rgb, opacity);
	}
}

function paintServer(document: Document, paint: CanvasPaint, bounds: CanvasBounds): {
	fill: string;
	definition?: SVGElement;
} {
	if (paint.type === 'solid') {
		return { fill: paint.color };
	}
	const id = `paint-${generateUuid()}`;
	if (paint.type === 'angular' || paint.type === 'diamond') {
		const pattern = createSvg(document, 'pattern', { attributes: { id, patternUnits: 'userSpaceOnUse', ...bounds } });
		// Pattern content starts at its own origin; layer placement belongs to the tile, not the image.
		pattern.append(createSvg(document, 'image', { attributes: { x: 0, y: 0, width: bounds.width, height: bounds.height, href: texture(document, paint, bounds.width, bounds.height), preserveAspectRatio: 'none' } }));
		return { fill: `url(#${id})`, definition: pattern };
	}
	const [a, b, c] = paint.handles;
	const gradient = paint.type === 'linear' ? createSvg(document, 'linearGradient', { attributes: { x1: 0, y1: 0, x2: 1, y2: 0 } }) : createSvg(document, 'radialGradient', { attributes: { cx: 0, cy: 0, r: 1 } });
	gradient.id = id;
	gradient.setAttribute('gradientUnits', 'userSpaceOnUse');
	gradient.setAttribute('color-interpolation', 'sRGB');
	gradient.setAttribute('gradientTransform', `matrix(${(b.x - a.x) * bounds.width} ${(b.y - a.y) * bounds.height} ${(c.x - a.x) * bounds.width} ${(c.y - a.y) * bounds.height} ${bounds.x + a.x * bounds.width} ${bounds.y + a.y * bounds.height})`);
	appendGradientStops(gradient, paint);
	return { fill: `url(#${id})`, definition: gradient };
}

export function canvasPaintBackground(document: Document, paint: CanvasPaint, width: number, height: number): string {
	if (paint.type === 'angular' || paint.type === 'diamond') {
		return `url("${texture(document, paint, width, height)}")`;
	}
	const svg = createSvg(document, 'svg', { attributes: { width, height, viewBox: `0 0 ${width} ${height}` } });
	const server = paintServer(document, paint, { x: 0, y: 0, width, height });
	if (server.definition) {
		svg.append(server.definition);
	}
	svg.append(createSvg(document, 'rect', { attributes: { width, height, fill: server.fill } }));
	return `url("${canvasPaintSource(svg)}")`;
}
/** Chromium lacks plus-darker. A backdrop filter computes max(source + backdrop - 1, 0)
 * in sRGB, then restores source coverage, including transparent gradients and an empty backdrop. */
export function renderCanvasPlusDarker(document: Document, source: SVGGraphicsElement, bounds: CanvasBounds): SVGGElement {
	const group = createSvg(document, 'g'), definitions = createSvg(document, 'defs'), filterId = `blend-filter-${generateUuid()}`;
	const symbol = createSvg(document, 'svg', { attributes: { viewBox: `${bounds.x} ${bounds.y} ${bounds.width} ${bounds.height}`, width: bounds.width, height: bounds.height, overflow: 'visible' } });
	symbol.append(source);
	const sourceUrl = canvasPaintSource(symbol);
	// CSS filter primitives must use pixels: the editor's outer SVG viewport is only one pixel.
	const filter = createSvg(document, 'filter', { attributes: { id: filterId, filterUnits: 'userSpaceOnUse', primitiveUnits: 'userSpaceOnUse', x: 0, y: 0, width: bounds.width, height: bounds.height, 'color-interpolation-filters': 'sRGB' } });
	filter.append(createSvg(document, 'feImage', { attributes: { href: sourceUrl, x: 0, y: 0, width: bounds.width, height: bounds.height, preserveAspectRatio: 'none', result: 'paint' } }));
	for (const [input, result] of [['paint', 'opaquePaint'], ['SourceGraphic', 'opaqueBackdrop']]) {
		const transfer = createSvg(document, 'feComponentTransfer', { attributes: { in: input, result } });
		transfer.append(createSvg(document, 'feFuncA', { attributes: { type: 'linear', slope: 0, intercept: 1 } }));
		filter.append(transfer);
	}
	filter.append(createSvg(document, 'feComposite', { attributes: { in: 'opaquePaint', in2: 'opaqueBackdrop', operator: 'arithmetic', k2: 1, k3: 1, k4: -1, result: 'burn' } }));
	filter.append(createSvg(document, 'feComposite', { attributes: { in: 'burn', in2: 'paint', operator: 'in', result: 'coveredPaint' } }));
	filter.append(createSvg(document, 'feComposite', { attributes: { in: 'coveredPaint', in2: 'SourceGraphic', operator: 'in', result: 'coveredBlend' } }));
	filter.append(createSvg(document, 'feComposite', { attributes: { in: 'paint', in2: 'SourceGraphic', operator: 'out', result: 'uncoveredPaint' } }));
	filter.append(createSvg(document, 'feComposite', { attributes: { in: 'coveredBlend', in2: 'uncoveredPaint', operator: 'arithmetic', k2: 1, k3: 1 } }));
	definitions.append(filter);
	const foreign = createSvg(document, 'foreignObject', { attributes: { ...bounds } }), content = document.createElement('div');
	content.style.width = '100%';
	content.style.height = '100%';
	content.style.backdropFilter = `url(#${filterId})`;
	foreign.append(content);
	group.append(definitions, foreign);
	return group;
}

/** A filter image has no descendant DOM. Preserve container coordinates and clipping for
 * interaction hotspots, scrolling and keyboard focus without painting the source twice. */
function interactionTree(document: Document, shape: CanvasShape): SVGGraphicsElement {
	const container = shape.kind === 'frame' || shape.kind === 'group';
	const node = createSvg(document, container ? 'svg' : 'rect', {
		attributes: {
			x: shape.x, y: shape.y, width: shape.width, height: shape.height,
			transform: canvasSvgRotation(shape),
			'data-shape-id': shape.id, fill: '#00000000',
		}
	});
	if (shape.visible === false) { node.style.display = 'none'; }
	if (shape.kind === 'frame' || shape.kind === 'group') {
		const width = shape.kind === 'group' ? shape.contentWidth : shape.width;
		const height = shape.kind === 'group' ? shape.contentHeight : shape.height;
		node.setAttribute('viewBox', `0 0 ${width} ${height}`);
		node.setAttribute('preserveAspectRatio', 'none');
		node.setAttribute('overflow', shape.kind === 'frame' && shape.clip ? 'hidden' : 'visible');
		node.append(createSvg(document, 'rect', { attributes: { width, height, fill: '#00000000' } }));
		node.append(...shape.children.map(child => interactionTree(document, child)));
	}
	return node;
}
/** Paint layers are rendered back-to-front; opacity and blend belong to the whole paint, not each region. */

export function applyCanvasPaints(base: SVGGraphicsElement, shape: CanvasShape): SVGGraphicsElement {
	const document = base.ownerDocument, container = shape.kind === 'frame' || shape.kind === 'group' || shape.kind === 'image' || shape.kind === 'text';
	const bounds = {
		x: container ? 0 : shape.x,
		y: container ? 0 : shape.y,
		width: shape.kind === 'group' ? shape.contentWidth : shape.width,
		height: shape.kind === 'group' ? shape.contentHeight : shape.height
	};
	let root = base;
	if (shape.fills !== undefined) {
		const targets: SVGGraphicsElement[] = container || base.tagName === 'g' ? [...base.querySelectorAll<SVGGraphicsElement>(':scope > [data-design-fill]')] : base.getAttribute('fill') === 'none' ? [] : [base];
		if (targets.length) {
			if (targets[0] === base) {
				root = createSvg(document, 'g');
				for (const key of ['transform', 'opacity', 'data-shape-id', 'visibility', 'style']) {
					const value = base.getAttribute(key);
					if (value !== null) {
						root.setAttribute(key, value);
						base.removeAttribute(key);
					}
				}
				root.append(base);
			}
			const fills = createSvg(document, 'g', { attributes: { 'data-design-fills': '' } });
			for (const paint of shape.fills.slice().reverse()) {
				if (paint.visible === false || paint.opacity === 0) {
					continue;
				}
				const layer = createSvg(document, 'g', { attributes: { opacity: paint.opacity ?? 1, 'data-paint-id': paint.id } }), server = paintServer(document, paint, bounds);
				if (server.definition) {
					const defs = createSvg(document, 'defs');
					defs.append(server.definition);
					layer.append(defs);
				}
				for (const target of targets) {
					const clone = target.cloneNode(true) as SVGGraphicsElement;
					clone.removeAttribute('data-design-fill');
					clone.removeAttribute('stroke');
					clone.removeAttribute('stroke-width');
					clone.setAttribute('fill', server.fill);
					if (shape.kind === 'text') {
						const content = clone.firstElementChild as HTMLElement;
						Object.assign(content.style, {
							backgroundImage: canvasPaintBackground(document, paint, bounds.width, bounds.height),
							backgroundSize: '100% 100%',
							backgroundRepeat: 'no-repeat',
							backgroundClip: 'text',
							webkitBackgroundClip: 'text'
						});
						for (const node of [content, ...content.querySelectorAll<HTMLElement>('*')]) {
							node.style.webkitTextFillColor = 'transparent';
							node.style.color = 'transparent';
						}
					}
					layer.append(clone);
				}
				if (paint.blendMode === 'plus-darker') {
					fills.append(renderCanvasPlusDarker(document, layer, bounds));
				}
				else {
					layer.style.mixBlendMode = paint.blendMode ?? 'normal';
					fills.append(layer);
				}
			}
			for (const target of targets) {
				if (target === base) {
					target.setAttribute('fill', 'none');
				}
				else {
					target.remove();
				}
			}
			root.prepend(fills);
		}
	}
	for (const target of root.querySelectorAll('[data-design-fill]')) {
		target.removeAttribute('data-design-fill');
	}
	return root;
}

export function applyCanvasLayerBlend(root: SVGGraphicsElement, shape: CanvasShape, layerBounds?: CanvasBounds): SVGGraphicsElement {
	const document = root.ownerDocument;
	if (shape.blendMode === 'plus-darker') {
		const placed = layerBounds ?? { x: shape.x, y: shape.y, width: shape.width, height: shape.height }, wrapper = renderCanvasPlusDarker(document, root, placed);
		wrapper.dataset.shapeId = shape.id;
		root.removeAttribute('data-shape-id');
		const interactions = interactionTree(document, shape);
		interactions.removeAttribute('data-shape-id');
		interactions.setAttribute('data-design-hit-area', '');
		wrapper.append(interactions);
		return wrapper;
	}
	root.style.mixBlendMode = shape.blendMode === 'pass-through' ? 'normal' : shape.blendMode ?? 'normal';
	root.style.isolation = !shape.blendMode || shape.blendMode === 'pass-through' ? 'auto' : 'isolate';
	// Isolation alone does not establish a backdrop root for CSS backdrop filters.
	if (root.style.isolation === 'isolate') {
		root.style.filter = `${root.style.filter} opacity(1)`.trim();
	}
	return root;
}
