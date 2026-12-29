import { getArtifactWorkspaceTitle } from '../../artifact/common/artifactWorkspace.js';
import { getArtifactTitle } from '../../../../workbench/contrib/sessions/browser/artifact/artifactKindPresentation.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { localize } from '../../../../nls.js';
import type { IShareSource } from '../../share/browser/shareService.js';
import type { IShareFile } from '../../share/common/share.js';
import { canvasPreviewScene, flattenCanvasShapes, type CanvasDocument, type CanvasShape } from '../common/model/canvasDocument.js';
import { getCanvasExportActions, getCanvasDocumentOptions, type CanvasShareLayout } from './canvasDocumentOptions.js';
import type { CanvasWorkingCopy } from './canvasWorkingCopy.js';
import type { CanvasImageSource } from './rendering/canvasMedia.js';
import { exportCanvasSvg } from './rendering/canvasSvgRenderer.js';

export async function createCanvasPreview(document: CanvasWorkingCopy, owner: Document, signal: AbortSignal) {
	const snapshot = document.model.value;
	const sequence = getCanvasDocumentOptions(document.kind)?.sequence;
	const frames = sequence?.frames(snapshot);
	const scene = canvasPreviewScene(frames ? { ...snapshot, shapes: frames } : snapshot);
	if (!scene.shapes.length) return undefined;
	const images = document.getEmbeddedImageSources(scene);
	const svg = frames && sequence ? sequence.render(scene.shapes.map(visibleShape), images, false) : exportCanvasSvg(scene, images);
	const image = owner.createElement('img');
	image.alt = '';
	image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
	await image.decode();
	signal.throwIfAborted();
	// Keep only a thumbnail, never the full SVG and embedded media in the cache.
	const thumbnail = owner.createElement('canvas');
	const scale = Math.min(640 / image.naturalWidth, 360 / image.naturalHeight);
	thumbnail.width = Math.max(1, Math.round(image.naturalWidth * scale));
	thumbnail.height = Math.max(1, Math.round(image.naturalHeight * scale));
	const context = thumbnail.getContext('2d');
	if (!context) return undefined;
	context.drawImage(image, 0, 0, thumbnail.width, thumbnail.height);
	const preview = owner.createElement('img');
	preview.alt = '';
	preview.src = thumbnail.toDataURL();
	return preview;
}

export function createCanvasShareSource(document: CanvasWorkingCopy, active: () => boolean = () => true): IShareSource | undefined {
	const options = getCanvasDocumentOptions(document.kind);
	const layout = options?.share;
	if (!layout) return undefined;
	// A retained workspace can switch documents without changing its working copy URI.
	const resource = document.resource.with({ fragment: document.model.value.documentId });
	return {
		resource,
		get title() { return document.name; },
		get description() {
			if (layout === 'presentation') return localize('sessions.share.slides', 'Slides ({0}) · Speaker notes excluded', document.model.value.shapes.filter(isVisibleFrame).length);
			return document.artifactKind ? getArtifactTitle(document.artifactKind) : getArtifactWorkspaceTitle(document.mode);
		},
		get exportActions() { return getCanvasExportActions(document); },
		createPreview: (owner, signal) => createCanvasPreview(document, owner, signal),
		isCurrent: () => active() && !document.isDisposed && !document.isBusy && document.model.value.documentId === resource.fragment,
		canRender: () => (options.sequence?.frames(document.model.value) ?? document.model.value.shapes).some(layout === 'board' || layout === 'motion' ? isVisible : isVisibleFrame),
		render: () => {
			const snapshot = document.model.value;
			const sequence = options.sequence;
			const frames = sequence?.frames(snapshot);
			if (frames && sequence) {
				if (!frames.length) return [];
				const shapes = frames.map(visibleShape);
				const svg = sequence.render(shapes, document.getEmbeddedImageSources({ ...snapshot, shapes }), true);
				return [pageFile(snapshot, '', `<section>${svg}</section>`)];
			}
			return generateCanvasShareFiles(snapshot, document.getEmbeddedImageSources(snapshot), layout);
		},
	};
}

function isVisible(shape: CanvasShape): boolean {
	return shape.visible !== false && shape.opacity !== 0;
}

