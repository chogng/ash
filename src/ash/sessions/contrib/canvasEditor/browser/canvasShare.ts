import { getArtifactTitle } from '../../../../workbench/contrib/sessions/browser/artifact/artifactKindPresentation.js';
import { localize } from '../../../../nls.js';
import type { IShareSource } from '../../share/browser/share.js';
import { canvasLinkFrames } from '../common/model/canvasInteractions.js';
import { canvasPreviewScene } from '../common/model/canvasDocument.js';
import { isVisible, isVisibleFrame, visibleShape } from '../common/model/canvasShapes.js';
import { getCanvasDocumentOptions } from './canvasDocumentOptions.js';
import type { CanvasWorkingCopy } from './canvasWorkingCopy.js';
import { renderCanvasPage, renderCanvasPages } from './rendering/canvasHtmlRenderer.js';
import { renderCanvasThumbnail } from './rendering/canvasMedia.js';
import { exportCanvasSvg } from './rendering/canvasSvgRenderer.js';

export async function createCanvasPreview(document: CanvasWorkingCopy, owner: Document, signal: AbortSignal) {
	if (document.isPageBased) {
		const cover = canvasPreviewScene(document.model.value).shapes[0];
		if (cover?.kind === 'frame' && cover.sourcePage !== undefined && !await document.loadPage(cover.id, () => !signal.aborted)) return undefined;
	}
	const snapshot = document.model.value;
	const sequence = getCanvasDocumentOptions(document.kind)?.sequence;
	const frames = sequence?.frames(snapshot);
	const scene = canvasPreviewScene(frames ? { ...snapshot, shapes: frames } : snapshot);
	if (!scene.shapes.length) return undefined;
	const images = document.getEmbeddedImageSources(scene);
	const svg = frames && sequence ? sequence.render(scene.shapes.map(visibleShape), images, false) : exportCanvasSvg(scene, images);
	const src = await renderCanvasThumbnail(owner, svg, signal);
	if (!src) return undefined;
	const preview = owner.createElement('img');
	preview.alt = '';
	preview.src = src;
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
			if (layout === 'presentation') return localize('sessions.share.slides', 'Slides ({0}) · Speaker notes excluded', canvasLinkFrames(document.model.value.shapes).length);
			return getArtifactTitle(document.kind);
		},
		createPreview: (owner, signal) => createCanvasPreview(document, owner, signal),
		isCurrent: () => active() && !document.isDisposed && !document.isBusy && document.model.value.documentId === resource.fragment,
		canRender: () => layout === 'presentation' ? !!canvasLinkFrames(document.model.value.shapes).length
			: (options.sequence?.frames(document.model.value) ?? document.model.value.shapes).some(layout === 'board' || layout === 'motion' ? isVisible : isVisibleFrame),
		render: async () => {
			await document.loadAllPages();
			const snapshot = document.model.value;
			const sequence = options.sequence;
			const frames = sequence?.frames(snapshot);
			if (frames && sequence) {
				if (!frames.length) return [];
				const shapes = frames.map(visibleShape);
				const svg = sequence.render(shapes, document.getEmbeddedImageSources({ ...snapshot, shapes }), true);
				return [renderCanvasPage(snapshot, '', `<section>${svg}</section>`)];
			}
			return renderCanvasPages(snapshot, document.getEmbeddedImageSources(snapshot), layout);
		},
	};
}
