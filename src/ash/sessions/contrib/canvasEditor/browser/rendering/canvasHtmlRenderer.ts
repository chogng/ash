import { mainWindow } from '../../../../../base/browser/window.js';
import { localize } from '../../../../../nls.js';
import { isArtifactWebLink } from '../../../artifact/common/artifactWebLink.js';
import type { CanvasDocument, CanvasShape } from '../../common/model/canvasDocument.js';
import { canvasLinkFrames, canvasLinkHref, frameHref, relativePageHref, type RelativePage, resolveCanvasPage, canvasObjectLink } from '../../common/model/canvasInteractions.js';
import { flattenCanvasShapes, isVisible, isVisibleFrame, visibleShape } from '../../common/model/canvasShapes.js';
import type { CanvasImageSource } from './canvasMedia.js';
import { exportCanvasSvg } from './canvasSvgRenderer.js';

export interface CanvasPageShare {
	readonly links: 'prototype' | 'objects';
	readonly relativeLinks?: readonly RelativePage[];
	isPage(shape: CanvasShape): boolean;
	description?(count: number): string;
	page(frame: CanvasShape, index: number): { label: string; slug: string; };
	navigation(current: number, target: number, count: number, label: string): { text: string; rel?: 'prev' | 'next'; } | undefined;
}

export type CanvasHtmlLayout = 'board' | 'motion' | CanvasPageShare;

export function renderCanvasPage(document: CanvasDocument, path: string, sections: string, navigation = '') {
	const title = mainWindow.document.createElement('title');
	title.textContent = document.title || 'Ash';
	const background = document.background && /^#[0-9a-f]{6}$/iu.test(document.background) ? document.background : '#ffffff';
	const content = `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
${title.outerHTML}
<style>
body{margin:0;font:16px system-ui}
main{background:${background}}
nav{display:flex;flex-wrap:wrap;justify-content:center;gap:16px;padding:16px}
nav a{color:inherit;text-decoration:none}
nav a:hover,nav a[aria-current]{text-decoration:underline;text-underline-offset:4px}
section{max-width:100%;width:fit-content;margin:0 auto}
section+section{margin-top:32px}
section>svg{display:block;max-width:100%;height:auto}
</style>
</head><body>${navigation}<main>${sections}</main></body></html>\n`;
	return { path: path + 'index.html', contentType: 'text/html' as const, content };
}

function objectLinks(shapes: readonly CanvasShape[], layout: CanvasHtmlLayout, destinations?: ReadonlyMap<string, string>): ReadonlyMap<string, string> {
	// Object IDs and text fragments both map to approved public hrefs. No private IDs reach the SVG.
	const links = new Map(destinations);
	for (const shape of flattenCanvasShapes(shapes)) {
		if (!shape.interactions?.length || (layout === 'board' && shape.kind !== 'image')) continue;
		const step = shape.interactions.find(item => item.trigger === 'click')?.actions[0];
		const href = typeof layout === 'object' && layout.links === 'prototype' && step ? canvasLinkHref(step) : canvasObjectLink(shape)?.href;
		if (!href) continue;
		const destination = isArtifactWebLink(href) ? new URL(href).href : destinations?.get(href);
		if (destination) links.set(shape.id, destination);
	}
	return links;
}

export const websitePages: CanvasPageShare = {
	links: 'prototype',
	isPage: isVisibleFrame,
	page: (frame, index) => ({
		label: frame.name || localize('sessions.artifacts.pageNumber', 'Page {0}', index + 1),
		slug: frame.name?.toLowerCase().replace(/[^a-z0-9]+/gu, '-').slice(0, 54).replace(/^-|-$/gu, '') || 'page-' + (index + 1),
	}),
	navigation: (_current, _target, _count, label) => ({ text: label }),
};

export function generateStandaloneWebsite(document: CanvasDocument, images: ReadonlyMap<string, CanvasImageSource>): string | undefined {
	return renderCanvasPages(document, images, websitePages, true)[0]?.content;
}

export function renderCanvasPages(document: CanvasDocument, images: ReadonlyMap<string, CanvasImageSource>, layout: CanvasHtmlLayout, standalone = false) {
	const visible = document.shapes.filter(typeof layout === 'object' ? layout.isPage : isVisible).map(visibleShape);
	if (!visible.length) return [];
	if (layout === 'board' || layout === 'motion') {
		const board = exportCanvasSvg({ ...document, shapes: visible }, images, 24, layout === 'board' ? objectLinks(visible, layout) : undefined, layout === 'motion');
		return [renderCanvasPage(document, '', `<section>${board}</section>`)];
	}

	const used = new Set<string>();
	const pages = visible.map((frame, index) => {
		const { label, slug: base } = layout.page(frame, index);
		let slug = index === 0 ? '' : base;
		for (let suffix = 2; used.has(slug); suffix++) slug = base + '-' + suffix;
		used.add(slug);
		return { frame, label, index, path: slug ? slug + '/' : '', id: 'page-' + (index + 1) };
	});
	const frames = layout.relativeLinks ? canvasLinkFrames(visible) : [];
	const render = (page: typeof pages[number]) => {
		const nav = mainWindow.document.createElement('nav');
		const destinations = new Map<string, string>();
		for (const target of pages) {
			const href = standalone ? '#' + target.id : (page.path ? '../' : './') + target.path;
			if (target.frame.kind === 'frame' && !target.frame.component) destinations.set(frameHref(target.frame.id), href);
			const item = layout.navigation(page.index, target.index, pages.length, target.label);
			if (!item) continue;
			const link = mainWindow.document.createElement('a');
			link.setAttribute('href', href);
			if (!standalone && target === page) link.setAttribute('aria-current', 'page');
			if (item.rel) link.rel = item.rel;
			link.textContent = item.text;
			nav.append(link);
		}
		const sections = (standalone ? pages : [page]).map(({ frame, id }) => {
			for (const relative of layout.relativeLinks ?? []) {
				const href = relativePageHref(relative);
				const target = resolveCanvasPage(frames, frame.id, href);
				if (target) destinations.set(href, destinations.get(frameHref(target.id))!);
				else destinations.delete(href);
			}
			const links = objectLinks([frame], layout, destinations);
			return `<section id="${id}">${exportCanvasSvg({ ...document, shapes: [frame] }, images, 0, links)}</section>`;
		});
		return renderCanvasPage(document, page.path, sections.join('\n'), standalone || pages.length > 1 ? nav.outerHTML : '');
	};
	return standalone ? [render(pages[0])] : pages.map(render);
}