export function isVisibleFrame(shape: CanvasShape): boolean {
	return shape.kind === 'frame' && isVisible(shape);
}

// The editing renderer keeps hidden descendants in the SVG. Exclude them before embedding any media.
function visibleShape(shape: CanvasShape): CanvasShape {
	if (shape.kind !== 'frame' && shape.kind !== 'group') return shape;
	const children = shape.children.filter(isVisible).map(visibleShape);
	return { ...shape, children };
}

function pageFile(document: CanvasDocument, path: string, sections: string, navigation = ''): IShareFile {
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
	return { path: path + 'index.html', contentType: 'text/html', content };
}

function designLinks(frame: CanvasShape, destinations: ReadonlyMap<string, string>): ReadonlyMap<string, string> {
	const links = new Map<string, string>();
	for (const shape of flattenCanvasShapes([frame])) {
		const step = shape.interactions?.find(item => item.trigger === 'click')?.actions[0];
		if (step?.action === 'navigate' && step.destination) {
			const href = destinations.get(step.destination);
			if (href) links.set(shape.id, href);
		} else if (step?.action === 'url' && step.url) {
			const url = URL.parse(step.url);
			if (url && ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) links.set(shape.id, url.href);
		}
	}
	return links;
}

export function generateStandaloneWebsite(document: CanvasDocument, images: ReadonlyMap<string, CanvasImageSource>): string | undefined {
	return generateCanvasShareFiles(document, images, 'pages', true)[0]?.content;
}

export function generateCanvasShareFiles(document: CanvasDocument, images: ReadonlyMap<string, CanvasImageSource>, layout: CanvasShareLayout, standalone = false): readonly IShareFile[] {
	const visible = document.shapes.filter(layout === 'board' || layout === 'motion' ? isVisible : isVisibleFrame).map(visibleShape);
	if (!visible.length) return [];
	if (layout === 'board' || layout === 'motion') {
		const board = exportCanvasSvg({ ...document, shapes: visible }, images, 24, undefined, layout === 'motion');
		return [pageFile(document, '', `<section>${board}</section>`)];
	}

	const slides = layout === 'presentation';
	const used = new Set<string>();
	const pages = visible.map((frame, index) => {
		const label = slides ? localize('sessions.artifacts.slides.number', 'Slide {0}', index + 1)
			: frame.name || localize('sessions.artifacts.pageNumber', 'Page {0}', index + 1);
		const base = slides ? 'slide-' + (index + 1)
			: frame.name?.toLowerCase().replace(/[^a-z0-9]+/gu, '-').slice(0, 54).replace(/^-|-$/gu, '') || 'page-' + (index + 1);
		let slug = index === 0 ? '' : base;
		for (let suffix = 2; used.has(slug); suffix++) slug = base + '-' + suffix;
		used.add(slug);
		return { frame, label, index, path: slug ? slug + '/' : '', id: 'page-' + (index + 1) };
	});
	const render = (page: typeof pages[number]): IShareFile => {
		const nav = mainWindow.document.createElement('nav');
		const destinations = new Map<string, string>();
		for (const target of pages) {
			const href = standalone ? '#' + target.id : (page.path ? '../' : './') + target.path;
			if (slides && Math.abs(page.index - target.index) > 1) continue;
			if (!slides) destinations.set(target.frame.id, href);
			const link = mainWindow.document.createElement('a');
			link.setAttribute('href', href);
			if (!standalone && target === page) link.setAttribute('aria-current', 'page');
			if (slides && target !== page) link.rel = target.index < page.index ? 'prev' : 'next';
			link.textContent = slides && target === page ? `${page.index + 1} / ${pages.length}` : target.label;
			nav.append(link);
		}
		const sections = (standalone ? pages : [page]).map(({ frame, id }) => {
			const links = slides ? undefined : designLinks(frame, destinations);
			return `<section id="${id}">${exportCanvasSvg({ ...document, shapes: [frame] }, images, 0, links)}</section>`;
		});
		return pageFile(document, page.path, sections.join('\n'), standalone || pages.length > 1 ? nav.outerHTML : '');
	};
	return standalone ? [render(pages[0])] : pages.map(render);
}
