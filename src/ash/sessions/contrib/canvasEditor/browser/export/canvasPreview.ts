import { getArtifactTitle } from '../../../../../workbench/contrib/sessions/browser/artifact/artifactKindPresentation.js';
import { isVisible, visibleShape } from '../../../canvas/common/model/canvasShapes.js';
import { canvasPreviewScene, getCanvasDocumentOptions } from '../canvasDocumentOptions.js';
import type { CanvasWorkingCopy } from '../workingCopy/canvasWorkingCopy.js';
import { type CanvasHtmlLayout, renderCanvasPage, renderCanvasPages } from '../../../canvas/browser/export/canvasHtmlRenderer.js';
import { imageDataUrl } from '../../../../../base/browser/image.js';
import { renderCanvasSnapshot } from '../../../canvas/browser/export/canvasBitmapExport.js';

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
	const images = () => document.getEmbeddedImageSources(scene);
	const src = frames && sequence
		? await sequence.preview(owner, scene.shapes, images(), signal)
		: imageDataUrl((await renderCanvasSnapshot(owner, scene, images, { transparent: true, thumbnail: true, native: document, signal })).bytes, 'image/png');
	if (!src || signal.aborted || document.isDisposed || document.model.value !== snapshot) return undefined;
	const preview = owner.createElement('img');
	preview.alt = '';
	preview.src = src;
	return preview;
}

export function canvasHtmlPreview(document: CanvasWorkingCopy) {
	const options = getCanvasDocumentOptions(document.kind);
	const layout = options?.publicHtmlLayout;
	if (!layout) return undefined;
	return {
		description: 'isPage' in layout && layout.description
			? layout.description(document.model.value.shapes.filter(layout.isPage).length) : getArtifactTitle(document.kind),
		createPreview: (owner: Document, signal: AbortSignal) => createCanvasPreview(document, owner, signal),
		canRender: () => (options.sequence?.frames(document.model.value) ?? document.model.value.shapes)
			.some('isPage' in layout ? layout.isPage : isVisible),
		render: () => renderCanvasHtml(document, layout),
	};
}

async function renderCanvasHtml(document: CanvasWorkingCopy, layout: CanvasHtmlLayout) {
	await document.loadAllPages();
	const snapshot = document.model.value;
	const sequence = getCanvasDocumentOptions(document.kind)?.sequence;
	const frames = sequence?.frames(snapshot);
	if (frames && sequence) {
		if (!frames.length) return [];
		const shapes = frames.map(visibleShape);
		const svg = sequence.render(shapes, document.getEmbeddedImageSources({ ...snapshot, shapes }));
		return [renderCanvasPage(snapshot, '', `<section>${svg}</section>`)];
	}
	return renderCanvasPages(snapshot, document.getEmbeddedImageSources(snapshot), layout);
}
