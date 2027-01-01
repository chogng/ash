import { svg as createSvg } from '../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { isArtifactWebLink } from '../../../artifact/common/artifactWebLink.js';
import type { CanvasDocument, CanvasShape } from '../../common/model/canvasDocument.js';
import { flattenCanvasShapes } from '../../common/model/canvasShapes.js';
import type { CanvasImageSource } from '../rendering/canvasMedia.js';
import { canvasExportBounds } from '../rendering/canvasRenderBounds.js';
import { canvasAnimation, renderCanvasScene } from '../rendering/svg/canvasSvgRenderer.js';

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
