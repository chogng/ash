import { localize } from '../../../../nls.js';
import type { ArtifactExportFormat } from '../../artifact/browser/artifactExport.js';
import { canvasSvgExport } from '../../canvasEditor/browser/controller/canvasFileActions.js';
import type { CanvasWorkingCopy } from '../../canvasEditor/browser/canvasWorkingCopy.js';
import { generateStandaloneWebsite } from '../../canvasEditor/browser/rendering/canvasHtmlRenderer.js';
import { generateDesignCode } from './designCodeGenerator.js';
import { isVisibleFrame } from '../../canvasEditor/common/model/canvasShapes.js';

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
