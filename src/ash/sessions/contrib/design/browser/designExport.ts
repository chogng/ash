import { localize } from '../../../../nls.js';
import type { ArtifactExportFormat } from '../../artifact/browser/artifactExport.js';
import { canvasSvgExport } from '../../canvasEditor/browser/controller/canvasFileActions.js';
import type { CanvasWorkingCopy } from '../../canvasEditor/browser/canvasWorkingCopy.js';
import { type CanvasPageLayout, renderCanvasPages } from '../../canvasEditor/browser/rendering/canvasHtmlRenderer.js';
import type { CanvasDocument } from '../../canvasEditor/common/model/canvasDocument.js';
import type { CanvasImageSource } from '../../canvasEditor/browser/rendering/canvasMedia.js';
import { canvasLinkHref, canvasObjectLink } from '../../canvasEditor/common/model/canvasInteractions.js';
import { generateDesignCode } from './designCodeGenerator.js';
import { isVisibleFrame } from '../../canvasEditor/common/model/canvasShapes.js';

export const websitePages: CanvasPageLayout = {
	objectLink: shape => {
		const step = shape.interactions?.find(item => item.trigger === 'click')?.actions[0];
		return step ? canvasLinkHref(step) : canvasObjectLink(shape)?.href;
	},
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

export function designExports(document: CanvasWorkingCopy): readonly ArtifactExportFormat[] {
	const label = localize('sessions.design.exportCode', 'Export code');
	return [canvasSvgExport(document), {
		id: 'sessions.artifacts.design.exportWebsite', label: localize('sessions.design.exportWebsite', 'Export website'),
		get enabled() { return !document.isBusy && document.model.value.shapes.some(isVisibleFrame); },
		async run() {
			const snapshot = document.model.value;
			const content = generateStandaloneWebsite(snapshot, document.getEmbeddedImageSources(snapshot));
			if (content) await document.exportDocument({ title: this.label, filename: 'site.html', extension: 'html', content });
		},
	}, {
		id: 'sessions.design.exportCode', label, property: { value: 'html', label },
		get enabled() { return !document.isBusy; },
		run: () => document.exportDocument({
			title: label, filename: 'design.html', extension: 'html',
			content: generateDesignCode(document.model.value, document.getEmbeddedImageSources()),
		}),
	}];
}
